use crate::prefs::{
    ensure_main_window, save_current_prefs_serialized, AppDesktopState, DesktopAction, WindowMode,
    MAIN_WINDOW_LABEL, MAX_ZOOM_PERCENT, MIN_ZOOM_PERCENT,
};
use crate::tray::{queue_and_emit_desktop_action, show_and_focus_main};
use crate::window_state::{
    compute_effective_zoom, flush_visible_geometry_sync, restore_compact_window_geometry,
    restore_main_window_geometry, COMPACT_MAX_HEIGHT_LOGICAL, COMPACT_MAX_WIDTH_LOGICAL,
    COMPACT_MIN_HEIGHT_LOGICAL, COMPACT_MIN_WIDTH_LOGICAL, FULL_MIN_HEIGHT_LOGICAL,
    FULL_MIN_WIDTH_LOGICAL,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use std::sync::MutexGuard;
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalSize, Manager, State, Url, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

pub const EVENT_WINDOW_STATE_CHANGED: &str = "mohasba://window-state-changed";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopWindowState {
    pub mode: WindowMode,
    pub is_fullscreen: bool,
    pub zoom_percent: u16,
    pub effective_zoom_percent: u16,
    pub max_effective_zoom_percent: u16,
}

/// Non-blocking RAII transition guard.
///
/// Normative invariant: ALWAYS uses `try_lock()` (NEVER blocking `.lock()`), and sets
/// `transition_suppress_until_ms = i64::MAX` while held, then `now_ms + 300` on `Drop` so
/// asynchronous Win32 `WM_SIZE`/`WM_MOVE` messages never cross-contaminate geometry files
/// and `tauri-runtime-wry` can never deadlock across threads.
pub struct TransitionGuard<'a> {
    _lock: MutexGuard<'a, ()>,
    state: &'a AppDesktopState,
}

impl<'a> TransitionGuard<'a> {
    pub fn try_acquire(state: &'a AppDesktopState) -> Option<Self> {
        let lock = state.transition_lock.try_lock().ok()?;
        state
            .transition_suppress_until_ms
            .store(i64::MAX, Ordering::SeqCst);
        Some(Self { _lock: lock, state })
    }
}

impl Drop for TransitionGuard<'_> {
    fn drop(&mut self) {
        let until = Utc::now().timestamp_millis().saturating_add(300);
        self.state
            .transition_suppress_until_ms
            .store(until, Ordering::SeqCst);
    }
}

fn read_inner_logical_width(window: &WebviewWindow) -> f64 {
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    window
        .inner_size()
        .map(|s| (s.width as f64) / scale)
        .unwrap_or(440.0)
}

pub fn build_window_state(app: &AppHandle, window: &WebviewWindow) -> DesktopWindowState {
    let desktop_state = app.state::<AppDesktopState>();
    let mode = desktop_state.current_window_mode();
    let zoom_percent = desktop_state
        .prefs
        .lock()
        .map(|p| p.zoom_percent)
        .unwrap_or(100);
    let is_fullscreen = window.is_fullscreen().unwrap_or(false);
    let logical_w = read_inner_logical_width(window);
    let (effective_zoom_percent, max_effective_zoom_percent) =
        compute_effective_zoom(mode, zoom_percent, logical_w);
    DesktopWindowState {
        mode,
        is_fullscreen,
        zoom_percent,
        effective_zoom_percent,
        max_effective_zoom_percent,
    }
}

fn emit_window_state(app: &AppHandle, state: &DesktopWindowState) {
    let _ = app.emit_to(MAIN_WINDOW_LABEL, EVENT_WINDOW_STATE_CHANGED, state);
}

fn encode_zoom_key(effective: u16, max_effective: u16) -> u32 {
    ((effective as u32) << 16) | (max_effective as u32)
}

