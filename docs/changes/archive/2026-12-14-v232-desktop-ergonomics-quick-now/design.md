# Technical Design: v2.3.2 Desktop Ergonomics, Quick-Now Overlay & Brand Icon

---

## 1. Architecture Overview & Security Invariants

This release stays strictly inside the established `v2.3.1` boundaries (`ADR-002`):
- **Single-WebView Window Model:** We keep strictly 2 Tauri windows (`main` + `alarm-popup`). Compact Floating Quick-Now is implemented as a Rust-coordinated `WindowMode::CompactNow` state on `main`, avoiding a 3rd WebView2 process (`~150 MB` RAM saved), eliminating cold-start pop-up lag (`<20ms` vs `~800ms`), and avoiding duplicate IndexedDB / `OutboxEngine` / WebLock contention.
- **Least-Privilege Capabilities Preserved:** `capabilities/default.json` and `capabilities/alarm-popup.json` remain strictly separated. All new window commands are Rust commands in `src-tauri/src/window_controls.rs`, guarded by `ensure_main_window(&window)?` AND registered exclusively in `src-tauri/build.rs` (`MAIN_COMMANDS`) and `src-tauri/permissions/main-commands.toml`. `alarm-popup` gains **zero** new permissions.
- **Zero Server / DB Blast Radius:** Zero changes to `supabase/migrations/**`, `src/app/api/**`, `src/server/**`, or `ntfy-section.tsx`.
- **Anti-Monolith Module Discipline:** Every new or edited file stays strictly `< 600` LOC (soft cap). We extract dedicated focused modules (`src-tauri/src/window_controls.rs`, `src/client/runtime/tauri/tauri-window-controls.ts`, `src/client/components/shell/compact-now-header.tsx`, `src/client/components/shell/use-desktop-window-controls.ts`) rather than bloating `app-shell.tsx` (`847` LOC — kept untouched except wiring 1 thin prop/state hook!) or `desktop-runtime-bridge.tsx`.

---

## 2. Rust Desktop Shell Design (`src-tauri/`)

### 2.1 `DesktopPrefs` Extensions (`src-tauri/src/prefs.rs`)
Add 4 serde-defaulted fields to `DesktopPrefs`:
```rust
pub zoom_percent: u16,          // default: 100, clamped 70..=175
pub now_compact_mode: bool,     // default: true
pub compact_always_on_top: bool,// default: true
pub compact_hide_on_blur: bool, // default: false
```
- **Ownership & Concurrent-Write Protection in `desktop_prefs_set`:**
  - Just as `desktop_prefs_set` preserves `theme`, `hotkeys`, and `custom_sound_file` under mutex lock so dedicated commands are sole writers, `desktop_prefs_set` MUST preserve `zoom_percent` and `now_compact_mode` from `guard` (since zoom hotkeys and Compact/Expand header buttons own those fields via dedicated commands).
  - `desktop_prefs_set` DOES own `compact_always_on_top` and `compact_hide_on_blur` (edited in Desktop Settings). To eliminate both Win32 re-entrancy deadlocks AND any TOCTOU race with `exit_compact_now`, `desktop_prefs_set` MUST drop its `prefs` mutex guard and dispatch the live `set_always_on_top` update via `app.run_on_main_thread(...)`, re-checking `window_mode == CompactNow` under a non-blocking `try_lock()` of `transition_lock` before calling `window.set_always_on_top(clean.compact_always_on_top)`.

### 2.2 Window Mode & Geometry State Machine (`src-tauri/src/window_state.rs` + `src-tauri/src/window_controls.rs`)
Add to `AppDesktopState`:
```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WindowMode {
    #[default]
    Full,
    CompactNow,
}
```
- **Main-Thread-Only Transition & Non-Blocking `try_lock` Invariant (Prevents `tauri-runtime-wry` Cross-Thread Deadlock):**
  - Because `tauri-runtime-wry` routes off-main-thread window getters (`is_maximized`, `is_focused`, `is_fullscreen`, etc.) synchronously to the main event loop, holding `transition_lock` on a background/Tokio thread while the main thread blocks on `transition_lock` would deadlock the app.
  - **Normative rule:** Every mode/fullscreen transition, the `120ms` blur-hide re-check, and `desktop_prefs_set`'s AOT apply MUST execute on the **main thread**:
    - All window-control Tauri commands stay **synchronous `#[tauri::command] fn`** (NEVER `async fn`, enforced via explicit doc comment + review check) and invoke window transitions via `app.run_on_main_thread(...)` or synchronous main-thread dispatch as appropriate; background callers (e.g., `120ms` Tokio blur-hide timer) ALWAYS dispatch via `app.run_on_main_thread(...)`.
    - `TransitionGuard::try_acquire` uses **`transition_lock.try_lock()`** (NEVER blocking `.lock()`): if a transition is already active, return/skip cleanly rather than deadlocking.
