use crate::fs_atomic::{read_json_or_default, write_json_atomic};
use crate::prefs::{
    AppDesktopState, WindowMode, MAIN_WINDOW_LABEL, MAX_ZOOM_PERCENT, MIN_ZOOM_PERCENT,
};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const FULL_WINDOW_STATE_FILENAME: &str = "window-state.json";
const COMPACT_WINDOW_STATE_FILENAME: &str = "compact-window-state.json";

const MIN_VISIBLE_OVERLAP_PX: i32 = 100;

pub const FULL_MIN_WIDTH_LOGICAL: u32 = 380;
pub const FULL_MIN_HEIGHT_LOGICAL: u32 = 540;
pub const FULL_DEFAULT_WIDTH_LOGICAL: u32 = 1280;
pub const FULL_DEFAULT_HEIGHT_LOGICAL: u32 = 820;

pub const COMPACT_MIN_WIDTH_LOGICAL: u32 = 380;
pub const COMPACT_MIN_HEIGHT_LOGICAL: u32 = 480;
pub const COMPACT_MAX_WIDTH_LOGICAL: u32 = 640;
pub const COMPACT_MAX_HEIGHT_LOGICAL: u32 = 960;
pub const COMPACT_DEFAULT_WIDTH_LOGICAL: u32 = 440;
pub const COMPACT_DEFAULT_HEIGHT_LOGICAL: u32 = 660;
pub const COMPACT_MAX_ZOOM_PERCENT: u16 = 120;
const MOBILE_PARITY_MIN_CSS_WIDTH: f64 = 360.0;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