/// Applies the current mode's effective WebView zoom (called on cold start, `on_page_load`,
/// and mode transitions) and returns the computed `DesktopWindowState`.
pub fn apply_active_mode_zoom(app: &AppHandle, window: &WebviewWindow) -> DesktopWindowState {
    let snapshot = build_window_state(app, window);
    let key = encode_zoom_key(
        snapshot.effective_zoom_percent,
        snapshot.max_effective_zoom_percent,
    );
    app.state::<AppDesktopState>()
        .last_applied_zoom_key
        .store(key, Ordering::SeqCst);
    let _ = window.set_zoom((snapshot.effective_zoom_percent as f64) / 100.0);
    snapshot
}

/// Re-applies width-aware Compact zoom strictly on `WindowEvent::Resized` and ONLY when
/// `(effective_zoom_percent, max_effective_zoom_percent)` actually changed, preventing
/// 60–120Hz WebView2 + React re-render spam during drag/resize.
pub fn reapply_compact_effective_zoom_on_resize(app: &AppHandle, window: &WebviewWindow) {
    let snapshot = build_window_state(app, window);
    let key = encode_zoom_key(
        snapshot.effective_zoom_percent,
        snapshot.max_effective_zoom_percent,
    );
    let prev = app
        .state::<AppDesktopState>()
        .last_applied_zoom_key
        .swap(key, Ordering::SeqCst);
    if prev != key {
        let _ = window.set_zoom((snapshot.effective_zoom_percent as f64) / 100.0);
        emit_window_state(app, &snapshot);
    }
}

fn spawn_save_current_prefs(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = tokio::task::spawn_blocking(move || {
            let _ = save_current_prefs_serialized(&app_handle);
        })
        .await;
    });
}

fn persist_now_compact_pref(app: &AppHandle, value: bool) {
    let desktop_state = app.state::<AppDesktopState>();
    let changed = {
        let Ok(mut guard) = desktop_state.prefs.lock() else {
            return;
        };
        if guard.now_compact_mode == value {
            false
        } else {
            guard.now_compact_mode = value;
            true
        }
    };
    if changed {
        spawn_save_current_prefs(app);
    }
}

/// Inner transition helper requiring caller to hold a single `TransitionGuard`.
pub fn enter_compact_now_locked(
    _guard: &TransitionGuard<'_>,
    app: &AppHandle,
    persist_pref: bool,
) -> Result<DesktopWindowState, String> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "Main window not found".to_string())?;
    let desktop_state = app.state::<AppDesktopState>();
    let current_mode = desktop_state.current_window_mode();

    // 1. Same-mode short-circuit: keep visible/mid-drag bounds untouched, but if hidden in Tray
    //    re-validate against live monitors so an unplugged external monitor never hides it off-screen.
    if current_mode == WindowMode::CompactNow {
        if persist_pref {
            persist_now_compact_pref(app, true);
        }
        if !window.is_visible().unwrap_or(false) {
            restore_compact_window_geometry(app, &window);
        }
        desktop_state
            .compact_shown_at_ms
            .store(Utc::now().timestamp_millis(), Ordering::SeqCst);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let snapshot = apply_active_mode_zoom(app, &window);
        emit_window_state(app, &snapshot);
        return Ok(snapshot);
    }

    // 2. Capture & flush Full bounds synchronously before leaving Full mode.
    if window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(false)
        && !window.is_fullscreen().unwrap_or(false)
    {
        flush_visible_geometry_sync(app);
    }
    desktop_state
        .pending_maximize
        .store(false, Ordering::SeqCst);

    // 3. Exit fullscreen cleanly if active and clear any OneGlance forced-fullscreen flag.
    desktop_state
        .one_glance_forced_fullscreen
        .store(false, Ordering::SeqCst);
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
    }

    // 4. Unminimize BEFORE resizing/positioning so Win32 honors `SetWindowPos`.
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }

    // 5. Apply Compact OS constraints FIRST (before `unmaximize()` so `WM_GETMINMAXINFO`
    //    caps any restored frame to `<= 640×960` with zero Full-size flash).
    let _ = window.set_maximizable(false);
    let _ = window.set_min_size(Some(LogicalSize::new(
        COMPACT_MIN_WIDTH_LOGICAL as f64,
        COMPACT_MIN_HEIGHT_LOGICAL as f64,
    )));
    let _ = window.set_max_size(Some(LogicalSize::new(
        COMPACT_MAX_WIDTH_LOGICAL as f64,
        COMPACT_MAX_HEIGHT_LOGICAL as f64,
    )));

    // 6. Unconditionally clear `WS_MAXIMIZE` even if previously hidden while maximized.
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }

    // 7. Restore Compact position & size, apply Always-on-Top and width-aware zoom.
    let always_on_top = desktop_state
        .prefs
        .lock()
        .map(|p| p.compact_always_on_top)
        .unwrap_or(true);
    restore_compact_window_geometry(app, &window);
    let _ = window.set_always_on_top(always_on_top);

    // 8. Commit mode + optional preference persistence.
    if let Ok(mut mode_guard) = desktop_state.window_mode.lock() {
        *mode_guard = WindowMode::CompactNow;
    }
    if persist_pref {
        persist_now_compact_pref(app, true);
    }

    let snapshot = apply_active_mode_zoom(app, &window);

    // 9. Stamp shown timestamp for blur-hide debounce guard.
    desktop_state
        .compact_shown_at_ms
        .store(Utc::now().timestamp_millis(), Ordering::SeqCst);

    // 10. Reveal and focus cleanly.
    let _ = window.show();
    let _ = window.set_focus();

    // 11. Emit authoritative window state event.
    emit_window_state(app, &snapshot);
    Ok(snapshot)
}