- Fields on `AppDesktopState`:
  - `transition_lock: Mutex<()>` — non-blocking `try_lock()` guard ensuring single-flight `Full <-> CompactNow` and fullscreen transitions.
  - `window_mode: Mutex<WindowMode>` (default `WindowMode::Full`) — **No-Data-Lock-Across-OS-Calls Invariant:** NEVER hold `prefs`, `window_mode`, or `WindowStateSaver` mutexes across any `window.set_*`, `show`, `hide`, `maximize`, `unmaximize`, or `set_focus` Win32 call (always clone/read under short lock, drop guard, then invoke OS call).
  - `transition_suppress_until_ms: AtomicI64` (`i64::MAX` while RAII `TransitionGuard` is held, updated to `Utc::now().timestamp_millis() + 300` on `Drop` so asynchronous Win32 `WM_SIZE`/`WM_MOVE` notifications emitted after transitions never corrupt either geometry file)
  - `compact_shown_at_ms: AtomicI64` (monotonic token + UTC ms when `CompactNow` was shown; snapshotted by the `120ms` blur-hide task so a stale timer never hides a freshly re-triggered `Ctrl+Alt+N`)
  - `zoom_save_seq: AtomicU64` — powers internal `180ms` debounced disk persistence inside `window_set_zoom` (immediate `window.set_zoom()`, zero disk spam on `Ctrl+Wheel`).
  - `tray_neutral_state: Mutex<NeutralTrayState>` — structured `{ state, unlogged_count, period_end_ms }` read by Rust's unthrottled background `scheduler` loop every `60s` to refresh the neutral tray tooltip/status item accurately even while `main` is hidden.
- **Two Isolated `ModeGeometrySlot` Instances Inside `WindowStateSaver` (`window_state.rs`):**
  - `full: ModeGeometrySlot` -> `window-state.json` (logical min `380×540`, default `1280×820`, preserves `maximized` and last normal bounds).
  - `compact: ModeGeometrySlot` -> `compact-window-state.json` (logical min `380×480`, logical max `640×960`, default `440×660`, `maximized` always `false`).
  - Each `ModeGeometrySlot` has its own `seq: AtomicU64` + `latest: Mutex<Option<WindowGeometry>>`; synchronous saves bump that slot's `seq` first (cancelling any in-flight `400ms` timer). Restores read `slot.latest` in-memory FIRST and fall back to disk only when `None`. Every `window.hide()` path (`hide_main_to_tray`, `window_handle_escape`, `CloseRequested`, blur-hide) calls `flush_visible_geometry_sync(app)` BEFORE hiding so recent drags (`<400ms`) never snap back.
  - Physical-vs-Logical DPI validation: `validate_geometry_against_monitors` takes `(min_logical, max_logical)` and multiplies by each candidate monitor's `scale_factor` before clamping physical `width`/`height`. On restore, call `window.set_position(...)` **before** `window.set_size(...)` so Windows `WM_DPICHANGED` across mixed-DPI monitors applies the target monitor's DPI before sizing.
- **Default First-Time Compact Placement (`compute_default_compact_geometry`):**
  - Uses Tauri v2's `monitor.work_area()` (`work_x, work_y, work_w, work_h`) + `scale_factor` (automatically respecting top/side/bottom/tall taskbars and docks!):
    - Logical size `440×660` -> physical `(440 * scale, 660 * scale)` clamped to `(work_w - 32 * scale, work_h - 32 * scale)` (and `>= min 380×480`).
    - Positioned bottom-right of work area: `x = work_x + work_w - phys_w - (16 * scale)`, `y = work_y + work_h - phys_h - (16 * scale)`.
  - Pure helper unit-tested in Rust `cargo test` across `1080p @ 100%`, `1440p @ 125%`, `1366×768 @ 150%`, top-taskbar work areas, and unplugged secondary monitors!
