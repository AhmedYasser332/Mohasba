# Architectural Mini-RFC & Design: v2.4.2 Guided Tour, Prayer Clarity, Desktop Hotkeys & Multi-Platform Updater

- **Triggered Tripwires:** `cross_cutting_blast`, `platform_native`
- **Baseline Reference:** `docs/baseline/system-map.md`, `docs/baseline/invariants.md`, `ADR-002`..`ADR-007`

## Architecture Options & Trade-Offs

### 1. Desktop Hotkey Toggle & Fullscreen State Coordination (`[QF-015]`, `[QF-016]`)
- **Option A (Chosen — Rust-Authoritative Window + Synced `ActiveViewContext`):**
  - Frontend pushes lightweight `(active_view, one_glance_active)` changes to Rust via synchronous main-window-only command `window_report_view_context`.
  - Rust evaluates toggle eligibility atomically on the main thread inside `TransitionGuard::try_acquire` using live OS `is_visible() && is_focused() && !is_minimized()`, `WindowMode`, `is_fullscreen()`, and `ActiveViewContext`.
  - **Pros:** Zero IPC round-trip flicker when hiding; deterministic lock ordering (`TransitionGuard` -> `prefs`/`active_view_context`, never holding mutexes across OS window calls); works even if the webview is throttled while hidden or busy; preserves all `ADR-004` single-transition invariants.
  - **Cons:** Requires registering one small command (`window_report_view_context`) in `lib.rs`, `build.rs`, and `permissions/main-commands.toml`.
- **Option B (Rejected — Frontend-Driven Toggle Decision):**
  - Rust always emits `DesktopAction` and waits for React to call `hide_main_to_tray`.
  - **Why Rejected:** Creates visible flash-open/flash-hide jitter on rapid double-presses, fails if the WebView is mid-hydration or unfocused during focus race, and splits fullscreen/geometry ownership across JS and Rust.

### 2. Multi-Platform Version & Real-Time Update Detection (`[QF-018]`)
- **Option A (Chosen — Local `APP_VERSION` + Reactive `serverVersion` Header Bus + Platform-Routed `checkAppForUpdates`):**
  - Keep `appVersion` in `MohasbaProvider` strictly equal to compiled `APP_VERSION` (`src/domain/changelog.ts`).
  - Track `serverVersion: string | null` separately, updated immediately on both `/api/bootstrap` AND any successful API response carrying `X-Mohasba-App-Version` in `src/client/api/api-client.ts` via a tiny `serverVersionBus` in `src/client/runtime/client-update-bus.ts`.
  - Route `checkAppForUpdates` (`src/client/runtime/update-checker.ts`) cleanly by runtime (`isTauriDesktopRuntime()` -> `checkDesktopUpdatesNow(true)`; `isCapacitorAndroidRuntime()` -> `checkAndroidApkUpdate()`; Web -> `swRegistration?.update()` + `/api/health`), passing `serverVersion` so native clients recognize "server deployed, release asset still building in CI".
  - **Pros:** Zero new backend endpoints or polling timers; genuinely real-time on the very next sync/log/focus API call; zero false current-version claims; zero WebSocket/SSE infra bloat.
  - **Cons:** Requires updating `MohasbaStoreTypes` and `BellInbox`/`SettingsView` consumers cleanly.
- **Option B (Rejected — Background Polling of GitHub Releases API Every Minute):**
  - **Why Rejected:** Hits GitHub's 60 req/hr unauthenticated IP rate limit quickly for shared NAT/home users and burns battery on Android.

