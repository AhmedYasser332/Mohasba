use crate::prefs::{
    ensure_main_window, save_prefs_to_disk, AppDesktopState, DesktopHotkeysConfig,
};
use crate::tray::toggle_main_window;
use crate::window_controls::{
    open_or_toggle_now_hotkey, open_or_toggle_one_glance_hotkey, open_or_toggle_qadaa_hotkey,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, WebviewWindow};

#[cfg(desktop)]
use std::str::FromStr;
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HotkeyAction {
    ToggleWindow,
    OpenNow,
    OpenOneGlance,
    OpenQadaa,
}

impl HotkeyAction {
    const ALL: [HotkeyAction; 4] = [
        HotkeyAction::ToggleWindow,
        HotkeyAction::OpenNow,
        HotkeyAction::OpenOneGlance,
        HotkeyAction::OpenQadaa,
    ];

    pub fn slot_name(self) -> &'static str {
        match self {
            HotkeyAction::ToggleWindow => "toggleWindow",
            HotkeyAction::OpenNow => "openNow",
            HotkeyAction::OpenOneGlance => "openOneGlance",
            HotkeyAction::OpenQadaa => "openQadaa",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeySlotStatus {
    pub slot: String,
    pub shortcut: Option<String>,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeysStatusResponse {
    pub config: DesktopHotkeysConfig,
    pub slots: Vec<HotkeySlotStatus>,
    pub wayland_warning: bool,
}

#[derive(Default)]
pub struct HotkeysState {
    pub diagnostics: Mutex<HashMap<HotkeyAction, HotkeySlotStatus>>,
}

fn is_wayland_session() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var("XDG_SESSION_TYPE")
                .map(|v| v.eq_ignore_ascii_case("wayland"))
                .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

fn dispatch_hotkey_action(app: &AppHandle, action: HotkeyAction) {
    match action {
        HotkeyAction::ToggleWindow => toggle_main_window(app),
        HotkeyAction::OpenNow => open_or_toggle_now_hotkey(app),
        HotkeyAction::OpenOneGlance => open_or_toggle_one_glance_hotkey(app),
        HotkeyAction::OpenQadaa => open_or_toggle_qadaa_hotkey(app),
    }
}

fn get_binding_from_config(cfg: &DesktopHotkeysConfig, action: HotkeyAction) -> Option<String> {
    match action {
        HotkeyAction::ToggleWindow => cfg.toggle_window.clone(),
        HotkeyAction::OpenNow => cfg.open_now.clone(),
        HotkeyAction::OpenOneGlance => cfg.open_one_glance.clone(),
        HotkeyAction::OpenQadaa => cfg.open_qadaa.clone(),
    }
}

fn normalize_binding(binding: Option<String>) -> Option<String> {
    binding.and_then(|b| {
        let t = b.trim().to_string();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    })
}

fn normalize_hotkeys_config(cfg: &DesktopHotkeysConfig) -> DesktopHotkeysConfig {
    DesktopHotkeysConfig {
        toggle_window: normalize_binding(cfg.toggle_window.clone()),
        open_now: normalize_binding(cfg.open_now.clone()),
        open_one_glance: normalize_binding(cfg.open_one_glance.clone()),
        open_qadaa: normalize_binding(cfg.open_qadaa.clone()),
    }
}

/// Checks whether a candidate `openQadaa` binding collides with any of the 3 legacy slots
/// using parsed `Shortcut` equivalence (catching aliases like `Ctrl+Alt+,` vs `Ctrl+Alt+Comma`).
pub fn open_qadaa_collides_with_legacy_slots(
    cfg: &DesktopHotkeysConfig,
    candidate: &str,
) -> bool {
    let legacy_slots = [
        HotkeyAction::ToggleWindow,
        HotkeyAction::OpenNow,
        HotkeyAction::OpenOneGlance,
    ];
    #[cfg(desktop)]
    {
        if let Ok(parsed_candidate) = Shortcut::from_str(candidate.trim()) {
            return legacy_slots.iter().any(|slot| {
                get_binding_from_config(cfg, *slot)
                    .and_then(|s| Shortcut::from_str(s.trim()).ok())
                    .is_some_and(|existing| existing == parsed_candidate)
            });
        }
    }
    let lowered = candidate.trim().to_ascii_lowercase();
    legacy_slots.iter().any(|slot| {
        get_binding_from_config(cfg, *slot)
            .is_some_and(|s| s.trim().to_ascii_lowercase() == lowered)
    })
}

/// Validates syntax and detects parsed-shortcut duplicates across all slots before touching OS bindings.
pub fn validate_hotkeys_config(clean_config: &DesktopHotkeysConfig) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let mut parsed_list: Vec<Shortcut> = Vec::new();
        for action in HotkeyAction::ALL {
            if let Some(raw) = get_binding_from_config(clean_config, action) {
                let parsed = Shortcut::from_str(&raw)
                    .map_err(|err| format!("صيغة الاختصار غير صالحة ({raw}): {err}"))?;
                if parsed_list.contains(&parsed) {
                    return Err("لا يمكن تعيين نفس الاختصار العالمي لأكثر من إجراء.".to_string());
                }
                parsed_list.push(parsed);
            }
        }
        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let active_list: Vec<String> = HotkeyAction::ALL
            .iter()
            .filter_map(|a| get_binding_from_config(clean_config, *a))
            .map(|s| s.to_ascii_lowercase())
            .collect();
        for i in 0..active_list.len() {
            for j in (i + 1)..active_list.len() {
                if active_list[i] == active_list[j] {
                    return Err("لا يمكن تعيين نفس الاختصار العالمي لأكثر من إجراء.".to_string());
                }
            }
        }
        Ok(())
    }
}

#[cfg(desktop)]
fn register_single_hotkey(
    app: &AppHandle,
    action: HotkeyAction,
    binding: Option<String>,
) -> HotkeySlotStatus {
    let clean = normalize_binding(binding);
    let slot = action.slot_name().to_string();

    let Some(shortcut_str) = clean else {
        return HotkeySlotStatus {
            slot,
            shortcut: None,
            registered: false,
            error: None,
        };
    };

    let parsed = match Shortcut::from_str(&shortcut_str) {
        Ok(s) => s,
        Err(err) => {
            return HotkeySlotStatus {
                slot,
                shortcut: Some(shortcut_str),
                registered: false,
                error: Some(format!("صيغة اختصار غير صالحة: {err}")),
            };
        }
    };

    let gs = app.global_shortcut();
    match gs.on_shortcut(parsed, move |app_handle, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            dispatch_hotkey_action(app_handle, action);
        }
    }) {
        Ok(()) => HotkeySlotStatus {
            slot,
            shortcut: Some(shortcut_str),
            registered: true,
            error: None,
        },
        Err(err) => HotkeySlotStatus {
            slot,
            shortcut: Some(shortcut_str),
            registered: false,
            error: Some(format!("{err}")),
        },
    }
}