- **Width-Aware Compact Effective Zoom (`compute_effective_zoom`):**
  - Pure helper: in `Full`, returns `zoom_percent` (`70..=175`). In `CompactNow`, computes `max_zoom = 120.min((inner_logical_width * 100.0 / 360.0).floor() as u16).max(70)` and returns `zoom_percent.min(max_zoom)`. Re-applied on Compact entry and whenever `Resized` fires in `CompactNow`, guaranteeing CSS viewport width is **always `>= 360px`**!
- **Transition Sequences (Main-Thread-Only + `try_lock` RAII `TransitionGuard` — Deadlock & Re-Entrancy Proof):**
  - `TransitionGuard::try_acquire` acquires `transition_lock.try_lock()` AND sets `transition_suppress_until_ms = i64::MAX` on acquire, updating it to `Utc::now().timestamp_millis() + 300` on drop.
  - **Re-Entrancy Prevention Rule:** Split both transitions into outer wrappers (`enter_compact_now`, `exit_compact_now`) that acquire `TransitionGuard` and inner helpers (`enter_compact_now_locked(_guard: &TransitionGuard, ...)`, `exit_compact_now_locked(_guard: &TransitionGuard, ...)`) so composite operations (`window_toggle_fullscreen`, `window_handle_escape`) acquire **strictly one** `TransitionGuard`.
  - **`enter_compact_now_locked(_guard, app, persist_pref: bool)`:**
    1. **Same-mode short-circuit:** If current mode is already `WindowMode::CompactNow`, optionally persist `prefs.now_compact_mode = true` (if `persist_pref`), update `compact_shown_at_ms = now_ms`, ensure `unminimize()` + `show()` + `set_focus()`, emit `mohasba://window-state-changed`, and return without re-reading disk bounds (zero snap-back!).
    2. If current mode is `Full` and window is visible & not minimized & not fullscreen -> capture & flush `Full` geometry synchronously into `full` slot + disk using the `is_maximized()` preservation branch (preserving last normal bounds + `maximized: true` when maximized). Clear `pending_maximize = false`.
    3. If `window.is_fullscreen().unwrap_or(false)` -> `window.set_fullscreen(false)`.
    4. If `window.is_minimized().unwrap_or(false)` -> `window.unminimize()` BEFORE resizing/positioning (so Win32 does not ignore `SetWindowPos` on `SW_SHOWMINIMIZED`).
    5. Apply OS Compact constraints **FIRST** (before `unmaximize()` so `WM_GETMINMAXINFO` caps any restored frame to `<= 640×960`, preventing a `1280×820` flash even when transitioning from a hidden-maximized window!): `window.set_maximizable(false)`, `window.set_min_size(Some(LogicalSize::new(380.0, 480.0)))`, `window.set_max_size(Some(LogicalSize::new(640.0, 960.0)))`.
    6. Unconditionally clear `WS_MAXIMIZE`: `if window.is_maximized().unwrap_or(false) { let _ = window.unmaximize(); }` (even when hidden, stripping `WS_MAXIMIZE` cleanly).
    7. Read Compact geometry from `compact.latest` (or `compact-window-state.json`, or `compute_default_compact_geometry`), call `set_position` then `set_size`, `set_always_on_top(prefs.compact_always_on_top)`, and apply width-aware Compact effective zoom `compute_effective_zoom(CompactNow, prefs.zoom_percent, inner_logical_w)`.
    8. Set `window_mode = WindowMode::CompactNow`; if `persist_pref`, persist `prefs.now_compact_mode = true`.
    9. Record `compact_shown_at_ms = Utc::now().timestamp_millis()`.
    10. `show()`, `set_focus()`.
    11. Emit `mohasba://window-state-changed` `{ mode: "compact_now", isFullscreen: false, zoomPercent, effectiveZoomPercent, maxEffectiveZoomPercent }`.
  - **`exit_compact_now_locked(_guard, app, persist_pref: bool)`:**
    1. **Same-mode short-circuit:** If current mode is already `WindowMode::Full`, optionally persist `prefs.now_compact_mode = false` (if `persist_pref`), ensure `show_and_focus_main`, emit `mohasba://window-state-changed`, and return cleanly.
    2. If current mode is `CompactNow` and window is visible & not minimized -> capture & flush compact bounds synchronously into `compact` slot + `compact-window-state.json`.
    3. If `window.is_minimized().unwrap_or(false)` -> `window.unminimize()`. Defensively `window.unmaximize()` if `is_maximized()`.
    4. Restore OS Full constraints BEFORE sizing: `set_always_on_top(false)`, `window.set_maximizable(true)`, `window.set_min_size(Some(LogicalSize::new(380.0, 540.0)))`, `window.set_max_size(None::<LogicalSize<f64>>)`.
    5. Set `window_mode = WindowMode::Full`; if `persist_pref`, persist `prefs.now_compact_mode = false`. Clear `pending_maximize = false`.
    6. Read `Full` geometry from `full.latest` (fallback `window-state.json`), call `set_position` then `set_size`, restore full saved `zoom_percent` via `set_zoom`, then `show()`, call `maximize()` if saved `maximized == true`, then `set_focus()`.
    7. Emit `mohasba://window-state-changed` `{ mode: "full", isFullscreen: false, zoomPercent: prefs.zoom_percent, effectiveZoomPercent: prefs.zoom_percent, maxEffectiveZoomPercent: 175 }`.