/// Inner transition helper requiring caller to hold a single `TransitionGuard`.
pub fn exit_compact_now_locked(
    _guard: &TransitionGuard<'_>,
    app: &AppHandle,
    persist_pref: bool,
) -> Result<DesktopWindowState, String> {
    let window = app
        .get_webview_window(MAIN_WINDOW_LABEL)
        .ok_or_else(|| "Main window not found".to_string())?;
    let desktop_state = app.state::<AppDesktopState>();
    let current_mode = desktop_state.current_window_mode();

    // 1. Same-mode short-circuit.
    if current_mode == WindowMode::Full {
        if persist_pref {
            persist_now_compact_pref(app, false);
        }
        show_and_focus_main(app);
        let snapshot = apply_active_mode_zoom(app, &window);
        emit_window_state(app, &snapshot);
        return Ok(snapshot);
    }

    // 2. Capture & flush Compact bounds synchronously before leaving Compact mode.
    if window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false) {
        flush_visible_geometry_sync(app);
    }

    // 3. Unminimize & defensively clear any unexpected maximize state.
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    }

    // 4. Restore Full OS constraints BEFORE sizing.
    let _ = window.set_always_on_top(false);
    let _ = window.set_maximizable(true);
    let _ = window.set_min_size(Some(LogicalSize::new(
        FULL_MIN_WIDTH_LOGICAL as f64,
        FULL_MIN_HEIGHT_LOGICAL as f64,
    )));
    let _ = window.set_max_size(None::<LogicalSize<f64>>);

    // 5. Commit Full mode + optional preference persistence.
    if let Ok(mut mode_guard) = desktop_state.window_mode.lock() {
        *mode_guard = WindowMode::Full;
    }
    desktop_state
        .pending_maximize
        .store(false, Ordering::SeqCst);
    if persist_pref {
        persist_now_compact_pref(app, false);
    }

    // 6. Restore Full geometry, full saved zoom, show, optional maximize, focus.
    let should_maximize = restore_main_window_geometry(app, &window);
    let snapshot = apply_active_mode_zoom(app, &window);
    let _ = window.show();
    if should_maximize {
        let _ = window.maximize();
    }
    let _ = window.set_focus();

    // 7. Emit authoritative window state event.
    emit_window_state(app, &snapshot);
    Ok(snapshot)
}

