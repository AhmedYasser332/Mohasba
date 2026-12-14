# Proposal: v2.3.2 Desktop Ergonomics, Quick-Now Overlay & Brand Icon

- **Track ID:** `lane3-v232-desktop-ergonomics-quick-now`
- **Target Version:** `v2.3.2` (4-way manifest bump across `package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` + `Cargo.lock`)
- **Lane:** Lane 3 (touches protected `src-tauri/tauri.conf.json`, `src-tauri/src/**`, `src-tauri/build.rs`, `src-tauri/permissions/main-commands.toml`, and NSIS installer hooks)
- **Baseline:** `v2.3.1` (`docs/baseline/system-map.md`, `ADR-002`, `ADR-003`)

---

## 1. Problem Statement (Verified From Live Windows Desktop Usage)

Hands-on usage of the signed `v2.3.0`/`v2.3.1` Windows NSIS build revealed six real desktop-ergonomics gaps:

1. **Generic Default Icon:** `src-tauri/icons/*` still ships placeholder Tauri icons instead of Mohasba's *Al-Mizan Al-Ma'dani* identity, making the `.exe` installer, Taskbar, Start Menu, and System Tray look unbranded.
2. **English-Only Windows Search Discoverability:** `productName: "Mohasba"` makes searching Arabic `"محاسبة"` or `"جدول المحاسبة"` in Windows Start Menu fail to find the installed app. (Changing `productName` directly would break in-place NSIS auto-updates and duplicate user installs, so a backward-compatible NSIS hook is required.)
3. **Missing Native Window Freedom (`F11` & Zoom):** Inside Tauri WebView2, `F11` does not toggle fullscreen and `Ctrl +` / `Ctrl -` / `Ctrl 0` / `Ctrl + Wheel` do not zoom or persist scale across restarts.
4. **Broken `NowView` Keyboard Auto-Focus & Arrow Entry:** `use-now-keyboard.ts` already implements `↑`/`↓` row navigation and `Space`/`1–4`/`X`/`Enter` quick logging (alongside `use-now-navigation.ts`'s `←`/`→` periods and `Ctrl+←`/`Ctrl+→` days), **but**:
   - `mohasba:now-focus-first-unlogged` is listened to in `use-now-keyboard.ts:472` yet **never dispatched anywhere** (including on `Ctrl+Alt+N`).
   - `resolveNowRowKeyIntent` requires `isTargetInsideActionRow === true` even for `ArrowUp`/`ArrowDown`, so pressing `↓` immediately after opening `Now` does nothing until a mouse click occurs.
   - Desktop window shortcuts (`F11`, `Ctrl +/-/0`, global hotkeys) are not surfaced in `ShortcutsHelpDialog` (`?`).
5. **No Compact Floating Quick-Now Mode:** Pressing `Ctrl+Alt+N` brings up the full `1280×820` desktop window covering active work, even when the user only wants a mobile-sized (`~420×660`) floating card to log 2–4 deeds in `<3s` and dismiss with `Esc`.
6. **Static Tray Tooltip:** `tray_update_summary` exists in `src-tauri/src/tray.rs:349`, but the client never updates it with a neutral, anti-riyaa live period summary.
7. **Rust Crate Hardening (`/rust-review` & `/rust-best-practices` Audit):** A full audit of `src-tauri/` surfaced 7 Must-Fix safety/correctness issues (7 undocumented `unsafe` blocks + macOS CoreFoundation RAII guard, unchecked `i64` timestamp math in `engine.rs`, production `.unwrap()` at `engine.rs:765`, OAuth `accept()` busy-spin + flow leak, `custom_sound_*` mutate-before-save, `fs_atomic.rs` `.tmp` leak + un-gated Win32 error codes, MSRV `1.78` mismatch) plus high-value perf/security improvements (1Hz `alarms` deep-clone elimination, `spawn_blocking` for blocking disk/SHA-256 I/O, redacted `Debug` for `StoredTokenPayload`, `[lints]` + `clippy.toml`).

---

## 2. Goals & Non-Goals

### Goals
1. **Unified Premium Brand Icon (`Concept 1 — Al-Mizan Petrol`):** Cleanly crop/mask the user-approved *Al-Mizan Petrol* master asset (`1024×1024`), generate all `src-tauri/icons/*` (`.ico`, `.icns`, `.png`, Windows Store tiles) + `bundle.windows.nsis.installerIcon`, and unify Web PWA icons (`public/icons/*`).
2. **Bilingual Windows Search (`Mohasba` + `جدول المحاسبة`) Without Breaking Upgrades:** Preserve `productName: "Mohasba"` and add UTF-8 BOM `src-tauri/nsis/installer-hooks.nsh` (`NSIS_HOOK_POSTINSTALL` / `NSIS_HOOK_POSTUNINSTALL`) to create and clean up `$SMPROGRAMS\جدول المحاسبة.lnk`.
3. **Persisted Desktop Zoom & Smart Fullscreen:** Support `Ctrl +` / `Ctrl -` / `Ctrl 0` / `Ctrl + Wheel` (clamped `70%–175%`, persisted in `desktop-prefs.json`, restored before cold-start `show()`), `F11` fullscreen toggle (with `Esc` exiting fullscreen first), and geometry-save protection while fullscreen.
4. **Stateful Compact Floating "Quick Now" Mode (Single-WebView):** Implement `WindowMode::Full | WindowMode::CompactNow` on the existing `main` window (`0` extra WebView RAM, `<20ms` open), separate `compact-window-state.json` bounds, stateful `now_compact_mode` memory (remembers user's last explicit Compact vs Full choice inside `Now`; `Ctrl+Alt+G` / `Ctrl+Alt+M` always open Full without overwriting `now_compact_mode`), Always-on-Top default (`true`), optional Auto-hide on blur (`false` default), and a clean `CompactNowHeader` + Full-mode pop-out button.
5. **`NowView` Instant Keyboard Flow & Discoverability:** Dispatch `mohasba:now-focus-first-unlogged` on `open_now` / Compact Now entry (mount-safe even across lazy view loads), allow `↓`/`↑` from outside an action row to grab the first unlogged row immediately, preserve existing `←`/`→` and `Ctrl+←`/`Ctrl+→` handlers untouched, and surface Desktop shortcuts in `ShortcutsHelpDialog` (`?`).
6. **Privacy-First Neutral Tray Tooltip:** Compute and push a throttled, strictly neutral summary (`computeNeutralTrayState` in `src/domain/scheduler/native-runtime-helpers.ts`) to Rust (`tray_update_neutral_state`) with unthrottled 60s Rust countdown refreshes and zero deed/worship names.
7. **Rust Hardening & `[lints]` Enforcement:** Fix all 7 Must-Fix and high-leverage Should-Fix findings from the `/rust-review` audit across `src-tauri/` and add `[lints]` in `src-tauri/Cargo.toml` + `src-tauri/clippy.toml` (`allow-unwrap-in-tests = true`) so CI `cargo clippy --all-targets -- -D warnings` prevents regressions permanently.

### Non-Goals
- **No Taskbar Widget (`Win11` DeskBand/Taskbar Pill):** Explicitly deferred by user for a future track.
- **No Database/Supabase Migration & No `/api/*` Server Changes:** 100% client + Tauri desktop local scope (`0` SQL migrations, `0` server contract changes).
- **No `ntfy` Edits:** `src/client/components/settings/ntfy-section.tsx` and `/api/cron/tick` remain strictly `0` diff until `v2.5`.
- **No Second WebView Window:** Compact Quick-Now reuses `main` rather than spawning a 3rd WebView2 process.