- **Safe `schedule_geometry_save`:**
  - Early-return immediately if `Utc::now().timestamp_millis() < transition_suppress_until_ms.load(SeqCst)` OR `window.is_minimized()` OR `!window.is_visible()` OR `window.is_fullscreen()`.
  - Route save target and parameterize the minimum-size filter by active `WindowMode`: `Full` -> `full` slot (`window-state.json`, min `380×540` logical); `CompactNow` -> `compact` slot (`compact-window-state.json`, min `380×480` logical, never writing `maximized: true`) AND re-apply `compute_effective_zoom` if Compact width changed so `>= 360px` CSS width always holds.
- **Blur Handler (`lib.rs` `WindowEvent::Focused(false)`):**
  - Check `window_mode == CompactNow` AND `prefs.compact_hide_on_blur == true` AND `now_ms >= transition_suppress_until_ms` AND `(now_ms - shown_at) >= 350`.
  - Snapshot `expected_shown_at = compact_shown_at_ms.load(SeqCst)`, sleep `120ms` on Tokio, then dispatch the re-check + hide **strictly via `app.run_on_main_thread(...)`** acquiring non-blocking `TransitionGuard::try_acquire`: only flush bounds + hide if `!window.is_focused()` AND still `CompactNow` AND `prefs.compact_hide_on_blur` AND `compact_shown_at_ms.load(SeqCst) == expected_shown_at` AND `now_ms >= transition_suppress_until_ms`!
- **Cold-Boot & Reload Zoom Guarantee (`lib.rs`):**
  - Apply `loaded_prefs.zoom_percent` best-effort in `.setup()` before `show()`, AND attach `.on_page_load(...)` (`PageLoadEvent::Finished` for `MAIN_WINDOW_LABEL`) to re-apply the active mode's effective zoom (`min(zoom_percent, 120)` in `CompactNow`, else `zoom_percent`) so WebView2 navigation/reloads never reset zoom to `100%`.