/// Reverts `OpenOneGlance`'s forced fullscreen strictly while the window is visible and
/// inside an active `TransitionGuard` (NEVER while hidden, avoiding Win32 `ShowWindow(SW_MAXIMIZE)`
/// flash). Returns `true` if forced fullscreen was reverted so callers skip `flush_visible_geometry_sync`.
pub fn revert_forced_fullscreen_locked(
    _guard: &TransitionGuard<'_>,
    app: &AppHandle,
    window: &WebviewWindow,
    state: &AppDesktopState,
) -> bool {
    if !window.is_visible().unwrap_or(false) {
        return false;
    }
    if !state
        .one_glance_forced_fullscreen
        .swap(false, Ordering::SeqCst)
    {
        return false;
    }
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
        let mut snapshot = build_window_state(app, window);
        snapshot.is_fullscreen = false;
        emit_window_state(app, &snapshot);
        return true;
    }
    false
}

/// Ensures `main` opens in `Full` mode WITHOUT mutating `prefs.now_compact_mode`.
/// Safe to invoke from any thread (tray, global hotkey, single-instance, alarm deep-link).
pub fn open_full_main(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let desktop_state = app_handle.state::<AppDesktopState>();
        let Some(guard) = TransitionGuard::try_acquire(&desktop_state) else {
            return;
        };
        if desktop_state.current_window_mode() == WindowMode::CompactNow {
            let _ = exit_compact_now_locked(&guard, &app_handle, false);
        } else {
            if let Some(win) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = revert_forced_fullscreen_locked(&guard, &app_handle, &win, &desktop_state);
            }
            show_and_focus_main(&app_handle);
        }
    });
}

/// Opens `Now` respecting the user's stateful `prefs.now_compact_mode` choice.
pub fn open_now_stateful(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let desktop_state = app_handle.state::<AppDesktopState>();
        let Some(guard) = TransitionGuard::try_acquire(&desktop_state) else {
            return;
        };
        let prefer_compact = desktop_state
            .prefs
            .lock()
            .map(|p| p.now_compact_mode)
            .unwrap_or(true);
        if prefer_compact {
            let _ = enter_compact_now_locked(&guard, &app_handle, false);
        } else if desktop_state.current_window_mode() == WindowMode::CompactNow {
            let _ = exit_compact_now_locked(&guard, &app_handle, false);
        } else {
            if let Some(win) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = revert_forced_fullscreen_locked(&guard, &app_handle, &win, &desktop_state);
            }
            show_and_focus_main(&app_handle);
        }
    });
}

/// Global hotkey handler for `HotkeyAction::OpenNow` (`[QF-015]`):
/// toggles hidden to Tray when already visible, focused, authenticated, and on the target Now mode;
/// otherwise opens Now (respecting `now_compact_mode`) and dispatches `open_now`.
pub fn open_or_toggle_now_hotkey(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let desktop_state = app_handle.state::<AppDesktopState>();
        let Some(guard) = TransitionGuard::try_acquire(&desktop_state) else {
            return;
        };
        let Some(window) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) else {
            return;
        };

        let prefer_compact = desktop_state
            .prefs
            .lock()
            .map(|p| p.now_compact_mode)
            .unwrap_or(true);
        let ctx = desktop_state
            .active_view_context
            .lock()
            .map(|c| c.clone())
            .unwrap_or_default();
        let current_mode = desktop_state.current_window_mode();
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);

        let already_on_now = ctx.authenticated
            && ((prefer_compact && current_mode == WindowMode::CompactNow)
                || (!prefer_compact && current_mode == WindowMode::Full && ctx.view == "now"));

        if is_visible && !is_minimized && is_focused && already_on_now {
            let reverted =
                revert_forced_fullscreen_locked(&guard, &app_handle, &window, &desktop_state);
            if !reverted && !window.is_fullscreen().unwrap_or(false) {
                flush_visible_geometry_sync(&app_handle);
            }
            let _ = window.hide();
            return;
        }

        if prefer_compact {
            let _ = enter_compact_now_locked(&guard, &app_handle, false);
        } else if current_mode == WindowMode::CompactNow {
            let _ = exit_compact_now_locked(&guard, &app_handle, false);
        } else {
            let _ = revert_forced_fullscreen_locked(&guard, &app_handle, &window, &desktop_state);
            show_and_focus_main(&app_handle);
        }
        queue_and_emit_desktop_action(
            &app_handle,
            DesktopAction {
                kind: "open_now".to_string(),
                deep_link_url: None,
            },
        );
    });
}

