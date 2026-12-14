# ADR-002: Tauri v2 Standalone Desktop App, Rust Offline Alarm Daemon & Signed Updater (`v2.3.0`)

- **Status:** Accepted (`2026-12-14`, Track `lane3-v23-tauri-desktop`)
- **Version:** `v2.3.0` (`MIN_CLIENT_VERSION = '2.2.0'`)
- **Builds Upon:** [ADR-001: Shared Native Foundation (`v2.2.0`)](ADR-001-shared-native-foundation-v22.md)
- **Design & Spec:** [proposal.md](../../changes/archive/2026-12-14-v23-tauri-desktop/proposal.md), [design.md](../../changes/archive/2026-12-14-v23-tauri-desktop/design.md), [delta-spec.md](../../changes/archive/2026-12-14-v23-tauri-desktop/delta-spec.md), [tasks.md](../../changes/archive/2026-12-14-v23-tauri-desktop/tasks.md)

---

## Context

With `v2.2.0`'s shared native foundation in place (`dist-native/` Vite 7 bundle, Dual-Mode Bearer Auth, Server-Mediated Native PKCE OAuth, and deterministic pure-TS 14-day scheduler), Mohasba Tracker needed a lightweight, offline-first **standalone Desktop app (Windows primary, Linux AppImage/deb, macOS DMG best-effort)** that:
1. Delivers reliable prayer-anchored and custom alarms offline in the background even when the main window is closed to System Tray.
2. Prevents multi-device alarm spam across Desktop and Mobile via 3-layer filtering (`target_devices`, OS user presence/idle/lock detection, and per-device `alarm -> gentle` downgrade).
3. Makes daily accountability logging effortless from anywhere via customizable Global Hotkeys (`Ctrl+Alt+M/N/G`) and `NowView` keyboard ergonomics (`↑/↓`, RTL `←/→`, `1/Space/2/3/4/X`, `Alt+M`, `Alt+A`).
4. Keeps `ntfy-section.tsx` and `/api/cron/tick` `ntfy` paths 100% untouched until `v2.5`, and enforces zero music/melodic audio.

---

## Decisions Made

1. **Additive Alarm Controls (`0015_v23_alarm_controls.sql`) & Shared Domain Updates:**
   - Added `target_devices` (`all | desktop | mobile`, default `'all'`), `max_snoozes` (`0..10 | NULL`, default `3`), and `follow_up_check_min` (`3..30 | NULL`, default `NULL`) to `public.alarm_rules` with rollback-safe column CHECKs independent of `alert_style`.
   - Updated single-overload `create_alarm_rule_atomic` and `upsert_import_entities_atomic` (`SECURITY INVOKER`, `SET search_path = ''`, `service_role`-only `EXECUTE`), server normalizers/CRUD/export/import, and `AlarmRuleDialog`.
   - Extracted `computeCompletedPeriodKeys` (explicit positive suppression including `${islamicDate}:__nightly_digest__`) and `computeTrayPeriodWindows` (14-day horizon including `MIDNIGHT` rollover) in `src/domain/scheduler/native-runtime-helpers.ts`.
   - Added customizable `now_bulk_mosque` (`Alt+M`) and `now_bulk_period` (`Alt+A`) shortcuts and roving keyboard ergonomics in `src/client/components/views/now-view/use-now-keyboard.ts`.

2. **Tauri v2 Shell, Least-Privilege ACLs, OS Keyring & Loopback PKCE OAuth (`src-tauri/`):**
   - Pinned `useHttpsScheme: false` and `visible: false` on both `main` and `alarm-popup` windows (`focus: false` on `alarm-popup`), map-syntax `bundle.resources` for the 12 bundled CC0 natural `.wav` files, and `createUpdaterArtifacts: false` in base `tauri.conf.json` (enabled only via `tauri.release.conf.json` in CI).
   - Enforced split least-privilege capabilities (`capabilities/default.json` + `permissions/main-commands.toml`, `capabilities/alarm-popup.json` + `permissions/alarm-popup-commands.toml` with zero hide/set-focus/keyring/updater permissions) backed by `AppManifest::commands` in `build.rs` and runtime window-label defense-in-depth (`ensure_main_window` / `ensure_alarm_popup_window`).
   - Built per-origin SHA-256-scoped OS Keyring storage (`keyring_store.rs` with `spawn_blocking`, bounded probe timeout, real write→read→delete sentinel probe, Fail-Closed RAM fallback notice) and `127.0.0.1:0` loopback PKCE OAuth (`oauth_loopback.rs` with strict `accounts.google.com/o/oauth2/` validation, `/favicon.ico` resilience, and full header drain to prevent Windows Winsock TCP RST).
   - Implemented single-instance focus handoff (`tauri_plugin_single_instance` first), debounced multi-monitor window geometry persistence (`window_state.rs`), Arabic dynamic System Tray (`tray.rs`), and 3 customizable Global Hotkeys with atomic conflict rollback (`hotkeys.rs`).

