# ADR-004: Desktop Ergonomics, Stateful Compact Quick-Now Overlay, Unified Brand Icon & Rust Hardening (v2.3.2)

- **Status:** Accepted
- **Date:** 2026-12-14
- **Track:** `lane3-v232-desktop-ergonomics-quick-now`
- **Amends:** `ADR-002` (Tauri v2 Desktop App), `docs/baseline/system-map.md`, `docs/baseline/invariants.md`

---

## 1. Context

Real-world desktop usage of `v2.3.0` and `v2.3.1` surfaced six daily ergonomics gaps on Windows and desktop environments:
1. The packaged executable and installer carried the default Tauri placeholder icon rather than a unified Mohasba brand mark, and Windows Start Menu search only indexed `"Mohasba"`, missing Arabic searches (`"محاسبة"` / `"جدول المحاسبة"`).
2. Fullscreen (`F11`) and persisted UI zoom (`Ctrl/Cmd + / - / 0` and `Ctrl+Wheel`) were unavailable inside the WebView2 desktop shell, and `Esc` handling needed strict precedence over fullscreen and modals.
3. Summoning `Now` via `Ctrl+Alt+N` always raised the full `1280x820` desktop ledger window even when the user only wanted a small floating companion overlay to log a prayer in three seconds.
4. Opening `Now` via global hotkey did not auto-focus the first unlogged row or let `Up`/`Down` enter roving focus from outside `.action-row`, and desktop hotkeys were not documented inside the `?` shortcuts dialog.
5. The System Tray tooltip previously surfaced active period titles, risking unintended disclosure of worship status on shared screens (anti-riyaa constraint).
6. A full `/rust-review` and `/rust-best-practices` audit of `src-tauri/` identified FFI safety documentation gaps, unchecked `i64` timestamp arithmetic, a production `.unwrap()`, unserialized preference disk writes, and blocking I/O on Tokio async threads.

---

## 2. Decisions

1. **Unified Brand Icon (`Al-Mizan Petrol`) & Bilingual NSIS Start Menu Hook:**
   - Replace desktop icons (`src-tauri/icons/*`, desktop targets only via `npx @tauri-apps/cli icon`) and PWA icons (`public/icons/*`) from a single cropped `1024x1024` master of the approved `Al-Mizan Petrol` mark, and set `bundle.windows.nsis.installerIcon` to `"icons/icon.ico"`.
   - Keep `productName: "Mohasba"` and `identifier: "me.medolingo.mohasba.desktop"` unchanged so signed Ed25519 in-place NSIS upgrades (`v2.3.1 -> v2.3.2`) never duplicate installations.
   - Add UTF-8 BOM `src-tauri/nsis/installer-hooks.nsh` using Tauri's `!macro NSIS_HOOK_POSTINSTALL` / `NSIS_HOOK_POSTUNINSTALL`, `SetOutPath "$INSTDIR"`, `${MAINBINARYNAME}.exe`, and Tauri's built-in `!insertmacro SetLnkAppUserModelId` to create and clean up `$SMPROGRAMS\جدول المحاسبة.lnk`.

2. **Single-WebView Stateful `CompactNow` Mode (`WindowMode::CompactNow`):**
   - Implement Compact Floating Quick-Now as a Rust-coordinated state on the existing `main` window rather than spawning a third WebView2 process (~150 MB RAM saved, `<20ms` wake latency, zero duplicate IndexedDB/WebLock contention).
   - Persist `Full` (`window-state.json`) and `CompactNow` (`compact-window-state.json`, default `440x660` logical, min `380x480`, max `640x960`, `set_maximizable(false)`) in two isolated `ModeGeometrySlot`s with `set_position` before `set_size`, first-time bottom-right `monitor.work_area()` + live `outer_size()` taskbar clamping, and synchronous `flush_visible_geometry_sync` before any hide.
   - Remember the user's explicit `Now` preference (`now_compact_mode`, default `true`) when clicking Expand-to-Full or Enter-Compact-Now, while `Ctrl+Alt+M` (expands visible Compact to Full), `Ctrl+Alt+G`, tray left-click, single-instance relaunch, and navigation to non-`now` views always open Full without overwriting `now_compact_mode`.
   - Enforce main-thread-only execution and non-blocking `TransitionGuard::try_acquire` (`transition_lock.try_lock()`) plus serialized `prefs_disk_lock` (lock order `prefs_disk_lock -> prefs`) so `tauri-runtime-wry` can never deadlock across threads and debounced saves can never overwrite fresher settings.

3. **Width-Aware Persisted Zoom (`70%-175%`), `F11` Fullscreen & Single `Esc` Precedence:**
   - Persist `zoom_percent` (`70..=175`, default `100`) with `180ms` debounced serialized disk writes and deterministic re-application in `.setup()` and `Builder::on_page_load`.
   - Dynamically cap effective zoom in `CompactNow` to `min(zoom_percent, 120, floor(inner_logical_width * 100 / 360))` (preserving higher saved Full zoom) so CSS viewport width never falls below the `360px` zero-overflow baseline.
   - Consolidate desktop `Esc` handling into `useDesktopWindowControls` -> Rust `window_handle_escape` (`fullscreen -> CompactNow hide -> optional esc_hides_to_tray`), strictly yielding to dialogs, menus, `.bell-popover`, `#sync-popover-panel`, and editable controls.

4. **Keyboard Focus Rescue & Neutral Anti-Riyaa Tray Tooltip:**
   - Dispatch `mohasba:now-reset-live` + `requestNowFocusFirstUnlogged()` on `open_now`, allow outside-row `ArrowDown`/`ArrowUp` entry in `useNowKeyboard` (keeping mutation keys strictly row-scoped), and add a Desktop Shortcuts section to `ShortcutsHelpDialog`.
   - Replace period-name tray labels with structured `NeutralTrayState` (`locked` / `idle` / `complete` / `pending`, zero deed or period titles) refreshed every 60 seconds by Rust's unthrottled background loop with `period_end_ms` expiry fallback to `"جدول المحاسبة — جاهز"`.

5. **Rust Crate Hardening & Permanent CI Lints:**
   - Bump MSRV to `rust-version = "1.82"`, enable `[lints.rust]` (`unsafe_op_in_unsafe_fn = "warn"`) and `[lints.clippy]` (`undocumented_unsafe_blocks = "warn"`, `unwrap_used = "warn"`) with `src-tauri/clippy.toml` (`allow-unwrap-in-tests = true`), document all 7 `unsafe` blocks, add `CfGuard`/`TempFileGuard`/`QuitClaimGuard` RAII types, use saturating timestamp arithmetic, eliminate the 1Hz alarm snapshot deep-clone, redact `StoredTokenPayload::Debug`, and offload heavy disk/SHA-256/install work to `spawn_blocking`.

---

## 3. Consequences

- **Positive:** Native Windows searchability in both Arabic and English with zero upgrade disruption; `<20ms` floating Quick-Now overlay; zero-overflow zoom across Full and Compact modes; zero personal worship leakage in the System Tray; stronger compile-time Rust safety guarantees enforced on every build.
- **Zero Server / DB Blast Radius:** Zero database migrations, zero API changes, zero `ntfy-section.tsx` edits, and zero new permissions on `alarm-popup`.
