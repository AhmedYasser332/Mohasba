use crate::fs_atomic::write_bytes_atomic;
use crate::hotkeys::{register_initial_hotkeys, unregister_all_hotkeys};
use crate::prefs::{ensure_main_window, AppDesktopState, MAIN_WINDOW_LABEL};
use crate::scheduler::SchedulerState;
use crate::tray::{remove_tray_on_main_thread, restore_tray_on_main_thread};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::oneshot;

pub const RELEASES_URL: &str = "https://github.com/AhmedYasser332/Mohasba/releases/latest";
pub const STAGED_UPDATE_FILENAME: &str = "staged-update.bin";
pub const EVENT_UPDATE_STATUS: &str = "mohasba://update-status";
pub const EVENT_PREPARE_QUIT: &str = "mohasba://prepare-quit";

const INITIAL_CHECK_DELAY_SECS: u64 = 15;
const PERIODIC_CHECK_INTERVAL_SECS: u64 = 6 * 3600;
const PREPARE_QUIT_TIMEOUT_MS: u64 = 1500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallTrigger {
    ManualRestart,
    AutoOnQuit,
}

/// RAII guard clearing `quit_or_install_in_progress` if an interactive install aborts or fails
/// before process exit; disarmed once install succeeds or when triggered by `AutoOnQuit` (owned
/// by `perform_clean_quit`).
struct QuitClaimGuard<'a> {
    app: &'a AppHandle,
    armed: bool,
}

impl<'a> QuitClaimGuard<'a> {
    fn acquire_or_attach(app: &'a AppHandle, trigger: InstallTrigger) -> Result<Self, String> {
        match trigger {
            InstallTrigger::ManualRestart => {
                if app
                    .state::<AppDesktopState>()
                    .quit_or_install_in_progress
                    .swap(true, Ordering::SeqCst)
                {
                    return Err("عملية تثبيت أو إغلاق قيد التنفيذ بالفعل.".to_string());
                }
                Ok(Self { app, armed: true })
            }
            InstallTrigger::AutoOnQuit => Ok(Self { app, armed: false }),
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for QuitClaimGuard<'_> {
    fn drop(&mut self) {
        if self.armed {
            self.app
                .state::<AppDesktopState>()
                .quit_or_install_in_progress
                .store(false, Ordering::SeqCst);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateStatus {
    /// `"idle" | "checking" | "available" | "downloading" | "ready" | "installing" | "up_to_date" | "unsupported_package" | "error"`
    pub state: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub progress_percent: Option<u8>,
    pub error: Option<String>,
    pub release_url: String,
    pub can_auto_install_on_quit: bool,
}

impl Default for DesktopUpdateStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            version: None,
            notes: None,
            progress_percent: None,
            error: None,
            release_url: RELEASES_URL.to_string(),
            can_auto_install_on_quit: !cfg!(target_os = "windows"),
        }
    }
}

struct StagedUpdateHandle {
    update: Update,
    staged_path: PathBuf,
    sha256_hex: String,
    version: String,
}

#[derive(Default)]
pub struct UpdaterState {
    pub status: Mutex<DesktopUpdateStatus>,
    staged: Mutex<Option<StagedUpdateHandle>>,
    available: Mutex<Option<Update>>,
    prepare_quit_tx: Mutex<Option<oneshot::Sender<()>>>,
    op_lock: tokio::sync::Mutex<()>,
}

pub fn has_configured_updater_pubkey(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|p| p.as_str())
        .map(|s| {
            let t = s.trim();
            !t.is_empty() && !t.starts_with("REPLACE_WITH_")
        })
        .unwrap_or(false)
}

/// On Linux, self-update only works inside an AppImage (`APPIMAGE` env var).
/// System packages (`.deb`/`.rpm`) link cleanly to GitHub Releases.
pub fn is_self_update_supported(app: &AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    {
        has_configured_updater_pubkey(app) && std::env::var_os("APPIMAGE").is_some()
    }
    #[cfg(not(target_os = "linux"))]
    {
        has_configured_updater_pubkey(app)
    }
}

pub fn staged_update_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app_data_dir: {e}"))?;
    Ok(dir.join(STAGED_UPDATE_FILENAME))
}

