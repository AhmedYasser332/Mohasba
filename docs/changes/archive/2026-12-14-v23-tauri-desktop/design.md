# Architectural Mini-RFC & Design: v2.3 Tauri v2 Desktop App

- **Track ID:** `lane3-v23-tauri-desktop`
- **Triggered Tripwires:** `cross_cutting_blast`, `auth_security`, `new_core_dependency`, `platform_native`, `state_sync_concurrency` (+ `data_schema_rls` via additive Migration `0015`)
- **Builds Upon:** `docs/baseline/adrs/ADR-001-shared-native-foundation-v22.md`, `docs/baseline/system-map.md`, `docs/baseline/invariants.md`

---

## Architecture Options & Trade-Offs

### Decision 1: Offline Alarm Execution & Audio Engine
- **Option A — WebView JS Timers + Web Audio `AudioContext`:**
  - *Pros:* Zero Rust audio dependencies.
  - *Cons:* Windows WebView2 and macOS WKWebView aggressively throttle/suspend JS timers and audio contexts when minimized or hidden in the System Tray; alarms cannot fire reliably before WebView hydration on `--hidden` autostart.
- **Option B — Dedicated Rust Wall-Clock Scheduler + `rodio` Audio Thread *(Chosen)*:**
  - *Pros:* Immune to WebView throttling, DOM lifecycle, and monotonic sleep freeze (polls UTC wall clock `chrono::Utc::now()`). Boots immediately from persisted `scheduler-snapshot.json` in `setup()` before the WebView opens. Plays Mohasba's 16-bit mono PCM `.wav` sounds (and validated `custom_local` audio) natively with volume and gradual fade-in.
  - *Cons:* Adds Rust crates (`rodio`, `chrono`) and requires a dedicated audio thread (because `rodio::OutputStream` is `!Send` on Windows WASAPI).

### Decision 2: Bearer Token Storage on Desktop
- **Option A — `tauri-plugin-stronghold` Encrypted Vault:**
  - *Pros:* Self-contained encrypted file store across platforms.
  - *Cons:* Requires managing or prompting for a master password or still storing a vault derivation key in the OS keyring anyway; heavier binary and UX friction for a single short Bearer token (`~250` bytes).
- **Option B — Native OS Keyring (`keyring` v3) Scoped per `server_origin` + Fail-Closed RAM Fallback *(Chosen)*:**
  - *Pros:* Zero extra master-password friction on Windows (Credential Manager), macOS (Keychain), and Linux (`sync-secret-service` + `crypto-rust`, avoiding volatile `linux-native` kernel session keyring and heavy `openssl-sys`). Isolates tokens cleanly per `server_origin` (`sha256(origin)` key). Headless Linux without a Secret Service fails closed to RAM-only session with a clear warning — never writes plaintext tokens to disk.
  - *Cons:* Headless Linux WMs without GNOME Keyring / KWallet must sign in per session unless the user installs a keyring daemon.

### Decision 3: Multi-Device Alarm Collision Avoidance (Desktop vs Mobile vs Web)
- **Option A — Local-Only Per-Device Mute Map (Zero DB Migration):**
  - *Pros:* No SQL migration.
  - *Cons:* Users configuring "Fajr alarm on Mobile only" on Desktop must re-configure exclusions manually on Android (`v2.4`), and Desktop still rings when the user is away from their PC unless muted manually.
- **Option B — 3-Layer Coordination: Desktop OS Presence Mode + Desktop `alarm -> gentle` Toggle + Additive Synced `target_devices` (`0015`) *(Chosen)*:**
  - *Pros:* Works 100% offline. Default Desktop Presence Mode (`active_only`: OS idle `< 5m` & screen unlocked) keeps Desktop silent when the user is praying, sleeping, or away. Synced `target_devices` (`all | desktop | mobile`) plus `max_snoozes` and `follow_up_check_min` share one schema across Web, Desktop (`v2.3`), and Android (`v2.4`) without breaking `v2.2.0` clients.
  - *Cons:* Requires a small additive SQL migration (`0015`) and sequential Staging → Production deploy.

### Decision 4: `alarm` Firing Presentation on Desktop
- **Option A — OS Toast Notification Only:**
  - *Pros:* Simpler; no second window.
  - *Cons:* Windows Action Center / Focus Assist silently buries toasts; unreliable dismiss/snooze buttons while audio is looping; cannot offer a prominent `< 3s` **Open & Log Period** primary CTA.
- **Option B — Split Presentation: OS Toast for `gentle`, Dedicated Lightweight Always-on-Top `alarm-popup` Window for `alarm` *(Chosen)*:**
  - *Pros:* `gentle` never steals keyboard focus during work/study; `alarm` displays an unmistakable RTL *Al-Mizan Al-Ma'dani* popup with **«فتح وتسجيل الفترة الآن»**, capped **غفوة**, and **إيقاف**, plus a 3-minute safety auto-stop and FIFO queue so two alarms never overlap. Isolated Tauri capability grants `alarm-popup` zero keyring/updater/FS privileges.
  - *Cons:* Adds a second Vite entry (`src/native-app/alarm-popup.html`) and window lifecycle management.