/// Global hotkey handler for `HotkeyAction::OpenOneGlance` (`[QF-015]`, `[QF-016]`):
/// - If already visible, focused, authenticated, in Fullscreen `week` One-Glance: hides to Tray
///   (reverting forced fullscreen while visible first so normal bounds & `ToggleWindow` stay clean).
/// - Otherwise: always opens `Full` in OS fullscreen and dispatches `open_one_glance`.
pub fn open_or_toggle_one_glance_hotkey(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let desktop_state = app_handle.state::<AppDesktopState>();
        let Some(guard) = TransitionGuard::try_acquire(&desktop_state) else {
            return;
        };
        let Some(window) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) else {
            return;
        };

        let ctx = desktop_state
            .active_view_context
            .lock()
            .map(|c| c.clone())
            .unwrap_or_default();
        let current_mode = desktop_state.current_window_mode();
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);
        let is_fs = window.is_fullscreen().unwrap_or(false);

        let already_on_one_glance = ctx.authenticated
            && current_mode == WindowMode::Full
            && is_fs
            && ctx.view == "week"
            && ctx.one_glance_active;

        if is_visible && !is_minimized && is_focused && already_on_one_glance {
            let _ = revert_forced_fullscreen_locked(&guard, &app_handle, &window, &desktop_state);
            let _ = window.hide();
            return;
        }

        if current_mode == WindowMode::CompactNow {
            let _ = exit_compact_now_locked(&guard, &app_handle, false);
        } else {
            if is_visible && !is_minimized && !is_fs {
                flush_visible_geometry_sync(&app_handle);
            }
            show_and_focus_main(&app_handle);
        }

        let was_fs = window.is_fullscreen().unwrap_or(false);
        if !was_fs {
            desktop_state
                .one_glance_forced_fullscreen
                .store(true, Ordering::SeqCst);
            let _ = window.set_fullscreen(true);
        }
        let mut snapshot = build_window_state(&app_handle, &window);
        snapshot.is_fullscreen = true;
        emit_window_state(&app_handle, &snapshot);

        queue_and_emit_desktop_action(
            &app_handle,
            DesktopAction {
                kind: "open_one_glance".to_string(),
                deep_link_url: None,
            },
        );
    });
}

/// Global hotkey handler for `HotkeyAction::OpenQadaa` (`[QF-015]`, `[QF-017]`):
/// - If already visible, focused, authenticated, and on `qadaa`: hides to Tray.
/// - Otherwise: opens `Full` (preserving normal/manual-fullscreen state, never forcing fullscreen)
///   and dispatches `open_qadaa`.
pub fn open_or_toggle_qadaa_hotkey(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let desktop_state = app_handle.state::<AppDesktopState>();
        let Some(guard) = TransitionGuard::try_acquire(&desktop_state) else {
            return;
        };
        let Some(window) = app_handle.get_webview_window(MAIN_WINDOW_LABEL) else {
            return;
        };

        let ctx = desktop_state
            .active_view_context
            .lock()
            .map(|c| c.clone())
            .unwrap_or_default();
        let current_mode = desktop_state.current_window_mode();
        let is_visible = window.is_visible().unwrap_or(false);
        let is_minimized = window.is_minimized().unwrap_or(false);
        let is_focused = window.is_focused().unwrap_or(false);

        if is_visible
            && !is_minimized
            && is_focused
            && ctx.authenticated
            && current_mode == WindowMode::Full
            && ctx.view == "qadaa"
        {
            let reverted =
                revert_forced_fullscreen_locked(&guard, &app_handle, &window, &desktop_state);
            if !reverted && !window.is_fullscreen().unwrap_or(false) {
                flush_visible_geometry_sync(&app_handle);
            }
            let _ = window.hide();
            return;
        }

        if current_mode == WindowMode::CompactNow {
            let _ = exit_compact_now_locked(&guard, &app_handle, false);
        } else {
            let _ = revert_forced_fullscreen_locked(&guard, &app_handle, &window, &desktop_state);
            show_and_focus_main(&app_handle);
        }

        queue_and_emit_desktop_action(
            &app_handle,
            DesktopAction {
                kind: "open_qadaa".to_string(),
                deep_link_url: None,
            },
        );
    });
}

