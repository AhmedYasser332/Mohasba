# Delta Spec: v2.3 Tauri v2 Desktop App

- **Track ID:** `lane3-v23-tauri-desktop`
- **Baseline:** `v2.2.0` → **Target:** `v2.3.0` (`MIN_CLIENT_VERSION` stays `2.2.0`)

---

## ADDED Behavior

### 1. Native Desktop Shell (`src-tauri/`) & Packaging
- **Tauri v2 App (`me.medolingo.mohasba.desktop`):** Wraps the existing Vite 7 `dist-native/` bundle (`vite.config.ts`) as a native desktop application targeting Windows (`NSIS` per-user `.exe`), Linux (`.AppImage`, `.deb`), and macOS (`.dmg` universal best-effort).
- **Multi-Window Architecture with Split Least-Privilege Capabilities:**
  - `main` window (`visible: false` at creation, `useHttpsScheme: false` explicitly pinned on both windows so WebView origin `http://tauri.localhost` never drifts across Tauri updates and silently wipes IndexedDB/outbox; shown in `setup()` only after bounds validation when `--hidden` is absent to prevent Windows login flash): Primary Mohasba RTL workspace; persists `(x, y, width, height, maximized)` validated against active monitor bounds on boot; `tauri-plugin-single-instance` registered **first** in `tauri::Builder` so re-launches focus/restore existing `main` without spinning duplicate schedulers.
  - `alarm-popup` window (`src/native-app/alarm-popup.html`, `visible: false`, `useHttpsScheme: false`, `focus: false` at creation): Dedicated lightweight Always-on-Top **non-activating** RTL Mini Alarm Popup (`~420×270px`, `decorations: false`, theme-synced via `theme` in `desktop-prefs.json` returned with `get_active_alarm`). Opens without stealing keyboard focus (`SW_SHOWNOACTIVATE` on Windows), never autofocuses any button, and enforces a `750ms` key-input guard after showing so active typing cannot accidentally dismiss an alarm. Intercepts `WindowEvent::CloseRequested` (`Alt+F4`) to prevent window destruction (routing to dismiss + queue advance) with lazy recreation fallback. Granted **only** `core:event:allow-listen`, `core:event:allow-unlisten`, and explicit `"allow-*"` permissions for the 5 alarm-popup commands (**NO** `core:window:allow-hide` or `core:window:allow-set-focus` — all visibility transitions are owned exclusively by Rust, with an invariant re-showing the popup if the active slot is occupied while hidden); every privileged Rust command enforces `window.label() == "main"` (plus `build.rs` `AppManifest::commands` with explicit `"allow-*"` grants in `capabilities/default.json`).
- **System Tray & Background Lifecycle:**
  - Closing `main` (`X`) hides it to the System Tray by default (configurable in Desktop Settings to quit immediately).
  - Tray icon displays tooltip + dynamic Arabic context menu: current period & remaining count (refreshed dynamically in Rust across prayer boundaries using synced period window timestamps even while `main` stays minimized in Tray), **فتح جدول المحاسبة**, **فتح «الآن»**, **منبّه سريع ▸** (`10 / 15 / 20 / 30 / 45 / 60` دقيقة + cancel active quick alarm), **إسكات المنبهات لمدة ساعة** (shows remaining mute time when active), and **خروج نهائي (Quit)**.
  - Left-clicking the Tray icon restores and focuses `main`.
  - **Autostart (`tauri-plugin-autostart`):** Disabled by default; user-configurable toggle plus **"بدء مخفي في شريط المهام (Tray)"**. Uses a constant sentinel flag `--autostart` in `tauri_plugin_autostart::init(...)`, and `setup()` keeps `main` hidden iff `--hidden` is passed OR (`--autostart` is present AND `desktop_prefs.autostart_hidden == true`), so toggling `autostartHidden` at runtime takes effect immediately without rewriting OS Registry/LaunchAgent entries.
- **Brand Assets & CI/CD:**
  - `scripts/generate-tauri-icons.mjs` generates `.ico`, `.icns`, PNG sizes, and Tray icons from `public/icons/icon-512.png`.
  - `.github/workflows/desktop-release.yml` builds signed updater artifacts (`latest.json` + `.sig`) and installers across Windows, Ubuntu 22.04, and macOS via `tauri-apps/tauri-action@v0`.