- **Global Hotkeys, Tray & Action Routing (`hotkeys.rs`, `tray.rs`, `scheduler/mod.rs`):**
  - Refactor `emit_or_queue_desktop_action` (`tray.rs:47`) into pure `queue_and_emit_desktop_action(app, action)` (removing its unconditional `show_and_focus_main` call so it never double-shows or flashes Full before `CompactNow`).
  - Introduce `open_full_main(app)` helper: if current `window_mode == CompactNow`, calls `exit_compact_now(app, false)` (NEVER mutating `now_compact_mode`!); else calls `show_and_focus_main(app)`.
  - Route **tray left-click (`on_tray_icon_event`)**, `tray_open_main`, `open_one_glance` (`Ctrl+Alt+G` / Tray, followed by `queue_and_emit_desktop_action`), and `single_instance` callback through `open_full_main(app)`.
  - Route `open_now` (`Ctrl+Alt+N` / Tray «فتح «الآن»»): reads `prefs.now_compact_mode`; calls `enter_compact_now(app, false)` if `true` else `open_full_main(app)`, THEN `queue_and_emit_desktop_action(app, open_now)`.
  - Route `toggle_window` (`Ctrl+Alt+M`): if currently `CompactNow && is_visible() && !is_minimized()` -> calls `exit_compact_now(app, false)` (expands cleanly to Full without hiding or mutating `now_compact_mode`!). Otherwise uses existing Full toggle logic (flush bounds + hide if visible & focused in Full, else `open_full_main(app)`).
  - Route `open_deep_link` (`scheduler::alarm_open_main`): if `deep_link_url` targets `now` (`/?view=now` or `/?period=...` without `view=week/qadaa/analytics/settings`), calls `enter_compact_now(app, false)` when `prefs.now_compact_mode` else `open_full_main(app)`; otherwise calls `open_full_main(app)`; THEN `queue_and_emit_desktop_action`.

### 2.3 New Privileged `main`-Only Rust Commands (`src-tauri/src/window_controls.rs` & `tray.rs`)
Registered in `lib.rs` `generate_handler!`, `src-tauri/build.rs` `MAIN_COMMANDS`, and `src-tauri/permissions/main-commands.toml`:
1. `window_get_state(window, state) -> Result<DesktopWindowState, String>` (`{ mode: "full" | "compact_now", isFullscreen: bool, zoomPercent: u16, effectiveZoomPercent: u16 }`)
2. `window_set_zoom(app, window, state, zoom_percent: u16) -> Result<DesktopWindowState, String>` (clamps persisted `zoom_percent` to `70..=175`; if `mode == CompactNow && prefs.zoom_percent > 120 && zoom_percent == 120`, treats as no-op preserving `prefs.zoom_percent`; applies `effective_zoom = if mode == CompactNow { zoom.min(120) } else { zoom }` via `window.set_zoom()` immediately, schedules `180ms` seq-debounced atomic disk save of `desktop-prefs.json`, emits `mohasba://window-state-changed`)
3. `window_toggle_fullscreen(app, window, state) -> Result<bool, String>` (acquires **one** `TransitionGuard`, calls `exit_compact_now_locked(&guard, app, false)` if currently `CompactNow`, toggles fullscreen, emits `mohasba://window-state-changed`)
4. `window_handle_escape(app, window, state) -> Result<String, String>` (acquires `TransitionGuard` for fullscreen exit; authoritative live OS check: if `is_fullscreen()` -> `set_fullscreen(false)` + emit `mohasba://window-state-changed` + return `"exited_fullscreen"`; else if `CompactNow` -> flushes compact bounds, hides to tray & returns `"hidden_compact"`; else if `prefs.esc_hides_to_tray` -> flushes bounds, hides to tray & returns `"hidden_tray"`; else `"noop"`)
5. `window_enter_compact_now(app, window, state, persist_pref: bool) -> Result<DesktopWindowState, String>`
6. `window_exit_compact_now(app, window, state, persist_pref: bool) -> Result<DesktopWindowState, String>`
7. `tray_update_neutral_state(app, window, state, payload: NeutralTrayState) -> Result<(), String>` (updates structured `tray_neutral_state` and refreshes tooltip immediately; background `scheduler` loop re-formats countdown every `60s` even while `main` is hidden)