impl Default for WindowGeometry {
    fn default() -> Self {
        Self {
            x: 80,
            y: 60,
            width: FULL_DEFAULT_WIDTH_LOGICAL,
            height: FULL_DEFAULT_HEIGHT_LOGICAL,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_width: u32,
    pub work_height: u32,
    pub scale_factor: f64,
}

impl MonitorRect {
    fn safe_scale(&self) -> f64 {
        if self.scale_factor.is_finite() && self.scale_factor >= 0.5 {
            self.scale_factor
        } else {
            1.0
        }
    }
}

/// Computes `(effective_zoom_percent, max_effective_zoom_percent)` for the active mode.
/// In `CompactNow`, dynamically caps zoom so CSS viewport width NEVER drops below `360px`
/// (`min(120, floor(inner_logical_width * 100 / 360))`), preserving the user's higher Full zoom.
pub fn compute_effective_zoom(
    mode: WindowMode,
    saved_zoom_percent: u16,
    inner_logical_width: f64,
) -> (u16, u16) {
    let saved = saved_zoom_percent.clamp(MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT);
    match mode {
        WindowMode::Full => (saved, MAX_ZOOM_PERCENT),
        WindowMode::CompactNow => {
            let max_zoom = if inner_logical_width.is_finite() && inner_logical_width > 0.0 {
                let width_cap =
                    ((inner_logical_width * 100.0) / MOBILE_PARITY_MIN_CSS_WIDTH).floor() as u16;
                width_cap.clamp(MIN_ZOOM_PERCENT, COMPACT_MAX_ZOOM_PERCENT)
            } else {
                COMPACT_MAX_ZOOM_PERCENT
            };
            (saved.min(max_zoom), max_zoom)
        }
    }
}

/// Validates persisted physical window geometry against currently attached monitors,
/// scaling logical `(min, max)` bounds by the target monitor's DPI `scale_factor`.
/// Returns `Some(clamped)` if at least `100×100` physical pixels intersect an active monitor;
/// returns `None` when the previous monitor was unplugged.
pub fn validate_geometry_against_monitors(
    geom: &WindowGeometry,
    monitors: &[MonitorRect],
    min_logical: (u32, u32),
    max_logical: Option<(u32, u32)>,
) -> Option<WindowGeometry> {
    if monitors.is_empty() {
        return None;
    }

    let approx_w = geom.width.max(min_logical.0);
    let approx_h = geom.height.max(min_logical.1);
    let win_x1 = geom.x as i64;
    let win_y1 = geom.y as i64;
    let win_x2 = win_x1.saturating_add(approx_w as i64);
    let win_y2 = win_y1.saturating_add(approx_h as i64);

    let mut best_monitor: Option<MonitorRect> = None;
    let mut best_area: i64 = 0;

    for m in monitors {
        let mx1 = m.x as i64;
        let my1 = m.y as i64;
        let mx2 = mx1.saturating_add(m.width as i64);
        let my2 = my1.saturating_add(m.height as i64);

        let overlap_w = (win_x2.min(mx2) - win_x1.max(mx1)).max(0);
        let overlap_h = (win_y2.min(my2) - win_y1.max(my1)).max(0);

        if overlap_w >= MIN_VISIBLE_OVERLAP_PX as i64
            && overlap_h >= MIN_VISIBLE_OVERLAP_PX as i64
        {
            let area = overlap_w.saturating_mul(overlap_h);
            if area > best_area {
                best_area = area;
                best_monitor = Some(*m);
            }
        }
    }

    let monitor = best_monitor?;
    let scale = monitor.safe_scale();
    let min_phys_w = ((min_logical.0 as f64) * scale).round() as u32;
    let min_phys_h = ((min_logical.1 as f64) * scale).round() as u32;

    let max_phys_w = match max_logical {
        Some((mw, _)) => (((mw as f64) * scale).round() as u32).min(monitor.width),
        None => monitor.width,
    }
    .max(min_phys_w.min(monitor.width));

    let max_phys_h = match max_logical {
        Some((_, mh)) => (((mh as f64) * scale).round() as u32).min(monitor.height),
        None => monitor.height,
    }
    .max(min_phys_h.min(monitor.height));

    let safe_w = geom.width.clamp(min_phys_w.min(max_phys_w), max_phys_w);
    let safe_h = geom.height.clamp(min_phys_h.min(max_phys_h), max_phys_h);

    Some(WindowGeometry {
        x: geom.x,
        y: geom.y,
        width: safe_w,
        height: safe_h,
        maximized: geom.maximized,
    })
}

/// Computes first-time Compact Now physical geometry anchored bottom-right of `monitor.work_area()`,
/// automatically respecting top/side/bottom/tall taskbars and DPI scaling.
pub fn compute_default_compact_geometry(monitors: &[MonitorRect]) -> WindowGeometry {
    let Some(primary) = monitors.first() else {
        return WindowGeometry {
            x: 80,
            y: 60,
            width: COMPACT_DEFAULT_WIDTH_LOGICAL,
            height: COMPACT_DEFAULT_HEIGHT_LOGICAL,
            maximized: false,
        };
    };

    let scale = primary.safe_scale();
    let inset = (16.0 * scale).round() as i32;
    let double_inset = (32.0 * scale).round() as u32;

    let target_w = ((COMPACT_DEFAULT_WIDTH_LOGICAL as f64) * scale).round() as u32;
    let target_h = ((COMPACT_DEFAULT_HEIGHT_LOGICAL as f64) * scale).round() as u32;
    let min_w = ((COMPACT_MIN_WIDTH_LOGICAL as f64) * scale).round() as u32;
    let min_h = ((COMPACT_MIN_HEIGHT_LOGICAL as f64) * scale).round() as u32;

    let avail_w = primary.work_width.saturating_sub(double_inset).max(1);
    let avail_h = primary.work_height.saturating_sub(double_inset).max(1);

    let phys_w = target_w
        .min(avail_w)
        .max(min_w.min(primary.work_width));
    let phys_h = target_h
        .min(avail_h)
        .max(min_h.min(primary.work_height));

    let x = primary
        .work_x
        .saturating_add(primary.work_width as i32)
        .saturating_sub(phys_w as i32)
        .saturating_sub(inset)
        .max(primary.work_x);
    let y = primary
        .work_y
        .saturating_add(primary.work_height as i32)
        .saturating_sub(phys_h as i32)
        .saturating_sub(inset)
        .max(primary.work_y);

    WindowGeometry {
        x,
        y,
        width: phys_w,
        height: phys_h,
        maximized: false,
    }
}

#[derive(Default)]
struct ModeGeometrySlot {
    seq: AtomicU64,
    latest: Mutex<Option<WindowGeometry>>,
}

#[derive(Default)]
pub struct WindowStateSaver {
    full: ModeGeometrySlot,
    compact: ModeGeometrySlot,
}

impl WindowStateSaver {
    fn slot(&self, mode: WindowMode) -> &ModeGeometrySlot {
        match mode {
            WindowMode::Full => &self.full,
            WindowMode::CompactNow => &self.compact,
        }
    }
}

fn state_file_path(app: &AppHandle, mode: WindowMode) -> Option<PathBuf> {
    let filename = match mode {
        WindowMode::Full => FULL_WINDOW_STATE_FILENAME,
        WindowMode::CompactNow => COMPACT_WINDOW_STATE_FILENAME,
    };
    app.path().app_data_dir().ok().map(|d| d.join(filename))
}

pub fn collect_monitors(window: &WebviewWindow) -> Vec<MonitorRect> {
    let primary_pos = window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (*m.position(), *m.size()));

    let mut monitors: Vec<MonitorRect> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let wa = m.work_area();
            MonitorRect {
                x: m.position().x,
                y: m.position().y,
                width: m.size().width,
                height: m.size().height,
                work_x: wa.position.x,
                work_y: wa.position.y,
                work_width: wa.size.width,
                work_height: wa.size.height,
                scale_factor: m.scale_factor(),
            }
        })
        .collect();

    // Ensure index 0 is the primary monitor when available so `compute_default_compact_geometry`
    // places the first-time overlay on the primary screen.
    if let Some((ppos, psize)) = primary_pos {
        if let Some(idx) = monitors.iter().position(|m| {
            m.x == ppos.x
                && m.y == ppos.y
                && m.width == psize.width
                && m.height == psize.height
        }) {
            if idx > 0 {
                monitors.swap(0, idx);
            }
        }
    }
    monitors
}