### Decision 5: In-App Update Delivery
- **Option A — Manual GitHub Releases Browser Download:**
  - *Pros:* Zero signing key setup.
  - *Cons:* Poor UX on `426 CLIENT_UPDATE_REQUIRED` and routine updates; users stay stuck on stale binaries.
- **Option B — Signed Ed25519 `tauri-plugin-updater` via GitHub Releases (`latest.json`) with Silent Background Download + Calm Top Banner + Passive Install on Explicit Click (and Silent Quit Install on macOS/Linux AppImage) *(Chosen)*:**
  - *Pros:* Cryptographically verified updates without paid Authenticode/Apple certs; zero mid-session interruptions (never kills active editing or in-flight IndexedDB writes, while allowing durable paused outbox items so `426` upgrades never deadlock); single-click passive NSIS restart on Windows (no zombie relaunch on Tray Quit) plus silent Quit install on macOS/Linux AppImage; wired directly into `ClientUpdateModal` (`426`).
  - *Cons:* Requires storing `TAURI_SIGNING_PRIVATE_KEY` in GitHub Actions secrets and documenting one-time SmartScreen/Gatekeeper bypass for initial install.

---

## Chosen Design & Migration / Rollback Plan

### 1. Repository & Module Topology (Anti-Monolith Compliant)

All new TypeScript modules stay cleanly bounded (`150–400` LOC); `src/client/components/app-shell.tsx` (`841` LOC) MUST NOT grow.

```text
src-tauri/
├── Cargo.toml                         # Tauri v2, plugins, keyring v3, rodio 0.20 (pinned), chrono, sha2, windows-sys
├── tauri.conf.json                    # id: me.medolingo.mohasba.desktop, useHttpsScheme:false pinned, CSP, visible:false, plugins.updater (pubkey), createUpdaterArtifacts:false
├── tauri.release.conf.json            # CI-only --config overlay containing ONLY { bundle: { createUpdaterArtifacts: true } }
├── build.rs                           # tauri_build::AppManifest::commands(...) ACL registration
├── permissions/
│   ├── main-commands.toml             # Local permission set granting all main-only Rust commands
│   └── alarm-popup-commands.toml      # Local permission set granting strictly the 5 alarm-popup commands
├── capabilities/
│   ├── default.json                   # Scoped strictly to window "main" (minimal plugin caps + main-commands)
│   └── alarm-popup.json               # Scoped strictly to window "alarm-popup" (event listen + alarm-popup-commands)
├── icons/                             # Generated from public/icons/icon-512.png (.ico, .icns, png, tray)
└── src/
    ├── main.rs                        # Thin desktop entrypoint
    ├── lib.rs                         # Tauri Builder, plugin registration, state & command wiring
    ├── keyring_store.rs               # OS Keyring (scoped by sha256(origin)) + fail-closed probe
    ├── oauth_loopback.rs              # 127.0.0.1:0 ephemeral HTTP listener, 10m timeout, RTL HTML handoff
    ├── window_state.rs                # Debounced geometry save + monitor intersection validation
    ├── tray.rs                        # TrayIconBuilder, dynamic WidgetSnapshot menu, Quick Alarm, Mute 1h
    ├── hotkeys.rs                     # 3 customizable Global Hotkeys, conflict diagnostics, exit cleanup
    ├── updater.rs                     # Background check/download/verify, staged install on click/Quit
    └── scheduler/
        ├── mod.rs                     # Shared state handle & Tauri IPC commands
        ├── types.rs                   # Serde contracts matching NativeSchedulerSnapshot & DesktopAlarmPrefs
        ├── presence.rs                # Windows/macOS/Linux idle & lock-screen detection
        ├── audio.rs                   # Dedicated rodio thread (12 allowlisted .wav + validated custom_local)
        └── engine.rs                  # 1s UTC wall-clock loop, 15m grace window, FIFO queue, snooze, follow-up

src/native-app/
├── index.html                         # Existing main SPA entry
├── main.tsx                           # Calls bootstrapTauriRuntime() before mounting MohasbaProvider
├── alarm-popup.html                   # Second Vite entry for Always-on-Top Mini Alarm Popup
└── alarm-popup-main.tsx               # Lightweight RTL Light/Dark alarm & follow-up popup UI

src/client/runtime/tauri/
├── tauri-invoke.ts                    # Safe dynamic @tauri-apps/api wrapper (tree-shaken/no-op on Web)
├── tauri-token-storage.ts             # TokenStorageAdapter -> keyring_store commands + RAM fail-closed state
├── tauri-oauth-bridge.ts              # NativeOAuthBridge -> oauth_loopback + v2.2 /api/auth/native/google/*
├── tauri-scheduler-bridge.ts          # Debounced buildNativeSchedulerSnapshot(deviceClass:'desktop') -> Rust
├── tauri-desktop-prefs.ts             # Typed IPC helpers for DesktopPrefs, hotkeys, custom audio, test alarms
└── tauri-updater.ts                   # Staged update status store + ClientUpdateModal native hook

src/client/components/shell/
├── desktop-runtime-bridge.tsx         # Headless bridge mounted inside AppShell (events, Esc-to-Tray, snapshot sync)
└── desktop-update-banner.tsx          # Calm top banner when a verified update is staged

src/client/components/settings/
└── desktop-section.tsx                # Tauri-only settings tab (Window/Tray, Presence/Audio, Hotkeys, Updater)

src/client/components/views/now-view/
└── use-now-keyboard.ts                # Roving arrow focus + 1/2/3/4/X/Space/Enter + Alt+M / Alt+A shortcuts
```