### 2.4 Rust Crate Hardening (`/rust-review` & `/rust-best-practices` Integration)
All new and existing Rust code in `src-tauri/` conforms to `rust-best-practices` and fixes the verified `/rust-review` audit findings:
- **FFI Soundness & RAII (`scheduler/presence.rs`, `scheduler/mod.rs:564`):** Add `// SAFETY:` comments on all 7 `unsafe` blocks; replace raw `CFRelease` calls in `macos_impl` with an RAII `CfGuard(*const c_void)` and change `CFTypeID` declarations to `std::ffi::c_ulong`.
- **Safe Arithmetic & Zero Production `unwrap()` (`scheduler/engine.rs`):** Replace unchecked `i64` timestamp deltas on external/persisted timestamps with `saturating_sub` / `saturating_add`; replace `self.active_queue.pop_front().unwrap()` (line 765) with `let Some(item) = ... else { return Err(...); }`; eliminate the 1Hz idle deep-clone of `self.envelope.snapshot.alarms` by collecting due indices first; extract `schedule_followup_if_configured` deduplicating `alarm_dismiss`/`alarm_open_main`; replace `bool` parameter on `has_due_presence_gated_candidate` with `pub enum CandidateScope { SnapshotOnly, AllQueues }`.
- **Resource & Error Consistency (`fs_atomic.rs`, `oauth_loopback.rs`, `scheduler/mod.rs`, `keyring_store.rs`, `updater.rs`, `hotkeys.rs`, `tray.rs`):**
  - `fs_atomic.rs`: RAII `TempFileGuard` cleaning up `.tmp` on write/sync failure, `#[cfg(windows)]` gate on `Some(32 | 33)`, remove dead retry tail.
  - `oauth_loopback.rs`: `50ms` backoff on `listener.accept()` errors (prevents 100% CPU busy-spin), clear `state.active` if `opener.open_url` fails, replace `repeat_n` with `req.resize(...)`.
  - `scheduler/mod.rs`: Clone-save-commit pattern in `custom_sound_pick`/`custom_sound_clear`; `.expect(...)` on persistence thread spawn.
  - `keyring_store.rs`: Custom redacted `Debug` impl on `StoredTokenPayload` (never logs raw Bearer tokens) + unit test.
  - `updater.rs` & `window_state.rs`: Offload blocking disk/fsync/SHA-256/installer calls in async contexts to `tokio::task::spawn_blocking`; replace `perform_staged_install(bool, bool)` with `pub enum InstallTrigger { ManualRestart, AutoOnQuit }` + RAII quit-flag guard.
  - `hotkeys.rs` & `tray.rs`: Remove unused `HotkeysState::active_bindings` mutex; use `strip_prefix` instead of `trim_start_matches`.
- **Permanent CI Lints (`src-tauri/Cargo.toml` + `src-tauri/clippy.toml`):** Set `rust-version = "1.82"`, add `[lints.rust]` (`unsafe_op_in_unsafe_fn = "warn"`) and `[lints.clippy]` (`undocumented_unsafe_blocks = "warn"`, `unwrap_used = "warn"`), paired with `src-tauri/clippy.toml` (`allow-unwrap-in-tests = true`), enforced via `cargo clippy --all-targets -- -D warnings`.

---

## 3. Client & Domain Design (`src/domain/`, `src/client/`, `src/app/`)

### 3.1 Pure Domain Helper (`src/domain/scheduler/native-runtime-helpers.ts`)
- Export `computeNeutralTrayState({ authUnlocked, periods, actions, targetVersions, dailyLogs, settings, nowMs }): NeutralTrayState` and `formatNeutralTraySummary(state, nowMs): string`:
  - Computes strictly from today's live Islamic date (`nowMs`, never browsed dates), reusing existing `computeActiveWindow` / `isActionActiveOnDate` / `resolveDayLog` logic (zero duplicated prayer or availability math!).
  - Strict anti-riyaa guarantee: structured payload (`state`, `unloggedCount`, `periodEndMs`) and formatted outputs contain ZERO action/period titles or personal notes. Unit-tested to assert zero title leakage!