/// Reads geometry for `mode`, preferring in-memory `slot.latest` (immune to `<400ms` debounce lag)
/// and falling back to disk only when `None`.
pub fn read_saved_geometry(app: &AppHandle, mode: WindowMode) -> Option<WindowGeometry> {
    let saver = app.state::<WindowStateSaver>();
    if let Ok(guard) = saver.slot(mode).latest.lock() {
        if let Some(ref geom) = *guard {
            return Some(geom.clone());
        }
    }
    let path = state_file_path(app, mode)?;
    if !path.exists() {
        return None;
    }
    let mut loaded: WindowGeometry = read_json_or_default(&path);
    if mode == WindowMode::CompactNow {
        loaded.maximized = false;
    }
    Some(loaded)
}

/// Applies validated `Full` geometry (`set_position` before `set_size` for mixed-DPI safety)
/// and returns `should_maximize` WITHOUT calling `window.maximize()` directly (so `--hidden`
/// cold starts stay hidden on Windows).
pub fn restore_main_window_geometry(app: &AppHandle, window: &WebviewWindow) -> bool {
    let Some(saved) = read_saved_geometry(app, WindowMode::Full) else {
        let _ = window.set_size(LogicalSize::new(
            FULL_DEFAULT_WIDTH_LOGICAL,
            FULL_DEFAULT_HEIGHT_LOGICAL,
        ));
        let _ = window.center();
        return false;
    };

    let monitors = collect_monitors(window);
    if let Some(valid) = validate_geometry_against_monitors(
        &saved,
        &monitors,
        (FULL_MIN_WIDTH_LOGICAL, FULL_MIN_HEIGHT_LOGICAL),
        None,
    ) {
        // Position BEFORE size so Windows `WM_DPICHANGED` picks up target monitor DPI first.
        let _ = window.set_position(PhysicalPosition::new(valid.x, valid.y));
        let _ = window.set_size(PhysicalSize::new(valid.width, valid.height));
        if let Ok(mut guard) = app.state::<WindowStateSaver>().full.latest.lock() {
            *guard = Some(valid.clone());
        }
        valid.maximized
    } else {
        let _ = window.set_size(LogicalSize::new(
            FULL_DEFAULT_WIDTH_LOGICAL,
            FULL_DEFAULT_HEIGHT_LOGICAL,
        ));
        let _ = window.center();
        false
    }
}