/// Unconditionally deletes any leftover `staged-update.bin` on every cold start
/// so 15–25 MB binaries never leak disk space when users restart without installing.
pub fn cleanup_staged_update_on_boot(app: &AppHandle) {
    if let Ok(path) = staged_update_path(app) {
        let _ = fs::remove_file(path);
    }
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub fn verify_staged_file_sha256(path: &Path, expected_hex: &str) -> Result<Vec<u8>, String> {
    let bytes = fs::read(path)
        .map_err(|e| format!("تعذر قراءة ملف التحديث المرحّلي من القرص: {e}"))?;
    let actual = compute_sha256_hex(&bytes);
    if actual != expected_hex {
        return Err("فشل التحقق من سلامة حزمة التحديث (SHA-256 mismatch).".to_string());
    }
    Ok(bytes)
}

fn clear_staged_update(app: &AppHandle) {
    let state = app.state::<UpdaterState>();
    let removed = state.staged.lock().ok().and_then(|mut g| g.take());
    if let Some(handle) = removed {
        let _ = fs::remove_file(&handle.staged_path);
    }
}

fn set_and_emit_status(app: &AppHandle, next: DesktopUpdateStatus) {
    if let Ok(mut guard) = app.state::<UpdaterState>().status.lock() {
        *guard = next.clone();
    }
    let _ = app.emit_to(MAIN_WINDOW_LABEL, EVENT_UPDATE_STATUS, next);
}

impl UpdaterState {
    pub fn has_ready_staged_update(&self) -> bool {
        self.staged.lock().map(|g| g.is_some()).unwrap_or(false)
    }
}

pub fn spawn_background_updater(app: AppHandle) {
    if !has_configured_updater_pubkey(&app) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(INITIAL_CHECK_DELAY_SECS)).await;
        let mut interval = tokio::time::interval(Duration::from_secs(PERIODIC_CHECK_INTERVAL_SECS));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

        loop {
            interval.tick().await;
            if app
                .state::<AppDesktopState>()
                .is_quitting
                .load(Ordering::SeqCst)
            {
                break;
            }
            let auto_download = app
                .state::<AppDesktopState>()
                .prefs
                .lock()
                .map(|p| p.auto_download_updates)
                .unwrap_or(true);
            let _ = check_and_optionally_stage(&app, auto_download, true).await;
        }
    });
}

async fn check_and_optionally_stage(
    app: &AppHandle,
    auto_download: bool,
    silent_errors: bool,
) -> Result<DesktopUpdateStatus, String> {
    let state = app.state::<UpdaterState>();
    let _guard = state.op_lock.lock().await;

    if !has_configured_updater_pubkey(app) {
        let st = DesktopUpdateStatus {
            state: "unsupported_package".to_string(),
            error: None,
            ..DesktopUpdateStatus::default()
        };
        if !silent_errors {
            set_and_emit_status(app, st.clone());
        }
        return Ok(st);
    }

    let prev_staged_version = state
        .staged
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|h| h.version.clone()));

    set_and_emit_status(
        app,
        DesktopUpdateStatus {
            state: "checking".to_string(),
            ..DesktopUpdateStatus::default()
        },
    );

    let updater = match app.updater() {
        Ok(u) => u,
        Err(err) => {
            let msg = format!("تعذر تهيئة نظام التحديث: {err}");
            let st = DesktopUpdateStatus {
                state: if silent_errors { "idle" } else { "error" }.to_string(),
                error: if silent_errors { None } else { Some(msg.clone()) },
                ..DesktopUpdateStatus::default()
            };
            set_and_emit_status(app, st.clone());
            return if silent_errors { Ok(st) } else { Err(msg) };
        }
    };

    let check_res = updater.check().await;
    let update = match check_res {
        Ok(Some(u)) => u,
        Ok(None) => {
            clear_staged_update(app);
            if let Ok(mut avail) = state.available.lock() {
                *avail = None;
            }
            let st = DesktopUpdateStatus {
                state: "up_to_date".to_string(),
                ..DesktopUpdateStatus::default()
            };
            set_and_emit_status(app, st.clone());
            return Ok(st);
        }
        Err(err) => {
            // Preserve ready state if a background network check fails while an update is already staged
            if silent_errors {
                if let Some(ver) = prev_staged_version {
                    let st = DesktopUpdateStatus {
                        state: "ready".to_string(),
                        version: Some(ver),
                        progress_percent: Some(100),
                        ..DesktopUpdateStatus::default()
                    };
                    set_and_emit_status(app, st.clone());
                    return Ok(st);
                }
            }
            let msg = format!("تعذر فحص التحديثات: {err}");
            let st = DesktopUpdateStatus {
                state: if silent_errors { "idle" } else { "error" }.to_string(),
                error: if silent_errors { None } else { Some(msg.clone()) },
                ..DesktopUpdateStatus::default()
            };
            set_and_emit_status(app, st.clone());
            return if silent_errors { Ok(st) } else { Err(msg) };
        }
    };

    let version = update.version.clone();
    let notes = update.body.clone();

    // Short-circuit ONLY if the exact latest version is already staged & verified on disk;
    // if a superseding forward-rollback release (e.g. 2.3.2 replacing 2.3.1) was published, re-stage it!
    if prev_staged_version.as_deref() == Some(version.as_str()) {
        let st = DesktopUpdateStatus {
            state: "ready".to_string(),
            version: Some(version),
            notes,
            progress_percent: Some(100),
            ..DesktopUpdateStatus::default()
        };
        set_and_emit_status(app, st.clone());
        return Ok(st);
    }

    if !is_self_update_supported(app) {
        clear_staged_update(app);
        let st = DesktopUpdateStatus {
            state: "unsupported_package".to_string(),
            version: Some(version),
            notes,
            ..DesktopUpdateStatus::default()
        };
        set_and_emit_status(app, st.clone());
        return Ok(st);
    }

    if !auto_download {
        clear_staged_update(app);
        if let Ok(mut avail) = state.available.lock() {
            *avail = Some(update);
        }
        let st = DesktopUpdateStatus {
            state: "available".to_string(),
            version: Some(version),
            notes,
            ..DesktopUpdateStatus::default()
        };
        set_and_emit_status(app, st.clone());
        return Ok(st);
    }

    download_and_stage_update_locked(app, update).await
}

