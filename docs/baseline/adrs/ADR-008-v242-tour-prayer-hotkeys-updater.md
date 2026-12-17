# ADR-008: Interactive Guided Tour, Egyptian Dhuhr Parity, Desktop 4-Hotkey Toggle/Fullscreen & Multi-Platform Real-Time Updater (`v2.4.2`)

- **Status:** Accepted (`2026-12-17`)
- **Track:** `lane3-v242-ux-hotkeys-prayer-updater`
- **Target Version:** `v2.4.2` (`versionCode: 20402`)
- **Supersedes / Extends:** `ADR-002`, `ADR-004`, `ADR-005`, `ADR-006`, `ADR-007`

## Context

Daily cross-platform usage after `v2.4.1` exposed four coupled UX and platform-runtime flaws spanning Web, Tauri v2 Desktop, and Capacitor 8 Android:
1. New accounts launched a stripped 3-step blocking tour (`QUICK_TUTORIAL_STEPS`) instead of the full 9-step walkthrough, with pointer/keyboard locks, an unscoped localStorage key, and a vertical jump in `الآن`.
2. `adhan`'s `CalculationMethod.Egyptian()` applied a `+1m` Dhuhr padding (`11:52` vs official Egyptian Survey Authority `11:51`), while `NowPeriodPanel` hid non-zero period offsets (`+15m` Sunrise / `-10m` Dhuhr), causing apparent 9–10 minute timing discrepancies.
3. Desktop global hotkeys lacked repeat-press toggle semantics for `OpenNow` and `OpenOneGlance`, `OpenOneGlance` did not enforce fullscreen entry, there was no global Qadaa shortcut (`Ctrl+Alt+,`), and `buildGlobalShortcutFromEvent` rejected punctuation keys under Arabic/English keyboard layouts.
4. `use-bootstrap-sync.ts` overwrote client `appVersion` with server `/api/bootstrap` `app_version`, while `checkAppForUpdates` probed `/api/health` instead of calling real Tauri/Capacitor/Web updaters, producing false current-version labels and confusing messages while GitHub Actions CI was still building release packages.

## Decision

1. **Unified Interactive Non-Blocking Guided Tour (`[QF-013]`):**
   - Extract `TUTORIAL_STEPS` (9 steps strictly top-to-bottom per view) into `src/client/components/onboarding-tutorial-steps.ts`, retire `QUICK_TUTORIAL_STEPS`, scope dismissal storage to `mohasba.ui.tutorial-dismissed:<userId>`, and suppress auto-launch in `CompactNow`.
   - Render `.tutorial-overlay` with `pointer-events: none` (only `.tutorial-card` interactive with `role="region"`), remove `Tab` trap / capture blocker, attach `keydown` on `document` (bubble runs before `window`-level Desktop `Esc` handler), and add `[data-testid="tutorial-card"]` to `MODAL_OR_POPOVER_SELECTOR`.
2. **Egyptian Dhuhr Precision & Period Offset Clarity (`[QF-014]`):**
   - Zero `params.methodAdjustments.dhuhr = 0` strictly inside `case 'Egyptian'` of `buildCalculationParameters` in `src/domain/prayer-engine.ts` without altering other calculation methods or user `prayer_offsets`.
   - Surface non-zero period offsets via `describePeriodWindowOffsetsAr` in `NowPeriodPanel` alongside a quick `ضبط مواقيت الصلاة...` menu item navigating to `settings` (`rollover`).
3. **Desktop 4-Hotkey Toggle, Isolated Fullscreen One-Glance & Arabic Layout Support (`[QF-015]`–`[QF-017]`):**
   - Add `HotkeyAction::OpenQadaa` (`openQadaa`, default `Ctrl+Alt+,`, `Code::Comma` / `VK_OEM_COMMA`) with pure `DesktopHotkeysConfig` serde + legacy missing-key collision clearing strictly inside `load_prefs_from_disk`, parsed `Shortcut::from_str` validation & duplicate rejection in `hotkeys_rebind`, and physical `e.code` punctuation mapping + `dir="ltr"` BiDi isolation in `desktop-hotkeys-quick-cards.tsx`.
   - Add main-window-only synchronous command `window_report_view_context(authenticated, view, one_glance_active)` (`lib.rs`, `build.rs`, `permissions/main-commands.toml`), Rust-authoritative toggle helpers (`open_or_toggle_{now,one_glance,qadaa}_hotkey` with open-branch-only `queue_and_emit_desktop_action`), and `revert_forced_fullscreen_locked` invoked strictly inside `TransitionGuard` while visible before hiding/switching so `OpenOneGlance`'s forced fullscreen never leaks into `ToggleWindow` or triggers Win32 hidden-window `ShowWindow(SW_MAXIMIZE)`.
4. **Authoritative Local `APP_VERSION` & Real-Time Multi-Platform Updater (`[QF-018]`):**
   - Emit `X-Mohasba-App-Version: APP_VERSION` from `src/proxy.ts` on all `/api/*` responses (already CORS-exposed by `src/server/security/cors.ts:28`).
   - Keep `appVersion` strictly `APP_VERSION` across `MohasbaProvider`, `BellInbox`, and `SettingsView`; track reactive `serverVersion` separately via `client-update-bus.ts` (strict `^\d+\.\d+\.\d+$` validation + cached `AndroidUpdateCheckResult` broadcast).
   - Route `checkAppForUpdates` to real Tauri (`checkDesktopUpdatesNow(true)`), Capacitor (`checkAndroidApkUpdate()`), and Web PWA (`swRegistration.update()` + safe `applyWebPwaUpdate` attaching `controllerchange` before `SKIP_WAITING` and binding a `statechange` fallback on 4s `installing` timeout), with honest "CI building" messages when `serverVersion > APP_VERSION` precedes GitHub Release publication and a 10-minute per-version cooldown + `resolvedUpdateVersions` reactive background check in `AppShell`.

## Consequences

- **Positive:** Zero schema/DB migrations; `ntfy-section.tsx` remains strictly untouched (`0` diff); custom Desktop hotkey bindings survive upgrades seamlessly; users never see a false installed version or get trapped in stale Web PWA reload loops.
- **Trade-offs:** Adds one lightweight main-window-only Tauri IPC command (`window_report_view_context`) and one response header (`X-Mohasba-App-Version`) in `src/proxy.ts`, both strictly within existing security boundaries.