### 3.2 Desktop Window Controls Wrapper & Hook
- `src/client/runtime/tauri/tauri-window-controls.ts` (~110 LOC): typed wrappers around the 7 new commands + `tauriListen('mohasba://window-state-changed', ...)`, safe no-ops outside Tauri.
- `src/client/components/shell/use-desktop-window-controls.ts` (~195 LOC):
  - Mounted **unconditionally** inside `AppShell` (even when `!showWorkspaceViews` / auth-locked!).
  - Hydrates initial `{ mode, isFullscreen, zoomPercent, effectiveZoomPercent }` on mount via `getDesktopWindowState()`.
  - Listens to `mohasba://window-state-changed` (keeping `windowMode`, `zoomPercent`, and `effectiveZoomPercent` live-synced across `AppShell` and `DesktopAdvancedCard` via `mohasba:desktop-window-state`).
  - Binds global Desktop keyboard & wheel listeners (strictly when `isTauriDesktopRuntime()`):
    - `F11` (`e.code === 'F11'`) -> `e.preventDefault()`, `toggleDesktopFullscreen()`.
    - `Ctrl/Meta + Equal/NumpadAdd` (allowing `Shift`, rejecting `Alt`), `Ctrl/Meta + Minus/NumpadSubtract` (rejecting `Alt`), `Ctrl/Meta + Digit0/Numpad0` (rejecting `Alt`) -> `e.preventDefault()`, step relative to `effectiveZoomPercent` (`70..=120` in `CompactNow`, `70..=175` in `Full`) or reset `100`.
    - `Ctrl/Meta + Wheel` (`{ passive: false }`) -> `e.preventDefault()` synchronously, steps zoom via `window_set_zoom` (Rust handles `180ms` debounced persistence).
    - Sole `Esc` listener (legacy `Esc` listener removed from `DesktopRuntimeBridge`!): when `!e.defaultPrevented`, not editable, and no modal/dialog/popover (`[role="dialog"], [role="alertdialog"], #sync-popover-panel, .modal-backdrop, .dialog-backdrop`) is open -> invokes authoritative `handleDesktopEscape()` (`window_handle_escape`).
  - **Race-Free Non-`now` Exit Rule:** Do NOT run an unguarded `useEffect` exiting compact whenever `activeView !== 'now'`. Instead:
    - Exit `CompactNow` with `persist_pref = false` strictly on **explicit user navigation** away from `'now'` (wrapping BOTH `onNavigate(view !== 'now')` AND non-`now` `onNavigateInternalHref` in `AppShell`), and inside Rust for `open_one_glance` / non-`now` deep links.
    - React unconditionally to `[windowMode, hydrated, authStatus, showWorkspaceViews]`: whenever `windowMode === 'compact_now' && hydrated && authStatus !== 'loading' && !showWorkspaceViews`, call `exitCompactNow(false)` so Auth/Onboarding are never stranded in `CompactNow`.

### 3.3 `CompactNowHeader` & Minimal `AppShell` Integration
- New `src/client/components/shell/compact-now-header.tsx` (~110 LOC): focused `44px` RTL header for `.desktop-compact-now` with sync dot trigger, theme toggle, Expand-to-Full button (`exitCompactNow(true)`), and Hide-to-Tray button (`hideMainToTray()`).
- `TopBarHeader` (`top-bar-header.tsx`): adds one optional prop `onEnterCompactNow?: () => void`; renders a clean `44px` icon button (`الوضع العائم المصغّر`) strictly when `onEnterCompactNow` is provided (Desktop Tauri + Full Mode + `activeView === 'now'`).
- `AppShell` (`app-shell.tsx` — keeping changes surgical `< 35` lines so we do not grow the file materially): mounts `useDesktopWindowControls`, adds `.desktop-compact-now` class when active, swaps `TopBarHeader` for `CompactNowHeader` and hides `DesktopSidebarRail`/`MobileBottomNav` in compact mode.
- CSS (`src/app/ux-compact-now.css`, imported from `globals.css`): crisp border/padding tuning for `.desktop-compact-now` (`0px` horizontal overflow at `360px–420px` width, clean `2px solid var(--accent-live)` `:focus-visible` / `.is-kbd-focused` ring on `.action-row`).

### 3.4 `NowView` Keyboard Focus Rescue (`use-now-keyboard.ts`)
- Export `requestNowFocusFirstUnlogged()` helper (sets a module-level `pendingFocusUntilMs = Date.now() + 1500` AND dispatches `mohasba:now-focus-first-unlogged`).
- Inside `useNowKeyboard`:
  - Listen for `mohasba:now-focus-first-unlogged` AND check `pendingFocusUntilMs` on mount / when `rows.length` transitions from `0 -> >0` (resetting `pendingFocusUntilMs = 0` immediately on consume!). If `!document.hasFocus()` when the event arrives right after OS wake, attach a one-shot `window` `focus` retry so focus still lands deterministically.
  - Update `resolveNowRowKeyIntent`:
    - Return `{ kind: 'move_entry', delta: 1 | -1 }` when `ArrowDown`/`ArrowUp` is pressed with no modifiers, `!isTargetMenuOrListWidget`, `!isTargetInsideActionRow`, and no open dialog/popover (`#sync-popover-panel`, `[role="dialog"]`, `[role="menu"]`, editable input).
    - On `move_entry`: `delta === 1` focuses first `[data-unlogged="true"]` row (fallback `rows[0]`); `delta === -1` focuses `rows[rows.length - 1]`.
    - Keep `Space`/`Enter`/`1–4`/`X` strictly gated on `hasFocusedRow && isTargetInsideActionRow`.

