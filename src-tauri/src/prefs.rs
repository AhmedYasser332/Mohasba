use crate::fs_atomic::{read_json_or_default, write_json_atomic};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, WebviewWindow};

pub const MAIN_WINDOW_LABEL: &str = "main";
pub const ALARM_POPUP_WINDOW_LABEL: &str = "alarm-popup";
pub const DESKTOP_PREFS_FILENAME: &str = "desktop-prefs.json";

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

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DesktopPresenceMode {
    #[default]
    ActiveOnly,
    Always,
    Off,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopHotkeysConfig {
    pub toggle_window: Option<String>,
    pub open_now: Option<String>,
    pub open_one_glance: Option<String>,
}

impl Default for DesktopHotkeysConfig {
    fn default() -> Self {
        Self {
            toggle_window: Some("Ctrl+Alt+M".to_string()),
            open_now: Some("Ctrl+Alt+N".to_string()),
            open_one_glance: Some("Ctrl+Alt+G".to_string()),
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

pub struct AppDesktopState {
    pub prefs: Mutex<DesktopPrefs>,
    pub pending_action: Mutex<Option<DesktopAction>>,
    pub is_quitting: AtomicBool,
    pub quit_or_install_in_progress: AtomicBool,
    pub pending_maximize: AtomicBool,
    pub mute_until_ms: Mutex<Option<i64>>,
    pub tray_status_label: Mutex<String>,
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
            tray_status_label: Mutex::new("جدول المحاسبة — جاهز".to_string()),
        }
    }
}

pub fn prefs_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app_data_dir: {e}"))?;
    Ok(dir.join(DESKTOP_PREFS_FILENAME))
}

pub fn load_prefs_from_disk(app: &AppHandle) -> DesktopPrefs {
    match prefs_file_path(app) {
        Ok(path) => read_json_or_default::<DesktopPrefs>(&path).sanitized(),
        Err(_) => DesktopPrefs::default(),
    }
}

pub fn save_prefs_to_disk(app: &AppHandle, prefs: &DesktopPrefs) -> Result<(), String> {
    let path = prefs_file_path(app)?;
    write_json_atomic(&path, prefs)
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
    let mut guard = state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;

    // Preserve hotkeys, custom_sound_file & theme under lock so their dedicated commands remain sole writers.
    let mut clean = prefs.sanitized();
    clean.theme = guard.theme.clone();
    clean.hotkeys = guard.hotkeys.clone();
    clean.custom_sound_file = guard.custom_sound_file.clone();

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

    *guard = clean.clone();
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
            custom_sound_file: Some("../etc/passwd".to_string()),
            ..DesktopPrefs::default()
        };
        let clean = dirty.sanitized();
        assert_eq!(clean.theme, "light");
        assert_eq!(clean.idle_threshold_min, 1);
        assert_eq!(clean.volume_percent, 100);
        assert_eq!(clean.fade_in_sec, 30);
        assert_eq!(clean.custom_sound_file, None);
    }
}