### 3. Interactive Guided Tour (`[QF-013]`)
- **Option A (Chosen — Modular Non-Blocking Spotlight Coachmark):**
  - Extract static 9-step metadata into `src/client/components/onboarding-tutorial-steps.ts` to stay well under the `600` LOC soft cap (`onboarding-tutorial.tsx` is currently 841 LOC!).
  - Replace full-screen blocking overlay with a `pointer-events: none` spotlight ring (`box-shadow` halo or positioned highlight outline) plus a `pointer-events: auto` floating card (`position: fixed`, viewport-clamped, draggable/non-obscuring bottom sheet on `< 640px`).
  - Remove `Tab` focus trap and capture-phase `keydown` blocker; keep `Esc` dismiss and `←`/`→` navigation only when focus is not inside an editable input.
  - Scope localStorage dismissal key to `userId` (`mohasba.ui.tutorial-dismissed:<userId>`), and gate auto-open on `!isCompactNow && settings.onboarding_completed && !settings.tutorial_completed_at`.
  - **Pros:** Truly interactive click-through UX; shrinks monolith `onboarding-tutorial.tsx` below 450 LOC; preserves E2E testability (`data-testid="tutorial-card"`, `tutorial-next-btn`, `tutorial-skip-btn`).
- **Option B (Rejected — Third-Party Tour Library such as Shepherd.js / Driver.js):**
  - **Why Rejected:** Adds bundle bloat to Vite native builds, struggles with Arabic RTL + sticky table layouts, and duplicates positioning/state logic already wired into `AppShell`.

### 4. Prayer Timing Precision (`[QF-014]`)
- **Option A (Chosen — Exact `Egyptian` Dhuhr Alignment + Period Offset Clarity):**
  - Set `params.methodAdjustments.dhuhr = 0` strictly in `case 'Egyptian'` of `buildCalculationParameters` (`src/domain/prayer-engine.ts`), eliminating `adhan`'s spurious `+1 min` padding vs the Egyptian General Authority of Survey official timetable (`11:51` on 2026-12-16).
  - Add pure helper `formatPeriodOffsetHintAr(period, prayers, ianaTimezone)` (under `src/client/utils/` or `src/domain/`) used by `NowPeriodPanel` to display a clean subtle tooltip + compact inline hint when `start_offset_min !== 0 || end_offset_min !== 0`, plus a `ضبط مواقيت الصلاة` menu item in the period `⋮` dropdown.
  - **Pros:** Zero schema changes, zero breakage for users on other methods or custom `prayer_offsets`, solves both the 1-minute Dhuhr discrepancy and the 9-minute offset confusion simultaneously.
- **Option B (Rejected — Removing `-10 min` Default Offset from `LEVEL_1..3` Morning Period):**
  - **Why Rejected:** Ending Duha/Morning 10 minutes before Dhuhr reflects the fiqh prohibited zenith period (وقت النهي قبل الزوال) and would not fix existing users' DB periods anyway.

## Chosen Design & Migration / Rollback Plan

### Component & Module Blueprint

1. **Guided Tour (`[QF-013]`):**
   - **New:** `src/client/components/onboarding-tutorial-steps.ts` (~220 LOC) — unified 9-step `TUTORIAL_STEPS` array strictly matching top-to-bottom DOM order (`now-period-strip` -> `now-period-header` -> `now-bulk-actions` -> `now-logging` -> `week-grid` -> `week-one-glance` -> `qadaa-list` -> `analytics-summary` -> `settings-hub`), rich Arabic descriptions, and interactive `actionHint`.
   - **Modified:** `src/client/components/onboarding-tutorial.tsx` (refactored to ~380 LOC) — receives `isCompactNow` prop from `AppShell`, gates auto-launch on `Boolean(currentUser?.id) && !isCompactNow && settings.onboarding_completed && !settings.tutorial_completed_at`, scopes localStorage dismissal key by `currentUser.id`, renders click-through spotlight (`pointer-events: none`) + smart-positioned `.tutorial-card` with `role="region"` and `aria-label` (never `role="dialog"`/`aria-modal`), removes `Tab` trap / keyboard lock, attaches its `keydown` listener on `document` (running before `window`-level `useDesktopWindowControls`, which also includes `[data-testid="tutorial-card"]` in `MODAL_OR_POPOVER_SELECTOR`), guards `Esc` against open `[role="dialog"], [aria-modal="true"]` and editable inputs (calling `preventDefault` + `stopPropagation` + `stopImmediatePropagation`), and respects `isEditableElement` for arrow keys.
   - **Modified:** `src/app/ux-tutorial.css` — `.tutorial-overlay { pointer-events: none; background: transparent; }`, subtle non-blocking `.tutorial-spotlight-ring` (`pointer-events: none`), elevated `.tutorial-card { pointer-events: auto; }`, and mobile `360px` bottom-docked layout with `>= 44px` buttons and `0px` horizontal overflow.