### 3.5 Desktop Settings & Shortcuts Help Dialog
- `DesktopSection` / `DesktopAdvancedCard`:
  - Add 2 clean `.settings-switch` rows inside Desktop Settings (`النافذة العائمة المصغّرة`):
    1. **تثبيت نافذة «الآن» المصغّرة فوق النوافذ (Always on Top)** (`compactAlwaysOnTop`, default `true`).
    2. **إخفاء النافذة المصغّرة تلقائياً عند الضغط خارجها** (`compactHideOnBlur`, default `false`).
  - Add compact **مستوى التكبير (Zoom)** control (`70%`–`175%` with `-`, live `%`, `+`, and `إعادة 100%` button) calling `setDesktopZoom` + updating `countDesktopAdvancedModified`.
  - Add search entries for these new desktop settings in `settings-search-index.ts` (scoped `desktopOnly: true`).
- `ShortcutsHelpDialog` (`shortcuts-help-dialog.tsx`):
  - When `isTauriDesktopRuntime()`, render an **"اختصارات تطبيق سطح المكتب"** section displaying live `hotkeys` (`openNow`, `toggleWindow`, `openOneGlance`) plus `F11`, `Ctrl + / - / 0`, and `Esc`.

---

## 4. Icon Pipeline & NSIS Packaging Verification

1. **Icon Master Preparation:**
   - One-time Pillow script crops `2%` edge seam symmetrically from `concept_1_mizan_petrol_v2` -> `1024×1024` master PNG:
     - Writes 4 full-bleed square PWA icons (`public/icons/icon-512.png`, `icon-192.png`, `apple-touch-icon.png`, `icon-maskable-512.png`).
     - Writes a `1024×1024` squircle-masked transparent-background desktop master PNG -> runs `npx @tauri-apps/cli icon <desktop-master-1024.png> -o <temp-dir>` and copies **only the desktop targets** (`icon.ico`, macOS Retina `icon.icns`, `32x32.png`, `64x64.png`, `128x128.png`, `128x128@2x.png`, `icon.png`, `Square*Logo.png`, `StoreLogo.png`) into `src-tauri/icons/` (never committing unused Tauri `android/`/`ios/` icon assets).
   - Verify generated icons visually via a read-only QA subagent at `16px`, `24px`, `32px`, and `128px`!
2. **NSIS Hook (`src-tauri/nsis/installer-hooks.nsh`):**
   - UTF-8 with BOM (`EF BB BF`) verified programmatically in unit test (`tests/client/v23-tauri-config-and-bridges.test.ts` checks BOM + `!macro NSIS_HOOK_POSTINSTALL` / `!macroend` + `!macro NSIS_HOOK_POSTUNINSTALL` / `!macroend` + `SetOutPath` + `${MAINBINARYNAME}.exe` + `!insertmacro SetLnkAppUserModelId` + `جدول المحاسبة.lnk` + `tauri.conf.json` `productName === "Mohasba"` + `installerHooks` + `installerIcon`!).

---

## 5. Rollback & Compatibility Strategy

- **Zero Breaking Changes:** All new `DesktopPrefs` keys have serde `#[serde(default)]` defaults; older `desktop-prefs.json` files from `v2.3.0`/`v2.3.1` upgrade seamlessly on first read and remain downgrade-safe (unknown fields ignored).
- **In-Place NSIS Upgrade Safety:** Keeping `productName: "Mohasba"` guarantees existing Windows installs update cleanly via signed Ed25519 auto-updater (`v2.3.1 -> v2.3.2`) and immediately gain the new Arabic Start Menu shortcut and new `.exe` icon.
- **Reversibility:** Every new feature is isolated behind `isTauriDesktopRuntime()` (client) and modular Rust files (`window_controls.rs`, `installer-hooks.nsh`), so reverting the commit leaves Web/PWA 100% unaffected.