/// Returns `true` when an alarm deep-link targets the `Now` view (respects `now_compact_mode`).
pub fn is_now_deep_link(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed == "/" {
        return true;
    }
    let Some(query) = trimmed.split_once('?').map(|(_, q)| q) else {
        return true;
    };
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "view" {
                return v == "now";
            }
        }
    }
    true
}

/// Opens `main` appropriately for an alarm deep-link (`now` -> stateful compact/full; other -> full).
pub fn open_for_deep_link(app: &AppHandle, deep_link_url: &str) {
    if is_now_deep_link(deep_link_url) {
        open_now_stateful(app);
    } else {
        open_full_main(app);
    }
}

/// Schedules the `120ms` debounced auto-hide check when `WindowEvent::Focused(false)` fires in
/// `CompactNow`. Re-checks live state strictly on the main thread under `TransitionGuard`.
pub fn handle_compact_blur_event(app: &AppHandle) {
    let desktop_state = app.state::<AppDesktopState>();
    if desktop_state.current_window_mode() != WindowMode::CompactNow {
        return;
    }
    let hide_on_blur = desktop_state
        .prefs
        .lock()
        .map(|p| p.compact_hide_on_blur)
        .unwrap_or(false);
    if !hide_on_blur {
        return;
    }
    let now_ms = Utc::now().timestamp_millis();
    if desktop_state.is_in_transition_suppression(now_ms) {
        return;
    }
    let shown_at = desktop_state.compact_shown_at_ms.load(Ordering::SeqCst);
    if now_ms.saturating_sub(shown_at) < 350 {
        return;
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(120)).await;
        let app_for_main = app_handle.clone();
        let _ = app_handle.run_on_main_thread(move || {
            let desktop_state = app_for_main.state::<AppDesktopState>();
            let Some(_guard) = TransitionGuard::try_acquire(&desktop_state) else {
                return;
            };
            if desktop_state.current_window_mode() != WindowMode::CompactNow {
                return;
            }
            if desktop_state.compact_shown_at_ms.load(Ordering::SeqCst) != shown_at {
                return;
            }
            let still_enabled = desktop_state
                .prefs
                .lock()
                .map(|p| p.compact_hide_on_blur)
                .unwrap_or(false);
            if !still_enabled {
                return;
            }
            if let Some(win) = app_for_main.get_webview_window(MAIN_WINDOW_LABEL) {
                if !win.is_focused().unwrap_or(true) && win.is_visible().unwrap_or(false) {
                    flush_visible_geometry_sync(&app_for_main);
                    let _ = win.hide();
                }
            }
        });
    });
}

// ---------------------------------------------------------------------------
// Main-Window-Only Synchronous Tauri Commands (`ensure_main_window`)
//
// IMPORTANT: Keep ALL commands below synchronous `fn` (NEVER `async fn`) and
// use non-blocking `TransitionGuard::try_acquire` so `tauri-runtime-wry` can
// never deadlock waiting on the main thread event loop.
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn window_get_state(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<DesktopWindowState, String> {
    ensure_main_window(&window)?;
    Ok(build_window_state(&app, &window))
}

#[tauri::command]
pub fn window_set_zoom(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    zoom_percent: u16,
) -> Result<DesktopWindowState, String> {
    ensure_main_window(&window)?;
    let clamped = zoom_percent.clamp(MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
    let mode = state.current_window_mode();
    let logical_w = read_inner_logical_width(&window);
    let (_, max_eff) = compute_effective_zoom(mode, clamped, logical_w);

    let current_saved = state
        .prefs
        .lock()
        .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?
        .zoom_percent;

    // Preserve a higher saved Full zoom (> max_eff) when stepping at the Compact ceiling.
    if mode == WindowMode::CompactNow && current_saved > max_eff && clamped == max_eff {
        let snapshot = apply_active_mode_zoom(&app, &window);
        emit_window_state(&app, &snapshot);
        return Ok(snapshot);
    }

    {
        let mut guard = state
            .prefs
            .lock()
            .map_err(|_| "DesktopPrefs mutex poisoned".to_string())?;
        guard.zoom_percent = clamped;
    }

    let snapshot = apply_active_mode_zoom(&app, &window);
    emit_window_state(&app, &snapshot);

    // 180ms seq-debounced serialized disk write: snapshots freshest `state.prefs` right before
    // writing so concurrent theme/settings/compact-mode edits can never be overwritten.
    let seq = state
        .zoom_save_seq
        .fetch_add(1, Ordering::SeqCst)
        .saturating_add(1);
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(180)).await;
        if app_handle
            .state::<AppDesktopState>()
            .zoom_save_seq
            .load(Ordering::SeqCst)
            != seq
        {
            return;
        }
        let _ = tokio::task::spawn_blocking(move || {
            let _ = save_current_prefs_serialized(&app_handle);
        })
        .await;
    });

    Ok(snapshot)
}