### 2. OS Keyring Token Storage & Loopback PKCE Google OAuth
- **OS Keyring Adapter (`src-tauri/src/keyring_store.rs` + `src/client/runtime/tauri/tauri-token-storage.ts`):**
  - Registers via `registerNativeTokenStorage(...)` before `MohasbaProvider` mounts in `src/native-app/main.tsx`.
  - Uses `keyring` v3 (`windows-native`, `apple-native`, and Linux `sync-secret-service` + `crypto-rust`), executed strictly inside `async fn` + `tokio::task::spawn_blocking` (with bounded Linux probe timeout) so D-Bus/OS vault calls never block the Tauri UI thread. Startup probe performs a real write → read-back → delete round-trip on a sentinel key AND asserts in non-test builds that the resolved backend is NOT `keyring`'s silent in-memory mock store.
  - Normalizes `server_origin` inside Rust via `url::Url` and stores `{ token, device_id }` scoped by `sha256(normalized_server_origin)` under service `me.medolingo.mohasba.desktop` so switching between Staging (`test.medolingo.me`) and Production (`mohasba.medolingo.me`) never leaks or overwrites tokens. `src/client/runtime/token-storage.ts` keys its in-memory cache by normalized `server_origin` and exposes `invalidateStoredTokenCache()`, invoked synchronously on every `server_origin` switch (`server-config.ts` calls `invalidateStoredTokenCache()` instead of deleting the previous server's keyring entry).
  - **Fail-Closed Linux Fallback:** When no D-Bus Secret Service daemon is available, Rust returns `{ available: false }`; the client keeps tokens strictly in process RAM for the current session (never disk/`localStorage`/IDB) and surfaces a non-dismissible security notice in Desktop Settings & AuthGate.
- **Loopback Native PKCE Google OAuth (`src-tauri/src/oauth_loopback.rs` + `src/client/runtime/tauri/tauri-oauth-bridge.ts`):**
  - Registers via `registerNativeOAuthBridge(...)` at Tauri boot so Google Sign-In, Link Google, and Google Re-Auth buttons activate automatically in `AuthGate` and `AccountSecuritySection`. `NativeOAuthBridge.startGoogleOAuth` in `src/client/runtime/native-oauth-bridge.ts` is extended to return `{ ok, errorMessage?, pendingToken?, googleEmail? }` so `AuthGate` transitions cleanly to the invite-code completion step (`/api/auth/native/google/complete`) for new Google signups.
  - Binds an ephemeral local TCP listener on `127.0.0.1:0`, constructs `http://127.0.0.1:<port>/oauth/callback` (accepted by `v2.2`'s `LOOPBACK_REDIRECT_REGEX`), generates PKCE S256 `code_verifier`/`code_challenge`, calls `/api/auth/native/google/start`, validates the authorize URL host (`accounts.google.com`) in Rust before opening it in the system browser, enforces single-active-flow replacement (cancelling any superseded listener), applies `3s` socket read timeout + `8 KiB` header cap (ignoring `/favicon.ico` and browser pre-connect sockets until a request carries `ticket`, `pending_token`, or `error`, within a hard 10-minute flow timeout), returns an RTL Arabic completion HTML page (`Connection: close`, clean flush, `Cache-Control: no-store`, strict CSP), focuses `main`, and finishes `/api/auth/native/google/exchange` (or hands `pending_token` to the invite-code step for `/api/auth/native/google/complete`).

### 3. Rust Offline Wall-Clock Alarm Daemon, Presence Detection & `rodio` Audio
- **Offline Snapshot Bridge (`src/client/runtime/tauri/tauri-scheduler-bridge.ts`):**
  - React computes `buildNativeSchedulerSnapshot` (`14`-day horizon, passing `deviceClass: 'desktop'`), an explicit positive `completedPeriodKeys: string[]` (`"${islamicDate}:${periodId}"` derived from the single-source-of-truth domain predicate in `src/domain/scheduler/*` for periods with zero remaining unlogged actions across today + yesterday), and upcoming period window boundaries for Tray rollover display whenever settings, periods, actions, logs, or alarm rules change (debounced `500ms`), and sends `{ sessionEpoch, serverOrigin, userId, completedPeriodKeys, trayWindows, snapshot }` to Rust via `sync_scheduler_snapshot`.
  - **Race-Free Epoch & Pre-Swap Evaluation:** `clear_scheduler_state` increments a monotonic Rust `session_epoch` and returns it; the TS bridge cancels any pending debounced sync before calling `clear_scheduler_state`, and `sync_scheduler_snapshot` drops any call with a stale `sessionEpoch` or mismatched `serverOrigin`. Before swapping in a new snapshot, Rust evaluates due-and-unfired alarms from the old snapshot at `now_ms` so events inside the 15-minute grace window never vanish when a fresh snapshot drops past events (`snapshot-builder.ts:173`).
  - **Pre-Fire Cross-Device Sync (`mohasba://pre-fire-refresh`):** Approximately `60s` before any due `onlyIfUnlogged` or follow-up item while `main` sits hidden in Tray, Rust emits `mohasba://pre-fire-refresh`; the TS bridge runs a lightweight delta refresh when online and pushes fresh `completedPeriodKeys` back to Rust (falling back cleanly to local state if offline or refresh fails).
  - Rust persists the snapshot atomically (unique temp file + `sync_all` + Windows `PermissionDenied` bounded retry rename into `app_data_dir/scheduler-snapshot.json`) so offline cold starts (even `--hidden` in Tray) resume scheduling immediately before WebView hydration.
  - Logging out or switching `server_origin` calls `clear_scheduler_state` to bump `session_epoch`, wipe persisted snapshots, `fired-ledger.json`, snooze queues, follow-up timers, active `alarm-popup` queue, stop active `rodio` playback, and hide `alarm-popup`.
- **Wall-Clock Scheduler Engine (`src-tauri/src/scheduler/engine.rs`):**
  - Runs on a dedicated Rust task polling wall-clock UTC (`chrono::Utc::now()`) every 1 second (immune to monotonic sleep drift).
  - Scopes `fired-ledger.json` (keyed by `alarmKey`, pruned to 21 days) strictly to `scheduler-snapshot.alarms`; atomically pops/removes entries from `quick-alarms`, `snooze-queue`, and `followup-queue` upon firing, grace-window expiry, or mute/presence suppression so snoozes/follow-ups are never blocked by `fired-ledger` and never spin in 1-second loops.
  - **Sleep/Wake 15-Minute Grace Window:** Overdue alarms `< 15m` late (and before `windowEndInstantMs` if present) fire normally; overdue alarms `>= 15m` late (or past `windowEndInstantMs`) are marked fired without audio and consolidated into at most one silent OS summary notification (`فاتتك X تذكيرات أثناء توقف الجهاز`).
  - **Stale Snapshot Guard:** If `< 24h` remain in the 14-day snapshot, emits a single gentle reminder to open Mohasba to refresh the schedule.
- **3-Layer Multi-Device Coordination (`src-tauri/src/scheduler/presence.rs`):**
  - Respects synced `target_devices` (`all | desktop | mobile`): `'mobile'` rules never fire on Desktop.
  - Respects local Desktop Presence Mode:
    - `active_only` *(default)*: fires only when OS input idle time `< idleThresholdMin` (default `5` min, configurable `2/5/10/15`) AND screen is unlocked.
    - `always`: fires regardless of idle/lock state.
    - `off`: disables scheduled rule alarms on Desktop (Quick Alarms still obey mute only).
  - Optional local toggle **`downgrade_alarm_to_gentle`**: downgrades `alertStyle: 'alarm'` rules to `gentle` (one-shot sound + Toast, no Mini Popup) on Desktop.
- **Non-Musical `rodio` Audio Engine (`src-tauri/src/scheduler/audio.rs`):**
  - Dedicated audio worker thread that acquires `rodio::OutputStream::try_default()` **lazily** on playback start and drops both `Sink` and `OutputStream` immediately when playback finishes, stops, or hits the 180s cap (preventing WASAPI/CoreAudio dead-device silence after sleep/wake or headphone switches).
  - Plays bundled 12 natural `.wav` files strictly by static allowlist ID from `resource_dir()/sounds/natural/<id>.wav` (packaged via Tauri v2 map syntax `"resources": { "../public/sounds/natural/": "sounds/natural/" }` to avoid `_up_` path rewrites), and explicitly treats `sound_id == "silent"` as a strict audio no-op (never falling back to `water_drop.wav`).
  - Supports **Custom Local Audio (`custom_local`)**: imported via Rust-owned native OS file dialog, validated (`<= 5 MiB`, magic bytes `WAV`/`OGG`/`MP3`, real `rodio::Decoder` test-decode), copied atomically to `app_data_dir/custom-sound.<ext>`, local-only (never uploaded), falling back safely to `water_drop.wav` on any runtime error.
  - Supports configurable volume (`10%–100%`) and gradual fade-in (`0–30s`).
- **Firing Modes, Capped Snooze, Accountability Follow-Up & Quick Alarms:**
  - `gentle`: one-shot `rodio` playback + fire-and-forget OS Toast notification (`tauri-plugin-notification`) without stealing window focus (note: Desktop Toast click callbacks are unsupported in Tauri v2; users open Mohasba via Tray left-click or `Ctrl+Alt+N`).
  - `alarm`: looping `rodio` playback (3-minute safety auto-stop; if unanswered at 180s, stops audio while keeping `alarm-popup` visible with a `+N` queued badge so queued alarms are never dropped or starved) + Always-on-Top `alarm-popup` window (FIFO queued if multiple alarms overlap — never two simultaneous popups or overlapping audio!) displaying:
    - Primary CTA: **«فتح وتسجيل الفترة الآن»** (calls `alarm_open_main` with zero URL input — Rust reads `deepLinkUrl` strictly from its own active-alarm state, stops audio, hides popup, and focuses `main`).
    - Secondary CTA: **«غفوة (`snoozeMin` د)»** (enabled only while `snoozeCount < maxSnoozes` or `maxSnoozes === null`; **authoritatively enforced in Rust `alarm_snooze`**, which rejects snooze calls once `snoozeCount >= maxSnoozes`).
    - Tertiary CTA: **«إيقاف»** (stops audio, hides popup).
  - **Accountability Follow-Up Check (`follow_up_check_min`) & Live Completion Suppression:** If set on an `alarm` rule and dismissed without completing the period, schedules a single follow-up check `N` minutes later. Whenever a fresh `sync_scheduler_snapshot` arrives, Rust suppresses/cancels `followup-queue` entries, `only_if_unlogged` entries in `snooze-queue` and `scheduler-snapshot.alarms`, AND any matching `only_if_unlogged` or follow-up item currently in `active_alarm_queue` (stopping `rodio` and advancing/hiding `alarm-popup` if currently ringing!) **ONLY** when their `"${islamicDate}:${periodId}"` is **explicitly present** in `completedPeriodKeys` (never deleting future or pre-hydration items on absence!). For `prayer`/`fixed_time` rules (`periodId === null`), follow-ups cancel via `alarm_confirm_followup` or opening/dismissing the popup. At `T + N`, Rust `engine.rs` opens `alarm-popup` in follow-up mode and tracks `confirming_until_ms = now + 60_000`; if unconfirmed when `now >= confirming_until_ms`, Rust itself triggers `audio.play_loop(...)` once (capped at 1 follow-up per alarm instance).
  - **Tray Quick Alarm:** Local ephemeral one-shot timer (`10–60m` presets or custom minutes from Desktop Settings), persisted in `quick-alarms.json` across restarts, deleted upon firing.

### 4. Global Desktop Hotkeys & Full `NowView` Keyboard Ergonomics
- **Customizable OS Global Hotkeys (`src-tauri/src/hotkeys.rs`):**
  - 3 system-wide hotkeys working even when `main` is hidden in Tray (all rebindable or individually toggleable in Desktop Settings):
    1. `toggle_window` (default `Ctrl+Alt+M`): show/focus or hide `main`.
    2. `open_now` (default `Ctrl+Alt+N`): show/focus `main` on **«الآن»** (current period) and focus the first unlogged action row.
    3. `open_one_glance` (default `Ctrl+Alt+G`): show/focus `main` on **«الجدول الأسبوعي»** with **«نظرة واحدة»** enabled.
  - Live per-hotkey binding diagnostics (`registered` / `conflict` / `unsupported_wayland`), atomic rebind (`unregister` old → `register` new, rollback on error), and `unregister_all()` on clean exit.
  - **Cold-Boot Action Preservation:** When a Global Hotkey or `alarm-popup` wakes a `--hidden` or still-hydrating `main` window, Rust stores `pending_desktop_action: Option<DesktopAction>` alongside emitting `mohasba://desktop-action`, and `desktop-runtime-bridge.tsx` drains `take_pending_desktop_action` on mount so navigation is never dropped.
- **Optional `Esc`-to-Tray:** When enabled in Desktop Settings, pressing `Esc` in `main` while no `<dialog>`, context menu, inline rename, or text input is active hides `main` cleanly back to Tray.
- **Keyboard-First `NowView` (`src/client/components/views/now-view/use-now-keyboard.ts` — Web + Desktop):**
  - `↑` / `↓`: roving focus across visible action rows in the active period with clear `:focus-visible` indicator and `scrollIntoView({ block: 'nearest' })`.
  - `←` / `→`: RTL-aware switching between periods in the day bar (`ArrowLeft` = next period in RTL, `ArrowRight` = previous period).
  - Direct row logging on focused action using physical `event.code` (Arabic-101 layout safe, ignoring modifier combos and guarding nested interactive elements `<button>`/`<a>`/`<input>` so `Space`/`Enter` never double-toggle): `Digit1` or `Space` (`DONE` toggle), `Digit2` (`MISSED` toggle), `Digit3` (`QADAA` via editor/direct), `Digit4` (percentage editor), `KeyX` (`DISABLED` toggle), `Enter` (open `CellEditorDialog`).
  - 2 new customizable in-app shortcuts in `src/domain/shortcuts.ts`:
    - `now_bulk_mosque` (default `Alt+M`, scope `'now'`): triggers **«تم في المسجد»** for the active period.
    - `now_bulk_period` (default `Alt+A`, scope `'now'`): triggers **«تم الفترة كلها»** for the active period.

### 5. Silent Background In-App Auto-Updater & Desktop Settings UI
- **Signed Updater (`src-tauri/src/updater.rs` + `src/client/runtime/tauri/tauri-updater.ts`):**
  - Base `src-tauri/tauri.conf.json` keeps `plugins.updater` (non-secret Ed25519 public key, GitHub Releases `latest.json` endpoint, `windows.installMode: "passive"`) AND `bundle.createUpdaterArtifacts: false` so local and open-source `npm run tauri dev` / `tauri build` boot and build cleanly without `TAURI_SIGNING_PRIVATE_KEY`; `.github/workflows/desktop-release.yml` passes `src-tauri/tauri.release.conf.json` containing **only** `{ "bundle": { "createUpdaterArtifacts": true } }`. Plugin registration in `lib.rs` is guarded on `app.config().plugins.0.contains_key("updater")` so forks without updater config still boot cleanly. On Linux, in-app self-update is enabled strictly when `std::env::var_os("APPIMAGE").is_some()`; `.deb` installations display a direct GitHub Releases link.
  - Background check at launch (+15s) and every 6h. On every cold start, Rust unconditionally deletes any leftover `app_data_dir/staged-update.bin` (zero disk leaks). When `auto_download_updates` is enabled (default), downloads & verifies silently, persists staged bytes to `app_data_dir/staged-update.bin` with an in-memory SHA-256 digest (avoiding pinning 15–25 MB in RAM), and displays a calm top banner (`desktop-update-banner.tsx`): *«التحديث `vX.Y.Z` جاهز — أعد التشغيل للتطبيق الآن»* with **[تحديث وإعادة تشغيل]** and **[لاحقاً]**.
  - **Safe Install & Quit Handshake:** Before calling `update.install(bytes)` (after re-verifying `staged-update.bin` SHA-256), Rust runs a bounded (`1.5s`) `mohasba://prepare-quit` handshake with `main` flushing debounced UI edits and confirming **zero in-flight IndexedDB transactions** (plus best-effort outbox sync ONLY if online and not `426` — explicitly **allowing** `update.install()` when `outboxPendingCount > 0` because durable outbox mutations persist safely in IndexedDB across restarts, preventing any `426` upgrade deadlock!), stops `rodio` audio, unregisters global hotkeys, and destroys the tray icon (preventing Windows ghost tray icons). On explicit banner click (**تحديث وإعادة تشغيل**), installs (`windows.installMode: "passive"`, which exits & relaunches natively; macOS/Linux AppImage calls `relaunch()`). On Tray **Quit**: macOS/Linux AppImage support silent `auto_install_on_quit` + `app.exit(0)`; on Windows NSIS (where default NSIS updater relaunches under both `passive` and `quiet`), Tray Quit exits cleanly without zombie relaunch and defers install to explicit **[تحديث وإعادة تشغيل]** click. Never kills an active user editing session mid-typing.
  - Integrates into `ClientUpdateModal` (`426`): on Tauri Desktop, primary action triggers in-app download + progress + install & restart (with GitHub Releases link fallback).
- **Desktop Settings Tab/Section (`src/client/components/settings/desktop-section.tsx`):**
  - Rendered strictly when `detectClientRuntime() === 'tauri'`. Exposes Window/Tray/Autostart, Presence Mode & Audio (Volume, Fade-in, Custom Local Sound picker/clear, Test `gentle` & Test `alarm` buttons), Global Hotkey recorder/diagnostics, and Updater status/toggles.

---

## MODIFIED Behavior

### 1. Additive Schema & Domain Updates (`0015_v23_alarm_controls.sql`)
- **`public.alarm_rules` Table (3 additive columns, 100% backward-compatible with `v2.2.0`):**
  - `target_devices TEXT NOT NULL DEFAULT 'all' CHECK (target_devices IN ('all', 'desktop', 'mobile'))`
  - `max_snoozes SMALLINT NULL DEFAULT 3 CHECK (max_snoozes IS NULL OR max_snoozes BETWEEN 0 AND 10)`
  - `follow_up_check_min SMALLINT NULL DEFAULT NULL CHECK (follow_up_check_min IS NULL OR follow_up_check_min BETWEEN 3 AND 30)`
- **RPCs (`CREATE OR REPLACE`, exact same signatures — 1 overload per name):**
  - `public.create_alarm_rule_atomic(UUID, JSONB, INTEGER DEFAULT 60)` persists `target_devices`, `max_snoozes` (distinguishing explicit JSON `null` = unlimited from omitted key = default `3`), and `follow_up_check_min` (coerced to `NULL` when `alert_style <> 'alarm'`), AND returns all 3 columns in its `RETURNING` clause and JSONB payload.
  - `public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB, JSONB DEFAULT '[]', BOOLEAN DEFAULT false)` persists the 3 new columns (coercing `follow_up_check_min = NULL` when `alert_style <> 'alarm'`) with safe defaults when importing older `v2.2` export JSON files.
  - `PATCH /api/alarm-rules/[id]` (`alarm-rules-crud.ts`) resolves `effectiveAlertStyle = patch.alert_style ?? existingRule.alert_style` and coerces `follow_up_check_min = null` whenever `effectiveAlertStyle !== 'alarm'` (covering partial PATCHes that omit `alert_style` on existing `'gentle'` rules), while DB CHECK constraints stay independent of `alert_style` so zero-schema rollback to `v2.2.0` never causes a `500`. `GET /api/bootstrap` and `GET /api/alarm-rules` include all 3 columns.
- **Domain & Scheduler (`src/domain/scheduler/*`, `src/domain/changelog.ts`):**
  - `AlarmRule` & `ScheduledAlarmEvent` include `target_devices` (`targetDevices`), `max_snoozes` (`maxSnoozes`), and `follow_up_check_min` (`followUpCheckMin`).
  - `normalizeAlarmRuleDefaults()` coerces `follow_up_check_min = null` when `alert_style === 'gentle'`.
  - `buildNativeSchedulerSnapshot()` accepts optional `deviceClass?: 'all' | 'desktop' | 'mobile'` (default `'all'`), filtering out rules targeting a different device class while preserving full preview on Web.
  - `APP_VERSION` bumped to `'2.3.0'` (with `v2.3.0` changelog entry); `MIN_CLIENT_VERSION` stays `'2.2.0'`.
- **Alarm Rule Editor UI (`src/client/components/settings/alarms/alarm-rule-dialog.tsx`):**
  - Adds **الأجهزة المستهدفة** (`كل الأجهزة` / `الديسكتوب فقط` / `الموبايل فقط`, with clear Arabic helper text explaining that device scoping applies to Mohasba native apps only while server `ntfy`/Web Push remains untouched until `v2.5`), **الحد الأقصى للغفوة** (`بدون غفوة 0` / `1`–`10` / `غير محدود`), and (for `alarm` style) **تذكير متابعة بعد الإيقاف** (`إيقاف` / `5` / `10` / `15` دقيقة).
- **`vite.config.ts`:** Adds `alarmPopup` second HTML entry (`src/native-app/alarm-popup.html`) to `build.rollupOptions.input` without affecting `dist-native/index.html` or Next.js builds.
- **`src/client/components/shell/client-update-modal.tsx`:** Uses registered native desktop updater hook when available instead of only showing a static reload/download prompt.

---

## REMOVED Behavior

- **None.** All `v2.2.0` Web PWA features, Dual-Mode Auth, Native PKCE OAuth, IndexedDB sync, and `ntfy` settings/cron delivery remain 100% intact.

---

## Acceptance Criteria

1. **Zero Regressions on Web & Domain:**
   - `npx tsc --noEmit`, `npm run typecheck:native`, `npx eslint --max-warnings 0 src tests`, `npm run test:unit`, `npm run build`, and `npm run build:native` all pass with 0 errors and 0 warnings.
   - `ntfy-section.tsx` and `/api/cron/tick` `ntfy` logic have `0` lines changed.
   - `src/domain/*` remains 100% pure TypeScript; `app-shell.tsx` remains `<= 850` LOC (strictly below `900` hard cap).
2. **Database & API Parity (`0015`):**
   - Migration `0015_v23_alarm_controls.sql` passes static security tests (`SECURITY INVOKER`, `SET search_path = ''`, `service_role`-only `EXECUTE`, strictly 1 overload per RPC, `alarm_rules` RLS remains default-deny).
   - Round-trip CRUD + `/api/bootstrap` + `/api/export` + `/api/import` (including backward-compatible `v2.2` export JSON lacking the 3 new columns) pass unit/service tests.
3. **Rust Crate Quality & Tests (`src-tauri/`):**
   - `cargo test` passes unit tests covering: keyring scoping & mock store, scheduler 15-min sleep/wake grace window & summary consolidation, `target_devices` & `presence` filtering, `max_snoozes` enforcement, `follow_up_check_min` scheduling & cancellation on log completion, `custom_local` magic-byte/size validation & fallback, window bounds validation, and loopback OAuth query parsing/timeout.
   - `cargo clippy -- -D warnings` (or `cargo check`) passes with zero warnings.
   - Real local `npm run tauri build` produces a working Windows NSIS `.exe` installer on this machine.
4. **Desktop Runtime Security & UX:**
   - Bearer token stored strictly in Windows Credential Manager scoped by `server_origin`; zero token entries in `localStorage` or IndexedDB; Linux missing-keyring path fails closed to RAM-only with visible Arabic notice.
   - Loopback Google OAuth completes full `login` / `link` / `reauth` round-trip via system browser and focuses `main`.
   - `gentle` alarm plays once via Rust `rodio` + OS Toast without stealing focus; `alarm` loops via `rodio` (max 3 min) + opens Always-on-Top `alarm-popup` with `فتح وتسجيل الفترة الآن` / `غفوة` / `إيقاف`.
   - Closing `main` hides to Tray; Single-Instance focuses existing window; Tray Quick Alarm fires on time; Global Hotkeys (`Ctrl+Alt+M/N/G`) wake hidden window to the exact requested view; `NowView` arrow keys + `1/2/3/4/X/Space/Enter` + `Alt+M` / `Alt+A` + `Esc`-to-Tray work seamlessly.
   - Updater banner appears when an update is staged, never force-kills an active editing session, and integrates with `426`.
5. **Dual Visual QA & Live Sync:**
   - Playwright Visual QA verifies updated `AlarmRuleDialog`, `NowView` keyboard focus states, `DesktopSection` (with mocked Tauri bridge), and `alarm-popup.html` across Desktop (`1440px` @ 125% DPI) and Mobile (`360px` @ 130%) in Light & Dark modes (`0px` horizontal overflow).
   - Migration `0015` + `v2.3.0` Web update deploy cleanly sequentially to Staging (`test.medolingo.me`) and Production (`mohasba.medolingo.me`).
