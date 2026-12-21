# Architectural Mini-RFC & Design: v2.5.0 Real-Time Sync, Widget UI, Maghrib Rollover, ntfy Retirement, Nix & UX Fixes

- **Triggered Tripwires:** `data_schema_rls`, `cross_cutting_blast`, `api_contracts`, `platform_native`

## Architecture Options & Trade-Offs

### 1. Real-Time Multi-Device Sync (Active Apps + Background Android Widget)
- **Option A (Chosen): In-Process Node.js SSE Hub + Optional Pure-Node FCM HTTP v1 Silent Data Push**
  - *Pros:* Zero extra infrastructure (no Redis, no Kafka, no WebSocket upgrade friction behind Cloudflare Tunnel/Docker), `<150ms` fan-out for all open Web/Desktop/Android sessions via standard HTTPS `fetch` `ReadableStream` (supports both Cookie and `Authorization: Bearer` with zero tokens in query params), and Doze-proof `1–3s` Android widget updates via free Zero-PII FCM HTTP v1 (`crypto.createSign('RSA-SHA256')`, zero `firebase-admin` SDK bloat). Fully optional for self-hosters via conditional Gradle sourceSets (`fcmEnabled` / `fcmDisabled`).
  - *Cons:* In-process SSE hub assumes single Node.js container per environment (which is Mohasba's official single-VPS Docker invariant); requires 1-time free Firebase project setup on the operator's server to activate closed-app FCM wakes.
- **Option B (Rejected): WebSockets / Supabase Realtime / Zero-Firebase Foreground Service**
  - Supabase Realtime violates our server-only DB invariant (zero browser/native-to-Supabase keys); standalone WebSockets add custom HTTP server complexity outside Next.js standalone App Router; an Android Foreground Service drains battery and forces a permanent notification.

### 2. Maghrib-to-Maghrib Day Rollover (`MAGHRIB`)
- **Option A (Chosen): Night-First Sharia Day (`Maghrib(D-1) → Maghrib(D)`)**
  - *Pros:* Matches real Islamic day & Hijri calendar rollover (`ليلة الجمعة` starts Thursday at Maghrib and continues through Friday Fajr/Dhuhr/Asr until Friday Maghrib). `resolveActiveWindow`'s existing `[civilDate-1, civilDate, civilDate+1]` sliding window already covers `islamicDate = civilDate + 1` after Maghrib with zero Rust/Kotlin calendar duplication (native shells consume precomputed timestamps from TS snapshots).
  - *Cons:* Requires careful `startDate` anchoring in `resolvePeriodWindowsForDay` (`MAGHRIB`, `ISHA`, and `FIXED_TIME >= Maghrib(D-1)` anchor on `D-1`; `FAJR..ASR` and `FIXED_TIME < Maghrib(D)` anchor on `D`).
- **Option B (Rejected): Evening-Tagged Same Civil Date (`Maghrib(D) → Maghrib(D+1)`)**
  - Confuses users all daytime because Wednesday's Fajr/Dhuhr/Asr would appear under Tuesday's column and desync from the Hijri date.

### 3. `ntfy` Retirement Strategy
- **Option A (Chosen): Full Channel, Secret & UI Deletion + Retain Non-Secret Scheduling Columns for Web Push & Pre-Expiry**
  - *Pros:* Deletes `ntfy-section.tsx` (`1,860` LOC), `/api/settings/{test-ntfy,ntfy-reveal}`, `ntfy-dispatcher.ts`, `ntfy-url.ts`, `viaNtfy` cron branch, and DB secrets (`ntfy_topic_url`, `ntfy_access_token`, `app_settings_ntfy_active_idx`), while preserving Web Push delivery, `isPreExpiry` amber countdown threshold, and lossless restoration of `v2.1`–`v2.4` JSON backups without risky column renames across 35+ queries.
- **Option B (Rejected): Drop All `periods.ntfy_*` Columns & Rename Everything in DB**
  - High churn with zero user benefit; breaks rolling deploys and historical export fixtures unnecessarily.

### 4. Linux Nix Packaging
- **Option A (Chosen): Pure Source Build (`flake.nix` + `default.nix` + `shell.nix` + `flake.lock`)**
  - *Pros:* True reproducible NixOS packaging (`buildNpmPackage` for Vite static assets + `rustPlatform.buildRustPackage` with `src-tauri/Cargo.lock` + `webkitgtk_4_1`, `alsa-lib`, `libsecret`, `wrapGAppsHook3`, `glib-networking`, `libayatana-appindicator`, `.desktop` & icons) + `nix develop` / `shell.nix` dev environment.
- **Option B (Rejected): Binary AppImage Wrapper Only**
  - Requires manual SHA-256 bumps every release and breaks pure-source Nix philosophy.

## Chosen Design & Migration / Rollback Plan

### 1. Database Migration (`supabase/migrations/0018_v25_maghrib_ntfy_retire_fcm.sql`)
- **Transactional (`BEGIN ... COMMIT`):**
  1. Dynamically drop existing `CHECK` constraint on `public.app_settings.rollover_mode` and add `app_settings_rollover_mode_check CHECK (rollover_mode IN ('FAJR', 'MAGHRIB', 'MIDNIGHT'))`.
  2. Audit all 28 RPCs and `/api/cron/tick` for any reference to `ntfy_topic_url`, `ntfy_access_token`, or `app_settings_ntfy_active_idx` (and add a Web Push active-settings partial index if cron benefits).
  3. `DROP INDEX IF EXISTS public.app_settings_ntfy_active_idx;`
  4. `ALTER TABLE public.app_settings DROP COLUMN IF EXISTS ntfy_topic_url, DROP COLUMN IF EXISTS ntfy_access_token;`
  5. `ALTER TABLE public.device_tokens ADD COLUMN IF NOT EXISTS fcm_token TEXT NULL CHECK (fcm_token IS NULL OR char_length(fcm_token) <= 512), ADD COLUMN IF NOT EXISTS fcm_token_updated_at TIMESTAMPTZ NULL, ADD COLUMN IF NOT EXISTS fcm_announcements_enabled BOOLEAN NOT NULL DEFAULT TRUE;`
  6. `ALTER TABLE public.announcements ADD COLUMN IF NOT EXISTS fcm_broadcasted_at TIMESTAMPTZ NULL;` (prevents duplicate FCM broadcasts on edits/retries and enables accurate draft-to-active / `starts_at` gating).
  7. `CREATE INDEX IF NOT EXISTS device_tokens_user_fcm_active_idx ON public.device_tokens (user_id) WHERE revoked_at IS NULL AND fcm_token IS NOT NULL;`
  8. `CREATE UNIQUE INDEX IF NOT EXISTS device_tokens_fcm_token_unique_idx ON public.device_tokens (fcm_token) WHERE revoked_at IS NULL AND fcm_token IS NOT NULL;` (prevents cross-account FCM push/alarm-dismissal leakage and same-device duplicate pushes).
  9. Add atomic `public.register_device_push_token_atomic(p_device_token_id uuid, p_user_id uuid, p_fcm_token text, p_announcements_enabled boolean DEFAULT NULL)` (`SECURITY INVOKER`, `SET search_path = ''`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE TO service_role`) which atomically clears `fcm_token = NULL` from any other active row holding `p_fcm_token` and updates the caller's active `device_tokens` row using `fcm_announcements_enabled = COALESCE(p_announcements_enabled, fcm_announcements_enabled)` in one transaction (eliminating `23505` races AND preventing routine `onNewToken` / JS boot syncs from resetting an opted-out device back to `TRUE`).
  10. Update any existing RPC referencing dropped `ntfy_topic_url`/`ntfy_access_token` (verify strictly 1 overload per RPC name).
  11. `NOTIFY pgrst, 'reload schema';`
- **RLS & Security:** Zero relaxation of default-deny RLS; `fcm_token` stays server-only in `device_tokens`, is atomically transferred via `register_device_push_token_atomic`, and is cleared (`fcm_token = NULL`) whenever a device logs out, is revoked, or is pruned.
- **Deploy Order (Dual-Environment Staging → Production):**
  1. Deploy `v2.5.0` + migration `0018` to **Staging** (`test.medolingo.me`) first with `FCM_*` unset to isolate SSE/`MAGHRIB`/`ntfy` verification; verify `/api/health` (`app_version: "2.5.0"`), SSE streaming, and legacy `v2.4.2` compatibility.
  2. Enable `FCM_*` env vars on Staging and test end-to-end Android widget wake.
  3. Apply `0018` + deploy `v2.5.0` to **Production** (`mohasba.medolingo.me`) using the same build -> migrate -> `<2s` swap sequence.
- **Rollback Plan:** Revert Git commit/Docker image; if DB rollback is ever required, re-add nullable `ntfy_topic_url`/`ntfy_access_token` columns (data-free) and restore `rollover_mode` check after updating any `'MAGHRIB'` rows to `'FAJR'`.

### 2. Server Real-Time & FCM Contracts
- **`src/server/services/widget-cache.ts` & `src/server/services/realtime/event-bus.ts`:**
  - Anchor ALL mutable state in `widget-cache.ts` (`processBootId`, `globalRevisionSeq`, `announcementRev`, `userWidgetCache`, `alarmAckCache`, `rateLimitBuckets`) on `globalThis[Symbol.for('mohasba.widgetCache.v1')]`, and anchor `event-bus.ts` subscriber registries on `globalThis[Symbol.for('mohasba.realtime.eventBus.v1')]` so separate Next.js standalone route bundles share one authoritative state.
  - Bounded `Map<string, Set<RealtimeClient>>` (`MAX_STREAMS_PER_USER = 8` evicting oldest, `MAX_GLOBAL_STREAMS = 1000`, `HEARTBEAT_MS = 25_000`, `MAX_STREAM_AGE_MS = 30 * 60_000`, reconnect burst rate-limit).
  - Exports `registerRealtimeClient`, `publishUserRealtimeEvent(userId, event)`, `publishBroadcastRealtimeEvent(event)`, `disconnectUserRealtimeClients(userId, deviceTokenId?)`.
- **`src/app/api/realtime/stream/route.ts`:**
  - Explicitly exports `export const dynamic = 'force-dynamic'; export const runtime = 'nodejs';`.
  - Authenticated via `handleAuthedAppRoute(..., { affectsWidgetSnapshot: false })` + explicit `min_client_version` `426` check on Native clients.
  - Returns `ReadableStream` with `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
  - Immediately emits zero-DB-hit `event: ready\ndata: {"rev":...,"announcementRev":...,"bootId":"..."}\n\n` so reconnecting clients catch up across 30-min rotations, network blips, or container restarts (`bootId` change).
  - Cleans up strictly in both `req.signal.addEventListener('abort', ...)` and `ReadableStream.cancel()`.
- **`src/server/http/route-handler.ts` & `src/server/security/cors.ts`:**
  - Add `X-Mohasba-Client-Id` to `NATIVE_CORS_ALLOW_HEADERS`; remove deleted `/api/settings/test-ntfy` & `/api/settings/ntfy-reveal` from `NON_WIDGET_ROUTE_PREFIXES`.
  - In `route-handler.ts` on `2xx` mutating route where `doesRouteAffectWidgetSnapshot(...)` is true: call `bumpUserWidgetRevision(userId)` -> `publishUserRealtimeEvent(userId, { kind: 'sync', rev, sourceId })` -> `scheduleFcmSyncPing(supabase, config, userId, { rev, sourceDeviceTokenId: user.deviceTokenId ?? null })`.
  - In `POST /api/alarms/ack`: publish `alarm_ack` to SSE + immediate `sendFcmAlarmAck(..., { excludeDeviceTokenId: user.deviceTokenId ?? null })`.
  - In `/api/owner/announcements`: bump cached `announcementRev` and publish `announcement` broadcast to SSE on create/update/deactivate; trigger detached paginated `sendFcmAnnouncementBroadcast(...)` (`concurrency = 10`, `5s` timeout, `.range()` pagination, active non-suspended users with `device_tokens.fcm_announcements_enabled = true` only) ONLY when an announcement transitions to active-now (`is_active = true`, `(starts_at IS NULL OR starts_at <= now())`, `(ends_at IS NULL OR ends_at > now())`, `fcm_broadcasted_at IS NULL`, atomically stamping `fcm_broadcasted_at` first).
  - In `POST /api/logout`, `POST /api/auth/native/logout`, `signout-all`, password change/reset, device revoke, owner suspend, and user deletion: call `disconnectUserRealtimeClients(...)` and clear `fcm_token = NULL` on revoked devices.
- **`src/server/services/realtime/fcm-sender.ts`:**
  - Anchor debounce/rate-limit/OAuth-token caches on `globalThis[Symbol.for('mohasba.realtime.fcm.v1')]` with bounded LRU eviction, single-flight Google OAuth2 token refresh (`50m` TTL), and 1-shot cache-invalidate + retry on FCM `401`.
  - Optional env config: `FCM_SERVICE_ACCOUNT_JSON` (or `FCM_PROJECT_ID` + `FCM_CLIENT_EMAIL` + `FCM_PRIVATE_KEY` with explicit `.replace(/\\n/g, '\n')` PEM unescaping). No-op if absent.
  - Pure Node `crypto.createSign('RSA-SHA256')` JWT -> `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send` (strictly HTTPS to `fcm.googleapis.com` / `oauth2.googleapis.com`).
  - Strict HTTP v1 schema: `message: { token, data: { kind, rev, ... } /* all string values */, android: { priority: 'high' | 'normal', collapse_key: 'mohasba_sync' | 'mohasba_alarm_ack', ttl: '300s' | '120s' } }`.
  - Coalesced 2s trailing debounce uses **intersection semantics** for `excludeDeviceTokenId` (exclude `devA` ONLY if *every* event in the 2s window originated from `devA`).
  - Hourly cap (`30/hr`, downgrade `>15/hr` to `normal`); clear stale token ONLY on explicit FCM `UNREGISTERED` (`404`) or token-specific `INVALID_ARGUMENT` matching `WHERE id = $1 AND fcm_token = $2` (never blanket `400` wipe).
- **`src/app/api/auth/native/devices/push-token/route.ts`:**
  - `POST` (`{ fcm_token, announcements_enabled? }`) invokes `register_device_push_token_atomic`; `DELETE` clears `fcm_token = NULL`. Strictly requires `user.authMode === 'bearer' && user.deviceTokenId`.

### 3. Client Real-Time, Auth, Domain & UX Modules
- **Real-Time Client (`src/client/sync/realtime-client.ts`, `src/client/store/use-realtime-sync.ts`, `src/client/api/api-client.ts`):**
  - Module-level per-tab `CLIENT_INSTANCE_ID` attached as `X-Mohasba-Client-Id` in `apiFetch`.
  - Verify/enhance `fetchWithTimeout` / `apiFetch` to compose caller `AbortSignal` (`AbortSignal.any` or linked controller) and detach the initial connect timeout as soon as response headers resolve.
  - Connects to `/api/realtime/stream` when `authStatus === 'unlocked' && isOnline && document.visibilityState === 'visible'`.
  - Handles `ready` (catch-up delta bootstrap whenever `lastBootId !== null && (ready.bootId !== lastBootId || ready.rev !== lastSeenRev)` and `refreshBell()` whenever `lastBootId !== null && (ready.bootId !== lastBootId || ready.announcementRev !== lastAnnouncementRev)`), `sync` (skip if `sourceId === CLIENT_INSTANCE_ID`, else debounced `150ms` `refreshBootstrap({ full: false })`), `announcement` (`refreshBell()`), `alarm_ack` (custom event to stop active native alarm).
  - Exponential backoff (`1s → 2s → 5s → 15s → 30s` + jitter, including on `503`); halts on `401`/`403`/`426`.
- **Maghrib Domain Math (`src/domain/prayer-engine.ts` & `src/domain/reminders.ts`):**
  - `resolveIslamicDate`: under `'MAGHRIB'`, `nowMs >= computePrayerTimesForDay(civilDate, settings).maghrib ? addDaysIso(civilDate, 1) : civilDate`.
  - `resolveIslamicDayEndInstant(islamicDate)`: under `'MAGHRIB'`, returns `computePrayerTimesForDay(islamicDate, settings).maghrib`.
  - `resolvePeriodWindowsForDay(isoDate)`: under `'MAGHRIB'`, anchor `MAGHRIB` on `D-1` ONLY when `start_offset_min >= 0` (pre-Maghrib negative offsets anchor on `D`); anchor `ISHA` on `D-1`; for `FIXED_TIME`, strictly partition `[Maghrib(D-1), Maghrib(D))` (`D-1` if `>= Maghrib(D-1)`, else `D` if `< Maghrib(D)`, else **skip emitting** the window on that single DST fall-back gap day so `prayer-engine.ts:565` never creates a 24-hour zombie window or `D+1` collision).
  - `resolveNightlyDigestWindow`: under `'MAGHRIB'`, digest always summarizes `civilDate` (pre-Maghrib = day approaching Maghrib end; post-Maghrib = daytime just completed at Maghrib, never unstarted `civilDate + 1`).
  - Cross-version safety: strip legacy `ntfy_*` keys in both `/api/import` and `PATCH /api/settings`; enforce targeted `426 CLIENT_UPDATE_REQUIRED` centrally in `handleAuthedAppRoute` across **both `GET` and mutating routes** (respecting `options.allowOutdatedClient`, gated strictly on `Boolean(clientVersionHeader) && !isClientVersionSupported(clientVersionHeader, '2.5.0')` so Web and `>=2.5.0` clients pay 0 extra DB queries) whenever `app_settings.rollover_mode === 'MAGHRIB'`. Audit all future-date / `active_from` guards against `islamicDate = civilDate + 1`.
- **Android Widgets & Conditional FCM (`android/app/`):**
  - Extract `WidgetSyncRunner.kt` shared between `WidgetSyncWorker` (background) and `ForceWidgetSyncAction`, backed by an app-scoped `CoroutineScope(SupervisorJob() + Dispatchers.IO)` single-flight `Deferred` (with tight OkHttp connect/read timeouts) so `ForceWidgetSyncAction` strictly awaits `withTimeoutOrNull(5_500) { deferred.await() }` inside `goAsync()` before falling back to expedited `REPLACE` WorkManager — guaranteeing `goAsync()` finishes in `<= 5.5s` even on blackholed sockets; flush pending widget taps BEFORE fetching snapshot (`forceBypassEtag = true`) while `WidgetStateResolver` preserves any remaining unsent pending taps on top of the fetched snapshot; track `refreshingStartedAtMs` (`12s` render TTL + `try/finally` clear) + unconditional widget redraw.
  - Upgrade `QuickLogGlanceWidget.kt` (`X / Y` progress bar, `48dp` `↻`, cleaner rows, remaining-only) and `CompactStatusGlanceWidget.kt` (progress pill + discrete `↻`), and regenerate PNG + XML previews via `scripts/generate-android-widget-previews.mjs`.
  - Conditional Gradle Firebase wiring (`android/app/build.gradle`): `hasGoogleServices = file("google-services.json").exists()`, `src/fcmEnabled/{java,AndroidManifest.xml}` vs `src/fcmDisabled/java` sourceSets + `MohasbaFirebaseMessagingService.kt` (persisting `onNewToken` natively + syncing both on `onNewToken` if Bearer exists and on JS boot with `announcements_enabled` omitted so opt-out is preserved; Zero-PII/Zero-Music `IMPORTANCE_LOW` `setSound(null, null)` announcement notification channel checking `areNotificationsEnabled()`, catching `SecurityException`, using `FLAG_IMMUTABLE` launch `PendingIntent`, and verifying unlocked Bearer + mirrored `!pendingLogout` in `RuntimeMetaRepository`; Direct-Boot guard preventing `FirebaseApp` init before `UserManager.isUserUnlocked`).
- **Mobile Google OAuth Fixes:**
  - `src/server/services/oauth/google-oauth-callback.ts` & `native-oauth-exchange.ts`: when `google_sub` is new and `policy.registration_mode === 'open'` (`allowed_auth_methods !== 'password_only'`), reuse the shared atomic user+workspace provisioning RPC/service with sanitized derived ASCII username (`user_<csprng>` fallback when empty/short/reserved, honoring reserved `ownerUsername`); on `23505`, re-query `google_sub` first to handle concurrent double-taps idempotently before retrying username suffix (never auto-linking password accounts by email); issue session/token directly and redirect Web to `/?google_login=1`.
  - `src/client/store/use-provider-lifecycle.ts` & `use-auth-actions.ts`: clear `pending_logout` in IDB (and mirrored `RuntimeMetaRepository.setPendingLogout(false)` on Capacitor) on ALL verified `200` login/OAuth-exchange/signup completions (Web, Capacitor, password); on Web `/?google_login=1` (scrubbed immediately), bypass pre-probe offline logout ONLY for the initial bootstrap probe and clear `pending_logout` strictly AFTER receiving an authenticated `200` bootstrap.
  - `src/client/runtime/capacitor/capacitor-oauth-bridge.ts` + `MainActivity.kt` + `RuntimeMetaRepository.kt` + `use-provider-lifecycle.ts`: persist 10-min PKCE `{ codeVerifier, startedOrigin, purpose, createdAtMs }` strictly in native Android prefs (never `sessionStorage`), buffer `mohasba://oauth/callback` in `MainActivity.onCreate`/`onNewIntent`, wire cold-boot recovery in `use-provider-lifecycle.ts` (strictly after `hydrateServerOriginFromIdb()`) that drains any buffered callback + persisted PKCE, executes `POST /api/auth/native/google/exchange` with `omitNativeAuth = purpose === 'login'`, clears native PKCE + `pending_logout` + widget state, and routes all 3 outcomes (`authenticated` → store token & bootstrap, `needs_invite` → hand `pendingToken` + `codeVerifier` into React state for invite modal, `linked`/`reauthenticated` → refresh account state); set `BROWSER_CLOSE_GRACE_MS = 6_000ms` and call `clearCapacitorWidgetState()` on native OAuth finalize.
- **UX & Backlog Polish:**
  - `src/client/components/period-countdown.tsx` + `src/app/globals.css` + `src/app/ux-compact-now.css`: fixed-width tabular/monospace numeric font stack + `min-width` (`ch`) + remove stray space node + prevent CompactNow wrap jitter.
  - `src/client/components/views/week-view/week-view-desktop-cell.tsx` + `week-view.tsx`: keep `<button>` DOM tree stable across `hasNote` toggles, plus coordinate-based `restoreFocusToGrid` on `CellEditorDialog` close.
  - `src/domain/shortcuts.ts`: output Latin keycaps only (`S`, `I`, `O`, `,`) while preserving physical `e.code` matching.
  - `[QF-019]` (`now-period-panel.tsx`, `now-daily-wrapup-panel.tsx`), `[QF-020]` (`actions-form-utils.ts`, `target-evolution-dialog.tsx`), `[QF-021]` (sync validation before closing modal + in-flight entity lock + "إعادة الفتح مع التعديلات" error-toast recovery + explicit `btn-spinner`/`aria-busy`/`disabled` on in-page action buttons).
- **Linux Nix Packaging (`nix/package.nix`, `flake.nix`, `default.nix`, `shell.nix`, `flake.lock`):**
  - Single shared `nix/package.nix` invoked by both `flake.nix` and `default.nix`: separate `buildNpmPackage` (`dist-native`) -> `rustPlatform.buildRustPackage` (staging `dist-native` at `../dist-native` before `buildPhase`, enabling `tauri/custom-protocol`, skipping `beforeBuildCommand`, omitting `tauri.release.conf.json` updater) wrapped with `wrapGAppsHook3` (GTK 3), `glib-networking`, `webkitgtk_4_1`, `--prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ libayatana-appindicator ]}`, `alsa-lib`, `libsecret`, `dbus`, `openssl`, `.desktop` & icons; `devShells.default` + `shell.nix` with `XDG_DATA_DIRS` hook.

## Research & Evidence

- **Codebase Root-Cause Inspection (`2026-12-21`):**
  - `Readex Pro Variable` (`node_modules/@fontsource-variable/readex-pro/files/readex-pro-latin-wght-normal.woff2`) verified `tnum: false` -> explains `PeriodCountdown` jitter (`src/client/components/period-countdown.tsx:137-149`, `src/app/globals.css:211-213, 1085-1136`).
  - `src/client/components/views/week-view/week-view-desktop-cell.tsx:307-317` conditional `<Tooltip>` unmount verified as exact cause of `AppDialog` `target.isConnected === false` (`src/client/components/app-dialog.tsx:31-63`).
  - `src/client/store/use-provider-lifecycle.ts:158-180` (`pending_logout` trap) and `src/client/runtime/capacitor/capacitor-oauth-bridge.ts:153-275` (in-RAM PKCE + 2.5s close grace) verified as mobile OAuth loop root causes.
  - `android/.../widgets/WidgetActionCallbacks.kt:114-123` + `WidgetSyncWorker.kt:45-273` + `QuickLogGlanceWidget.kt:177-193` verified all 6 widget refresh defects.
  - `src/server/http/route-handler.ts:271-279` + `src/server/services/widget-cache.ts:91-119` verified centralized mutation revision hook ideal for SSE + FCM fan-out.
  - `src/domain/prayer-engine.ts:425-580` verified exact `rollover_mode` anchor points and `isPreExpiry` coupling at line `588`.
- **External Best Practices Verified (`2026-12-21`):**
  - Next.js App Router standalone SSE with `ReadableStream`, `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, and `fetch` `ReadableStream` consumer for `Authorization: Bearer`.
  - Android 2025/2026 Jetpack Glance hybrid sync best practice: FCM silent high-priority data push (strictly coalesced/rate-capped) + `WorkManager` periodic baseline + direct user-triggered refresh.
  - Tauri v2 Nix flake best practice: separate `buildNpmPackage` frontend build + `rustPlatform.buildRustPackage` with `webkitgtk_4_1`, `wrapGAppsHook3`, `glib-networking`, `libayatana-appindicator`, `alsa-lib`, `libsecret`, and `XDG_DATA_DIRS` devShell hook.

## Planned ADR

- Target file: `docs/baseline/adrs/ADR-009-v25-realtime-maghrib-ntfy-retire-nix.md`