### 2. Security, Capabilities & CSP Contract

- **Window Capability Isolation & Custom Command ACL:**
  - In Tauri v2, registering custom commands via `tauri_build::AppManifest::new().commands(&[...])` switches them to deny-by-default across all windows until granted via generated `"allow-<cmd>"` permissions (or local permission sets under `src-tauri/permissions/`).
  - `capabilities/default.json` (`"windows": ["main"]`): Grants minimal WebView plugin permissions ONLY (`core:default`, `core:event:allow-listen`, `core:event:allow-unlisten`, `notification:default`, `autostart:allow-enable`, `autostart:allow-disable`, `autostart:allow-is-enabled`) PLUS the explicit `main-commands` permission set (`allow-keyring-*`, `allow-oauth-*`, `allow-sync-scheduler-snapshot`, `allow-clear-scheduler-state`, `allow-desktop-prefs-*`, `allow-hotkeys-*`, `allow-custom-sound-*`, `allow-updater-*`, `allow-take-pending-desktop-action`, etc.). **NO** raw WebView access to `updater:default`, `process:allow-restart`, `dialog:allow-open`, `global-shortcut:allow-*`, or wildcard `opener:allow-open-url`.
  - `capabilities/alarm-popup.json` (`"windows": ["alarm-popup"]`): Grants ONLY `core:event:allow-listen`, `core:event:allow-unlisten`, and the `alarm-popup-commands` permission set (`allow-get-active-alarm`, `allow-alarm-open-main`, `allow-alarm-snooze`, `allow-alarm-dismiss`, `allow-alarm-confirm-followup`). Explicitly **omits** `core:window:allow-hide` and `core:window:allow-set-focus` so popup JS can never self-hide and freeze `active_alarm_queue` (all visibility transitions execute strictly in Rust, plus a Rust invariant re-shows the popup if the active slot is occupied while hidden). Zero access to keyring, updater, dialog, opener, or global shortcuts.
  - As defense-in-depth, every privileged Rust command also asserts `window.label() == "main"`; `alarm_snooze` authoritatively enforces `snoozeCount < maxSnoozes` in Rust, and `alarm_open_main` derives `deepLinkUrl` strictly from Rust's active-alarm state (never from popup JS arguments).
  - **Window Boot, Origin Pin & Close Guards:** Explicitly pin `"useHttpsScheme": false` on BOTH `main` and `alarm-popup` in `tauri.conf.json` (plus a static config assertion test) so WebView origin (`http://tauri.localhost`) can never drift across Tauri upgrades and silently wipe IndexedDB/outbox data. Register `tauri_plugin_single_instance` **first** in `tauri::Builder` before any other plugin. Pass constant sentinel `Some(vec!["--autostart"])` to `tauri_plugin_autostart::init(...)`. Set `"visible": false` on both windows (`focus: false` on `alarm-popup`); show `main` in `setup()` only after monitor bounds validation unless `args.contains("--hidden") || (args.contains("--autostart") && desktop_prefs.autostart_hidden)`. Intercept `WindowEvent::CloseRequested` on `alarm-popup` (`prevent_close()` → `alarm_dismiss` + queue advance) with lazy window recreation if ever destroyed.
- **CSP (`tauri.conf.json`):**
  - `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*`