async fn download_and_stage_update_locked(
    app: &AppHandle,
    update: Update,
) -> Result<DesktopUpdateStatus, String> {
    // Drop any superseded staged binary BEFORE downloading so a failed upgrade
    // never leaves an older buggy release armed for Quit install (and frees 15-25 MB first).
    clear_staged_update(app);
    let version = update.version.clone();
    let notes = update.body.clone();

    set_and_emit_status(
        app,
        DesktopUpdateStatus {
            state: "downloading".to_string(),
            version: Some(version.clone()),
            notes: notes.clone(),
            progress_percent: Some(0),
            ..DesktopUpdateStatus::default()
        },
    );

    let app_for_progress = app.clone();
    let version_for_progress = version.clone();
    let notes_for_progress = notes.clone();
    let downloaded_acc = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
    let last_pct = std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0));

    let bytes = update
        .download(
            move |chunk_len, content_len| {
                let total = downloaded_acc
                    .fetch_add(chunk_len as u64, Ordering::Relaxed)
                    + (chunk_len as u64);
                if let Some(expected) = content_len {
                    if let Some(raw_pct) = total.saturating_mul(100).checked_div(expected) {
                        let pct = raw_pct.min(99) as u8;
                        let prev = last_pct.load(Ordering::Relaxed);
                        if pct >= prev.saturating_add(5) {
                            last_pct.store(pct, Ordering::Relaxed);
                            set_and_emit_status(
                                &app_for_progress,
                                DesktopUpdateStatus {
                                    state: "downloading".to_string(),
                                    version: Some(version_for_progress.clone()),
                                    notes: notes_for_progress.clone(),
                                    progress_percent: Some(pct),
                                    ..DesktopUpdateStatus::default()
                                },
                            );
                        }
                    }
                }
            },
            || {},
        )
        .await
        .map_err(|e| {
            let msg = format!("تعذر تنزيل التحديث أو التحقق من توقيعه: {e}");
            set_and_emit_status(
                app,
                DesktopUpdateStatus {
                    state: "error".to_string(),
                    version: Some(version.clone()),
                    error: Some(msg.clone()),
                    ..DesktopUpdateStatus::default()
                },
            );
            msg
        })?;

    // Offload SHA-256 hashing + 15–25 MB atomic disk write to a blocking pool thread so Tokio
    // worker threads never stall, then drop `bytes` immediately to free RAM.
    let emit_stage_err = |msg: String| -> String {
        set_and_emit_status(
            app,
            DesktopUpdateStatus {
                state: "error".to_string(),
                version: Some(version.clone()),
                error: Some(msg.clone()),
                ..DesktopUpdateStatus::default()
            },
        );
        msg
    };
    let staged_path = staged_update_path(app).map_err(&emit_stage_err)?;
    let path_for_write = staged_path.clone();
    let sha256_hex = tokio::task::spawn_blocking(move || -> Result<String, String> {
        let hex = compute_sha256_hex(&bytes);
        write_bytes_atomic(&path_for_write, &bytes)?;
        drop(bytes);
        Ok(hex)
    })
    .await
    .map_err(|e| emit_stage_err(format!("تعذر حفظ حزمة التحديث: {e}")))?
    .map_err(&emit_stage_err)?;

    let state = app.state::<UpdaterState>();
    if let Ok(mut avail) = state.available.lock() {
        *avail = None;
    }
    if let Ok(mut staged) = state.staged.lock() {
        *staged = Some(StagedUpdateHandle {
            update,
            staged_path,
            sha256_hex,
            version: version.clone(),
        });
    }

    let ready = DesktopUpdateStatus {
        state: "ready".to_string(),
        version: Some(version),
        notes,
        progress_percent: Some(100),
        ..DesktopUpdateStatus::default()
    };
    set_and_emit_status(app, ready.clone());
    Ok(ready)
}

