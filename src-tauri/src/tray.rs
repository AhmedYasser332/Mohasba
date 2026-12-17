use crate::hotkeys::unregister_all_hotkeys;
use crate::prefs::{
    ensure_main_window, AppDesktopState, DesktopAction, NeutralTrayState, NeutralTrayStatusKind,
    WindowMode, MAIN_WINDOW_LABEL,
};
use crate::scheduler::SchedulerState;
use crate::window_controls::{
    exit_compact_now_locked, open_full_main, open_now_stateful, TransitionGuard,
};
use crate::window_state::flush_visible_geometry_sync;
use chrono::Utc;
use std::sync::atomic::Ordering;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_notification::NotificationExt;

pub const TRAY_ID: &str = "mohasba-main-tray";
const EVENT_DESKTOP_ACTION: &str = "mohasba://desktop-action";
pub const TRAY_TITLE_BASE: &str = "جدول المحاسبة";

/// Formats a strictly neutral, anti-riyaa Arabic tray tooltip/status label (`<= 80` chars)
/// containing ZERO deed titles, ZERO period names, and ZERO personal notes.
pub fn format_neutral_tray_label(state: &NeutralTrayState, now_ms: i64) -> String {
    match state.state {
        NeutralTrayStatusKind::Locked => TRAY_TITLE_BASE.to_string(),
        NeutralTrayStatusKind::Complete => {
            if state.period_end_ms.is_some_and(|end_ms| end_ms > now_ms) {
                format!("{TRAY_TITLE_BASE} — الفترة مكتملة")
            } else {
                format!("{TRAY_TITLE_BASE} — جاهز")
            }
        }
        NeutralTrayStatusKind::Idle => format!("{TRAY_TITLE_BASE} — جاهز"),
        NeutralTrayStatusKind::Pending => {
            if state.unlogged_count == 0 {
                return if state.period_end_ms.is_some_and(|end_ms| end_ms > now_ms) {
                    format!("{TRAY_TITLE_BASE} — الفترة مكتملة")
                } else {
                    format!("{TRAY_TITLE_BASE} — جاهز")
                };
            }
            match state.period_end_ms {
                Some(end_ms) if end_ms > now_ms => {
                    let rem_mins = ((end_ms.saturating_sub(now_ms)) / 60_000).max(1);
                    let time_part = if rem_mins >= 60 {
                        let hours = rem_mins / 60;
                        let mins = rem_mins % 60;
                        if mins == 0 {
                            format!("{hours} س")
                        } else {
                            format!("{hours} س {mins} د")
                        }
                    } else {
                        format!("{rem_mins} د")
                    };
                    format!(
                        "{TRAY_TITLE_BASE} — متبقي {} مهام · باقي {time_part}",
                        state.unlogged_count
                    )
                }
                _ => format!("{TRAY_TITLE_BASE} — جاهز"),
            }
        }
    }
}

/// Recomputes the neutral tray label from structured `tray_neutral_state` (invoked every 60s
/// by Rust's unthrottled background scheduler loop so the countdown stays accurate while hidden).
pub fn refresh_neutral_tray_label_if_needed(app: &AppHandle, now_ms: i64) {
    let desktop_state = app.state::<AppDesktopState>();
    let neutral_opt = desktop_state
        .tray_neutral_state
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let Some(neutral) = neutral_opt else {
        return;
    };
    let next_label = format_neutral_tray_label(&neutral, now_ms);
    let changed = match desktop_state.tray_status_label.lock() {
        Ok(mut guard) => {
            if *guard != next_label {
                *guard = next_label;
                true
            } else {
                false
            }
        }
        Err(_) => false,
    };
    if changed {
        refresh_tray_menu(app);
    }
}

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
            && !window.is_fullscreen().unwrap_or(false)
        {
            let _ = window.maximize();
        }
        let _ = window.set_focus();
    }
}

