use crate::prefs::ensure_main_window;
use crate::tray::show_and_focus_main;
use serde::Serialize;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, State, WebviewWindow};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use url::Url;
use uuid::Uuid;

const MAX_REQUEST_LINE_BYTES: usize = 8192;
const MAX_DRAIN_HEADER_BYTES: usize = 65_536;
const SOCKET_READ_TIMEOUT_SECS: u64 = 3;
const FLOW_TOTAL_TIMEOUT_SECS: u64 = 600;

const COMPLETION_HTML_OK: &str = r#"<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>جدول المحاسبة — اكتملت المصادقة</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #faf8f5; color: #1f2421; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
  .card { max-width: 420px; background: #fff; border: 1px solid #e4dfd7; border-radius: 14px; padding: 28px; text-align: center; box-shadow: 0 8px 24px rgba(0,0,0,0.06); }
  h1 { margin: 0 0 10px; font-size: 1.25rem; color: #1b6b4c; }
  p { margin: 0; font-size: 0.95rem; line-height: 1.6; color: #4a554f; }
</style>
</head>
<body>
  <main class="card">
    <h1>تمت المصادقة بنجاح</h1>
    <p>يمكنك إغلاق هذه الصفحة والعودة مباشرة إلى تطبيق جدول المحاسبة على سطح المكتب.</p>
  </main>
</body>
</html>"#;

const COMPLETION_HTML_ERR: &str = r#"<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>جدول المحاسبة — لم تكتمل المصادقة</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #faf8f5; color: #1f2421; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
  .card { max-width: 420px; background: #fff; border: 1px solid #e4dfd7; border-radius: 14px; padding: 28px; text-align: center; box-shadow: 0 8px 24px rgba(0,0,0,0.06); }
  h1 { margin: 0 0 10px; font-size: 1.25rem; color: #b43c3c; }
  p { margin: 0; font-size: 0.95rem; line-height: 1.6; color: #4a554f; }
</style>
</head>
<body>
  <main class="card">
    <h1>لم تكتمل المصادقة</h1>
    <p>يرجى العودة إلى تطبيق جدول المحاسبة وإعادة المحاولة.</p>
  </main>
</body>
</html>"#;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopbackStartResponse {
    pub flow_id: String,
    pub redirect_uri: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopbackAwaitResponse {
    pub ok: bool,
    pub ticket: Option<String>,
    pub error: Option<String>,
}

struct PendingLoopbackFlow {
    flow_id: String,
    listener: Option<TcpListener>,
    cancel_tx: Option<oneshot::Sender<()>>,
    cancel_rx: Option<oneshot::Receiver<()>>,
}

#[derive(Default)]
pub struct OAuthLoopbackState {
    active: Mutex<Option<PendingLoopbackFlow>>,
}

/// Strictly validates that the OAuth authorize URL targets Google's HTTPS endpoint
/// before launching the system browser.
pub fn validate_authorize_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw.trim()).map_err(|e| format!("Invalid authorize URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err("Authorize URL must use https".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Authorize URL must not contain embedded credentials".to_string());
    }
    if parsed.host_str() != Some("accounts.google.com") || parsed.port().is_some() {
        return Err("Authorize URL host must be accounts.google.com on default HTTPS port".to_string());
    }
    if !parsed.path().starts_with("/o/oauth2/") {
        return Err("Authorize URL path must target /o/oauth2/".to_string());
    }
    Ok(parsed)
}

#[derive(Debug, PartialEq, Eq)]
pub enum CallbackParseOutcome {
    Complete {
        ticket: Option<String>,
        error: Option<String>,
    },
    MethodNotAllowed,
    NotFound,
    BadRequest,
}

/// Parses an incoming loopback HTTP/1.x request line safely.
/// Ignores `/favicon.ico` and non-callback requests cleanly so browser pre-connects
/// or icon probes never abort an in-flight OAuth flow.
pub fn parse_callback_request(raw_head: &str) -> CallbackParseOutcome {
    let Some(first_line) = raw_head.lines().next() else {
        return CallbackParseOutcome::BadRequest;
    };
    let mut parts = first_line.split_whitespace();
    let Some(method) = parts.next() else {
        return CallbackParseOutcome::BadRequest;
    };
    let Some(target) = parts.next() else {
        return CallbackParseOutcome::BadRequest;
    };

    if method != "GET" {
        return CallbackParseOutcome::MethodNotAllowed;
    }

    if !target.starts_with('/') {
        return CallbackParseOutcome::BadRequest;
    }

    let Ok(parsed) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        return CallbackParseOutcome::BadRequest;
    };

    if parsed.path() != "/oauth/callback" {
        return CallbackParseOutcome::NotFound;
    }

    let mut ticket: Option<String> = None;
    let mut error: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        let val = v.trim();
        if val.is_empty() {
            continue;
        }
        if k == "ticket" || k == "pending_token" {
            ticket = Some(val.to_string());
        } else if k == "error" {
            error = Some(val.to_string());
        }
    }

    if ticket.is_some() || error.is_some() {
        CallbackParseOutcome::Complete { ticket, error }
    } else {
        CallbackParseOutcome::BadRequest
    }
}

fn build_http_response(status_line: &str, content_type: &str, body: &str) -> Vec<u8> {
    format!(
        "HTTP/1.1 {status_line}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\
         Cache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'\r\n\
         \r\n\
         {body}",
        body.len()
    )
    .into_bytes()
}

async fn read_request_head(stream: &mut tokio::net::TcpStream) -> Option<String> {
    let mut line_buf = Vec::with_capacity(512);
    let mut chunk = [0u8; 1024];
    let mut request_line: Option<String> = None;
    let mut total_drained: usize = 0;
    let mut tail = [0u8; 4];
    let mut tail_len: usize = 0;

    let read_res = tokio::time::timeout(Duration::from_secs(SOCKET_READ_TIMEOUT_SECS), async {
        loop {
            let n = match stream.read(&mut chunk).await {
                Ok(0) => break,
                Ok(n) => n,
                Err(_) => return None,
            };
            let slice = &chunk[..n];
            total_drained = total_drained.saturating_add(n);

            // Capture and UTF-8 decode ONLY the request line (`..first_crlf`) so non-UTF-8
            // cookie bytes in later headers never drop a valid callback.
            if request_line.is_none() {
                let remaining = MAX_REQUEST_LINE_BYTES.saturating_sub(line_buf.len());
                let take = remaining.min(slice.len());
                line_buf.extend_from_slice(&slice[..take]);
                if let Some(pos) = line_buf.windows(2).position(|w| w == b"\r\n") {
                    let line_str = std::str::from_utf8(&line_buf[..pos]).ok()?.to_string();
                    request_line = Some(line_str);
                } else if line_buf.len() >= MAX_REQUEST_LINE_BYTES {
                    return None;
                }
            }

            // Drain remaining HTTP headers up to `\r\n\r\n` so closing the socket never
            // triggers a Windows Winsock TCP RST (`ERR_CONNECTION_RESET`) on >1 KiB Chrome headers.
            let mut headers_done = false;
            for &b in slice {
                if tail_len < 4 {
                    tail[tail_len] = b;
                    tail_len += 1;
                } else {
                    tail.copy_within(1..4, 0);
                    tail[3] = b;
                }
                if tail_len == 4 && &tail == b"\r\n\r\n" {
                    headers_done = true;
                    break;
                }
            }

            if headers_done || total_drained >= MAX_DRAIN_HEADER_BYTES {
                break;
            }
        }
        request_line
    })
    .await;

    match read_res {
        Ok(Some(line)) if !line.is_empty() => Some(line),
        _ => None,
    }
}

async fn handle_single_connection(
    mut stream: tokio::net::TcpStream,
    result_tx: tokio::sync::mpsc::Sender<LoopbackAwaitResponse>,
) {
    let Some(head) = read_request_head(&mut stream).await else {
        let _ = stream.shutdown().await;
        return;
    };

    match parse_callback_request(&head) {
        CallbackParseOutcome::Complete { ticket, error } => {
            let ok = ticket.is_some() && error.is_none();
            let resp = build_http_response(
                "200 OK",
                "text/html; charset=utf-8",
                if ok {
                    COMPLETION_HTML_OK
                } else {
                    COMPLETION_HTML_ERR
                },
            );
            let _ = stream.write_all(&resp).await;
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
            let _ = result_tx
                .send(LoopbackAwaitResponse { ok, ticket, error })
                .await;
        }
        CallbackParseOutcome::MethodNotAllowed => {
            let resp = build_http_response(
                "405 Method Not Allowed",
                "text/plain; charset=utf-8",
                "Method Not Allowed",
            );
            let _ = stream.write_all(&resp).await;
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
        }
        CallbackParseOutcome::NotFound => {
            let resp = build_http_response(
                "404 Not Found",
                "text/plain; charset=utf-8",
                "Not Found",
            );
            let _ = stream.write_all(&resp).await;
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
        }
        CallbackParseOutcome::BadRequest => {
            let resp = build_http_response(
                "400 Bad Request",
                "text/plain; charset=utf-8",
                "Bad Request",
            );
            let _ = stream.write_all(&resp).await;
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
        }
    }
}

async fn await_listener_callback(
    listener: TcpListener,
    mut cancel_rx: oneshot::Receiver<()>,
    timeout_dur: Duration,
) -> LoopbackAwaitResponse {
    let deadline = tokio::time::Instant::now() + timeout_dur;
    let (result_tx, mut result_rx) = tokio::sync::mpsc::channel::<LoopbackAwaitResponse>(1);

    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            return LoopbackAwaitResponse {
                ok: false,
                ticket: None,
                error: Some("timeout".to_string()),
            };
        }

        tokio::select! {
            _ = &mut cancel_rx => {
                return LoopbackAwaitResponse {
                    ok: false,
                    ticket: None,
                    error: Some("cancelled".to_string()),
                };
            }
            _ = tokio::time::sleep(remaining) => {
                return LoopbackAwaitResponse {
                    ok: false,
                    ticket: None,
                    error: Some("timeout".to_string()),
                };
            }
            maybe_done = result_rx.recv() => {
                if let Some(done) = maybe_done {
                    return done;
                }
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _addr)) => {
                        let tx = result_tx.clone();
                        tokio::spawn(handle_single_connection(stream, tx));
                    }
                    Err(_) => {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
        }
    }
}