async fn run_prepare_quit_handshake(app: &AppHandle) {
    let (tx, rx) = oneshot::channel::<()>();
    if let Ok(mut guard) = app.state::<UpdaterState>().prepare_quit_tx.lock() {
        *guard = Some(tx);
    }
    let _ = app.emit_to(MAIN_WINDOW_LABEL, EVENT_PREPARE_QUIT, ());
    let _ = tokio::time::timeout(Duration::from_millis(PREPARE_QUIT_TIMEOUT_MS), rx).await;
    if let Ok(mut guard) = app.state::<UpdaterState>().prepare_quit_tx.lock() {
        *guard = None;
    }
}

pub async fn perform_staged_install(
    app: &AppHandle,
    trigger: InstallTrigger,
) -> Result<(), String> {
    let relaunch = matches!(trigger, InstallTrigger::ManualRestart);
    let mut quit_claim = QuitClaimGuard::acquire_or_attach(app, trigger)?;

    let state = app.state::<UpdaterState>();
    // Non-blocking try_lock prevents Quit from hanging behind a slow 6h background check/download
    let _guard = match state.op_lock.try_lock() {
        Ok(g) => g,
        Err(_) => {
            return Err(
                "جاري تنزيل تحديث أحدث حالياً — يرجى الانتظار لحظات ثم المحاولة.".to_string(),
            );
        }
    };

    let handle = match state.staged.lock() {
        Ok(mut g) => match g.take() {
            Some(h) => h,
            None => {
                return Err("لا يوجد تحديث جاهز للتثبيت حالياً.".to_string());
            }
        },
        Err(_) => {
            return Err("UpdaterState mutex poisoned".to_string());
        }
    };

    let verify_path = handle.staged_path.clone();
    let expected_sha = handle.sha256_hex.clone();
    let verify_res = tokio::task::spawn_blocking(move || {
        verify_staged_file_sha256(&verify_path, &expected_sha)
    })
    .await
    .map_err(|e| format!("فشل التحقق من حزمة التحديث: {e}"))?;

    let bytes = match verify_res {
        Ok(b) => b,
        Err(err) => {
            let _ = fs::remove_file(&handle.staged_path);
            set_and_emit_status(
                app,
                DesktopUpdateStatus {
                    state: "error".to_string(),
                    error: Some(err.clone()),
                    ..DesktopUpdateStatus::default()
                },
            );
            return Err(err);
        }
    };

    set_and_emit_status(
        app,
        DesktopUpdateStatus {
            state: "installing".to_string(),
            version: Some(handle.version.clone()),
            ..DesktopUpdateStatus::default()
        },
    );

    // 1. Bounded 1.5s IndexedDB commit barrier handshake (allows durable paused 426 outbox items!)
    run_prepare_quit_handshake(app).await;

    // 2. Clean teardown: stop audio, unregister hotkeys, remove tray on main thread (safe on macOS AppKit)
    app.state::<AppDesktopState>()
        .is_quitting
        .store(true, Ordering::SeqCst);
    if let Some(scheduler) = app.try_state::<SchedulerState>() {
        scheduler.stop_audio();
    }
    unregister_all_hotkeys(app);
    remove_tray_on_main_thread(app).await;

    let _ = fs::remove_file(&handle.staged_path);

    let update_handle = handle.update;
    let install_res = tokio::task::spawn_blocking(move || update_handle.install(bytes))
        .await
        .map_err(|e| format!("تعذر تشغيل المثبت: {e}"))?;

    if let Err(err) = install_res {
        // Restore app liveness cleanly when user cancels UAC/NSIS or install fails during relaunch mode
        if relaunch {
            app.state::<AppDesktopState>()
                .is_quitting
                .store(false, Ordering::SeqCst);
            restore_tray_on_main_thread(app).await;
            let hotkeys_cfg = app
                .state::<AppDesktopState>()
                .prefs
                .lock()
                .map(|p| p.hotkeys.clone())
                .unwrap_or_default();
            register_initial_hotkeys(app, &hotkeys_cfg);
        }
        let msg = format!("تعذر تثبيت التحديث: {err}");
        set_and_emit_status(
            app,
            DesktopUpdateStatus {
                state: "error".to_string(),
                error: Some(msg.clone()),
                ..DesktopUpdateStatus::default()
            },
        );
        return Err(msg);
    }

    quit_claim.disarm();
    if relaunch {
        #[cfg(not(target_os = "windows"))]
        app.restart();
        #[cfg(target_os = "windows")]
        app.exit(0);
    } else {
        app.exit(0);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Main-Window-Only Updater Commands (`ensure_main_window`)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn updater_get_status(
    window: WebviewWindow,
    state: State<'_, UpdaterState>,
) -> Result<DesktopUpdateStatus, String> {
    ensure_main_window(&window)?;
    let guard = state
        .status
        .lock()
        .map_err(|_| "UpdaterState mutex poisoned".to_string())?;
    Ok(guard.clone())
}

#[tauri::command]
pub async fn updater_check_now(
    app: AppHandle,
    window: WebviewWindow,
    auto_download: Option<bool>,
) -> Result<DesktopUpdateStatus, String> {
    ensure_main_window(&window)?;
    let should_dl = auto_download.unwrap_or_else(|| {
        app.state::<AppDesktopState>()
            .prefs
            .lock()
            .map(|p| p.auto_download_updates)
            .unwrap_or(true)
    });
    check_and_optionally_stage(&app, should_dl, false).await
}

#[tauri::command]
pub async fn updater_download_staged(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<DesktopUpdateStatus, String> {
    ensure_main_window(&window)?;
    let state = app.state::<UpdaterState>();
    let _guard = state.op_lock.lock().await;

    let pending = state
        .available
        .lock()
        .map_err(|_| "UpdaterState mutex poisoned".to_string())?
        .take();

    if let Some(update) = pending {
        return download_and_stage_update_locked(&app, update).await;
    }

    drop(_guard);
    check_and_optionally_stage(&app, true, false).await
}

#[tauri::command]
pub async fn updater_install_and_restart(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    perform_staged_install(&app, InstallTrigger::ManualRestart).await
}

#[tauri::command]
pub fn updater_prepare_quit_ack(
    window: WebviewWindow,
    state: State<'_, UpdaterState>,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    if let Ok(mut guard) = state.prepare_quit_tx.lock() {
        if let Some(tx) = guard.take() {
            let _ = tx.send(());
        }
    }
    Ok(())
}

#[tauri::command]
pub fn updater_open_releases_page(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    ensure_main_window(&window)?;
    app.opener()
        .open_url(RELEASES_URL, None::<&str>)
        .map_err(|e| format!("تعذر فتح صفحة الإصدارات: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_verification_passes_on_valid_staged_file_and_rejects_tampering() {
        let dir = tempfile::tempdir().expect("tempdir");
        let staged = dir.path().join(STAGED_UPDATE_FILENAME);
        let payload = b"mohasba-signed-release-binary-payload";
        write_bytes_atomic(&staged, payload).expect("write staged");

        let expected = compute_sha256_hex(payload);
        let verified = verify_staged_file_sha256(&staged, &expected).expect("valid sha256");
        assert_eq!(verified, payload);

        // Tamper 1 byte -> MUST reject
        fs::write(&staged, b"mohasba-tampered-release-binary-payload").expect("tamper");
        assert!(verify_staged_file_sha256(&staged, &expected).is_err());
    }
}
