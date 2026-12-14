use crate::hotkeys::unregister_all_hotkeys;
use crate::prefs::{ensure_main_window, AppDesktopState, DesktopAction, MAIN_WINDOW_LABEL};
use crate::scheduler::SchedulerState;
use chrono::Utc;
use std::sync::atomic::Ordering;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_notification::NotificationExt;

pub const TRAY_ID: &str = "mohasba-main-tray";
const EVENT_DESKTOP_ACTION: &str = "mohasba://desktop-action";

/// Restores, unminimizes, shows, and focuses the `main` window cleanly (applying deferred
/// maximize state if the app originally launched hidden in Tray).
pub fn show_and_focus_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        if app
            .state::<AppDesktopState>()
            .pending_maximize
            .swap(false, Ordering::SeqCst)
        {
            let _ = window.maximize();
        }
        let _ = window.set_focus();
    }
}

/// Toggles `main` window visibility (used by `Ctrl+Alt+M` Global Hotkey).
pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);
        if is_visible && !is_minimized && is_focused {
            let _ = window.hide();
        } else {
            show_and_focus_main(app);
        }
    }
}

/// Stores `pending_desktop_action` in Rust state AND emits `mohasba://desktop-action`
/// so waking a `--hidden` or still-hydrating WebView never loses navigation intent.
pub fn emit_or_queue_desktop_action(app: &AppHandle, action: DesktopAction) {
    if let Ok(mut pending) = app.state::<AppDesktopState>().pending_action.lock() {
        *pending = Some(action.clone());
    }
    show_and_focus_main(app);
    let _ = app.emit_to(MAIN_WINDOW_LABEL, EVENT_DESKTOP_ACTION, action);
}

fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let state = app.state::<AppDesktopState>();
    let status_text = state
        .tray_status_label
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| "جدول المحاسبة".to_string());

    let mute_label = {
        let now_ms = Utc::now().timestamp_millis();
        let mute_until = state.mute_until_ms.lock().ok().and_then(|g| *g);
        match mute_until {
            Some(until) if until > now_ms => {
                let mins = ((until - now_ms) / 60_000).max(1);
                format!("إلغاء الإسكات (متبقي {mins} د)")
            }
            _ => "إسكات المنبهات لمدة ساعة".to_string(),
        }
    };

    let status_item = MenuItem::with_id(app, "tray_status", status_text, false, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let open_main = MenuItem::with_id(app, "tray_open_main", "فتح جدول المحاسبة", true, None::<&str>)?;
    let open_now = MenuItem::with_id(app, "tray_open_now", "فتح «الآن»", true, None::<&str>)?;
    let open_glance = MenuItem::with_id(
        app,
        "tray_open_one_glance",
        "فتح «نظرة واحدة»",
        true,
        None::<&str>,
    )?;

    let q10 = MenuItem::with_id(app, "tray_quick_10", "بعد 10 دقائق", true, None::<&str>)?;
    let q15 = MenuItem::with_id(app, "tray_quick_15", "بعد 15 دقيقة", true, None::<&str>)?;
    let q20 = MenuItem::with_id(app, "tray_quick_20", "بعد 20 دقيقة", true, None::<&str>)?;
    let q30 = MenuItem::with_id(app, "tray_quick_30", "بعد 30 دقيقة", true, None::<&str>)?;
    let q45 = MenuItem::with_id(app, "tray_quick_45", "بعد 45 دقيقة", true, None::<&str>)?;
    let q60 = MenuItem::with_id(app, "tray_quick_60", "بعد 60 دقيقة", true, None::<&str>)?;
    let quick_sub = Submenu::with_id_and_items(
        app,
        "tray_quick_alarm_sub",
        "منبّه سريع",
        true,
        &[&q10, &q15, &q20, &q30, &q45, &q60],
    )?;

    if let Some(scheduler) = app.try_state::<SchedulerState>() {
        let now_ms = Utc::now().timestamp_millis();
        let active_quick = scheduler.list_quick_alarms_snapshot();
        if !active_quick.is_empty() {
            let sep_q = PredefinedMenuItem::separator(app)?;
            let _ = quick_sub.append(&sep_q);
            for qa in active_quick.into_iter().take(5) {
                let rem_min = ((qa.due_ms - now_ms) / 60_000).max(1);
                let item = MenuItem::with_id(
                    app,
                    format!("tray_quick_cancel:{}", qa.quick_id),
                    format!("إلغاء: {} (متبقي {} د)", qa.label, rem_min),
                    true,
                    None::<&str>,
                )?;
                let _ = quick_sub.append(&item);
            }
        }
    }

    let mute_item = MenuItem::with_id(app, "tray_mute_1h", mute_label, true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "خروج نهائي (Quit)", true, None::<&str>)?;

    Menu::with_items(
        app,
        &[
            &status_item,
            &sep1,
            &open_main,
            &open_now,
            &open_glance,
            &quick_sub,
            &mute_item,
            &sep2,
            &quit_item,
        ],
    )
}

pub fn refresh_tray_menu(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(tray) = app_handle.tray_by_id(TRAY_ID) else {
            return;
        };
        if let Ok(menu) = build_tray_menu(&app_handle) {
            let _ = tray.set_menu(Some(menu));
        }
        if let Ok(label) = app_handle.state::<AppDesktopState>().tray_status_label.lock() {
            let _ = tray.set_tooltip(Some(label.as_str()));
        }
    });
}