3. **Rust Offline Alarm Daemon, OS Presence, `rodio` Audio & Mini Alarm Popup (`src-tauri/src/scheduler/`):**
   - Built a 1-second UTC wall-clock daemon with lock-ordered FIFO atomic disk persistence (`fs_atomic.rs` with Win32 sharing-violation retry) and serialized effect dispatch, monotonic `session_epoch` + `server_origin` + `user_id` isolation, pre-swap old-snapshot grace evaluation, 15-minute sleep/wake consolidation, positive `completedPeriodKeys` suppression (including active ringing queue), 60s `mohasba://pre-fire-refresh`, and Rust-driven 60s follow-up re-alert.
   - Sampled OS user presence strictly outside `core.lock()` via `spawn_blocking` only when `ActiveOnly` and a candidate is due (Win32 `wrapping_sub` + `HDESK` `Drop` guard, macOS `CGEventSource` + `CGSessionCopyCurrentDictionary`, Linux `dbus-send --reply-timeout=1000`).
   - Dedicated `rodio 0.20` audio worker acquiring `OutputStream::try_default()` lazily and dropping immediately on finish/stop/180s cap, static 12-sound allowlist + strict `'silent'` no-op + validated `custom_local` audio (`<= 5 MiB`, magic bytes + real decode).
   - Built lightweight second Vite entry `src/native-app/alarm-popup.html` + `alarm-popup-main.tsx` (`420x340`, non-activating `SW_SHOWNOACTIVATE`, off-main-thread window recreation to prevent WebView2 deadlocks, `750ms` key-press guard, zero autofocus, `instance_id` TOCTOU verification, Rust-authoritative `maxSnoozes` & `deepLinkUrl`).
   - Kept `app-shell.tsx` (`847` LOC) clean via headless `<DesktopRuntimeBridge />`, extracted `settings-nav-config.tsx` shrinking `settings-view.tsx` (`665` LOC), and built modular `DesktopSection` + `DesktopHotkeysQuickCards` + `DesktopUpdatesCard`.

4. **Signed Background Auto-Updater & CI Release Pipeline (`src-tauri/src/updater.rs`, `.github/workflows/desktop-release.yml`):**
   - Unconditional cold-start `staged-update.bin` cleanup, disk-staged SHA-256 re-verification before `install()`, Linux `APPIMAGE` guard, bounded `1.5s` `mohasba://prepare-quit` IndexedDB write-barrier handshake (`flushPendingIdbTransactions` explicitly allowing durable paused `426` outbox rows), re-entrant `quit_or_install_in_progress` + `try_lock` Quit safety, main-thread tray teardown with failure rollback, Windows NSIS explicit click install + macOS/Linux AppImage silent Quit install, `RunEvent::ExitRequested` `Cmd+Q` interception, `DesktopUpdateBanner`, and `ClientUpdateModal` (`426`) native updater integration.
   - Added `.github/workflows/desktop-release.yml` with 4-way version parity + pubkey pre-flight, single draft release creation (`releaseId` + `tagName`, failing if release is already published), serialized `latest.json` publishing (`max-parallel: 1`), and documented unsigned SmartScreen/Gatekeeper + patch-SemVer rollback runbook in `README.md`.

---

## Verification Evidence (`v2.3.0`)

- **Static, Unit & Builds:**
  - `npx tsc --noEmit` (0 errors), `npm run typecheck:native` (0 errors), `npx eslint --max-warnings 0 src tests` (0 errors/warnings).
  - `npm run test:unit`: `57/57` test files, `340/340` tests PASS.
  - `npm run build` (Next.js standalone + SW manifest) PASS; `npm run build:native` (Vite multi-entry `index.html` + `alarm-popup.html`) PASS.
  - `cargo test`: `29/29` Rust unit tests PASS; `cargo clippy --all-targets -- -D warnings`: `0` warnings.
  - `npm run tauri build -- --bundles nsis`: Local Windows NSIS `.exe` installer built cleanly (`src-tauri/target/release/bundle/nsis/Mohasba_2.3.0_x64-setup.exe`).
- **Air-Gapped Playwright Visual QA:** `10/10` screenshots PASS (`v23-visual-qa/01..10`) across Mini Alarm Popup (`420x340` Light/Dark/Follow-Up/Capped, zero clipped buttons), Desktop `1440x900 @ 125% DPI` Light/Dark (`DesktopUpdateBanner`, `NowView` keyboard focus, `DesktopSection`, `AlarmRuleDialog`), and Mobile `360x780 @ 130%` (`0px` horizontal overflow across all 10 views).
- **Adaptive Saturation Reviews (`gemini-4-neon-high`, Pass 1 Neutral → Pass 2+ Bashmohandes Mazen `/anti-inbitah`):**
  - Phase 1: `v23-p1-neon-1` → `v23-p1-neon-2` → `v23-p1-neon-3` (saturated).
  - Phase 2: `v23-p2-neon-1` → `v23-p2-neon-2` → `v23-p2-neon-3` (saturated).
  - Phase 3: `v23-p3-neon-1` → `v23-p3-neon-2` → `v23-p3-neon-3` (saturated).
  - Phase 4: `v23-p4-neon-1b` → `v23-p4-neon-2` → `v23-p4-neon-3` (saturated).
- **Non-Goal Invariant:** `0` modifications to `src/client/components/settings/ntfy-section.tsx` and `src/app/api/cron/tick`.

---

## Consequences & Next Tracks

- Ready for **Lane 3 (`v2.4` — Capacitor 8 Android + Jetpack Glance Widget)** consuming the identical `dist-native/`, Dual-Mode Auth, `0015` multi-device alarm controls (`target_devices`, `max_snoozes`, `follow_up_check_min`), and `buildNativeSchedulerSnapshot(deviceClass: 'mobile')`.
- After `v2.3` Desktop and `v2.4` Android stabilize in daily use, `v2.5` retires `ntfy-section.tsx` and server `ntfy` dispatch.