/// Applies saved `CompactNow` geometry (or `compute_default_compact_geometry` bottom-right on
/// first launch) using `set_position` before `set_size`. On first-time default placement,
/// re-clamps `x`/`y` using live `outer_size()` so Win32 titlebar/frame chrome never clips behind
/// the taskbar.
pub fn restore_compact_window_geometry(app: &AppHandle, window: &WebviewWindow) {
    let monitors = collect_monitors(window);
    let saved_valid = read_saved_geometry(app, WindowMode::CompactNow)
        .and_then(|saved| {
            validate_geometry_against_monitors(
                &saved,
                &monitors,
                (COMPACT_MIN_WIDTH_LOGICAL, COMPACT_MIN_HEIGHT_LOGICAL),
                Some((COMPACT_MAX_WIDTH_LOGICAL, COMPACT_MAX_HEIGHT_LOGICAL)),
            )
        })
        .map(|mut g| {
            g.maximized = false;
            g
        });

    let is_first_default = saved_valid.is_none();
    let mut target = saved_valid.unwrap_or_else(|| compute_default_compact_geometry(&monitors));

    let _ = window.set_position(PhysicalPosition::new(target.x, target.y));
    let _ = window.set_size(PhysicalSize::new(target.width, target.height));

    if is_first_default {
        if let (Some(primary), Ok(outer)) = (monitors.first(), window.outer_size()) {
            let scale = primary.safe_scale();
            let inset = (16.0 * scale).round() as i32;
            let max_x = primary
                .work_x
                .saturating_add(primary.work_width as i32)
                .saturating_sub(outer.width as i32)
                .saturating_sub(inset)
                .max(primary.work_x);
            let max_y = primary
                .work_y
                .saturating_add(primary.work_height as i32)
                .saturating_sub(outer.height as i32)
                .saturating_sub(inset)
                .max(primary.work_y);
            let clamped_x = target.x.min(max_x);
            let clamped_y = target.y.min(max_y);
            if clamped_x != target.x || clamped_y != target.y {
                target.x = clamped_x;
                target.y = clamped_y;
                let _ = window.set_position(PhysicalPosition::new(target.x, target.y));
            }
        }
    }

    if let Ok(mut guard) = app.state::<WindowStateSaver>().compact.latest.lock() {
        *guard = Some(target);
    }
}

fn capture_current_geometry(
    app: &AppHandle,
    window: &WebviewWindow,
    mode: WindowMode,
) -> Option<WindowGeometry> {
    if window.is_minimized().unwrap_or(false)
        || !window.is_visible().unwrap_or(false)
        || window.is_fullscreen().unwrap_or(false)
    {
        return None;
    }

    let saver = app.state::<WindowStateSaver>();
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);

    match mode {
        WindowMode::Full => {
            if window.is_maximized().unwrap_or(false) {
                let prev = saver
                    .full
                    .latest
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .unwrap_or_default();
                Some(WindowGeometry {
                    maximized: true,
                    ..prev
                })
            } else {
                let pos = window.outer_position().ok()?;
                let size = window.inner_size().ok()?;
                let min_w = ((FULL_MIN_WIDTH_LOGICAL as f64) * scale).round() as u32;
                let min_h = ((FULL_MIN_HEIGHT_LOGICAL as f64) * scale).round() as u32;
                if size.width < min_w || size.height < min_h {
                    return None;
                }
                Some(WindowGeometry {
                    x: pos.x,
                    y: pos.y,
                    width: size.width,
                    height: size.height,
                    maximized: false,
                })
            }
        }
        WindowMode::CompactNow => {
            if window.is_maximized().unwrap_or(false) {
                return None;
            }
            let pos = window.outer_position().ok()?;
            let size = window.inner_size().ok()?;
            let min_w = ((COMPACT_MIN_WIDTH_LOGICAL as f64) * scale).round() as u32;
            let min_h = ((COMPACT_MIN_HEIGHT_LOGICAL as f64) * scale).round() as u32;
            if size.width < min_w || size.height < min_h {
                return None;
            }
            Some(WindowGeometry {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                maximized: false,
            })
        }
    }
}