/// Toggles `main` window visibility (used by `Ctrl+Alt+M` Global Hotkey).
/// When currently visible in `CompactNow`, expands directly to `Full` (without mutating
/// `now_compact_mode`) rather than hiding.
pub fn toggle_main_window(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let desktop_state = app_handle.state::<AppDesktopState>();
        let Some(window) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) else {
            return;
        };
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);

        if desktop_state.current_window_mode() == WindowMode::CompactNow {
            if let Some(guard) = TransitionGuard::try_acquire(&desktop_state) {
                let _ = exit_compact_now_locked(&guard, &app_handle, false);
            }
            return;
        }

        if is_visible && !is_minimized && is_focused {
            if let Some(guard) = TransitionGuard::try_acquire(&desktop_state) {
                let reverted = crate::window_controls::revert_forced_fullscreen_locked(
                    &guard,
                    &app_handle,
                    &window,
                    &desktop_state,
                );
                if !reverted && !window.is_fullscreen().unwrap_or(false) {
                    flush_visible_geometry_sync(&app_handle);
                }
                let _ = window.hide();
            }
        } else {
            show_and_focus_main(&app_handle);
        }
    });
}

/// Stores `pending_desktop_action` in Rust state AND emits `mohasba://desktop-action`
/// WITHOUT touching window visibility/mode (callers open Full or Compact first).
pub fn queue_and_emit_desktop_action(app: &AppHandle, action: DesktopAction) {
    if let Ok(mut pending) = app.state::<AppDesktopState>().pending_action.lock() {
        *pending = Some(action.clone());
    }
    let _ = app.emit_to(MAIN_WINDOW_LABEL, EVENT_DESKTOP_ACTION, action);
}

fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let state = app.state::<AppDesktopState>();
    let status_text = state
        .tray_status_label
        .lock()
        .map(|s| s.clone())
        .unwrap_or_else(|_| TRAY_TITLE_BASE.to_string());

    let mute_label = {
        let now_ms = Utc::now().timestamp_millis();
        let mute_until = state.mute_until_ms.lock().ok().and_then(|g| *g);
        match mute_until {
            Some(until) if until > now_ms => {
                let mins = ((until.saturating_sub(now_ms)) / 60_000).max(1);
                format!("إلغاء الإسكات (متبقي {mins} د)")
            }
            _ => "إسكات المنبهات لمدة ساعة".to_string(),
        }
    };

    let status_item = MenuItem::with_id(app, "tray_status", status_text, false, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let open_main =
        MenuItem::with_id(app, "tray_open_main", "فتح جدول المحاسبة", true, None::<&str>)?;
    let open_now = MenuItem::with_id(app, "tray_open_now", "فتح «الآن»", true, None::<&str>)?;
    let open_glance = MenuItem::with_id(
        app,
        "tray_open_one_glance",
        "فتح «نظرة واحدة»",
        true,
        None::<&str>,
    )?;
    let open_qadaa = MenuItem::with_id(
        app,
        "tray_open_qadaa",
        "فتح «القضاء»",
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
                let rem_min = ((qa.due_ms.saturating_sub(now_ms)) / 60_000).max(1);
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
            &open_qadaa,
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
        if let Ok(label) = app_handle
            .state::<AppDesktopState>()
            .tray_status_label
            .lock()
        {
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
                if crate::updater::perform_staged_install(
                    &app_handle,
                    crate::updater::InstallTrigger::AutoOnQuit,
                )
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
        .tooltip(TRAY_TITLE_BASE)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "tray_open_main" => open_full_main(app),
                "tray_open_now" => {
                    open_now_stateful(app);
                    queue_and_emit_desktop_action(
                        app,
                        DesktopAction {
                            kind: "open_now".to_string(),
                            deep_link_url: None,
                        },
                    );
                }
                "tray_open_one_glance" => {
                    open_full_main(app);
                    queue_and_emit_desktop_action(
                        app,
                        DesktopAction {
                            kind: "open_one_glance".to_string(),
                            deep_link_url: None,
                        },
                    );
                }
                "tray_open_qadaa" => {
                    open_full_main(app);
                    queue_and_emit_desktop_action(
                        app,
                        DesktopAction {
                            kind: "open_qadaa".to_string(),
                            deep_link_url: None,
                        },
                    );
                }
                "tray_mute_1h" => {
                    let state = app.state::<AppDesktopState>();
                    let now_ms = Utc::now().timestamp_millis();
                    if let Ok(mut mute) = state.mute_until_ms.lock() {
                        if mute.is_some_and(|until| until > now_ms) {
                            *mute = None;
                        } else {
                            *mute = Some(now_ms.saturating_add(3_600_000));
                        }
                    }
                    refresh_tray_menu(app);
                }
                "tray_quick_10" | "tray_quick_15" | "tray_quick_20" | "tray_quick_30"
                | "tray_quick_45" | "tray_quick_60" => {
                    if let Some(raw_mins) = id.strip_prefix("tray_quick_") {
                        if let Ok(mins) = raw_mins.parse::<u16>() {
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
                }
                id if id.starts_with("tray_quick_cancel:") => {
                    if let Some(quick_id) = id.strip_prefix("tray_quick_cancel:") {
                        if let Some(scheduler) = app.try_state::<SchedulerState>() {
                            let _ = scheduler.cancel_quick_alarm_direct(app, quick_id);
                        }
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
                open_full_main(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[tauri::command]
pub fn hide_main_to_tray(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    ensure_main_window(&window)?;
    flush_visible_geometry_sync(&app);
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
        TRAY_TITLE_BASE.to_string()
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

#[tauri::command]
pub fn tray_update_neutral_state(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    payload: NeutralTrayState,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let now_ms = Utc::now().timestamp_millis();
    let next_label = format_neutral_tray_label(&payload, now_ms);
    {
        let mut neutral_guard = state
            .tray_neutral_state
            .lock()
            .map_err(|_| "tray_neutral_state mutex poisoned".to_string())?;
        *neutral_guard = Some(payload);
    }
    let changed = {
        let mut label_guard = state
            .tray_status_label
            .lock()
            .map_err(|_| "tray_status_label mutex poisoned".to_string())?;
        if *label_guard != next_label {
            *label_guard = next_label;
            true
        } else {
            false
        }
    };
    if changed {
        refresh_tray_menu(&app);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_strictly_neutral_anti_riyaa_tray_labels() {
        let now = 1_700_000_000_000i64;
        assert_eq!(
            format_neutral_tray_label(
                &NeutralTrayState {
                    state: NeutralTrayStatusKind::Locked,
                    unlogged_count: 5,
                    period_end_ms: Some(now + 600_000),
                },
                now
            ),
            "جدول المحاسبة"
        );
        assert_eq!(
            format_neutral_tray_label(
                &NeutralTrayState {
                    state: NeutralTrayStatusKind::Complete,
                    unlogged_count: 0,
                    period_end_ms: Some(now + 600_000),
                },
                now
            ),
            "جدول المحاسبة — الفترة مكتملة"
        );
        assert_eq!(
            format_neutral_tray_label(
                &NeutralTrayState {
                    state: NeutralTrayStatusKind::Pending,
                    unlogged_count: 3,
                    period_end_ms: Some(now + 42 * 60_000),
                },
                now
            ),
            "جدول المحاسبة — متبقي 3 مهام · باقي 42 د"
        );
        assert_eq!(
            format_neutral_tray_label(
                &NeutralTrayState {
                    state: NeutralTrayStatusKind::Pending,
                    unlogged_count: 2,
                    period_end_ms: Some(now + 75 * 60_000),
                },
                now
            ),
            "جدول المحاسبة — متبقي 2 مهام · باقي 1 س 15 د"
        );
        // Expired Complete period end -> idle fallback (never stays stale all day in tray)
        assert_eq!(
            format_neutral_tray_label(
                &NeutralTrayState {
                    state: NeutralTrayStatusKind::Complete,
                    unlogged_count: 0,
                    period_end_ms: Some(now - 1000),
                },
                now
            ),
            "جدول المحاسبة — جاهز"
        );
        // Expired period end -> idle fallback
        assert_eq!(
            format_neutral_tray_label(
                &NeutralTrayState {
                    state: NeutralTrayStatusKind::Pending,
                    unlogged_count: 2,
                    period_end_ms: Some(now - 1000),
                },
                now
            ),
            "جدول المحاسبة — جاهز"
        );
    }
}
