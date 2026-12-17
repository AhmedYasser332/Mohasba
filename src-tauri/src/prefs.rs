use crate::fs_atomic::{read_json_or_default, write_json_atomic};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, WebviewWindow};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const ALARM_POPUP_WINDOW_LABEL: &str = "alarm-popup";
pub const DESKTOP_PREFS_FILENAME: &str = "desktop-prefs.json";
pub const MIN_ZOOM_PERCENT: u16 = 70;
pub const MAX_ZOOM_PERCENT: u16 = 175;
pub const DEFAULT_ZOOM_PERCENT: u16 = 100;

/// Defense-in-depth window label check enforced inside every privileged main-only command
/// in addition to Tauri v2's `AppManifest::commands` + `capabilities/default.json` ACL.
pub fn ensure_main_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err(format!(
            "Forbidden: command is restricted to window '{}', got '{}'",
            MAIN_WINDOW_LABEL,
            window.label()
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowMode {
    #[default]
    Full,
    CompactNow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NeutralTrayStatusKind {
    #[default]
    Locked,
    Idle,
    Complete,
    Pending,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NeutralTrayState {
    pub state: NeutralTrayStatusKind,
    pub unlogged_count: u32,
    pub period_end_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesktopPresenceMode {
    #[default]
    ActiveOnly,
    Always,
    Off,
}

pub const DEFAULT_OPEN_QADAA_HOTKEY: &str = "Ctrl+Alt+,";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopHotkeysConfig {
    pub toggle_window: Option<String>,
    pub open_now: Option<String>,
    pub open_one_glance: Option<String>,
    pub open_qadaa: Option<String>,
}

impl Default for DesktopHotkeysConfig {
    fn default() -> Self {
        Self {
            toggle_window: Some("Ctrl+Alt+M".to_string()),
            open_now: Some("Ctrl+Alt+N".to_string()),
            open_one_glance: Some("Ctrl+Alt+G".to_string()),
            open_qadaa: Some(DEFAULT_OPEN_QADAA_HOTKEY.to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopPrefs {
    pub theme: String,
    pub close_to_tray: bool,
    pub autostart_enabled: bool,
    pub autostart_hidden: bool,
    pub esc_hides_to_tray: bool,
    pub presence_mode: DesktopPresenceMode,
    pub idle_threshold_min: u16,
    pub downgrade_alarm_to_gentle: bool,
    pub volume_percent: u8,
    pub fade_in_sec: u8,
    pub custom_sound_file: Option<String>,
    pub hotkeys: DesktopHotkeysConfig,
    pub auto_download_updates: bool,
    pub auto_install_on_quit: bool,
    pub zoom_percent: u16,
    pub now_compact_mode: bool,
    pub compact_always_on_top: bool,
    pub compact_hide_on_blur: bool,
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            theme: "light".to_string(),
            close_to_tray: true,
            autostart_enabled: false,
            autostart_hidden: true,
            esc_hides_to_tray: false,
            presence_mode: DesktopPresenceMode::ActiveOnly,
            idle_threshold_min: 5,
            downgrade_alarm_to_gentle: false,
            volume_percent: 80,
            fade_in_sec: 4,
            custom_sound_file: None,
            hotkeys: DesktopHotkeysConfig::default(),
            auto_download_updates: true,
            auto_install_on_quit: true,
            zoom_percent: DEFAULT_ZOOM_PERCENT,
            now_compact_mode: true,
            compact_always_on_top: true,
            compact_hide_on_blur: false,
        }
    }
}

impl DesktopPrefs {
    pub fn sanitized(mut self) -> Self {
        if self.theme != "dark" && self.theme != "light" {
            self.theme = "light".to_string();
        }
        self.idle_threshold_min = self.idle_threshold_min.clamp(1, 60);
        self.volume_percent = self.volume_percent.clamp(10, 100);
        self.fade_in_sec = self.fade_in_sec.clamp(0, 30);
        self.zoom_percent = self.zoom_percent.clamp(MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
        self.custom_sound_file = self.custom_sound_file.and_then(|f| {
            let trimmed = f.trim().to_string();
            if trimmed.is_empty()
                || trimmed.contains('/')
                || trimmed.contains('\\')
                || trimmed.contains("..")
            {
                None
            } else {
                Some(trimmed)
            }
        });
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAction {
    pub kind: String,
    pub deep_link_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ActiveViewContext {
    pub authenticated: bool,
    pub view: String,
    pub one_glance_active: bool,
}

pub struct AppDesktopState {
    pub prefs: Mutex<DesktopPrefs>,
    pub pending_action: Mutex<Option<DesktopAction>>,
    pub is_quitting: AtomicBool,
    pub quit_or_install_in_progress: AtomicBool,
    pub pending_maximize: AtomicBool,
    pub mute_until_ms: Mutex<Option<i64>>,
    pub tray_status_label: Mutex<String>,
    pub tray_neutral_state: Mutex<Option<NeutralTrayState>>,
    pub transition_lock: Mutex<()>,
    pub window_mode: Mutex<WindowMode>,
    pub active_view_context: Mutex<ActiveViewContext>,
    pub one_glance_forced_fullscreen: AtomicBool,
    pub transition_suppress_until_ms: AtomicI64,
    pub compact_shown_at_ms: AtomicI64,
    pub zoom_save_seq: AtomicU64,
    pub last_applied_zoom_key: AtomicU32,
    /// Serializes all `desktop-prefs.json` disk writes so debounced zoom / compact-mode
    /// background saves always persist the freshest in-memory snapshot in strict FIFO order.
    /// Lock ordering invariant: ALWAYS acquire `prefs_disk_lock` BEFORE `prefs`.
    pub prefs_disk_lock: Mutex<()>,
}

impl Default for AppDesktopState {
    fn default() -> Self {
        Self {
            prefs: Mutex::new(DesktopPrefs::default()),
            pending_action: Mutex::new(None),
            is_quitting: AtomicBool::new(false),
            quit_or_install_in_progress: AtomicBool::new(false),
            pending_maximize: AtomicBool::new(false),
            mute_until_ms: Mutex::new(None),
            tray_status_label: Mutex::new("جدول المحاسبة".to_string()),
            tray_neutral_state: Mutex::new(None),
            transition_lock: Mutex::new(()),
            window_mode: Mutex::new(WindowMode::Full),
            active_view_context: Mutex::new(ActiveViewContext::default()),
            one_glance_forced_fullscreen: AtomicBool::new(false),
            transition_suppress_until_ms: AtomicI64::new(0),
            compact_shown_at_ms: AtomicI64::new(0),
            zoom_save_seq: AtomicU64::new(0),
            last_applied_zoom_key: AtomicU32::new(0),
            prefs_disk_lock: Mutex::new(()),
        }
    }
}

impl AppDesktopState {
    pub fn current_window_mode(&self) -> WindowMode {
        self.window_mode
            .lock()
            .map(|g| *g)
            .unwrap_or(WindowMode::Full)
    }

    pub fn is_in_transition_suppression(&self, now_ms: i64) -> bool {
        now_ms < self.transition_suppress_until_ms.load(Ordering::SeqCst)
    }
}

pub fn prefs_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app_data_dir: {e}"))?;
    Ok(dir.join(DESKTOP_PREFS_FILENAME))
}

/// Parses raw `desktop-prefs.json` content, preserving all custom hotkey bindings while
/// clearing a newly defaulted `openQadaa` slot strictly when `"openQadaa"` was absent in
/// a legacy (`<= v2.4.1`) file AND its default shortcut collides with an existing slot.
pub fn load_prefs_from_json_str(raw: &str) -> DesktopPrefs {
    let mut prefs = serde_json::from_str::<DesktopPrefs>(raw)
        .unwrap_or_default()
        .sanitized();

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) {
        let legacy_missing_open_qadaa = val
            .get("hotkeys")
            .and_then(|h| h.as_object())
            .is_some_and(|obj| !obj.contains_key("openQadaa"));
        if legacy_missing_open_qadaa {
            if let Some(ref candidate) = prefs.hotkeys.open_qadaa {
                if crate::hotkeys::open_qadaa_collides_with_legacy_slots(&prefs.hotkeys, candidate)
                {
                    prefs.hotkeys.open_qadaa = None;
                }
            }
        }
    }
    prefs
}

pub fn load_prefs_from_disk(app: &AppHandle) -> DesktopPrefs {
    match prefs_file_path(app) {
        Ok(path) => match std::fs::read_to_string(&path) {
            Ok(raw) => load_prefs_from_json_str(&raw),
            Err(_) => read_json_or_default::<DesktopPrefs>(&path).sanitized(),
        },
        Err(_) => DesktopPrefs::default(),
    }
}

pub fn save_prefs_to_disk(app: &AppHandle, prefs: &DesktopPrefs) -> Result<(), String> {
    let path = prefs_file_path(app)?;
    write_json_atomic(&path, prefs)
}

/// Serializes disk persistence by acquiring `prefs_disk_lock` first, snapshotting the *current*
/// in-memory `DesktopPrefs` right before writing, and writing atomically while holding the disk
/// lock so background zoom/compact saves can never clobber newer settings or rename out of order.
pub fn save_current_prefs_serialized(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppDesktopState>();
    let _disk_guard = state
        .prefs_disk_lock
        .lock()
        .map_err(|_| "prefs_disk_lock mutex poisoned".to_string())?;
    let latest = state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?
        .clone();
    save_prefs_to_disk(app, &latest)
}

#[tauri::command]
pub fn desktop_prefs_get(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
) -> Result<DesktopPrefs, String> {
    ensure_main_window(&window)?;
    let mut guard = state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;
    #[cfg(desktop)]
    {
        use tauri_plugin_autostart::ManagerExt;
        if let Ok(os_enabled) = app.autolaunch().is_enabled() {
            guard.autostart_enabled = os_enabled;
        }
    }
    #[cfg(not(desktop))]
    let _ = app;
    Ok(guard.clone())
}

#[tauri::command]
pub fn desktop_prefs_set(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    prefs: DesktopPrefs,
) -> Result<DesktopPrefs, String> {
    ensure_main_window(&window)?;
    let _disk_guard = state
        .prefs_disk_lock
        .lock()
        .map_err(|_| "prefs_disk_lock mutex poisoned".to_string())?;
    let mut guard = state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;

    // Preserve fields owned by dedicated commands so settings saves never clobber live
    // theme, hotkeys, custom sound, zoom level, or stateful Compact-Now preference.
    let mut clean = prefs.sanitized();
    clean.theme = guard.theme.clone();
    clean.hotkeys = guard.hotkeys.clone();
    clean.custom_sound_file = guard.custom_sound_file.clone();
    clean.zoom_percent = guard.zoom_percent;
    clean.now_compact_mode = guard.now_compact_mode;

    #[cfg(desktop)]
    let os_autostart_toggled = {
        use tauri_plugin_autostart::ManagerExt;
        let autolaunch = app.autolaunch();
        let current_os = autolaunch.is_enabled().unwrap_or(guard.autostart_enabled);
        if clean.autostart_enabled != current_os {
            if clean.autostart_enabled {
                autolaunch
                    .enable()
                    .map_err(|e| format!("Failed enabling OS autostart: {e}"))?;
            } else {
                autolaunch
                    .disable()
                    .map_err(|e| format!("Failed disabling OS autostart: {e}"))?;
            }
            Some(current_os)
        } else {
            None
        }
    };

    if let Err(err) = save_prefs_to_disk(&app, &clean) {
        #[cfg(desktop)]
        if let Some(prev_os) = os_autostart_toggled {
            use tauri_plugin_autostart::ManagerExt;
            let autolaunch = app.autolaunch();
            let _ = if prev_os {
                autolaunch.enable()
            } else {
                autolaunch.disable()
            };
        }
        return Err(err);
    }

    let aot_pref = clean.compact_always_on_top;
    *guard = clean.clone();
    drop(guard);
    drop(_disk_guard);

    // Apply Always-on-Top live on the main thread under non-blocking `try_lock` so we never
    // deadlock Wry or race against `exit_compact_now`.
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let desktop_state = app_handle.state::<AppDesktopState>();
        let Ok(_tx_guard) = desktop_state.transition_lock.try_lock() else {
            return;
        };
        if desktop_state.current_window_mode() == WindowMode::CompactNow {
            if let Some(main_win) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = main_win.set_always_on_top(aot_pref);
            }
        }
    });

    Ok(clean)
}

#[tauri::command]
pub fn desktop_prefs_set_theme(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    theme: String,
) -> Result<String, String> {
    ensure_main_window(&window)?;
    let normalized = if theme == "dark" {
        "dark".to_string()
    } else {
        "light".to_string()
    };
    let _disk_guard = state
        .prefs_disk_lock
        .lock()
        .map_err(|_| "prefs_disk_lock mutex poisoned".to_string())?;
    let mut guard = state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;
    if guard.theme == normalized {
        return Ok(normalized);
    }
    let mut updated = guard.clone();
    updated.theme = normalized.clone();
    save_prefs_to_disk(&app, &updated)?;
    *guard = updated;
    drop(guard);
    drop(_disk_guard);

    if let Some(scheduler) = app.try_state::<crate::scheduler::SchedulerState>() {
        scheduler.emit_active_alarm_theme_update(&app, &normalized);
    }
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_prefs_sanitizes_bounds_and_paths() {
        let dirty = DesktopPrefs {
            theme: "purple".to_string(),
            idle_threshold_min: 0,
            volume_percent: 255,
            fade_in_sec: 90,
            zoom_percent: 400,
            custom_sound_file: Some("../etc/passwd".to_string()),
            ..DesktopPrefs::default()
        };
        let clean = dirty.sanitized();
        assert_eq!(clean.theme, "light");
        assert_eq!(clean.idle_threshold_min, 1);
        assert_eq!(clean.volume_percent, 100);
        assert_eq!(clean.fade_in_sec, 30);
        assert_eq!(clean.zoom_percent, MAX_ZOOM_PERCENT);
        assert_eq!(clean.custom_sound_file, None);

        let low_zoom = DesktopPrefs {
            zoom_percent: 20,
            ..DesktopPrefs::default()
        }
        .sanitized();
        assert_eq!(low_zoom.zoom_percent, MIN_ZOOM_PERCENT);
    }

    #[test]
    fn legacy_v231_prefs_json_deserializes_with_v232_defaults() {
        let legacy = r#"{"theme":"dark","closeToTray":true,"escHidesToTray":true}"#;
        let parsed: DesktopPrefs = serde_json::from_str(legacy).expect("deserialize legacy prefs");
        assert_eq!(parsed.theme, "dark");
        assert!(parsed.esc_hides_to_tray);
        assert_eq!(parsed.zoom_percent, 100);
        assert!(parsed.now_compact_mode);
        assert!(parsed.compact_always_on_top);
        assert!(!parsed.compact_hide_on_blur);
    }
}