/// Synchronously captures and persists visible geometry for the active `WindowMode`, cancelling
/// any pending debounced timer for that slot. Call BEFORE any `window.hide()` or mode transition
/// so recent drags (`<400ms`) never snap back.
pub fn flush_visible_geometry_sync(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let mode = app.state::<AppDesktopState>().current_window_mode();
    let Some(geom) = capture_current_geometry(app, &window, mode) else {
        return;
    };

    let saver = app.state::<WindowStateSaver>();
    let slot = saver.slot(mode);
    slot.seq.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut guard) = slot.latest.lock() {
        *guard = Some(geom.clone());
    }
    if let Some(path) = state_file_path(app, mode) {
        let _ = write_json_atomic(&path, &geom);
    }
}

/// Captures current `main` window geometry into the active `WindowMode`'s isolated slot and
/// schedules a `400ms` debounced atomic disk write (offloaded via `spawn_blocking`).
/// Strictly suppressed during fullscreen, hidden/minimized state, and transition suppression windows.
pub fn schedule_geometry_save(app: &AppHandle, is_resize: bool) {
    let desktop_state = app.state::<AppDesktopState>();
    let suppress_until = desktop_state
        .transition_suppress_until_ms
        .load(Ordering::SeqCst);
    // Actively inside `TransitionGuard` -> skip completely.
    if suppress_until == i64::MAX {
        return;
    }

    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    let mode = desktop_state.current_window_mode();

    // Always re-evaluate width-aware Compact zoom on OS `Resized` (even during the 300ms
    // post-transition settle window) so settled 380px bounds never stay stuck at 120% zoom.
    if is_resize && mode == WindowMode::CompactNow {
        crate::window_controls::reapply_compact_effective_zoom_on_resize(app, &window);
    }

    let now_ms = Utc::now().timestamp_millis();
    if now_ms < suppress_until {
        return;
    }

    let Some(geom) = capture_current_geometry(app, &window, mode) else {
        return;
    };

    let saver = app.state::<WindowStateSaver>();
    let slot = saver.slot(mode);
    let seq = slot.seq.fetch_add(1, Ordering::SeqCst).saturating_add(1);
    if let Ok(mut guard) = slot.latest.lock() {
        *guard = Some(geom);
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let saver = app_handle.state::<WindowStateSaver>();
        let slot = saver.slot(mode);
        if slot.seq.load(Ordering::SeqCst) != seq {
            return;
        }
        let snapshot = slot.latest.lock().ok().and_then(|g| g.clone());
        if let (Some(geom), Some(path)) = (snapshot, state_file_path(&app_handle, mode)) {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = write_json_atomic(&path, &geom);
            })
            .await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_monitor(x: i32, y: i32, w: u32, h: u32, scale: f64) -> MonitorRect {
        MonitorRect {
            x,
            y,
            width: w,
            height: h,
            work_x: x,
            work_y: y,
            work_width: w,
            work_height: h.saturating_sub((48.0 * scale).round() as u32),
            scale_factor: scale,
        }
    }

    #[test]
    fn keeps_geometry_when_intersecting_active_monitor() {
        let monitors = vec![
            make_monitor(0, 0, 1920, 1080, 1.0),
            make_monitor(1920, 0, 1920, 1080, 1.0),
        ];
        let geom = WindowGeometry {
            x: 2000,
            y: 120,
            width: 1280,
            height: 820,
            maximized: false,
        };
        let validated = validate_geometry_against_monitors(
            &geom,
            &monitors,
            (FULL_MIN_WIDTH_LOGICAL, FULL_MIN_HEIGHT_LOGICAL),
            None,
        )
        .unwrap();
        assert_eq!(validated, geom);
    }

    #[test]
    fn rejects_geometry_when_secondary_monitor_was_unplugged() {
        let single_monitor = vec![make_monitor(0, 0, 1920, 1080, 1.0)];
        let offscreen = WindowGeometry {
            x: 2400,
            y: 120,
            width: 1280,
            height: 820,
            maximized: false,
        };
        assert!(validate_geometry_against_monitors(
            &offscreen,
            &single_monitor,
            (FULL_MIN_WIDTH_LOGICAL, FULL_MIN_HEIGHT_LOGICAL),
            None,
        )
        .is_none());
    }

    #[test]
    fn clamps_oversized_and_undersized_windows_with_dpi_scaling() {
        let monitors_125 = vec![make_monitor(0, 0, 2560, 1440, 1.25)];
        let compact_too_big = WindowGeometry {
            x: 100,
            y: 100,
            width: 1200,
            height: 1300,
            maximized: false,
        };
        let valid_big = validate_geometry_against_monitors(
            &compact_too_big,
            &monitors_125,
            (COMPACT_MIN_WIDTH_LOGICAL, COMPACT_MIN_HEIGHT_LOGICAL),
            Some((COMPACT_MAX_WIDTH_LOGICAL, COMPACT_MAX_HEIGHT_LOGICAL)),
        )
        .unwrap();
        // 640 * 1.25 = 800, 960 * 1.25 = 1200
        assert_eq!(valid_big.width, 800);
        assert_eq!(valid_big.height, 1200);

        let compact_too_small = WindowGeometry {
            x: 100,
            y: 100,
            width: 200,
            height: 200,
            maximized: false,
        };
        let valid_small = validate_geometry_against_monitors(
            &compact_too_small,
            &monitors_125,
            (COMPACT_MIN_WIDTH_LOGICAL, COMPACT_MIN_HEIGHT_LOGICAL),
            Some((COMPACT_MAX_WIDTH_LOGICAL, COMPACT_MAX_HEIGHT_LOGICAL)),
        )
        .unwrap();
        // 380 * 1.25 = 475, 480 * 1.25 = 600
        assert_eq!(valid_small.width, 475);
        assert_eq!(valid_small.height, 600);
    }

    #[test]
    fn computes_default_compact_bottom_right_across_dpis_and_top_taskbar() {
        // 1080p @ 100%
        let m1080 = vec![make_monitor(0, 0, 1920, 1080, 1.0)];
        let g1080 = compute_default_compact_geometry(&m1080);
        assert_eq!(g1080.width, 440);
        assert_eq!(g1080.height, 660);
        assert_eq!(g1080.x, 1920 - 440 - 16);
        assert_eq!(g1080.y, (1080 - 48) - 660 - 16);
        assert!(!g1080.maximized);

        // 1440p @ 125%
        let m1440 = vec![make_monitor(0, 0, 2560, 1440, 1.25)];
        let g1440 = compute_default_compact_geometry(&m1440);
        assert_eq!(g1440.width, 550);
        assert_eq!(g1440.height, 825);
        assert_eq!(g1440.x, 2560 - 550 - 20);
        assert_eq!(g1440.y, (1440 - 60) - 825 - 20);

        // Small laptop 1366x768 @ 150% -> height clamps safely inside work area
        let m_small = vec![make_monitor(0, 0, 1366, 768, 1.5)];
        let g_small = compute_default_compact_geometry(&m_small);
        assert!(g_small.y >= m_small[0].work_y);
        assert!(g_small.y + (g_small.height as i32) <= m_small[0].work_y + (m_small[0].work_height as i32));

        // Top-anchored taskbar (work_y = 64)
        let m_top_bar = vec![MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
            work_x: 0,
            work_y: 64,
            work_width: 1920,
            work_height: 1016,
            scale_factor: 1.0,
        }];
        let g_top = compute_default_compact_geometry(&m_top_bar);
        assert_eq!(g_top.y, 64 + 1016 - 660 - 16);
    }

    #[test]
    fn effective_zoom_respects_compact_width_floor_while_preserving_full_zoom() {
        assert_eq!(compute_effective_zoom(WindowMode::Full, 150, 1280.0), (150, 175));
        assert_eq!(compute_effective_zoom(WindowMode::CompactNow, 150, 440.0), (120, 120));
        // At 380px width: floor(380 * 100 / 360) = 105% -> guarantees >= 360px CSS width
        assert_eq!(compute_effective_zoom(WindowMode::CompactNow, 120, 380.0), (105, 105));
        assert_eq!(compute_effective_zoom(WindowMode::CompactNow, 90, 380.0), (90, 105));
    }
}