#[tauri::command]
pub fn window_toggle_fullscreen(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
) -> Result<bool, String> {
    ensure_main_window(&window)?;
    let Some(guard) = TransitionGuard::try_acquire(&state) else {
        return Ok(window.is_fullscreen().unwrap_or(false));
    };

    let was_compact = state.current_window_mode() == WindowMode::CompactNow;
    if was_compact {
        exit_compact_now_locked(&guard, &app, false)?;
    }

    let currently_fs = window.is_fullscreen().unwrap_or(false);
    // Avoid overwriting `window-state.json` with unsettled geometry right after exiting CompactNow.
    if !currently_fs && !was_compact {
        flush_visible_geometry_sync(&app);
    }

    let target_fs = !currently_fs;
    // Explicit user F11 fullscreen choice clears any forced-fullscreen ownership flag.
    state
        .one_glance_forced_fullscreen
        .store(false, Ordering::SeqCst);
    window
        .set_fullscreen(target_fs)
        .map_err(|e| format!("Failed toggling fullscreen: {e}"))?;

    let mut snapshot = build_window_state(&app, &window);
    snapshot.is_fullscreen = target_fs;
    emit_window_state(&app, &snapshot);
    Ok(target_fs)
}

#[tauri::command]
pub fn window_handle_escape(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
) -> Result<String, String> {
    ensure_main_window(&window)?;

    // 1. Live OS fullscreen ALWAYS exits first.
    if window.is_fullscreen().unwrap_or(false) {
        let Some(_guard) = TransitionGuard::try_acquire(&state) else {
            return Ok("noop".to_string());
        };
        state
            .one_glance_forced_fullscreen
            .store(false, Ordering::SeqCst);
        window
            .set_fullscreen(false)
            .map_err(|e| format!("Failed exiting fullscreen: {e}"))?;
        let mut snapshot = build_window_state(&app, &window);
        snapshot.is_fullscreen = false;
        emit_window_state(&app, &snapshot);
        return Ok("exited_fullscreen".to_string());
    }

    // 2. CompactNow hides to tray while keeping `now_compact_mode` intact.
    if state.current_window_mode() == WindowMode::CompactNow {
        flush_visible_geometry_sync(&app);
        window
            .hide()
            .map_err(|e| format!("Failed hiding compact window: {e}"))?;
        return Ok("hidden_compact".to_string());
    }

    // 3. Full mode respects `prefs.esc_hides_to_tray`.
    let esc_hides = state
        .prefs
        .lock()
        .map(|p| p.esc_hides_to_tray)
        .unwrap_or(false);
    if esc_hides {
        flush_visible_geometry_sync(&app);
        window
            .hide()
            .map_err(|e| format!("Failed hiding main window to tray: {e}"))?;
        return Ok("hidden_tray".to_string());
    }

    Ok("noop".to_string())
}