#[tauri::command]
pub async fn oauth_loopback_start(
    window: WebviewWindow,
    state: State<'_, OAuthLoopbackState>,
) -> Result<LoopbackStartResponse, String> {
    ensure_main_window(&window)?;
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed binding loopback listener: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed reading loopback address: {e}"))?
        .port();
    if port < 1024 {
        return Err("Loopback port out of allowed range".to_string());
    }

    let flow_id = Uuid::new_v4().to_string();
    let (cancel_tx, cancel_rx) = oneshot::channel();
    let redirect_uri = format!("http://127.0.0.1:{port}/oauth/callback");

    {
        let mut guard = state
            .active
            .lock()
            .map_err(|_| "OAuthLoopbackState mutex poisoned".to_string())?;
        if let Some(mut previous) = guard.take() {
            if let Some(tx) = previous.cancel_tx.take() {
                let _ = tx.send(());
            }
        }
        *guard = Some(PendingLoopbackFlow {
            flow_id: flow_id.clone(),
            listener: Some(listener),
            cancel_tx: Some(cancel_tx),
            cancel_rx: Some(cancel_rx),
        });
    }

    Ok(LoopbackStartResponse {
        flow_id,
        redirect_uri,
    })
}

#[tauri::command]
pub async fn oauth_loopback_await(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, OAuthLoopbackState>,
    flow_id: String,
    authorize_url: String,
) -> Result<LoopbackAwaitResponse, String> {
    ensure_main_window(&window)?;
    let validated_url = validate_authorize_url(&authorize_url)?;

    let (listener, cancel_rx) = {
        let mut guard = state
            .active
            .lock()
            .map_err(|_| "OAuthLoopbackState mutex poisoned".to_string())?;
        let Some(active) = guard.as_mut() else {
            return Err("No active OAuth loopback flow".to_string());
        };
        if active.flow_id != flow_id {
            return Err("OAuth loopback flow was superseded or cancelled".to_string());
        }
        let listener = active
            .listener
            .take()
            .ok_or_else(|| "OAuth loopback flow already awaiting".to_string())?;
        let cancel_rx = active
            .cancel_rx
            .take()
            .ok_or_else(|| "OAuth loopback cancel receiver already taken".to_string())?;
        (listener, cancel_rx)
    };

    if let Err(err) = tauri_plugin_opener::OpenerExt::opener(&app)
        .open_url(validated_url.as_str(), None::<&str>)
    {
        if let Ok(mut guard) = state.active.lock() {
            if guard.as_ref().is_some_and(|f| f.flow_id == flow_id) {
                *guard = None;
            }
        }
        return Err(format!(
            "Failed opening system browser for Google OAuth: {err}"
        ));
    }

    let response = await_listener_callback(
        listener,
        cancel_rx,
        Duration::from_secs(FLOW_TOTAL_TIMEOUT_SECS),
    )
    .await;

    // Clean up completed flow slot if still ours
    if let Ok(mut guard) = state.active.lock() {
        if guard.as_ref().is_some_and(|f| f.flow_id == flow_id) {
            *guard = None;
        }
    }

    if response.ok || !matches!(response.error.as_deref(), Some("cancelled" | "timeout")) {
        show_and_focus_main(&app);
    }

    Ok(response)
}