#[cfg(desktop)]
fn apply_full_hotkeys_config(
    app: &AppHandle,
    config: &DesktopHotkeysConfig,
) -> HashMap<HotkeyAction, HotkeySlotStatus> {
    unregister_all_hotkeys(app);
    let mut results = HashMap::new();
    for action in HotkeyAction::ALL {
        let diag = register_single_hotkey(app, action, get_binding_from_config(config, action));
        results.insert(action, diag);
    }
    if let Ok(mut guard) = app.state::<HotkeysState>().diagnostics.lock() {
        *guard = results.clone();
    }
    results
}

pub fn register_initial_hotkeys(app: &AppHandle, config: &DesktopHotkeysConfig) {
    #[cfg(desktop)]
    {
        let _ = apply_full_hotkeys_config(app, config);
    }
    #[cfg(not(desktop))]
    let _ = (app, config);
}

pub fn unregister_all_hotkeys(app: &AppHandle) {
    #[cfg(desktop)]
    {
        let _ = app.global_shortcut().unregister_all();
    }
    #[cfg(not(desktop))]
    let _ = app;
}

fn build_status_response(
    config: DesktopHotkeysConfig,
    diagnostics: &HashMap<HotkeyAction, HotkeySlotStatus>,
) -> HotkeysStatusResponse {
    let slots = HotkeyAction::ALL
        .iter()
        .map(|a| {
            diagnostics.get(a).cloned().unwrap_or(HotkeySlotStatus {
                slot: a.slot_name().to_string(),
                shortcut: get_binding_from_config(&config, *a),
                registered: false,
                error: None,
            })
        })
        .collect();
    HotkeysStatusResponse {
        config,
        slots,
        wayland_warning: is_wayland_session(),
    }
}

