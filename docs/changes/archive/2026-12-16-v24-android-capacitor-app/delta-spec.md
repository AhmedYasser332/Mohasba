# Delta Spec — `v2.4` Native Android App (`Capacitor 8` + `Jetpack Glance` + Offline Alarms)

> Exact specification delta against Post-MVP Baseline `v2.3.3` ([system-map.md](../../baseline/system-map.md), [invariants.md](../../baseline/invariants.md)).

---

## 1. Domain Core Delta (`src/domain/*` — Strictly Pure TypeScript)

### 1.1 Normalized 14-Day `WidgetHorizonSnapshot` & Canonical `alarm_key` Helpers (`src/domain/scheduler/`)
- **Keep existing `buildWidgetSnapshot()`** intact for backward compatibility (Tauri & tests).
- **Add `buildWidgetHorizonSnapshot(params)`** in `src/domain/scheduler/widget-snapshot.ts` & `alarm-types.ts` returning `WidgetHorizonSnapshot` (`version: 2`, max payload `<= 64 KiB`):
  - `version: 2`
  - `generatedAtMs: number`
  - `horizonDays: number` (default `14`, clamped `1..14`)
  - `ianaTimezone: string`
  - `workspaceEpoch: number`
  - `excludePercentageFromBulkDone: boolean`
  - `excludeMultiBoundFromBulkDone: boolean`
  - `showHijriDate: boolean`
  - `appBadgeMode: AppBadgeMode`
  - `openQadaaCount: number`
  - `completedPeriodKeys: string[]` (precomputed via `computeCompletedPeriodKeys()` so Kotlin never duplicates period-completion math — preserves Invariant #1).
  - `actionsCatalog: WidgetActionMeta[]` (ordered indexed array `0..N-1` — eliminating 4x 36-byte UUID repetition so a 30-deed × 15-day horizon stays `~12–16 KiB` raw, well under the `<= 64 KiB` cap!) where `WidgetActionMeta` = `{ actionId, periodId, title, sortOrder, isMosqueAction, supportsPercentage, activeTargetVersionId, targetLabel }`.
  - `windows: WidgetHorizonWindow[]` (sorted by `startInstantMs`, `period.sortOrder`) covering `[todayIslamicDate - 1, todayIslamicDate + horizonDays]`, each containing `{ periodId, title, islamicDate, hijriLabel, isWhiteDay, startInstantMs, endInstantMs, actions: Array<[actionIdx: number, flags: number]> }` where `flags` is a 3-bit precomputed bitmask (`1 = COMPLETION_REQUIRED` from `computeCompletedPeriodKeys()`, `2 = BULK_MOSQUE` from `planMosqueDone`, `4 = BULK_PERIOD` from `planPeriodDone` respecting `exclude_percentage_from_bulk_done` and `exclude_multi_bound_from_bulk_done`) and rows are pre-filtered via `isActionAvailableOnDate()` + parent `Period` bounds — so **Kotlin duplicates zero lifecycle, completion, bulk-done, or Islamic calendar rules** while staying `~12–16 KiB` raw!
  - `logsByCell: Record<string, WidgetCellLog>` keyed by `${actionId}::${islamicDate}` (matching `makeCellKey()`), matching `DailyLog` 1:1: `{ status: CellStatus | null, availabilityOverride: AvailabilityOverride | null, percentValue: number | null, rowVersion: number | null, note: string | null, noteUpdatedAt: string | null, updatedAtMs: number }`.
- **Add `resolveWidgetStateAtInstant(horizon, nowMs, pendingQueue)`** (pure TS mirror used in unit tests to verify Kotlin's exact selection algorithm: active window where `startInstantMs <= nowMs < endInstantMs`, next window, remaining count, offline period-completion check against bit `1` `COMPLETION_REQUIRED`, and remaining unlogged subsets for bit `2` `BULK_MOSQUE` / bit `4` `BULK_PERIOD`).
- **Add canonical `formatAlarmAckKey(baseAlarmKey, snoozeIndex)` & `deviceClass`-Independent `alarmKey` Guarantee** in `src/domain/scheduler/alarm-types.ts` & `snapshot-builder.ts`:
  - `alarmKey` generation is guaranteed identical across `deviceClass: 'desktop'` and `deviceClass: 'mobile'` for `target_devices === 'all'` rules.
  - `ScheduledAlarmEvent` carries `targetDevices` and canonical `periodKey` (`periodId ? "${islamicDate}:${periodId}" : null`, matching `computeCompletedPeriodKeys()` and Rust Desktop `completed_period_keys`; nightly digest uses `"${islamicDate}:__nightly_digest__"`) consistently across TS, Rust (`src-tauri/src/scheduler/types.rs`), and Kotlin — Rust and Kotlin consume `periodKey` verbatim from the snapshot.
  - `formatAlarmAckKey(baseAlarmKey, snoozeIndex)` (`snoozeIndex <= 0 ? baseAlarmKey : "${baseAlarmKey}|snooze:${snoozeIndex}"`) prevents snoozed re-fires from self-silencing against an earlier snooze ack.
- **Add `ANDROID_DEFAULT_PREFS` & validation schemas** in `src/domain/scheduler/android-prefs.ts`:
  - `autoSilenceSec`: `30 | 60 | 120 | 180 | 300` (default **`120`** — 2 minutes).
  - `gentleVolumeRampEnabled`: `boolean` (default **`true`**, 15s linear ramp).
  - `desktopPriorityDelaySec`: `0 | 10 | 15 | 30` (default **`15`** — 15s grace delay for `target_devices = 'all'` alarms when online).
  - `alarmVolume`: `number` (`0.1..1.0`, default `0.85`).
  - `alarmVibrate`: `boolean` (default `true`).
  - `mutedUntilMs`: `number | null` (default `null`).
  - `widgetPrivacyMode`: `boolean` (default `false` for `4×2` Interactive, `true` for `2×2` Compact; overridable per widget instance).
  - `hapticsEnabled`: `boolean` (default `true`).

### 1.2 Version Parity (`src/domain/changelog.ts`)
- Bump `APP_VERSION` to `'2.4.0'` at release prep with full 5-way version parity (`package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `android/app/build.gradle` `versionName` + monotonic `versionCode`).
- Keep `MIN_CLIENT_VERSION = '2.2.0'` (zero forced lockout of `v2.2`/`v2.3` Desktop clients).

---

## 2. Database & Server API Delta (`supabase/migrations/0017_*`, `src/server/*`, `src/app/api/*`)

### 2.1 Migration `0017_v24_android_widget_and_alarm_acks.sql`
- **Table `public.alarm_acks` (22nd table):**
  - Columns: `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`, `alarm_key TEXT NOT NULL CHECK (char_length(alarm_key) BETWEEN 1 AND 160)`, `action TEXT NOT NULL CHECK (action IN ('dismissed', 'snoozed', 'completed'))`, `source_device_id UUID NULL REFERENCES public.device_tokens(id) ON DELETE SET NULL`, `acked_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours')`.
  - Primary Key: `(user_id, alarm_key)`.
  - Index: `idx_alarm_acks_expires_at ON public.alarm_acks (expires_at)`.
  - RLS: `ALTER TABLE public.alarm_acks ENABLE ROW LEVEL SECURITY;` (default-deny; zero policies for `anon`/`authenticated`).
- **Atomic RPCs (`SECURITY INVOKER`, `SET search_path = ''`, `service_role`-only — 27th & 28th RPCs):**
  - `public.upsert_alarm_ack_atomic(p_user_id uuid, p_alarm_key text, p_action text, p_source_device_id uuid DEFAULT NULL) RETURNS jsonb`: validates action/length, deletes expired rows for `p_user_id`, upserts `(user_id, alarm_key)` with `expires_at = now() + interval '24 hours'`, caps active rows per user at `200` (evicting oldest `acked_at`).
  - `public.cleanup_expired_alarm_acks_atomic() RETURNS integer`: deletes `expires_at <= now()` in bounded batch (`<= 5000`), called from daily cron maintenance.

### 2.2 In-Memory Revision, Auth-Cache, Completion & Alarm-Ack Cache (`src/server/services/widget-cache.ts`, `device-token-service.ts`, `cors.ts`)
- Random per-process `PROCESS_BOOT_ID = randomBytes(4).toString('hex')` generated once at module startup + a single process-wide monotonic counter (`let globalSeq = 0; nextRevision = () => ++globalSeq`) drawn on **every cache entry creation AND every bump** — guaranteeing neither Docker restarts nor LRU evictions can ever reuse a revision number or produce an ETag collision!
- **Opt-In Bounded `60s`-TTL In-Memory Bearer Token Cache** in `src/server/services/auth/device-token-service.ts` (keyed by `sha256(rawToken)`, max `2,000` entries, enforcing `is_active`, `session_version`, `expires_at`, and `MIN_CLIENT_VERSION` in RAM; **immediately invalidated** on token revoke, logout, `signout-all`, password change/reset, owner user suspension, **step-up `reauth_verified_until` updates**, and **`issueDeviceToken()` LRU evictions (`DEVICE_TOKEN_MAX_ACTIVE = 20`)**). Live-DB verification stays the strict default (`allowBearerCache: false`) in `guardAppRequest()`/`handleAuthedAppRoute()` so step-up reauth and sensitive mutating routes NEVER read stale auth state; `allowBearerCache: true` is opted in **strictly** on `GET /api/widget/snapshot` and `GET/POST /api/alarms/ack` alongside split per-device in-memory rate-limit buckets, achieving **true `0` Supabase DB queries** on `304` and ringing-window polls!
- Bounded LRU (`max 5,000` users) storing `{ revision: number; etag: string | null; nextTransitionMs: number; completedPeriodKeys: Set<string> | null; completedRevision: number }`.
- **Atomic Invalidation + Compare-And-Set (CAS) Cache Population (Zero Stale `304` / Zero Read-Write Race):**
  - `bumpUserWidgetRevision(userId)` atomically sets `entry.revision = ++globalSeq`, `entry.etag = null`, `entry.completedPeriodKeys = null`, `entry.nextTransitionMs = 0`!
  - `bumpUserWidgetRevision(userId)` is **automatically invoked from a single centralized post-`2xx` mutation hook** (`src/server/http/route-handler.ts`, running strictly when `response.status >= 200 && response.status < 300` on authenticated mutating routes with an explicit `affectsWidgetSnapshot?: boolean` option — defaulting `true` on mutating routes, explicitly `false` on `/api/alarms/ack`, `/api/auth/*`, `/api/devices/*` so `POST /api/alarms/ack` never self-invalidates `completedPeriodKeys` or widget `ETag` mid-ring! — plus `withUserMutation(userId, fn)` for non-route writers), backed by an automated Vitest route-inventory test verifying every mutating route explicitly opts in or out!
  - On any cache miss (`GET /api/widget/snapshot` OR `GET /api/alarms/ack` `completedPeriodKeys` repopulation), the server captures `rev0 = getOrCreateEntry(userId).revision` **BEFORE** reading Supabase, and writes `etag` / `completedPeriodKeys` back to the cache **ONLY IF `currentEntry.revision === rev0`** (compare-and-set; if a concurrent mutation bumped `revision` mid-read, the response still returns `200 OK` without poisoning the cache!).
- Bounded LRU (`max 5,000` keys) for recent `alarm_acks` (`userId|alarmKey -> { action, sourceDeviceId, ackedAt, expiresAtMs }`) populated on `POST /api/alarms/ack` and read-through on `GET /api/alarms/ack` for `< 1ms` `0`-DB-query ringing-window checks.
- **CORS Update (`src/server/security/cors.ts`):** Add `If-None-Match` to `NATIVE_CORS_ALLOW_HEADERS` and `ETag, X-Mohasba-Widget-Next-Transition-Ms` to `NATIVE_CORS_EXPOSE_HEADERS` (maintaining zero `Access-Control-Allow-Credentials`).

### 2.3 New API Endpoints
1. **`GET /api/widget/snapshot`** (`src/app/api/widget/snapshot/route.ts`):
   - Auth: `guardAppRequest({ allowBearerCache: true })` + per-device in-memory rate-limit bucket (`120 req / 15 min`).
   - **Unified Single-ETag Zero-DB-Hit `304 Not Modified` Fast Path:** Performs RFC 9110 weak ETag comparison (`stripOptionalWeakPrefix(ifNoneMatch) === stripOptionalWeakPrefix(entry.etag)`), returning `304` with `ETag`, `Cache-Control: private, no-cache`, and **true `0` Supabase queries** ONLY when `entry.etag !== null` AND weak-matches **AND** `Date.now() < entry.nextTransitionMs`.
   - On cache miss / stale ETag / crossed period boundary: captures `rev0 = entry.revision` before DB read, loads user workspace snapshot, runs pure-TS `buildWidgetHorizonSnapshot({ horizonDays: 14, ... })` **AND** `buildNativeSchedulerSnapshot({ horizonDays: 14, deviceClass: 'mobile', ... })` (`~8–12 KB` raw / `~2 KB` gzipped — one unified payload eliminates dual-ETag churn and keeps the 14-day alarm schedule permanently fresh!), computes `nextTransitionMs` (earliest upcoming `startInstantMs` or `endInstantMs` `> nowMs`, clamped `<= nowMs + 6h`), stores `ETag = W/"v2:${PROCESS_BOOT_ID}:${workspaceEpoch}:${rev0}:${activePeriodId}:${activeDate}"` + `completedPeriodKeys` into cache **ONLY IF `entry.revision === rev0`** (CAS), and returns `200 OK` JSON (`{ serverRevision: rev0, widgetHorizon, schedulerSnapshot }`) with `ETag`, `Cache-Control: private, no-cache`, and `X-Mohasba-Widget-Next-Transition-Ms`.
2. **`POST /api/alarms/ack` & `GET /api/alarms/ack?alarmKey=...[&periodKey=...]`** (`src/app/api/alarms/ack/route.ts`):
   - Auth: `guardAppRequest` (`60s`-TTL Bearer cache; response sets `Cache-Control: private, no-store`).
   - **Split Per-Device In-Memory Rate Limits:** `GET` uses a per-device-token bucket (`240 req / 5 min` per device) while `POST` uses a **separate dedicated per-device bucket (`60 req / 5 min`)** so intense polling can **never** `429`-starve a user's dismiss `POST`! On `429`, clients fail-safe: stop polling for the active ring instance and keep ringing locally until user acts or `autoSilenceSec` expires.
   - `POST`: validates `{ alarm_key: string (1..160), action: 'dismissed' | 'snoozed' | 'completed' }`, calls `upsert_alarm_ack_atomic`, updates in-memory ack cache, returns `{ ok: true, ackedAt }`.
   - `GET`: validates `alarmKey` (`1..160`) and optional `periodKey` (`${islamicDate}:${periodId}` or `${islamicDate}:__nightly_digest__`, consumed verbatim from `ScheduledAlarmEvent`/`WidgetHorizonWindow`), checks in-memory ack cache + `alarm_acks` table AND (when `periodKey` is supplied) checks `completedPeriodKeys` for the current `revision` (**repopulating** `completedPeriodKeys` in `userWidgetCache` on cache miss via CAS, expiring at the next Islamic day rollover, so a partial sync mid-ring never causes a 3s DB storm!). Computes **`ackedByOtherDevice: boolean`** server-side comparing `ack.sourceDeviceId !== callerDeviceTokenId` (so existing `v2.3` Desktop Keyring entries without a cached local `deviceId` work seamlessly!). Returns `{ acked: boolean, ackedByOtherDevice: boolean, periodCompleted: boolean, action: string | null, ackedAt: string | null }`.

### 2.4 Cron Maintenance Extension
- Extend existing daily cleanup inside `/api/cron/tick` (WITHOUT touching any `ntfy` dispatch paths!) to call `cleanup_expired_alarm_acks_atomic()`.

---

## 3. Shared Client & Desktop Delta (`src/client/*`, `src/native-app/*`, `src-tauri/*`)

### 3.1 Capacitor Runtime Bootstrap (`src/client/runtime/capacitor/*`)
- Mirror `src/client/runtime/tauri/` cleanly:
  - `index.ts` — `bootstrapCapacitorRuntime()` called alongside `bootstrapTauriRuntime()` in `src/native-app/main.tsx`.
  - `capacitor-plugins.ts` — typed `registerPlugin` wrappers for our 4 custom Kotlin plugins (`MohasbaSecureStorage`, `MohasbaAlarmScheduler`, `MohasbaWidgetBridge`, `MohasbaAppUpdater`) with strict `Capacitor.isNativePlatform()` & `Capacitor.isPluginAvailable(...)` guards and web no-op fallbacks.
  - `capacitor-token-storage.ts` — registers `TokenStorageAdapter` (`scopedPerOrigin: true`) backed by Hardware Android Keystore + DataStore; surfaces degraded-RAM warning state if Keystore fails sentinel probe.
  - `capacitor-oauth-bridge.ts` — registers `NativeOAuthBridge` using `@capacitor/browser` (Chrome Custom Tabs) + `@capacitor/app` (`appUrlOpen` listener for `mohasba://oauth/callback`) + PKCE S256 against `/api/auth/native/google/{start,exchange,complete}`.
  - `capacitor-scheduler-bridge.ts` — pushes 14-day `NativeSchedulerSnapshot` (`deviceClass: 'mobile'`), `WidgetHorizonSnapshot`, `completedPeriodKeys`, `serverOrigin`, `userId`, and `sessionEpoch` to Kotlin; clears cleanly on logout or origin switch.
  - `capacitor-widget-reconciler.ts` — on app boot/resume/visibility, drains unsent offline Kotlin widget mutations into IndexedDB `OutboxEngine` (deduped by `mutation_id` with two-phase commit ack!) and triggers delta refresh if Kotlin synced mutations in the background.
  - `capacitor-haptics.ts` — thin wrapper around `@capacitor/haptics` honoring `hapticsEnabled` pref.
  - `capacitor-back-button.ts` — handles Android hardware/gesture Back button via a LIFO close-handler stack (open dialogs/drawers -> secondary tabs -> double-tap toast to exit).
  - `capacitor-updater.ts` — checks `android-latest.json` from GitHub Releases (`github` flavor only), verifies semver + `versionCode`, downloads & verifies SHA-256 checksum, triggers `FileProvider` install prompt.

### 3.2 Shared UI & Settings Additions (Minimal, Modular, `<= 450 LOC` per File)
- **Headless `<CapacitorRuntimeBridge />`** mounted in `MohasbaAppShell` (only active when `detectClientRuntime() === 'capacitor'`).
- **New Settings Section `'android'`** (`src/client/components/settings/android/`):
  - Visible ONLY on Capacitor Android (`isAndroidNative` capability in `settings-nav-config.tsx`, mirrored cleanly alongside `'desktop'`!).
  - **`android-reliability-card.tsx`:** Alarmy-inspired live **Alarm Reliability Health Check** (`SCHEDULE_EXACT_ALARM`, Battery Optimization exemption, `POST_NOTIFICATIONS`, `USE_FULL_SCREEN_INTENT`, + OEM Samsung/Xiaomi/Huawei guidance with 1-tap system Settings intents).
  - **`android-alarms-card.tsx`:** Temporary Mobile Mute (`2h` / `until Fajr` / `indefinite`), Desktop-First Priority Delay (`0/10/15/30s`, default `15s`), Gentle Volume Ramp (`ON/OFF`), Auto-Silence (`30s/1m/2m/3m/5m`, default `2m`), Volume slider, Vibration toggle.
  - **`android-widgets-card.tsx`:** Anti-Riyaa privacy mode default toggle, manual "تحديث الـ Widget الآن" button, pending offline widget taps status, and concise guide for pinning `4×2` Interactive & `2×2` Compact widgets.
  - **`android-updates-card.tsx`:** Current version (`v2.4.0`), check for updates, download progress + SHA-256 verified install button (`github` flavor), cleanly hidden/replaced with store notice on `play` flavor.
- **Deep-Link Action Target (`/?view=now&actionId=<uuid>&openPercent=1`):** Buffered inside `MohasbaWidgetBridgePlugin` (handling both cold-start launch intents before JS mounts and warm `MainActivity.onNewIntent()` delivery) so tapping a Percentage deed's title/`%` badge in the Android `4×2` widget reliably focuses that period and opens the percentage picker in `NowView`.
- **Desktop Cross-Device `Synced Dismiss` Daemon Hook (`src-tauri/src/scheduler/`, `src-tauri/Cargo.toml`, `src/client/runtime/tauri/`):**
  - Driven directly inside the **Rust scheduler daemon** (`src-tauri/src/scheduler/ack_client.rs`, adding `reqwest = { version = "0.12", default-features = false, features = ["rustls-tls", "json"] }` in `src-tauri/Cargo.toml` for Linux AppImage portability + `keyring_store.rs` Bearer token + active `server_origin` synced via a new `scheduler_set_server_origin` Tauri command from `src/client/runtime/tauri/tauri-scheduler-bridge.ts` on boot/origin-switch/logout — never throttled by hidden tray WebView2/WebKitGTK timers and preserving `invariants.md` §1.7 where `alarm-popup` has zero Keyring access!).
  - Extends `src-tauri/src/scheduler/types.rs` (`target_devices`, `period_key`) and `src-tauri/src/scheduler/daemon.rs` to wire `ack_client.rs`.
  - On Desktop alarm Dismiss / Snooze (using canonical snooze-scoped `formatAlarmAckKey(baseKey, snoozeIndex)`): fires async `POST /api/alarms/ack`.
  - While a Desktop `'alarm'` (`targetDevices === 'all'`) is actively ringing: polls `GET /api/alarms/ack?alarmKey=...&periodKey=...` every `3s` (bounded to ring duration) and invokes `SchedulerCore::alarm_dismiss(Some(&active_instance_id), now_ms)` (**enforcing `instance_id` TOCTOU matching per `invariants.md` §1.7!**) whenever `ackedByOtherDevice || periodCompleted`!

### 3.3 Edge-to-Edge CSS (`src/native-app/index.html`, `src/app/globals.css`)
- Update `src/native-app/index.html` viewport meta to include `viewport-fit=cover`.
- Define `--safe-area-{top,bottom,left,right}` with fallback `env(safe-area-inset-*, 0px)` + Capacitor `SystemBars` CSS injection so headers, bottom navigation bars, bottom-sheet drawers, and `.floating-toast-stack` never collide with Android 15/16 status bars, camera cutouts, or gesture pills (`0px` horizontal overflow at `360px`).

---

## 4. Native Android Project Delta (`capacitor.config.ts`, `android/**`)

- **Capacitor 8.5 Packages (Exact Aligned Majors):** `@capacitor/core`, `@capacitor/cli`, `@capacitor/android`, `@capacitor/app`, `@capacitor/browser`, `@capacitor/haptics` (all pinned to `8.x`).
- **Gradle & SDK Baseline:** `minSdk = 24`, `compileSdk = 36`, `targetSdk = 36`, JDK `21`, AGP `8.13.x`, Gradle `8.14.3` (pinned via checked-in `gradle-wrapper.properties` + `gradle/libs.versions.toml`), Kotlin `2.2.20` with **`org.jetbrains.kotlin.plugin.compose`** Gradle plugin (NOT legacy `composeOptions`) + Jetpack Glance `1.1.x` + Jetpack DataStore `1.1.x` + WorkManager `2.10.x` + AndroidX Core `1.15.x` + AndroidX Media (`AudioManagerCompat` / `AudioFocusRequestCompat` for `minSdk 24` compatibility!) + OkHttp `4.12.x` (configured with `.cache(null)` so private snapshots never hit unencrypted HTTP disk cache).
- **Product Flavors (`flavorDimensions += "distribution"`) & Per-Flavor Manifest Permission Matrix:**
  - **Base (`src/main/AndroidManifest.xml`):** `INTERNET`, `ACCESS_NETWORK_STATE`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK`, `VIBRATE`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK` (mandatory for `targetSdk 36` `mediaPlayback` FGS), and `USE_FULL_SCREEN_INTENT` (legitimate for alarm-clock apps on both flavors and user-gated on API 34+ via `canUseFullScreenIntent()`, keeping `android-reliability-card.tsx` consistent across flavors).
  - **`github` (`src/github/AndroidManifest.xml`):** adds `REQUEST_INSTALL_PACKAGES`, `USE_EXACT_ALARM` (auto-granted on Android 13–16 for zero-degradation exact alarms + `SCHEDULE_EXACT_ALARM` `maxSdkVersion="32"` for Android 12), and `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, plus `FileProvider` & `ApkSelfUpdaterImpl`.
  - **`play` (`src/play/AndroidManifest.xml`):** adds ONLY `SCHEDULE_EXACT_ALARM`; strictly **forbids** `REQUEST_INSTALL_PACKAGES`, `USE_EXACT_ALARM`, and `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` (uses `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` instead); `ApkSelfUpdaterNoOp` directs to Play Store. Enforced on the final built APKs in CI via `aapt2 dump permissions`.
- **Kotlin Modular Package Structure (`android/app/src/main/java/me/medolingo/mohasba/android/`):**
  - `security/` — `KeystoreCipher.kt`, `SecureTokenRepository.kt`, `MohasbaSecureStoragePlugin.kt`
  - `bridge/` — `RuntimeMetaRepository.kt`, `SnapshotStore.kt`, `PendingMutationQueue.kt`, `MohasbaWidgetBridgePlugin.kt`, `DeepLinkSanitizer.kt`
  - `sync/` — `MohasbaApiClient.kt` (OkHttp, strict TLS, Bearer + `X-Mohasba-Client-Version` + `X-Mohasba-Platform: android`), `WidgetSyncWorker.kt` (15-min Periodic + OneTime flush/refresh with `304` ETag), `AlarmAckClient.kt`
  - `alarms/` — `AlarmPrefsRepository.kt`, `AlarmScheduleManager.kt` (guarded `setAlarmClock()` / `setExactAndAllowWhileIdle()` + DE Direct Boot mirror), `AlarmTriggerReceiver.kt`, `AlarmActionReceiver.kt` (explicit `directBootAware` broadcast handler for notification `إيقاف`/`غفوة`/`تم` buttons), `BootRescheduleReceiver.kt`, `AlarmRingingService.kt` (`mediaPlayback` FGS + `USAGE_ALARM` + Gentle Volume Ramp + Auto-Silence + Synced Dismiss poller), `AlarmRingingActivity.kt` (lock-screen native UI + `enableEdgeToEdge()`), `AlarmNotificationHelper.kt` (versioned channels), `MohasbaAlarmSchedulerPlugin.kt`
  - `widgets/` — `WidgetStateResolver.kt` (pure Kotlin lookup over precomputed `WidgetHorizonSnapshot` + pending queue overlay — zero domain math), `CompactStatusGlanceWidget.kt` (`2×2` / `4×1`), `QuickLogGlanceWidget.kt` (`4×2` resizable), `WidgetActionCallbacks.kt` (`MarkDone`, `MarkMosque`, `BulkDone`, `Refresh`, `TogglePrivacy`), `WidgetReceivers.kt`, `ChronometerHelper.kt` (`AndroidRemoteViews` countdown)
  - `updater/` — `MohasbaAppUpdaterPlugin.kt` + flavor-specific `github/ApkSelfUpdaterImpl.kt` (SHA-256 verified + `FileProvider`) & `play/ApkSelfUpdaterImpl.kt` (no-op).
- **Natural Audio Assets:** `scripts/sync-android-sounds.mjs` copies the 12 CC0 non-musical `.wav` files from `public/sounds/natural/` to `android/app/src/main/res/raw/mohasba_sound_<id>.wav` (strictly ASCII lowercase Android resource names).
- **Unified Brand Icons:** `scripts/generate-android-icons.mjs` generates Adaptive Icon foreground/background + legacy `mipmap-*` + `ic_launcher_monochrome` from *Al-Mizan Petrol* assets.

---

## 5. CI / Release Pipeline Delta (`.github/workflows/`)

- Extend release pipeline (`desktop-release.yml` -> unified multi-platform release or add `publish-android` job into `.github/workflows/desktop-release.yml` while keeping workflow filename/history intact or renaming cleanly — keeping `.github/workflows/desktop-release.yml` or adding a sibling `android-ci.yml` for PRs):
  - **PR / Push CI (`.github/workflows/ci.yml`):** Add an `android-check` job on `ubuntu-24.04` (JDK 21) running `npm run build:native`, `npx cap sync android`, `./gradlew testGithubDebugUnitTest lintGithubDebug assemblePlayDebug` (catches Kotlin/Gradle/Manifest/R8 regressions on every PR!).
  - **Tag Release (`v*` in `.github/workflows/desktop-release.yml`):**
    - `prepare-release`: enforce **5-way version parity** (`package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `android/app/build.gradle` `versionName` + exact `versionCode = major * 10000 + minor * 100 + patch` with `minor < 100 && patch < 100` guard) AND preflight all 4 `ANDROID_KEYSTORE_*` secrets.
    - `publish-android` job (runs in parallel with `publish-tauri` on `ubuntu-24.04`, JDK 21): builds `dist-native/`, runs `npx cap sync android`, decodes `ANDROID_KEYSTORE_BASE64` into `${{ runner.temp }}/release.jks` (shredded in `if: always()`), runs `./gradlew testGithubDebugUnitTest testPlayDebugUnitTest lintGithubDebug assembleGithubRelease assemblePlayRelease` (`lintGithubDebug` enforces `NewApi` against `minSdk 24` on releases too!), **verifies both final built APKs exist and runs `aapt2 dump permissions`** against the explicit per-flavor permission matrix (guaranteeing `app-play-release.apk` has zero `REQUEST_INSTALL_PACKAGES` / `USE_EXACT_ALARM` / `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, and both APKs carry `FOREGROUND_SERVICE_MEDIA_PLAYBACK` + `USE_FULL_SCREEN_INTENT`), computes SHA-256 of signed `mohasba-android-v<version>.apk`, generates `android-latest.json`, deletes any pre-existing same-name draft assets on retry (preventing `422 already_exists`), and uploads both assets to `release_id`.
    - `publish-release` (`needs: [prepare-release, publish-tauri, publish-android]` with matching `if:` guard): verifies Desktop signed assets (`latest.json` + Windows + Linux) **AND** Android signed assets (`mohasba-android-v<version>.apk` + `android-latest.json` with valid 64-hex SHA-256 & matching version/versionCode) before flipping Draft -> `Latest`!
    - `publish-tauri-macos`: stays best-effort *after* `publish-release` so macOS runner outages still never block releases.
