const MAIN_COMMANDS: &[&str] = &[
    "keyring_probe",
    "keyring_get",
    "keyring_set",
    "keyring_clear",
    "oauth_loopback_start",
    "oauth_loopback_await",
    "oauth_loopback_cancel",
    "desktop_prefs_get",
    "desktop_prefs_set",
    "desktop_prefs_set_theme",
    "hotkeys_get_status",
    "hotkeys_rebind",
    "hide_main_to_tray",
    "take_pending_desktop_action",
    "tray_update_summary",
    "get_scheduler_session_epoch",
    "sync_scheduler_snapshot",
    "clear_scheduler_state",
    "quick_alarm_add",
    "quick_alarm_cancel",
    "quick_alarm_list",
    "test_alarm_trigger",
    "custom_sound_pick",
    "custom_sound_clear",
    "get_active_alarm",
    "alarm_snooze",
    "alarm_dismiss",
    "alarm_open_main",
    "alarm_confirm_followup",
    "updater_get_status",
    "updater_check_now",
    "updater_download_staged",
    "updater_install_and_restart",
    "updater_prepare_quit_ack",
    "updater_open_releases_page",
];

fn main() {
    let attrs = tauri_build::Attributes::new()
        .app_manifest(tauri_build::AppManifest::new().commands(MAIN_COMMANDS));
    tauri_build::try_build(attrs).expect("failed to run tauri-build");
}