2. **Prayer Timing Precision & Clarity (`[QF-014]`):**
   - **Modified:** `src/domain/prayer-engine.ts` — in `buildCalculationParameters`, set `params.methodAdjustments.dhuhr = 0;` strictly inside `case 'Egyptian'`.
   - **Modified:** `src/client/components/views/now-view/now-period-panel.tsx` (and small pure helper `describePeriodWindowOffsetsAr` formatting anchor instants from the already-offset `prayers` object via the app's localized `formatInstant12hAr` / `formatHhmmInTz` helper — zero hardcoded English `AM/PM`) — when `period.side === 'TIME_BOUND'` and `(period.start_offset_min !== 0 || period.end_offset_min !== 0)`, display a compact muted hint / tooltip on `.window-time-meta` showing anchor & offset and add `ضبط مواقيت الصلاة` shortcut to the period `⋮` menu (navigates to `settings`, section `rollover`).

3. **Desktop Hotkeys, Toggle, Fullscreen & Arabic `,` (`[QF-015]`, `[QF-016]`, `[QF-017]`):**
   - **Modified Rust (`src-tauri/src/`):**
     - `prefs.rs`: Keep `DesktopHotkeysConfig` deserialization pure with `#[serde(default = "default_open_qadaa_hotkey")] pub open_qadaa: Option<String>` (`Some("Ctrl+Alt+,".to_string())`); inside `load_prefs_from_disk`, inspect raw `serde_json::Value` (`hotkeys.get("openQadaa").is_none()`) and clear the defaulted `open_qadaa` to `None` ONLY if its parsed `Shortcut` collides with `toggle_window`/`open_now`/`open_one_glance`; add `ActiveViewContext { authenticated: bool, view: String, one_glance_active: bool }` (`Mutex<ActiveViewContext>`) and `one_glance_forced_fullscreen: AtomicBool` to `AppDesktopState`.
     - `hotkeys.rs`: Add `HotkeyAction::OpenQadaa` to `HotkeyAction::ALL`, `slot_name() => "openQadaa"`, `config_slot`, `normalize_hotkeys_config`, and `dispatch_hotkey_action`. In `hotkeys_rebind`, parse all non-empty bindings via `Shortcut::from_str` first (returning an Arabic validation error on malformed input) and deduplicate by parsed `Shortcut` equality (catching aliases like `Ctrl+Alt+,` vs `Ctrl+Alt+Comma`). Add unit test asserting `Shortcut::from_str` accepts all 11 TS-mapped punctuation keys (`Comma`, `Period`, etc.).
     - `window_controls.rs`:
       - Add `window_report_view_context(app, window, state, authenticated: bool, view: String, one_glance_active: bool)` (synchronous, `ensure_main_window`): updates `active_view_context`; if `one_glance_active` transitions `true -> false` while visible and `one_glance_forced_fullscreen.load(Ordering::SeqCst)` is true, acquires `TransitionGuard::try_acquire` first (scheduling a `run_on_main_thread` retry if busy), THEN calls `revert_forced_fullscreen_locked`.
       - Centralize `revert_forced_fullscreen_locked(_guard, app, window, state)` helper (always called *inside* `TransitionGuard` while visible *before* any `window.hide()`, NEVER while hidden, swaps `one_glance_forced_fullscreen` strictly inside the guard, calls `set_fullscreen(false)`, builds `DesktopWindowState` with explicit `snapshot.is_fullscreen = false`, and emits `EVENT_WINDOW_STATE_CHANGED`). Invoke it in: `OpenOneGlance` toggle-hide, `ToggleWindow` hide, `OpenNow` (Full branch only) & `OpenQadaa` toggle-hide/open transitions, `open_full_main` (`Full` branch now guarded by `TransitionGuard`), `open_now_stateful` (`Full` branch now guarded by `TransitionGuard`), and `CloseRequested` close-to-tray. Inside `enter_compact_now_locked`, keep line 195 intact and clear `one_glance_forced_fullscreen.store(false, Ordering::SeqCst)` alongside line 204 `set_fullscreen(false)` (do NOT pre-revert before calling `enter_compact_now_locked`).
       - Implement `open_or_toggle_now_hotkey`, `open_or_toggle_one_glance_hotkey`, `open_or_toggle_qadaa_hotkey` on the main thread inside `TransitionGuard::try_acquire`: move `queue_and_emit_desktop_action` strictly inside the **open** branch (never on toggle-hide), gate toggle-hide on `authenticated == true`, flush geometry (`flush_visible_geometry_sync`) on toggle-hide ONLY when hiding from non-fullscreen `Full` or `CompactNow` (never after reverting forced fullscreen), and when `OpenOneGlance` enters fullscreen set `one_glance_forced_fullscreen = !was_fs` and emit `DesktopWindowState` with explicit `snapshot.is_fullscreen = true`.
       - `window_toggle_fullscreen` (`F11`) and `window_handle_escape` (`Esc`) clear `one_glance_forced_fullscreen.store(false)`.
     - `tray.rs`: Add `tray_open_qadaa` menu item (`فتح القضاء`), update `show_and_focus_main` to guard `maximize()` behind `!window.is_fullscreen().unwrap_or(false)`, and update `toggle_main_window` to call `revert_forced_fullscreen_if_visible` before hiding when `one_glance_forced_fullscreen` is active.
     - `lib.rs`, `build.rs`, `permissions/main-commands.toml`: Register `window_report_view_context` (`allow-window-report-view-context`), and call `revert_forced_fullscreen_if_visible` in `WindowEvent::CloseRequested` close-to-tray path.
   - **Modified TypeScript (`src/client/`):**
     - `runtime/tauri/tauri-desktop-prefs.ts`: Add `openQadaa: string | null` to `DesktopHotkeysConfig` & `DEFAULT_DESKTOP_PREFS`, `'open_qadaa'` to `DesktopAction['kind']`.
     - `runtime/tauri/tauri-window-controls.ts`: Add `reportDesktopViewContext(authenticated, view, oneGlanceActive)`.
     - `components/shell/desktop-runtime-bridge.tsx`: Handle `action.kind === 'open_qadaa'` (exit CompactNow if active, disable OneGlance, navigate to `'qadaa'`).
     - `components/shell/use-desktop-window-controls.ts` & `app-shell.tsx`: Call `reportDesktopViewContext(showWorkspaceViews, activeView, oneGlanceMode)` in a single `useEffect([showWorkspaceViews, activeView, oneGlanceMode])` in Tauri Desktop.
     - `components/settings/desktop-hotkeys-quick-cards.tsx`: Add 4th slot `openQadaa` (`فتح القضاء`, default `Ctrl+Alt+,`), wrap all shortcut chips/labels in `dir="ltr"` + `unicode-bidi: isolate` (preventing Arabic BiDi reversal `,Ctrl+Alt+`), and upgrade `buildGlobalShortcutFromEvent` to map physical `e.code` punctuation keys (`Comma` -> `','`, `Period` -> `'.'`, `Slash` -> `'/'`, `Semicolon` -> `';'`, `Quote` -> `"'"`, `BracketLeft` -> `'['`, `BracketRight` -> `']'`, `Minus` -> `'-'`, `Equal` -> `'='`, `Backquote` -> `` '`' ``, `Backslash` -> `'\\'`) regardless of Arabic/English OS layout.
     - `components/shell/shortcuts-help-dialog.tsx`: Display the 4th global shortcut (`openQadaa`) cleanly with `dir="ltr"` isolation in the Desktop global shortcuts section.

4. **Multi-Platform Authoritative Version & Real-Time Updater (`[QF-018]`):**
   - **Modified Server (`src/proxy.ts`):** Emit `res.headers.set('X-Mohasba-App-Version', APP_VERSION)` on all `/api/*` responses (`src/server/security/cors.ts:28` already exposes `X-Mohasba-App-Version` in `Access-Control-Expose-Headers`), verified by a `200 OK` unit test.
   - **Modified:** `src/client/runtime/client-update-bus.ts` — add strict-SemVer-validated `emitServerVersionDetected(version: string)` / `onServerVersionDetected(listener)` + `emitAndroidUpdateResult(result)` / `getLastAndroidUpdateResult()` / `onAndroidUpdateResult(listener)` (sharing resolved `AndroidUpdateCheckResult` with zero duplicate GitHub fetches).
   - **Modified:** `src/client/api/api-client.ts` — whenever any HTTP response carries `X-Mohasba-App-Version`, call `emitServerVersionDetected(headerApp)`.
   - **Modified:** `src/client/store/{mohasba-store-types,mohasba-provider,use-bootstrap-sync}.ts` — keep `appVersion` strictly `APP_VERSION`; add `serverVersion: string | null` updated from `/api/bootstrap` `app_version` and `onServerVersionDetected`; remove `setAppVersion(effectivePayload.app_version ...)` overwrites!
   - **Modified:** `src/client/runtime/update-checker.ts` — rewrite `checkAppForUpdates({ swUpdateAvailable, swRegistration, serverVersion })` to dispatch to:
     - Tauri Desktop: `checkDesktopUpdatesNow(true)` -> returns accurate status (`available`/`downloading`/`ready` vs `up_to_date` + `serverVersion > APP_VERSION` CI-building message vs `unsupported_package` vs `error`).
     - Capacitor Android: `checkAndroidApkUpdate()` -> broadcasts resolved `AndroidUpdateCheckResult` on `client-update-bus.ts` and returns accurate status (`updateAvailable` vs `upToDate` + `serverVersion > APP_VERSION` CI-building message vs `play` flavor guidance vs `error`).
     - Web PWA: awaits `swRegistration?.update()`, checks `/api/health`, and provides safe SW activation helper (`applyWebPwaUpdate`: attaches `navigator.serviceWorker.addEventListener('controllerchange', ..., { once: true })` with a `reloading` boolean guard *before* calling `waiting.postMessage({ type: 'SKIP_WAITING' })`; if `installing` exists, waits up to 4s for `waiting`, and on 4s timeout while `installing` is still active returns a non-error `"جارٍ تحميل ملفات التحديث..."` status while binding a `statechange` completion listener to activate on `installed`; performs direct `location.reload()` strictly when `!navigator.serviceWorker?.controller`).
   - **Modified:** `src/client/components/app-shell.tsx` — add throttled reactive `useEffect` on `serverVersion` guarded by a per-version `Map<string, number>` (10-minute cooldown) + `resolvedUpdateVersions: Set<string>` (halts auto-rechecks only once a downloadable release is actually found, so long-running Desktop/Android tray sessions automatically pick up finished CI builds without spamming GitHub API): when `compareSemver(serverVersion, APP_VERSION) > 0`, automatically invoke `swRegistration?.update()` on Web, `checkDesktopUpdatesNow(false)` on Desktop, or `checkAndroidApkUpdate()` (caching result on bus) on Android (`github` flavor), AND wire `handleCheckForUpdates` to pass `{ swUpdateAvailable, swRegistration, serverVersion }`.
   - **Modified:** `src/client/components/{bell-inbox,views/settings-view,settings/desktop-updates-card,settings/android/android-updates-card}.tsx` — always show local `APP_VERSION` as `الإصدار الحالي`; when `serverVersion > APP_VERSION`, show a non-misleading companion pill (`الخادم vX.Y.Z`) or "جارٍ تجهيز حزمة التحديث" hint; subscribe `AndroidUpdatesCard` to `onAndroidUpdateResult`; on Web, wire the update action to safe `applyWebPwaUpdate`.

### Migration & Rollback Plan
- **Database Migration:** None (`0` SQL changes, `0` schema/RPC changes).
- **Preferences Migration:** `desktop_prefs.json` deserializes old v2.3.x–v2.4.1 configs safely via `#[serde(default)]` (`open_qadaa` defaults to `Some("Ctrl+Alt+,")` while preserving all custom `toggleWindow`/`openNow`/`openOneGlance` bindings). LocalStorage `mohasba.ui.tutorial-dismissed` legacy key is left untouched; new per-user key `mohasba.ui.tutorial-dismissed:<userId>` works alongside `settings.tutorial_completed_at`.
- **Rollback Path:** Pure application-layer release (`git revert` + redeploy Docker Staging/Prod + bump patch release `v2.4.3` if needed; never force-move published `v2.4.2` tag).

## Research & Evidence

- `src/client/components/onboarding-tutorial.tsx:1-841` & `src/app/ux-tutorial.css:1-120` — verified `openTour('quick')` 3-step auto-open split, unscoped `TUTORIAL_DISMISSED_KEY`, blocking `.tutorial-overlay` (`pointer-events: auto`), `Tab` trap, and vertical step bounce in `الآن`.
- `node_modules/adhan/lib/cjs/CalculationMethod.js:24-28` & `src/domain/prayer-engine.ts:1-200` — verified `CalculationMethod.Egyptian()` adds `methodAdjustments.dhuhr = 1` causing Cairo Dhuhr `11:52` vs official `11:51` on 2026-12-16; `src/domain/templates.ts` confirms `morning` period uses `start_offset_min: 15`, `end_offset_min: -10`.
- `src-tauri/src/{hotkeys,prefs,window_controls,tray,lib}.rs`, `src-tauri/build.rs`, `src-tauri/permissions/main-commands.toml` — verified `TransitionGuard::try_acquire` lock ordering, `DesktopHotkeysConfig` serde defaults, and `MAIN_COMMANDS` manifest requirement.
- `global-hotkey-0.8.0/src/hotkey.rs` & `windows/mod.rs:243` — verified `"COMMA" | "," => Code::Comma => VK_OEM_COMMA` (physical scan/virtual key independent of Arabic/English OS input language).
- `src/client/store/use-bootstrap-sync.ts:626,660`, `src/client/components/bell-inbox.tsx:155`, `src/client/components/views/settings-view.tsx:528`, `src/client/runtime/update-checker.ts:1-85` — verified server `app_version` overwrite bug and `/api/health`-only update check.
- `.github/workflows/desktop-release.yml:23-101,450-561` — verified 5-way version + `versionCode` preflight check and `make_latest: 'true'` release publication semantics.
- Existing ADRs: `docs/baseline/adrs/ADR-002-tauri-v2-desktop-v23.md`, `ADR-004-desktop-ergonomics-compact-now-and-brand-icon.md`, `ADR-005-compact-now-ergonomics-and-non-blocking-toast-ux.md`, `ADR-006-v24-android-capacitor-app.md`, `ADR-007-v241-android-shell-and-widget-previews.md`.

## Planned ADR

- Target file: `docs/baseline/adrs/ADR-008-v242-tour-prayer-hotkeys-updater.md`