#[tauri::command]
pub fn hotkeys_get_status(
    window: WebviewWindow,
    desktop_state: State<'_, AppDesktopState>,
    hotkeys_state: State<'_, HotkeysState>,
) -> Result<HotkeysStatusResponse, String> {
    ensure_main_window(&window)?;
    let config = desktop_state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?
        .hotkeys
        .clone();
    let diag = hotkeys_state
        .diagnostics
        .lock()
        .map_err(|_| "HotkeysState mutex poisoned".to_string())?;
    Ok(build_status_response(config, &diag))
}

#[tauri::command]
pub fn hotkeys_rebind(
    app: AppHandle,
    window: WebviewWindow,
    desktop_state: State<'_, AppDesktopState>,
    hotkeys_state: State<'_, HotkeysState>,
    config: DesktopHotkeysConfig,
) -> Result<HotkeysStatusResponse, String> {
    ensure_main_window(&window)?;
    let clean_config = normalize_hotkeys_config(&config);

    // Validate syntax and reject duplicate parsed shortcuts across slots before touching OS bindings
    validate_hotkeys_config(&clean_config)?;

    #[cfg(desktop)]
    {
        let _disk_guard = desktop_state
            .prefs_disk_lock
            .lock()
            .map_err(|_| "prefs_disk_lock mutex poisoned".to_string())?;
        let mut prefs = desktop_state
            .prefs
            .lock()
            .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;
        let prev_config = prefs.hotkeys.clone();

        let new_diag = apply_full_hotkeys_config(&app, &clean_config);
        // Only roll back when a MODIFIED, non-empty slot failed registration so users are
        // never deadlocked when clearing or fixing slots alongside a pre-existing OS conflict.
        let first_error = HotkeyAction::ALL.iter().find_map(|a| {
            let prev_val = get_binding_from_config(&prev_config, *a);
            let next_val = get_binding_from_config(&clean_config, *a);
            if next_val == prev_val || next_val.is_none() {
                return None;
            }
            new_diag
                .get(a)
                .and_then(|s| s.error.as_ref().map(|e| (a.slot_name(), e.clone())))
        });

        if let Some((_slot, err_msg)) = first_error {
            // Rollback OS hotkeys to previous working configuration
            let _ = apply_full_hotkeys_config(&app, &prev_config);
            return Err(format!("تعذر تسجيل الاختصار العالمي: {err_msg}"));
        }

        let mut updated_prefs = prefs.clone();
        updated_prefs.hotkeys = clean_config.clone();
        if let Err(err) = save_prefs_to_disk(&app, &updated_prefs) {
            // Rollback OS hotkeys if disk save failed
            let _ = apply_full_hotkeys_config(&app, &prev_config);
            return Err(err);
        }

        *prefs = updated_prefs;
        let _ = hotkeys_state;
        Ok(build_status_response(clean_config, &new_diag))
    }

    #[cfg(not(desktop))]
    {
        let _ = (app, desktop_state, hotkeys_state);
        Ok(build_status_response(clean_config, &HashMap::new()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hotkeys_status_response_matches_ts_camel_case_contract() {
        let cfg = DesktopHotkeysConfig::default();
        let mut diag = HashMap::new();
        diag.insert(
            HotkeyAction::ToggleWindow,
            HotkeySlotStatus {
                slot: "toggleWindow".to_string(),
                shortcut: Some("Ctrl+Alt+M".to_string()),
                registered: true,
                error: None,
            },
        );
        let resp = build_status_response(cfg, &diag);
        let json = serde_json::to_value(&resp).expect("serialize status");
        assert!(json.get("config").is_some());
        assert!(json.get("slots").and_then(|v| v.as_array()).is_some());
        assert!(json.get("waylandWarning").and_then(|v| v.as_bool()).is_some());
        assert_eq!(json["slots"][0]["slot"], "toggleWindow");
        assert_eq!(json["slots"][0]["registered"], true);
        assert_eq!(json["slots"].as_array().map(|a| a.len()), Some(4));
        assert_eq!(json["slots"][3]["slot"], "openQadaa");
        assert_eq!(json["config"]["openQadaa"], "Ctrl+Alt+,");
    }

    #[cfg(desktop)]
    #[test]
    fn shortcut_parser_accepts_all_ts_mapped_punctuation_keys_and_rejects_aliases() {
        let keys = [
            ",", ".", "/", ";", "'", "[", "]", "-", "=", "`", "\\",
        ];
        for key in keys {
            let expr = format!("Ctrl+Alt+{key}");
            assert!(
                Shortcut::from_str(&expr).is_ok(),
                "Expected global-hotkey Shortcut::from_str to accept {expr}"
            );
        }

        // Duplicate alias rejection (`Ctrl+Alt+,` vs `Ctrl+Alt+Comma`)
        let dup_cfg = DesktopHotkeysConfig {
            toggle_window: Some("Ctrl+Alt+Comma".to_string()),
            open_now: Some("Ctrl+Alt+N".to_string()),
            open_one_glance: Some("Ctrl+Alt+G".to_string()),
            open_qadaa: Some("Ctrl+Alt+,".to_string()),
        };
        assert!(validate_hotkeys_config(&dup_cfg).is_err());

        // Invalid syntax rejection
        let bad_cfg = DesktopHotkeysConfig {
            open_qadaa: Some("Ctrl+Alt+NotARealKey".to_string()),
            ..DesktopHotkeysConfig::default()
        };
        assert!(validate_hotkeys_config(&bad_cfg).is_err());
    }

    #[test]
    fn legacy_prefs_upgrade_preserves_custom_bindings_and_clears_only_colliding_default_qadaa() {
        // Legacy file without openQadaa where user kept non-colliding custom keys
        let legacy_ok = r#"{"hotkeys":{"toggleWindow":"Ctrl+Shift+1","openNow":"Ctrl+Shift+2","openOneGlance":"Ctrl+Shift+3"}}"#;
        let loaded_ok = crate::prefs::load_prefs_from_json_str(legacy_ok);
        assert_eq!(loaded_ok.hotkeys.toggle_window.as_deref(), Some("Ctrl+Shift+1"));
        assert_eq!(loaded_ok.hotkeys.open_qadaa.as_deref(), Some("Ctrl+Alt+,"));

        // Legacy file without openQadaa where user already bound toggleWindow to Ctrl+Alt+Comma
        let legacy_collide = r#"{"hotkeys":{"toggleWindow":"Ctrl+Alt+Comma","openNow":"Ctrl+Shift+2","openOneGlance":"Ctrl+Shift+3"}}"#;
        let loaded_collide = crate::prefs::load_prefs_from_json_str(legacy_collide);
        assert_eq!(
            loaded_collide.hotkeys.toggle_window.as_deref(),
            Some("Ctrl+Alt+Comma")
        );
        assert_eq!(loaded_collide.hotkeys.open_qadaa, None);

        // Explicit openQadaa in JSON is NOT silently cleared by deserialize/load
        let explicit_dup = r#"{"hotkeys":{"toggleWindow":"Ctrl+Alt+,","openNow":"Ctrl+Alt+N","openOneGlance":"Ctrl+Alt+G","openQadaa":"Ctrl+Alt+,"}}"#;
        let loaded_explicit = crate::prefs::load_prefs_from_json_str(explicit_dup);
        assert_eq!(loaded_explicit.hotkeys.open_qadaa.as_deref(), Some("Ctrl+Alt+,"));
    }
}