pub fn remove_tray_sync(app: &AppHandle) {
    if let Some(tray) = app.remove_tray_by_id(TRAY_ID) {
        drop(tray);
    }
}

pub async fn remove_tray_on_main_thread(app: &AppHandle) {
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let app_handle = app.clone();
    if app
        .run_on_main_thread(move || {
            remove_tray_sync(&app_handle);
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = rx.await;
    }
}

pub async fn restore_tray_on_main_thread(app: &AppHandle) {
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let app_handle = app.clone();
    if app
        .run_on_main_thread(move || {
            if app_handle.tray_by_id(TRAY_ID).is_none() {
                let _ = setup_tray(&app_handle);
            }
            let _ = tx.send(());
        })
        .is_ok()
    {
        let _ = rx.await;
    }
}

pub fn perform_clean_quit(app: &AppHandle) {
    // Re-entrant guard: prevent duplicate Quit/Close clicks from killing mid-IDB flush or mid-install
    if app
        .state::<AppDesktopState>()
        .quit_or_install_in_progress
        .swap(true, Ordering::SeqCst)
    {
        return;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let should_auto_install = app
            .state::<AppDesktopState>()
            .prefs
            .lock()
            .map(|p| p.auto_install_on_quit)
            .unwrap_or(false)
            && app
                .try_state::<crate::updater::UpdaterState>()
                .map(|u| u.has_ready_staged_update())
                .unwrap_or(false);

        if should_auto_install {
            let app_handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if crate::updater::perform_staged_install(&app_handle, false, true)
                    .await
                    .is_err()
                {
                    finish_immediate_quit(&app_handle);
                }
            });
            return;
        }
    }

    finish_immediate_quit(app);
}

fn finish_immediate_quit(app: &AppHandle) {
    app.state::<AppDesktopState>()
        .is_quitting
        .store(true, Ordering::SeqCst);
    if let Some(scheduler) = app.try_state::<SchedulerState>() {
        scheduler.stop_audio();
    }
    unregister_all_hotkeys(app);
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        remove_tray_sync(&app_handle);
        app_handle.exit(0);
    });
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_tray_menu(app)?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("جدول المحاسبة")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "tray_open_main" => show_and_focus_main(app),
                "tray_open_now" => emit_or_queue_desktop_action(
                    app,
                    DesktopAction {
                        kind: "open_now".to_string(),
                        deep_link_url: None,
                    },
                ),
                "tray_open_one_glance" => emit_or_queue_desktop_action(
                    app,
                    DesktopAction {
                        kind: "open_one_glance".to_string(),
                        deep_link_url: None,
                    },
                ),
                "tray_mute_1h" => {
                    let state = app.state::<AppDesktopState>();
                    let now_ms = Utc::now().timestamp_millis();
                    if let Ok(mut mute) = state.mute_until_ms.lock() {
                        if mute.is_some_and(|until| until > now_ms) {
                            *mute = None;
                        } else {
                            *mute = Some(now_ms + 3_600_000);
                        }
                    }
                    refresh_tray_menu(app);
                }
                "tray_quick_10" | "tray_quick_15" | "tray_quick_20" | "tray_quick_30"
                | "tray_quick_45" | "tray_quick_60" => {
                    if let Ok(mins) = id.trim_start_matches("tray_quick_").parse::<u16>() {
                        if let Some(scheduler) = app.try_state::<SchedulerState>() {
                            if scheduler.add_quick_alarm_direct(app, mins, None).is_ok() {
                                let _ = app
                                    .notification()
                                    .builder()
                                    .title("تم ضبط منبّه سريع")
                                    .body(format!("سيرن المنبّه السريع بعد {mins} دقيقة."))
                                    .show();
                            }
                        }
                    }
                }
                id if id.starts_with("tray_quick_cancel:") => {
                    let quick_id = id.trim_start_matches("tray_quick_cancel:");
                    if let Some(scheduler) = app.try_state::<SchedulerState>() {
                        let _ = scheduler.cancel_quick_alarm_direct(app, quick_id);
                    }
                }
                "tray_quit" => perform_clean_quit(app),
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[tauri::command]
pub fn hide_main_to_tray(window: WebviewWindow) -> Result<(), String> {
    ensure_main_window(&window)?;
    window
        .hide()
        .map_err(|e| format!("Failed hiding main window to tray: {e}"))
}

#[tauri::command]
pub fn take_pending_desktop_action(
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
) -> Result<Option<DesktopAction>, String> {
    ensure_main_window(&window)?;
    let mut guard = state
        .pending_action
        .lock()
        .map_err(|_| "pending_action mutex poisoned".to_string())?;
    Ok(guard.take())
}

#[tauri::command]
pub fn tray_update_summary(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    label: String,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let clean = label.trim();
    let final_label = if clean.is_empty() {
        "جدول المحاسبة".to_string()
    } else {
        clean.chars().take(80).collect()
    };
    {
        let mut guard = state
            .tray_status_label
            .lock()
            .map_err(|_| "tray_status_label mutex poisoned".to_string())?;
        *guard = final_label;
    }
    refresh_tray_menu(&app);
    Ok(())
}