- **OS Keyring (`keyring_store.rs`):**
  - `Cargo.toml`:
    - `#[cfg(not(target_os = "linux"))]`: `keyring = { version = "3", features = ["windows-native", "apple-native"] }`
    - `#[cfg(target_os = "linux")]`: `keyring = { version = "3", default-features = false, features = ["sync-secret-service", "crypto-rust"] }`
  - All `keyring` commands run as `async fn` via `tokio::task::spawn_blocking` (with a bounded 3-second probe timeout on Linux so a locked D-Bus Secret Service never freezes boot). The startup availability probe executes a real write → read-back → delete round-trip on a sentinel key AND verifies in non-test builds that the resolved backend is NOT `keyring`'s silent in-memory mock store (preventing silent token loss on restart if a platform feature fails to bind).
  - Rust normalizes `server_origin` via `url::Url` before hashing (`format!("bearer_v1:{}", sha256_hex(normalized_origin))`) under service `"me.medolingo.mohasba.desktop"`.
  - Payload: compact JSON `{"token":"...","device_id":"..."}` (`< 250` bytes, far below Windows Credential Manager's 2560-byte cap).
  - **Cross-Origin Cache & Epoch Isolation (`src/client/runtime/token-storage.ts`, `server-config.ts`, `scheduler/mod.rs`):** `token-storage.ts` keys its in-memory cache by normalized `getConfiguredServerOrigin()` and exposes `invalidateStoredTokenCache()` (clearing memory cache ONLY without deleting the previous server's OS Keyring entry). `setConfiguredServerOrigin()` invokes `invalidateStoredTokenCache()` synchronously on every origin switch (preventing cross-origin Bearer token leaks while preserving per-server Keyring drawers for Staging/Production). Explicit logout, `401` revoke, and origin switch cancel any pending debounced snapshot push and call `clear_scheduler_state`, which increments a monotonic Rust `session_epoch` (returned to the bridge; stale epochs/mismatched origins are rejected by `sync_scheduler_snapshot`), wipes `scheduler-snapshot.json`, `fired-ledger.json`, `snooze-queue.json`, `followup-queue.json`, `active_alarm_queue`, stops active `rodio` playback, and hides `alarm-popup`.
- **Loopback OAuth Security (`oauth_loopback.rs` & `src/client/runtime/native-oauth-bridge.ts`):**
  - Extend `NativeOAuthBridge.startGoogleOAuth` return type to `Promise<{ ok: boolean; errorMessage?: string; pendingToken?: string; googleEmail?: string }>` and wire `AuthGate` to open the invite-code completion step (`/api/auth/native/google/complete`) when `pendingToken` is returned.
  - Strictly binds `127.0.0.1:0` (IPv4 loopback only; matches `LOOPBACK_REDIRECT_REGEX` in `src/server/services/oauth/native-oauth-helpers.ts:15-16`).
  - Enforces single-active-flow replacement (starting a new OAuth flow cancels any previous listener cleanly).
  - Validates the authorize URL host (`accounts.google.com`) in Rust before launching the system browser.
  - Hardens the accept loop with `3s` per-connection read timeout, `8 KiB` max header cap, ignoring `/favicon.ico` and empty browser pre-connect sockets until a `GET /oauth/callback` carrying `ticket`, `pending_token`, or `error` arrives (within a hard `10`-minute flow timeout), rejecting other methods/paths with `404`/`405`.
  - Responds with a static RTL Arabic HTML completion page carrying `Connection: close` (explicitly flushed before shutdown), `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'`.
  - Token exchange still runs strictly through the existing `v2.2` PKCE S256 contract (`/api/auth/native/google/{start,exchange,complete}`).

### 3. Additive Database Migration `0015_v23_alarm_controls.sql`

Strictly additive and 100% backward-compatible with `v2.2.0` (`MIN_CLIENT_VERSION` stays `'2.2.0'`, `APP_VERSION` becomes `'2.3.0'`):

```sql
-- 1. Additive columns on public.alarm_rules (RLS remains default-deny)
ALTER TABLE public.alarm_rules
  ADD COLUMN IF NOT EXISTS target_devices TEXT NOT NULL DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS max_snoozes SMALLINT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS follow_up_check_min SMALLINT NULL DEFAULT NULL;

-- Idempotent CHECK constraints (wrapped safely via pg_constraint check)
-- target_devices IN ('all', 'desktop', 'mobile')
-- max_snoozes IS NULL OR max_snoozes BETWEEN 0 AND 10
-- follow_up_check_min IS NULL OR follow_up_check_min BETWEEN 3 AND 30
```

- **Updated RPCs (`CREATE OR REPLACE`, identical parameter lists — strictly 1 overload per name, `SECURITY INVOKER`, `SET search_path = ''`, `service_role`-only `EXECUTE`):**
  1. `public.create_alarm_rule_atomic(p_user_id UUID, p_rule JSONB, p_max_cap INTEGER DEFAULT 60)`:
     - Reads `target_devices := COALESCE(NULLIF(p_rule->>'target_devices', ''), 'all')`.
     - Distinguishes omitted `max_snoozes` (defaults to `3`) from explicit JSON `null` (`unlimited`) via `CASE WHEN p_rule ? 'max_snoozes' THEN NULLIF(p_rule->>'max_snoozes', '')::SMALLINT ELSE 3 END`.
     - Reads `follow_up_check_min := CASE WHEN COALESCE(NULLIF(p_rule->>'alert_style', ''), 'gentle') = 'alarm' THEN NULLIF(p_rule->>'follow_up_check_min', '')::SMALLINT ELSE NULL END`.
     - **Explicitly adds `target_devices`, `max_snoozes`, and `follow_up_check_min` to `RETURNING ... INTO v_row` and the returned JSONB `alarm_rule` object** (`0014_v22_shared_native_foundation.sql:433-438`).
  2. `public.upsert_import_entities_atomic(p_user_id UUID, p_periods JSONB, p_actions JSONB, p_target_versions JSONB, p_alarm_rules JSONB DEFAULT '[]'::JSONB, p_replace_alarm_rules BOOLEAN DEFAULT false)`:
     - Writes `target_devices`, `max_snoozes` (with the same `v_item ? 'max_snoozes'` distinction), and `follow_up_check_min` (coerced to `NULL` whenever `alert_style <> 'alarm'`) on INSERT and `ON CONFLICT (id) DO UPDATE`.
     - Older `v2.2` backup JSONs lacking these keys default cleanly to `target_devices = 'all'`, `max_snoozes = 3`, `follow_up_check_min = NULL`.
- **Server & Domain Sync:**
  - Keep DB column `CHECK` constraints independent of `alert_style` so zero-schema rollback to `v2.2.0` never causes `500` when a `v2.2.0` server patches `alert_style: 'alarm' -> 'gentle'`; enforce `follow_up_check_min = null` coercion in `normalizeAlarmRuleDefaults()`, `PATCH /api/alarm-rules/[id]` (`alarm-rules-crud.ts`, resolving `effectiveAlertStyle = patch.alert_style ?? existingRule.alert_style` so partial PATCHes omitting `alert_style` on existing `'gentle'` rules are coerced too), `create_alarm_rule_atomic`, and `upsert_import_entities_atomic`.
  - Include the 3 columns in `GET /api/bootstrap`, `GET /api/alarm-rules`, `src/server/db/normalizers.ts`, `src/server/services/export-import/{export-service,import-service}.ts`, `src/domain/scheduler/{alarm-types,snapshot-builder}.ts`, and `src/client/components/settings/alarms/alarm-rule-dialog.tsx` (with helper text clarifying `target_devices` applies to native apps only until `ntfy`/Web Push retires in `v2.5`).

### 4. Rust Scheduler, Presence, Audio & Follow-Up State Machine

- **Atomic Local Persistence (`app_data_dir/`):**
  - `scheduler-snapshot.json` (`serverOrigin`, `userId`, `completedPeriodKeys: Vec<String>`, `trayWindows: Vec<TrayPeriodWindowSummary>`, `snapshot: NativeSchedulerSnapshot`)
  - `desktop-prefs.json` (`theme: 'light' | 'dark'`, `closeToTray`, `autostartHidden`, `escHidesToTray`, `presenceMode`, `idleThresholdMin`, `downgradeAlarmToGentle`, `volumePercent`, `fadeInSec`, `customSoundFile`, `hotkeys`, `autoDownloadUpdates`, `autoInstallOnQuit`)
  - `fired-ledger.json` (`HashMap<String, i64>` of `alarmKey -> firedAtMs`, strictly scoped to `scheduler-snapshot.alarms`, pruned to 21 days)
  - `snooze-queue.json` (active snoozed alarms with unique `snoozeId` + `snoozeCount` so snoozes survive app restart and are never blocked by `fired-ledger`!)
  - `followup-queue.json` (pending accountability follow-up checks with unique `followupId`, `periodId`, `islamicDate`, `dueMs`, `originAlarmKey`)
  - `quick-alarms.json` (active local Tray quick alarms with unique `quickId`)
  - `window-state.json` (`x`, `y`, `width`, `height`, `maximized`)
  - Every write uses a unique temp filename (`<name>.<pid>.<nonce>.tmp`) + `sync_all()` + `rename` with bounded retry (`3 × 15ms`) on Windows `ErrorKind::PermissionDenied` (avoids Defender/indexer lock errors and concurrent temp-file races).
- **1-Second Wall-Clock Evaluation Order (`engine.rs`):**
  1. Compute `now_ms = Utc::now().timestamp_millis()`.
  2. Refresh Tray tooltip/menu label whenever `now_ms` crosses a synced `trayWindows` prayer/period boundary (so Tray status never freezes across idle hours while `main` stays hidden), check stale snapshot warning (`snapshot.alarms` max trigger `< now_ms + 24h` and not warned in last 12h), and emit `mohasba://pre-fire-refresh` once ~60s before each upcoming `onlyIfUnlogged` or follow-up item so a hidden-tray WebView can pull cross-device completion state when online (failing gracefully to local state if offline).
  3. Enforce popup visibility invariant (if `active_alarm_queue` has an active item and `alarm-popup` is hidden, re-show non-activating) and advance active follow-up confirmation state machine: if the current active popup is in `FollowUpConfirming { confirming_until_ms, re_alerted: false }` and `now_ms >= confirming_until_ms`, Rust transitions it to `FollowUpRinging { re_alerted: true }` and triggers `audio.play_loop(...)` once (driven 100% by Rust; `alarm-popup` never needs audio-start permissions).
  4. Collect due candidates (`triggerInstantMs <= now_ms`) cleanly by source:
     - From `scheduler-snapshot.alarms`: filter out keys already in `fired-ledger.json`, AND suppress `onlyIfUnlogged == true` entries whose `"${islamicDate}:${periodId}"` is explicitly present in `completedPeriodKeys`.
     - From `quick-alarms`, `snooze-queue`, and `followup-queue`: do **NOT** check `fired-ledger.json`; instead, **atomically pop/remove** every due item from its queue as soon as it is evaluated (whether fired, completed-period suppressed, grace-expired, or mute/presence suppressed) so snoozes/follow-ups always fire and never spin in 1-second loops.
  5. Apply Sleep/Wake **15-minute grace window**: if `now_ms - trigger_ms > 900_000` OR (`windowEndInstantMs.is_some_and(|e| now_ms > e)`): mark snapshot alarms in `fired-ledger` (queue items already popped) without audio and increment `missed_during_sleep_count` (debounced 3s -> emit at most 1 silent OS notification).
  6. Apply **mute & 3-layer multi-device filter** (only when a candidate is actually due — never calling OS presence APIs unconditionally every 1s!; Quick Alarms obey mute only):
     - If `now_ms < mute_until_ms` → suppress cleanly.
     - If `targetDevices == "mobile"` → suppress cleanly.
     - If `presenceMode == "off"` → suppress cleanly.
     - If `presenceMode == "active_only"` and `!presence::is_user_active(idle_threshold_min * 60)` → suppress cleanly (snapshot alarm recorded in `fired-ledger`, queue item already popped).
  7. Determine effective style: `effective_style = if alertStyle == "alarm" && downgradeAlarmToGentle { "gentle" } else { alertStyle }`.
  8. Dispatch:
     - `gentle`: `audio.play_once(sound, volume, fade_in)` + fire-and-forget OS Toast notification (users open Mohasba via Tray left-click or `Ctrl+Alt+N`; Desktop Toast click callbacks are unsupported in Tauri v2).
     - `alarm`: push onto single-slot FIFO `active_alarm_queue`; if slot is free, start `audio.play_loop(sound, volume, fade_in, max_sec = 180)` + show `alarm-popup` **without stealing keyboard focus** (`focused: false`, no `set_focus()`; `SW_SHOWNOACTIVATE` on Windows; zero button autofocus + `750ms` key-press guard inside `alarm-popup-main.tsx` so active typing never accidentally dismisses an alarm), positioned safely inside primary monitor bounds (with OS Toast backup; `get_active_alarm` returns current `theme` from `desktop-prefs.json` alongside alarm data and queued count). When the 180s audio safety cap stops playback on an unanswered alarm, `alarm-popup` remains visible (silent) displaying a `+N` queued badge so dismissing/opening advances cleanly to the next queued alarm without starvation or silent drops.
  9. **Pre-Swap Grace Evaluation & Positive `completedPeriodKeys` Suppression on Sync:** Inside `sync_scheduler_snapshot`, Rust first validates `sessionEpoch` and `serverOrigin`, then runs one evaluation pass on the *previous* snapshot at `now_ms` before swapping in the new snapshot (preventing due-and-unfired alarms inside the 15-minute grace window from vanishing when `snapshot-builder.ts:173` omits past events). Rust then removes any `followup-queue` entry, any `onlyIfUnlogged == true` `snooze-queue` entry, AND any matching `onlyIfUnlogged` or follow-up item already inside `active_alarm_queue` (stopping `rodio` and advancing/hiding `alarm-popup` if currently ringing!) whose `"${islamicDate}:${periodId}"` is **explicitly present** in `completedPeriodKeys` (never deleting items on absence across day rollover or cold boot). Non-period (`periodId: None`) follow-ups cancel via `alarm_confirm_followup` or opening/dismissing the popup.
- **Cross-Platform Presence (`presence.rs` — invoked strictly on due alarms in Step 5):**
  - **Windows:** Compute idle ms via `(GetTickCount64() as u32).wrapping_sub(lii.dwTime)` (immune to 49.7-day 32-bit tick wraparound under Fast Startup!); wrap `OpenInputDesktop(0, 0, DESKTOP_READOBJECTS)` in an RAII `Drop` guard calling `CloseDesktop(hdesk)` (zero Win32 handle leaks!).
  - **macOS (best-effort):** `CGEventSourceSecondsSinceLastEventType` (`kCGEventSourceStateCombinedSessionState`, `kCGAnyInputEventType`) with safe fallback to `active = true` — avoids brittle, locally-untestable `CGSessionCopyCurrentDictionary` CoreFoundation FFI.
  - **Linux:** D-Bus query to `org.freedesktop.ScreenSaver` (`GetSessionIdleTime` / `GetActive`); if unavailable on minimal WMs, degrade safely to `active = true` and surface a subtle status note in Desktop Settings.
- **`rodio` Audio Thread (`audio.rs` — pin `rodio = "0.20"` in `Cargo.toml`, as `OutputStream::try_default()` was removed in `0.21`):**
  - Dedicated `std::thread` receiving `AudioCmd` over `mpsc::channel`; calls `rodio::OutputStream::try_default()` **lazily** on each playback request and drops both `Sink` and `OutputStream` immediately when playback finishes, stops, or hits the 180s cap (prevents WASAPI/CoreAudio dead-device silence after sleep/wake or headphone plug/unplug, and releases Linux audio devices when idle).
  - Bundled sounds packaged using Tauri v2 map syntax `"resources": { "../public/sounds/natural/": "sounds/natural/" }` (avoiding `_up_` path rewrites) and mapped strictly via `match sound_id` to static filenames inside `resource_dir()/sounds/natural/<id>.wav` (zero dynamic path joins). Explicitly handles `sound_id == "silent"` as an immediate no-op (never falling back to `water_drop.wav`).
  - `custom_local` validated on import (`<= 5_242_880` bytes, magic bytes `RIFF..WAVE` / `OggS` / `ID3` or MP3 frame sync `0xFF 0xE0`, and `rodio::Decoder::new` test decode), copied atomically to `app_data_dir/custom-sound.<ext>`. Runtime playback falls back to `water_drop.wav` on any error.
  - Fade-in ramps `Sink::set_volume` smoothly in 50ms steps from `0.05 * target` to `target` over `fade_in_sec`.

### 5. Keyboard-First `NowView`, Global Hotkeys & Updater Safety

- **Global Hotkeys (`hotkeys.rs`) & Cold-Boot Action Preservation:**
  - Defaults: `toggle_window = "Ctrl+Alt+M"`, `open_now = "Ctrl+Alt+N"`, `open_one_glance = "Ctrl+Alt+G"`.
  - Stores `pending_desktop_action: Option<DesktopAction>` in Rust state AND emits `mohasba://desktop-action` with payload `{ kind: 'open_now' | 'open_one_glance' | 'deep_link', deepLinkUrl?: string }`. `desktop-runtime-bridge.tsx` calls `take_pending_desktop_action` on mount (in addition to listening for live events) so waking a `--hidden` or still-hydrating window never drops navigation.
  - `open_now` navigates to `'now'`, jumps to current live period, and signals `NowView` to focus the first unlogged action row!
  - `open_one_glance` navigates to `'week'` and activates `oneGlance = true`.
- **`NowView` Keyboard Ergonomics (`use-now-keyboard.ts` + `src/domain/shortcuts.ts`):**
  - Adds `now_bulk_mosque` (`Alt+M`, scope `'now'`) and `now_bulk_period` (`Alt+A`, scope `'now'`) to `SHORTCUT_DEFINITIONS` in `src/domain/shortcuts.ts` so they appear in `Settings -> الاختصارات` and `ShortcutsHelpDialog` on both Web and Desktop.
  - Roving focus over visible actions in the active period (`↑`/`↓`), RTL-aware period switching (`←`/`→`), direct state keys matched strictly via physical `event.code` (`Digit1`/`Space`, `Digit2`, `Digit3`, `Digit4`, `KeyX`, `Enter` — Arabic-101 layout safe, ignoring `Ctrl`/`Alt`/`Meta` modifier combos). Never hijacks keys inside `<input>`, `<textarea>`, `<select>`, `[contenteditable]`, or an open `<dialog>`, and ignores `Space`/`Enter` when focus is already on a nested interactive `<button>`/`<a>` to prevent double-toggling.
- **Updater Safety (`updater.rs` + `tauri-updater.ts`):**
  - Base `src-tauri/tauri.conf.json` keeps `plugins.updater` (non-secret Ed25519 `pubkey`, GitHub Releases `latest.json` endpoint, `windows.installMode: "passive"`) AND `bundle.createUpdaterArtifacts: false` so local and open-source `npm run tauri dev` / `tauri build` boot and build cleanly without `TAURI_SIGNING_PRIVATE_KEY`; `.github/workflows/desktop-release.yml` passes `src-tauri/tauri.release.conf.json` containing **only** `{ "bundle": { "createUpdaterArtifacts": true } }`. Plugin registration in `lib.rs` is guarded on `app.config().plugins.0.contains_key("updater")` so forks without updater config still boot cleanly. On Linux, self-update is enabled only when `std::env::var_os("APPIMAGE").is_some()` (`.deb` installs link cleanly to GitHub Releases).
  - Never calls `update.install()` automatically while `main` is visible and active.
  - On **every cold start**, unconditionally deletes any leftover `app_data_dir/staged-update.bin` (prevents 15–25 MB disk leaks when users restart without installing).
  - Downloads and verifies update signature in background, writes verified bytes to `app_data_dir/staged-update.bin` alongside an in-memory SHA-256 digest (freeing RAM immediately instead of holding 15–25 MB resident), notifies `main` via `mohasba://update-status` → shows calm top banner (`DesktopUpdateBanner`).
  - Before any `update.install(bytes)` (after re-verifying `staged-update.bin` SHA-256 against the in-memory digest), Rust runs a bounded (`1.5s`) `mohasba://prepare-quit` handshake with `main` flushing pending debounced UI edits and confirming **zero in-flight IndexedDB transactions** (plus optional best-effort outbox sync ONLY when online and not `426` — explicitly **allowing** `update.install()` when `outboxPendingCount > 0` since durable outbox records survive restart safely in IDB, preventing any `426` upgrade deadlock!), stops `rodio` audio, unregisters global hotkeys, and destroys the tray icon (preventing ghost tray icons on Windows).
  - On explicit banner click (**تحديث وإعادة تشغيل**): runs `install()` (Windows NSIS `passive` exits & relaunches natively; macOS/Linux AppImage calls `relaunch()`).
  - On Tray **Quit**: macOS/Linux AppImage support `auto_install_on_quit == true` installing silently and calling `app.exit(0)` (no relaunch); on Windows NSIS (where default NSIS updater templates relaunch under both `passive` and `quiet`), Tray Quit exits cleanly without zombie relaunch and defers installation to explicit **[تحديث وإعادة تشغيل]** click.
  - On `426 CLIENT_UPDATE_REQUIRED`, `ClientUpdateModal` displays inline download progress + install button via `tauri-updater.ts` while preserving `v2.2`'s non-destructive `OutboxEngine` pause and restorable offline emergency backup.

### 6. Migration & Rollback Plan

1. **Sequential Rollout:**
   - Apply `0015_v23_alarm_controls.sql` to Staging (`mohasba-test`), verify RLS + 1-overload RPC assertions, deploy `v2.3.0` Web to `test.medolingo.me`, smoke-test Web + local Windows Tauri `.exe` against `test.medolingo.me`.
   - Apply `0015_v23_alarm_controls.sql` to Production (`Mohasba`), verify DB assertions, deploy `v2.3.0` Web to `mohasba.medolingo.me`, smoke-test Web + Desktop against `mohasba.medolingo.me`.
   - Tag `v2.3.0` to trigger `.github/workflows/desktop-release.yml` for multi-OS GitHub Release artifacts + `latest.json`.
2. **Rollback Plan:**
   - **Web / Server Rollback:** Because `0015` is strictly additive with safe column defaults (`target_devices='all'`, `max_snoozes=3`, `follow_up_check_min=NULL`), rolling back the Docker container to `v2.2.0` (`9378a7b`) works immediately with ZERO schema rollback or data loss!
   - **Database Rollback (if ever needed):** Re-apply `0014`'s `create_alarm_rule_atomic` & `upsert_import_entities_atomic` and drop the 3 additive columns (`ALTER TABLE public.alarm_rules DROP COLUMN IF EXISTS target_devices, DROP COLUMN IF EXISTS max_snoozes, DROP COLUMN IF EXISTS follow_up_check_min`).
   - **Desktop Release Rollback:** Tauri's updater only upgrades to a **strictly higher SemVer** (`installed < latest`). Reverting `latest.json` stops *new* installs of a faulty release, while rolling back users who already upgraded requires publishing a superseding higher patch release (e.g., `2.3.1` with the fix/revert). Existing Desktop users on `2.2.x`/`2.3.0` stay operational because `MIN_CLIENT_VERSION` remains `'2.2.0'`. Document this explicitly in the release workflow notes.

---

## Research & Evidence

### Verified Codebase Contracts (`v2.2.0` Baseline)
- `docs/baseline/adrs/ADR-001-shared-native-foundation-v22.md:12-56` — Confirmed `v2.2.0` native contracts, `dist-native/` Vite 7 bundle, Dual-Mode Bearer Auth, and `v2.3` handoff goals.
- `src/client/runtime/token-storage.ts:16-95` — Pluggable `TokenStorageAdapter` + `registerNativeTokenStorage(...)` hook ready for OS Keyring.
- `src/client/runtime/native-oauth-bridge.ts:7-31` — Pluggable `NativeOAuthBridge` + `registerNativeOAuthBridge(...)` hook ready for loopback OAuth.
- `src/server/services/oauth/native-oauth-helpers.ts:15-30` — Live server already allowlists `LOOPBACK_REDIRECT_REGEX = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/oauth\/callback$/` (ports `1024..65535`).
- `src/server/security/cors.ts:11-28` — Live server already allowlists `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`, and dev `http://localhost:5173`.
- `src/domain/scheduler/alarm-types.ts:569-626` — `ScheduledAlarmEvent`, `WidgetSnapshot`, and `NativeSchedulerSnapshot` contracts ready for Rust serde deserialization.
- `src/domain/scheduler/audio-catalog.ts:11-60` — 12 bundled 16-bit mono PCM `.wav` natural sounds (`public/sounds/natural/*.wav`), strictly non-musical.
- `src/domain/shortcuts.ts:6-149` — Existing customizable physical-code shortcut registry and Arabic-101 dual-legend formatter ready to extend with `now_bulk_mosque` & `now_bulk_period`.
- `supabase/migrations/0014_v22_shared_native_foundation.sql:104-140,343-420,938-1029` — Existing `public.alarm_rules` table, `create_alarm_rule_atomic`, and 6-arg `upsert_import_entities_atomic`.
- `src/client/components/app-shell.tsx:1-120` — Currently `841` LOC (below `900` hard cap; requires headless `desktop-runtime-bridge.tsx` extraction to prevent monolith creep).

### Official Documentation & Ecosystem References
- Tauri v2 Architecture, Capabilities & Plugins: https://v2.tauri.app/security/capabilities/
- Tauri v2 System Tray & Single-Instance: https://v2.tauri.app/learn/system-tray/ and https://v2.tauri.app/plugin/single-instance/
- Tauri v2 Autostart, Notification, Global Shortcut & Opener: https://v2.tauri.app/plugin/autostart/ , https://v2.tauri.app/plugin/global-shortcut/ , https://v2.tauri.app/plugin/notification/
- Tauri v2 Updater (`installMode: "passive" | "quiet"`, Ed25519 signing, `on_before_exit`): https://v2.tauri.app/plugin/updater/
- Tauri GitHub Actions Cross-Platform Release Matrix (`tauri-apps/tauri-action`): https://v2.tauri.app/distribute/pipelines/github/
- Rust `keyring` v3 (`windows-native`, `apple-native`, `sync-secret-service` + `crypto-rust`, mock store for headless CI tests): https://docs.rs/keyring/latest/keyring/
- Rust `rodio` Cross-Platform Audio Playback (dedicated audio thread pattern): https://docs.rs/rodio/latest/rodio/

---

## Planned ADR

- **Target file:** `docs/baseline/adrs/ADR-002-tauri-v2-desktop-v23.md` (to be written during `verify_archive` before archiving `lane3-v23-tauri-desktop`).