#[tauri::command]
pub fn oauth_loopback_cancel(
    window: WebviewWindow,
    state: State<'_, OAuthLoopbackState>,
    flow_id: Option<String>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let mut guard = state
        .active
        .lock()
        .map_err(|_| "OAuthLoopbackState mutex poisoned".to_string())?;
    let should_cancel = match (&*guard, &flow_id) {
        (Some(active), Some(id)) => &active.flow_id == id,
        (Some(_), None) => true,
        _ => false,
    };
    if should_cancel {
        if let Some(mut active) = guard.take() {
            if let Some(tx) = active.cancel_tx.take() {
                let _ = tx.send(());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[test]
    fn validates_google_authorize_urls_strictly() {
        assert!(validate_authorize_url(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=123"
        )
        .is_ok());
        assert!(validate_authorize_url("http://accounts.google.com/o/oauth2/v2/auth").is_err());
        assert!(validate_authorize_url("https://accounts.google.com.evil.com/auth").is_err());
        assert!(validate_authorize_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn parses_callback_requests_and_ignores_favicon() {
        assert_eq!(
            parse_callback_request("GET /oauth/callback?ticket=abc_123 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"),
            CallbackParseOutcome::Complete {
                ticket: Some("abc_123".to_string()),
                error: None
            }
        );
        assert_eq!(
            parse_callback_request("GET /oauth/callback?error=access_denied HTTP/1.1\r\n\r\n"),
            CallbackParseOutcome::Complete {
                ticket: None,
                error: Some("access_denied".to_string())
            }
        );
        assert_eq!(
            parse_callback_request("GET /favicon.ico HTTP/1.1\r\n\r\n"),
            CallbackParseOutcome::NotFound
        );
        assert_eq!(
            parse_callback_request("POST /oauth/callback?ticket=abc HTTP/1.1\r\n\r\n"),
            CallbackParseOutcome::MethodNotAllowed
        );
    }

    #[tokio::test]
    async fn loopback_listener_survives_favicon_and_preconnect_then_returns_ticket() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (_tx, rx) = oneshot::channel();

        let server = tokio::spawn(async move {
            await_listener_callback(listener, rx, Duration::from_secs(5)).await
        });

        // 1. Empty pre-connect socket (closed immediately)
        {
            let stream = TcpStream::connect(addr).await.unwrap();
            drop(stream);
        }

        // 2. /favicon.ico request -> must receive 404 and NOT abort the flow
        {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            stream
                .write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
                .await
                .unwrap();
            let mut resp = String::new();
            stream.read_to_string(&mut resp).await.unwrap();
            assert!(resp.starts_with("HTTP/1.1 404 Not Found"));
        }

        // 3. Real callback request with >4 KiB headers and non-UTF-8 cookie bytes -> clean 200 OK
        {
            let mut stream = TcpStream::connect(addr).await.unwrap();
            let mut req = b"GET /oauth/callback?ticket=test_ticket_999 HTTP/1.1\r\nHost: 127.0.0.1\r\nCookie: a=".to_vec();
            let target_len = req.len() + 4200;
            req.resize(target_len, b'x');
            req.extend_from_slice(&[0xFF, 0xFE, b';', b' ', b'b', b'=', b'1']);
            req.extend_from_slice(b"\r\n\r\n");
            stream.write_all(&req).await.unwrap();
            let mut resp = String::new();
            stream.read_to_string(&mut resp).await.unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK"));
            assert!(resp.contains("Connection: close"));
            assert!(resp.contains("Content-Security-Policy:"));
        }

        let outcome = server.await.unwrap();
        assert!(outcome.ok);
        assert_eq!(outcome.ticket.as_deref(), Some("test_ticket_999"));
        assert_eq!(outcome.error, None);
    }
}
