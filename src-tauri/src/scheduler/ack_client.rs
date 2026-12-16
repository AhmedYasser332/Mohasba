use crate::keyring_store::{normalize_origin_account_key, read_token_for_origin_sync};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AckPollOutcome {
    pub acked_by_other_device: bool,
    pub period_completed: bool,
    pub rate_limited: bool,
}

impl AckPollOutcome {
    pub fn should_stop_ringing(self) -> bool {
        self.acked_by_other_device || self.period_completed
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AckStatusResponse {
    #[serde(default)]
    acked_by_other_device: bool,
    #[serde(default)]
    period_completed: bool,
}

#[derive(Debug, Serialize)]
struct AckPostBody<'a> {
    alarm_key: &'a str,
    action: &'a str,
}

fn shared_http_client() -> Option<&'static reqwest::Client> {
    static CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(6))
                .connect_timeout(Duration::from_secs(4))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .ok()
        })
        .as_ref()
}

fn validate_and_parse_origin(server_origin: &str) -> Option<Url> {
    // Reuses Keyring's strict origin validation (HTTPS or loopback HTTP, zero credentials)
    normalize_origin_account_key(server_origin).ok()?;
    Url::parse(server_origin.trim()).ok()
}

fn build_ack_get_url(server_origin: &str, alarm_key: &str, period_key: Option<&str>) -> Option<Url> {
    let mut url = validate_and_parse_origin(server_origin)?;
    url.set_path("/api/alarms/ack");
    url.set_query(None);
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("alarmKey", alarm_key);
        if let Some(pk) = period_key.map(str::trim).filter(|s| !s.is_empty()) {
            pairs.append_pair("periodKey", pk);
        }
    }
    Some(url)
}

fn build_ack_post_url(server_origin: &str) -> Option<Url> {
    let mut url = validate_and_parse_origin(server_origin)?;
    url.set_path("/api/alarms/ack");
    url.set_query(None);
    Some(url)
}

async fn read_bearer_token_for_origin(server_origin: &str) -> Option<String> {
    let origin = server_origin.to_string();
    let handle = tokio::task::spawn_blocking(move || read_token_for_origin_sync(&origin));
    match tokio::time::timeout(Duration::from_secs(2), handle).await {
        Ok(Ok(token)) => token,
        _ => None,
    }
}

pub fn parse_ack_response_json(raw: &str) -> AckPollOutcome {
    match serde_json::from_str::<AckStatusResponse>(raw) {
        Ok(parsed) => AckPollOutcome {
            acked_by_other_device: parsed.acked_by_other_device,
            period_completed: parsed.period_completed,
            rate_limited: false,
        },
        Err(_) => AckPollOutcome::default(),
    }
}

/// Polls `GET /api/alarms/ack?alarmKey=...&periodKey=...` strictly while a Desktop `target_devices == "all"`
/// alarm is actively ringing. Fails safe on HTTP `429` (`rate_limited = true`) or offline errors.
pub async fn poll_alarm_ack(
    server_origin: &str,
    alarm_key: &str,
    period_key: Option<&str>,
) -> AckPollOutcome {
    let Some(client) = shared_http_client() else {
        return AckPollOutcome::default();
    };
    let Some(url) = build_ack_get_url(server_origin, alarm_key, period_key) else {
        return AckPollOutcome::default();
    };
    let Some(token) = read_bearer_token_for_origin(server_origin).await else {
        return AckPollOutcome::default();
    };

    let resp = client
        .get(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("X-Mohasba-Platform", "desktop")
        .header("X-Mohasba-Client-Version", env!("CARGO_PKG_VERSION"))
        .send()
        .await;

    match resp {
        Ok(r) if r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => AckPollOutcome {
            rate_limited: true,
            ..AckPollOutcome::default()
        },
        Ok(r) if r.status().is_success() => match r.text().await {
            Ok(body) => parse_ack_response_json(&body),
            Err(_) => AckPollOutcome::default(),
        },
        _ => AckPollOutcome::default(),
    }
}

/// Posts `POST /api/alarms/ack` (`dismissed` | `snoozed`) from the unthrottled Rust daemon
/// when the user dismisses, opens, or snoozes a `target_devices == "all"` scheduled alarm.
pub async fn post_alarm_ack(server_origin: &str, alarm_key: &str, action: &str) {
    let Some(client) = shared_http_client() else {
        return;
    };
    let Some(url) = build_ack_post_url(server_origin) else {
        return;
    };
    let Some(token) = read_bearer_token_for_origin(server_origin).await else {
        return;
    };

    let body = AckPostBody { alarm_key, action };
    let _ = client
        .post(url)
        .header("Authorization", format!("Bearer {token}"))
        .header("X-Mohasba-Platform", "desktop")
        .header("X-Mohasba-Client-Version", env!("CARGO_PKG_VERSION"))
        .json(&body)
        .send()
        .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scheduler::types::format_alarm_ack_key;

    #[test]
    fn builds_safe_ack_urls_and_rejects_insecure_origins() {
        let ok_url = build_ack_get_url(
            "https://mohasba.medolingo.me/",
            "rule:r1:2026-12-16:s1",
            Some("2026-12-16:p-fajr"),
        );
        assert!(ok_url.is_some());
        let url_str = ok_url.map(|u| u.to_string()).unwrap_or_default();
        assert!(url_str.starts_with("https://mohasba.medolingo.me/api/alarms/ack?"));
        assert!(url_str.contains("alarmKey=rule%3Ar1%3A2026-12-16%3As1"));
        assert!(url_str.contains("periodKey=2026-12-16%3Ap-fajr"));

        // Reject remote plaintext HTTP and embedded credentials
        assert!(build_ack_get_url("http://mohasba.medolingo.me", "k1", None).is_none());
        assert!(build_ack_post_url("https://user:pass@mohasba.medolingo.me").is_none());
    }

    #[test]
    fn parses_ack_status_json_and_snooze_keys() {
        let parsed = parse_ack_response_json(
            r#"{"acked":true,"ackedByOtherDevice":true,"periodCompleted":false,"action":"dismissed"}"#,
        );
        assert!(parsed.acked_by_other_device);
        assert!(!parsed.period_completed);
        assert!(parsed.should_stop_ringing());

        let completed = parse_ack_response_json(
            r#"{"acked":false,"ackedByOtherDevice":false,"periodCompleted":true}"#,
        );
        assert!(completed.period_completed);
        assert!(completed.should_stop_ringing());

        assert_eq!(format_alarm_ack_key("rule:r1:2026-12-16", 0), "rule:r1:2026-12-16");
        assert_eq!(format_alarm_ack_key("rule:r1:2026-12-16", 2), "rule:r1:2026-12-16:s2");
    }
}