#[tauri::command]
pub fn window_report_view_context(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    authenticated: bool,
    view: String,
    one_glance_active: bool,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let was_one_glance = {
        let mut ctx = state
            .active_view_context
            .lock()
            .map_err(|_| "ActiveViewContext mutex poisoned".to_string())?;
        let prev = ctx.one_glance_active;
        ctx.authenticated = authenticated;
        ctx.view = view;
        ctx.one_glance_active = one_glance_active;
        prev
    };

    if was_one_glance
        && !one_glance_active
        && state.one_glance_forced_fullscreen.load(Ordering::SeqCst)
    {
        if let Some(guard) = TransitionGuard::try_acquire(&state) {
            let _ = revert_forced_fullscreen_locked(&guard, &app, &window, &state);
        } else {
            let app_retry = app.clone();
            let _ = app.run_on_main_thread(move || {
                let st = app_retry.state::<AppDesktopState>();
                let still_exited = st
                    .active_view_context
                    .lock()
                    .map(|c| !c.one_glance_active)
                    .unwrap_or(false);
                if still_exited && st.one_glance_forced_fullscreen.load(Ordering::SeqCst) {
                    if let Some(guard) = TransitionGuard::try_acquire(&st) {
                        if let Some(win) = app_retry.get_webview_window(MAIN_WINDOW_LABEL) {
                            let _ = revert_forced_fullscreen_locked(&guard, &app_retry, &win, &st);
                        }
                    }
                }
            });
        }
    }

    Ok(())
}

#[tauri::command]
pub fn window_enter_compact_now(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    persist_pref: bool,
) -> Result<DesktopWindowState, String> {
    ensure_main_window(&window)?;
    let Some(guard) = TransitionGuard::try_acquire(&state) else {
        return Ok(build_window_state(&app, &window));
    };
    enter_compact_now_locked(&guard, &app, persist_pref)
}

#[tauri::command]
pub fn window_exit_compact_now(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppDesktopState>,
    persist_pref: bool,
) -> Result<DesktopWindowState, String> {
    ensure_main_window(&window)?;
    let Some(guard) = TransitionGuard::try_acquire(&state) else {
        return Ok(build_window_state(&app, &window));
    };
    exit_compact_now_locked(&guard, &app, persist_pref)
}

const MAX_EXTERNAL_URL_LEN: usize = 2048;

pub(crate) fn validate_external_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_EXTERNAL_URL_LEN {
        return Err("Invalid external URL length".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("External URL contains control characters".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Malformed external URL".to_string())?;
    match parsed.scheme() {
        "https" => {
            if parsed.host_str().is_none() {
                return Err("HTTPS URL must include a host".to_string());
            }
            Ok(parsed)
        }
        "mailto" => Ok(parsed),
        _ => Err("Only https and mailto URLs are allowed".to_string()),
    }
}

#[tauri::command]
pub fn open_external_url(
    app: AppHandle,
    window: WebviewWindow,
    url: String,
) -> Result<(), String> {
    ensure_main_window(&window)?;
    let parsed = validate_external_url(&url)?;
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|e| format!("Failed opening external URL: {e}"))
}

#[tauri::command]
pub fn print_current_window(window: WebviewWindow) -> Result<(), String> {
    ensure_main_window(&window)?;
    window
        .print()
        .map_err(|e| format!("Failed invoking native print dialog: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_alarm_deep_links_for_compact_vs_full_mode() {
        assert!(is_now_deep_link("/"));
        assert!(is_now_deep_link("/?view=now"));
        assert!(is_now_deep_link("/?view=now&period=fajr"));
        assert!(is_now_deep_link("/?period=dhuhr"));
        assert!(!is_now_deep_link("/?view=week"));
        assert!(!is_now_deep_link("/?view=qadaa"));
        assert!(!is_now_deep_link("/?view=analytics"));
        assert!(!is_now_deep_link("/?view=settings"));
    }

    #[test]
    fn validates_external_urls_strictly() {
        assert!(validate_external_url("https://github.com/AhmedYasser332/Mohasba/issues/1").is_ok());
        assert!(validate_external_url("mailto:support@example.com").is_ok());
        assert!(validate_external_url("http://insecure.example.com").is_err());
        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_url("https://example.com/\nfoo").is_err());
        assert!(validate_external_url("").is_err());
    }
}
