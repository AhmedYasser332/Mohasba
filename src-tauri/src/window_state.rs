use crate::fs_atomic::{read_json_or_default, write_json_atomic};
use crate::prefs::MAIN_WINDOW_LABEL;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

const WINDOW_STATE_FILENAME: &str = "window-state.json";
const MIN_VISIBLE_OVERLAP_PX: i32 = 100;
const MIN_WIDTH_PX: u32 = 380;
const MIN_HEIGHT_PX: u32 = 540;
const DEFAULT_WIDTH_PX: u32 = 1280;
const DEFAULT_HEIGHT_PX: u32 = 820;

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
            width: DEFAULT_WIDTH_PX,
            height: DEFAULT_HEIGHT_PX,
            maximized: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Validates persisted window geometry against currently attached monitors.
/// Returns `Some(clamped)` if at least `100×100` physical pixels intersect an active monitor;
/// returns `None` when the previous monitor was unplugged (caller centers the window cleanly).
pub fn validate_geometry_against_monitors(
    geom: &WindowGeometry,
    monitors: &[MonitorRect],
) -> Option<WindowGeometry> {
    if monitors.is_empty() {
        return None;
    }

    let clamped_w = geom.width.max(MIN_WIDTH_PX);
    let clamped_h = geom.height.max(MIN_HEIGHT_PX);
    let win_x1 = geom.x as i64;
    let win_y1 = geom.y as i64;
    let win_x2 = win_x1 + clamped_w as i64;
    let win_y2 = win_y1 + clamped_h as i64;

    let mut best_monitor: Option<MonitorRect> = None;
    let mut best_area: i64 = 0;

    for m in monitors {
        let mx1 = m.x as i64;
        let my1 = m.y as i64;
        let mx2 = mx1 + m.width as i64;
        let my2 = my1 + m.height as i64;

        let overlap_w = (win_x2.min(mx2) - win_x1.max(mx1)).max(0);
        let overlap_h = (win_y2.min(my2) - win_y1.max(my1)).max(0);

        if overlap_w >= MIN_VISIBLE_OVERLAP_PX as i64
            && overlap_h >= MIN_VISIBLE_OVERLAP_PX as i64
        {
            let area = overlap_w * overlap_h;
            if area > best_area {
                best_area = area;
                best_monitor = Some(*m);
            }
        }
    }

    let monitor = best_monitor?;
    let safe_w = clamped_w.min(monitor.width.max(MIN_WIDTH_PX));
    let safe_h = clamped_h.min(monitor.height.max(MIN_HEIGHT_PX));

    Some(WindowGeometry {
        x: geom.x,
        y: geom.y,
        width: safe_w,
        height: safe_h,
        maximized: geom.maximized,
    })
}

#[derive(Default)]
pub struct WindowStateSaver {
    seq: AtomicU64,
    latest: Mutex<Option<WindowGeometry>>,
}

fn state_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join(WINDOW_STATE_FILENAME))
}

/// Restores non-maximized window geometry and returns `should_maximize` WITHOUT calling
/// `window.maximize()` directly (on Windows `maximize()` calls `SW_SHOWMAXIMIZED` and
/// reveals hidden windows, breaking `--hidden` / `--autostart`).
pub fn restore_main_window_geometry(app: &AppHandle, window: &WebviewWindow) -> bool {
    let Some(path) = state_file_path(app) else {
        let _ = window.set_size(LogicalSize::new(DEFAULT_WIDTH_PX, DEFAULT_HEIGHT_PX));
        let _ = window.center();
        return false;
    };
    if !path.exists() {
        let _ = window.set_size(LogicalSize::new(DEFAULT_WIDTH_PX, DEFAULT_HEIGHT_PX));
        let _ = window.center();
        return false;
    }

    let saved: WindowGeometry = read_json_or_default(&path);
    let monitors: Vec<MonitorRect> = window
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| MonitorRect {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        })
        .collect();

    if let Some(valid) = validate_geometry_against_monitors(&saved, &monitors) {
        let _ = window.set_size(PhysicalSize::new(valid.width, valid.height));
        let _ = window.set_position(PhysicalPosition::new(valid.x, valid.y));
        if let Ok(mut guard) = app.state::<WindowStateSaver>().latest.lock() {
            *guard = Some(valid.clone());
        }
        valid.maximized
    } else {
        let _ = window.set_size(LogicalSize::new(DEFAULT_WIDTH_PX, DEFAULT_HEIGHT_PX));
        let _ = window.center();
        false
    }
}

/// Captures current `main` window geometry (`inner_size` matching `set_size`) and schedules
/// a debounced (`400ms`) atomic disk write. Preserves last non-maximized bounds while maximized.
pub fn schedule_geometry_save(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return;
    };
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let saver = app.state::<WindowStateSaver>();

    let geom = if maximized {
        // Preserve last known normal bounds so un-maximizing after restart works cleanly
        let prev = saver
            .latest
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_default();
        WindowGeometry {
            maximized: true,
            ..prev
        }
    } else {
        let Ok(pos) = window.outer_position() else {
            return;
        };
        let Ok(size) = window.inner_size() else {
            return;
        };
        if size.width < MIN_WIDTH_PX || size.height < MIN_HEIGHT_PX {
            return;
        }
        WindowGeometry {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized: false,
        }
    };

    let seq = saver.seq.fetch_add(1, Ordering::SeqCst) + 1;
    if let Ok(mut guard) = saver.latest.lock() {
        *guard = Some(geom);
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let saver = app_handle.state::<WindowStateSaver>();
        if saver.seq.load(Ordering::SeqCst) != seq {
            return;
        }
        let snapshot = saver.latest.lock().ok().and_then(|g| g.clone());
        if let (Some(geom), Some(path)) = (snapshot, state_file_path(&app_handle)) {
            let _ = write_json_atomic(&path, &geom);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_geometry_when_intersecting_active_monitor() {
        let monitors = vec![
            MonitorRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            MonitorRect {
                x: 1920,
                y: 0,
                width: 1920,
                height: 1080,
            },
        ];
        let geom = WindowGeometry {
            x: 2000,
            y: 120,
            width: 1280,
            height: 820,
            maximized: false,
        };
        let validated = validate_geometry_against_monitors(&geom, &monitors).unwrap();
        assert_eq!(validated, geom);
    }

    #[test]
    fn rejects_geometry_when_secondary_monitor_was_unplugged() {
        let single_monitor = vec![MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let offscreen = WindowGeometry {
            x: 2400,
            y: 120,
            width: 1280,
            height: 820,
            maximized: false,
        };
        assert!(validate_geometry_against_monitors(&offscreen, &single_monitor).is_none());
    }

    #[test]
    fn clamps_oversized_and_undersized_windows_to_monitor_bounds() {
        let monitors = vec![MonitorRect {
            x: 0,
            y: 0,
            width: 1366,
            height: 768,
        }];
        let too_big = WindowGeometry {
            x: 0,
            y: 0,
            width: 2560,
            height: 1440,
            maximized: false,
        };
        let valid_big = validate_geometry_against_monitors(&too_big, &monitors).unwrap();
        assert_eq!(valid_big.width, 1366);
        assert_eq!(valid_big.height, 768);

        let too_small = WindowGeometry {
            x: 100,
            y: 100,
            width: 120,
            height: 120,
            maximized: false,
        };
        let valid_small = validate_geometry_against_monitors(&too_small, &monitors).unwrap();
        assert_eq!(valid_small.width, MIN_WIDTH_PX);
        assert_eq!(valid_small.height, MIN_HEIGHT_PX);
    }
}
