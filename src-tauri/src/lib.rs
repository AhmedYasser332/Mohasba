pub mod fs_atomic;
pub mod hotkeys;
pub mod keyring_store;
pub mod oauth_loopback;
pub mod prefs;
pub mod scheduler;
pub mod tray;
pub mod updater;
pub mod window_controls;
pub mod window_state;

use crate::hotkeys::{register_initial_hotkeys, HotkeysState};
use crate::oauth_loopback::OAuthLoopbackState;
use crate::prefs::{
    load_prefs_from_disk, AppDesktopState, ALARM_POPUP_WINDOW_LABEL, MAIN_WINDOW_LABEL,
};
use crate::scheduler::SchedulerState;
use crate::tray::setup_tray;
use crate::window_controls::{
    apply_active_mode_zoom, handle_compact_blur_event, open_full_main,
};
use crate::window_state::{
    flush_visible_geometry_sync, restore_main_window_geometry, schedule_geometry_save,
    WindowStateSaver,
};
use std::sync::atomic::Ordering;
use tauri::webview::PageLoadEvent;
use tauri::{Manager, WindowEvent};

fn should_start_hidden(args: &[String], autostart_hidden: bool) -> bool {
    let has_hidden = args.iter().any(|a| a == "--hidden");
    let has_autostart = args.iter().any(|a| a == "--autostart");
    has_hidden || (has_autostart && autostart_hidden)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();

    // Register single-instance FIRST so duplicate launches immediately focus the running instance
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            open_full_main(app);
        }));
    }

    builder = builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());

    #[cfg(desktop)]
    {
        builder = builder
            .plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--autostart"]),
            ))
            .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    }

    builder
        .manage(AppDesktopState::default())
        .manage(OAuthLoopbackState::default())
        .manage(WindowStateSaver::default())
        .manage(HotkeysState::default())
        .manage(updater::UpdaterState::default())
        .setup(|app| {
            // Unconditionally delete any leftover staged-update.bin on every cold start
            updater::cleanup_staged_update_on_boot(app.handle());

            // Guard updater plugin registration so forks/local builds without a configured Ed25519 pubkey boot cleanly
            if updater::has_configured_updater_pubkey(app.handle()) {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }

            let loaded_prefs = load_prefs_from_disk(app.handle());
            if let Ok(mut guard) = app.state::<AppDesktopState>().prefs.lock() {
                *guard = loaded_prefs.clone();
            }

            let scheduler_state = SchedulerState::init(app.handle());
            app.manage(scheduler_state.clone());

            setup_tray(app.handle())?;
            register_initial_hotkeys(app.handle(), &loaded_prefs.hotkeys);
            scheduler_state.spawn_background_loop(app.handle().clone());
            updater::spawn_background_updater(app.handle().clone());

            if let Some(main_win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                let should_maximize = restore_main_window_geometry(app.handle(), &main_win);
                let _ = apply_active_mode_zoom(app.handle(), &main_win);

                let cli_args: Vec<String> = std::env::args().collect();
                if should_start_hidden(&cli_args, loaded_prefs.autostart_hidden) {
                    app.state::<AppDesktopState>()
                        .pending_maximize
                        .store(should_maximize, Ordering::SeqCst);
                } else {
                    let _ = main_win.show();
                    if should_maximize {
                        let _ = main_win.maximize();
                    }
                    let _ = main_win.set_focus();
                }
            }

            Ok(())
        })
        .on_page_load(|webview, payload| {
            if webview.label() == MAIN_WINDOW_LABEL
                && matches!(payload.event(), PageLoadEvent::Finished)
            {
                let app = webview.app_handle();
                if let Some(main_win) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    let _ = apply_active_mode_zoom(app, &main_win);
                }
            }
        })
        .on_window_event(|window, event| {
            let label = window.label();
            if label == MAIN_WINDOW_LABEL {
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        let state = window.app_handle().state::<AppDesktopState>();
                        let quitting = state.is_quitting.load(Ordering::SeqCst);
                        let close_to_tray = state
                            .prefs
                            .lock()
                            .map(|p| p.close_to_tray)
                            .unwrap_or(true);
                        if !quitting {
                            api.prevent_close();
                            if close_to_tray {
                                let app_handle = window.app_handle();
                                if let Some(guard) =
                                    crate::window_controls::TransitionGuard::try_acquire(&state)
                                {
                                    let reverted = app_handle
                                        .get_webview_window(MAIN_WINDOW_LABEL)
                                        .is_some_and(|win| {
                                            crate::window_controls::revert_forced_fullscreen_locked(
                                                &guard, app_handle, &win, &state,
                                            )
                                        });
                                    if !reverted && !window.is_fullscreen().unwrap_or(false) {
                                        flush_visible_geometry_sync(app_handle);
                                    }
                                } else if !window.is_fullscreen().unwrap_or(false) {
                                    flush_visible_geometry_sync(app_handle);
                                }
                                let _ = window.hide();
                            } else {
                                crate::tray::perform_clean_quit(window.app_handle());
                            }
                        }
                    }
                    WindowEvent::Moved(_) => {
                        schedule_geometry_save(window.app_handle(), false);
                    }
                    WindowEvent::Resized(_) => {
                        schedule_geometry_save(window.app_handle(), true);
                    }
                    WindowEvent::Focused(false) => {
                        handle_compact_blur_event(window.app_handle());
                    }
                    _ => {}
                }
            } else if label == ALARM_POPUP_WINDOW_LABEL {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    let quitting = window
                        .app_handle()
                        .state::<AppDesktopState>()
                        .is_quitting
                        .load(Ordering::SeqCst);
                    if !quitting {
                        api.prevent_close();
                        if let Some(scheduler) =
                            window.app_handle().try_state::<SchedulerState>()
                        {
                            scheduler.dismiss_active_from_window(window.app_handle());
                        } else {
                            let _ = window.hide();
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            keyring_store::keyring_probe,
            keyring_store::keyring_get,
            keyring_store::keyring_set,
            keyring_store::keyring_clear,
            oauth_loopback::oauth_loopback_start,
            oauth_loopback::oauth_loopback_await,
            oauth_loopback::oauth_loopback_cancel,
            prefs::desktop_prefs_get,
            prefs::desktop_prefs_set,
            prefs::desktop_prefs_set_theme,
            hotkeys::hotkeys_get_status,
            hotkeys::hotkeys_rebind,
            tray::hide_main_to_tray,
            tray::take_pending_desktop_action,
            tray::tray_update_summary,
            tray::tray_update_neutral_state,
            window_controls::window_get_state,
            window_controls::window_set_zoom,
            window_controls::window_toggle_fullscreen,
            window_controls::window_handle_escape,
            window_controls::window_report_view_context,
            window_controls::window_enter_compact_now,
            window_controls::window_exit_compact_now,
            window_controls::open_external_url,
            window_controls::print_current_window,
            scheduler::scheduler_set_server_origin,
            scheduler::get_scheduler_session_epoch,
            scheduler::sync_scheduler_snapshot,
            scheduler::clear_scheduler_state,
            scheduler::quick_alarm_add,
            scheduler::quick_alarm_cancel,
            scheduler::quick_alarm_list,
            scheduler::test_alarm_trigger,
            scheduler::custom_sound_pick,
            scheduler::custom_sound_clear,
            scheduler::get_active_alarm,
            scheduler::alarm_snooze,
            scheduler::alarm_dismiss,
            scheduler::alarm_open_main,
            scheduler::alarm_confirm_followup,
            updater::updater_get_status,
            updater::updater_check_now,
            updater::updater_download_staged,
            updater::updater_install_and_restart,
            updater::updater_prepare_quit_ack,
            updater::updater_open_releases_page,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Mohasba desktop application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                let quitting = app_handle
                    .state::<AppDesktopState>()
                    .is_quitting
                    .load(Ordering::SeqCst);
                if !quitting {
                    api.prevent_exit();
                    crate::tray::perform_clean_quit(app_handle);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_hidden_respects_hidden_flag_and_autostart_sentinel() {
        let normal = vec!["mohasba.exe".to_string()];
        assert!(!should_start_hidden(&normal, true));
        assert!(!should_start_hidden(&normal, false));

        let hidden = vec!["mohasba.exe".to_string(), "--hidden".to_string()];
        assert!(should_start_hidden(&hidden, false));

        let autostart = vec!["mohasba.exe".to_string(), "--autostart".to_string()];
        assert!(should_start_hidden(&autostart, true));
        assert!(!should_start_hidden(&autostart, false));
    }
}
