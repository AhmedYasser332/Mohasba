# Design Mini-RFC — `v2.4` Native Android App (`Capacitor 8` + `Jetpack Glance` + Offline Alarms)

- **Track:** `lane3-v24-android-capacitor-app`
- **Target Version:** `v2.4.0`
- **Baseline:** `v2.3.3` ([system-map.md](../../baseline/system-map.md) · [invariants.md](../../baseline/invariants.md))
- **Applied Platform Standards:** `capacitor-best-practices` (Capacitor 8.5), `android-intent-security` (Google LLC), `edge-to-edge` (Android 15/16 `targetSdk 36`), `r8-analyzer` (R8 full-mode keep hygiene).

---

## 1. High-Level Architecture & Data Flow

```mermaid
flowchart TB
    subgraph WebView["Capacitor 8.5 WebView (https://localhost · dist-native/)"]
        UI["React 19 UI + NowView + Android Settings"]
        Domain["src/domain/* (100% Pure TS)"]
        IDB["IndexedDB (mohasba-db) + OutboxEngine"]
        Bridge["src/client/runtime/capacitor/*"]
    end

    subgraph Kotlin["Native Android Kotlin Layer (me.medolingo.mohasba.android)"]
        KS["SecureTokenRepository\n(Android Keystore AES-256-GCM + DataStore)"]
        Store["SnapshotStore + PendingMutationQueue\n(Atomic Files + Mutex)"]
        WM["WorkManager (15m Periodic + OnTap)\nWidgetSyncWorker (ETag 304)"]
        Glance["Jetpack Glance Widgets\n(4x2 Interactive + 2x2 Compact + Chronometer)"]
        AlarmMgr["AlarmScheduleManager\n(AlarmManager.setAlarmClock + BootReceiver)"]
        RingSvc["AlarmRingingService (mediaPlayback FGS)\n+ AlarmRingingActivity (Lock Screen)"]
        Updater["ApkSelfUpdater (github flavor)\nSHA-256 + FileProvider"]
    end

    subgraph Server["Mohasba Server (Next.js 16 Docker · Oracle VPS)"]
        SyncAPI["POST /api/sync"]
        WidgetAPI["GET /api/widget/snapshot\n(0-DB-Hit ETag 304 Cache)"]
        AckAPI["GET/POST /api/alarms/ack\n(RAM Cache + alarm_acks 24h TTL)"]
        OAuthAPI["/api/auth/native/google/*\n(PKCE + mohasba://oauth/callback)"]
    end

    UI --> Domain
    UI --> IDB
    Bridge <--> KS
    Bridge <--> Store
    Bridge <--> AlarmMgr
    Bridge <--> Updater
    Glance -->|"Tap ✓ / 🕌 / تم الكل"| Store
    Store -->|"Enqueue OneTimeWork"| WM
    WM -->|"Bearer Token"| KS
    WM -->|"Flush Pending"| SyncAPI
    WM -->|"If-None-Match (ETag)"| WidgetAPI
    WM -->|"Update Glance"| Glance
    AlarmMgr -->|"Exact Fire"| RingSvc
    RingSvc -->|"Ringing-Window Only (3s)"| AckAPI
    Bridge -->|"Chrome Custom Tabs"| OAuthAPI
```

---

## 2. Security Architecture & Threat Mitigations

### 2.1 Hardware-Backed Token Storage (Zero `EncryptedSharedPreferences`)
- **Why not `EncryptedSharedPreferences`:** Officially deprecated by Google (`androidx.security:security-crypto`), performs synchronous disk/crypto on main thread, and exhibits OEM keyset corruption crashes.
- **Implementation (`SecureTokenRepository.kt`):**
  - Master key generated inside hardware-backed `AndroidKeyStore` (`KeyGenParameterSpec`: `AES/GCM/NoPadding`, `256-bit`, alias `mohasba_bearer_master_v1`, `setRandomizedEncryptionRequired(true)`).
  - Each write encrypts `{"token":"...","deviceId":"..."}` with a fresh 12-byte GCM IV, concatenates `v1:<base64(iv)>:<base64(ciphertext+tag)>`, and persists asynchronously into **Jetpack Preferences DataStore** (`mohasba_secure_tokens.preferences_pb`) keyed by `token_<sha256(normalizedOrigin)>`.
  - **Per-Origin Isolation:** Switching `server_origin` (e.g., `mohasba.medolingo.me` <-> `test.medolingo.me`) switches drawers without overwriting or leaking tokens across servers, matching `v2.3` Desktop's `keyring_store.rs`.
  - **Fail-Closed Sentinel:** On startup, probe encrypt/decrypt sentinel in memory (or catch `AEADBadTagException` / `KeyStoreException` / `InvalidKeyException`). On key invalidation, delete the corrupted ciphertext entry, **never fall back to plaintext disk storage**, fall back to process-RAM-only storage, and expose `degradedToMemory: true` so Settings displays a clear Arabic security notice.
  - **Cloud Backup & Android 12+ Device-to-Device Transfer Exclusion:** Set `android:allowBackup="false"` AND configure **both** `<cloud-backup>` and `<device-transfer>` inside `android:dataExtractionRules` (API 31+) plus `android:fullBackupContent` (API 24–30) to exclude **all** sensitive & per-device state (`mohasba_secure_tokens.preferences_pb`, snapshot files, `mohasba_widget_queue.json`, Direct Boot DE mirror, WebView IndexedDB / `app_webview/`, and installation `device_id` DataStore) — because on Android 12+, `allowBackup="false"` alone does NOT stop phone-to-phone transfer from cloning `device_id` and outbox state onto a new phone while the old phone stays active!

### 2.2 Android Intent & Component Security (`android-intent-security` Compliance)
| Component | `android:exported` | Protection / Hardening |
| --- | --- | --- |
| `MainActivity` | `true` | Only `MAIN`/`LAUNCHER` and `VIEW`/`BROWSABLE` for exact `android:scheme="mohasba"` + `android:host="oauth"` + `android:path="/callback"`. `launchMode="singleTask"`. `onNewIntent(intent)` MUST call `super.onNewIntent(intent)` first (preserving `@capacitor/app` `appUrlOpen` for Google OAuth PKCE!). Internal widget deep-link extras (`view`, `actionId` UUID regex, `openPercent`) are sanitized via explicit `DeepLinkSanitizer` allowlist, buffered one-shot in `MohasbaWidgetBridgePlugin`, and cleared from `intent` immediately so activity recreation never replays `openPercent=1`. Zero nested-Intent forwarding. |
| `AlarmRingingActivity` | `false` | Internal explicit `Intent` only (`android:directBootAware="true"`, launched solely by `AlarmRingingService` / `AlarmNotificationHelper`). |
| `AlarmRingingService` | `false` | Internal explicit `Intent` only (`android:directBootAware="true"`, `foregroundServiceType="mediaPlayback"`). |
| `AlarmTriggerReceiver` | `false` | Triggered only by app-owned `PendingIntent.FLAG_IMMUTABLE` targeting explicit `ComponentName(ctx, AlarmTriggerReceiver::class.java)` (`android:directBootAware="true"`). Enforces strict `UserManagerCompat.isUserUnlocked()` boundary (DE mirror only when locked). |
| `AlarmActionReceiver` | `false` | `android:directBootAware="true"`. Handles `PendingIntent.getBroadcast(..., FLAG_IMMUTABLE)` inline notification actions (`ACTION_DISMISS`, `ACTION_SNOOZE`, `ACTION_GENTLE_COMPLETE`) safely without calling `startForegroundService()` on stopped services. |
| `BootRescheduleReceiver` | `true` | `android:directBootAware="true"`. Listens strictly to OS Protected Broadcasts (`LOCKED_BOOT_COMPLETED`, `BOOT_COMPLETED`, `TIME_SET`, `TIMEZONE_CHANGED`, `MY_PACKAGE_REPLACED`, `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED` — note: `ACTION_USER_UNLOCKED` is NEVER sent to manifest receivers on Android and is omitted). On `LOCKED_BOOT_COMPLETED` (pre-unlock Direct Boot after overnight OTA reboot), reads **ONLY** the zero-PII Device-Encrypted alarm mirror in `createDeviceProtectedStorageContext()` (never touches CE DataStore/Keystore); on `BOOT_COMPLETED` (and lazily at the top of every CE-path entry point via idempotent, mutex-guarded `ensureDeReconciled()`), reconciles DE fired/snooze markers into CE storage and switches to full CE `SnapshotStore`. Never starts an FGS or Activity on boot. |
| `QuickLogWidgetReceiver` / `CompactStatusWidgetReceiver` | `true` | Standard `APPWIDGET_UPDATE` receivers; `ActionCallback` PendingIntents are Glance-owned `FLAG_IMMUTABLE` explicit intents. |
| `FileProvider` (`github` flavor only) | `false` | `grantUriPermissions="true"`, strictly scoped `<cache-path name="apk_updates" path="apk-updates/" />` (cannot expose any other app file or DataStore!). |
| Dynamic Broadcast Receivers | N/A | Use Kotlin `SharedFlow` / `StateFlow` for all internal in-app events (zero deprecated `LocalBroadcastManager`). Any unavoidable OS dynamic receiver uses `ContextCompat.RECEIVER_NOT_EXPORTED` + signature permission check. |

### 2.3 Capacitor 8.5 Release Hardening (`capacitor-best-practices` Compliance)
- `capacitor.config.ts` strictly gates any dev `server.url` / `cleartext` / `webContentsDebuggingEnabled` behind `process.env.CAP_DEV_SERVER_URL` (absent in CI and release builds).
- `android.allowMixedContent = false`; `server.androidScheme = 'https'`; `android/app/src/main/res/xml/network_security_config.xml` enforces `cleartextTrafficPermitted="false"` globally with debug-only loopback exception in `src/debug/res/xml/network_security_config.xml`.
- CI gate asserts zero `"url"`, `"cleartext"`, or `"webContentsDebuggingEnabled": true` inside synced `android/app/src/main/assets/capacitor.config.json`.
- `android/app/src/main/assets/public/` is gitignored as generated build output from `npm run build:native && npx cap sync android`, while `android/` source/Gradle/Kotlin files are committed cleanly.

---

## 3. Zero Split-Brain Widget & Offline Sync Design

### 3.1 Compact Indexed 14-Day `WidgetHorizonSnapshot` (`~12–16 KiB` Raw)
Instead of re-implementing `adhan`, Islamic rollover, `active_from`/`archived_at`, or weekday availability in Kotlin:
- `src/domain/scheduler/widget-snapshot.ts` computes `WidgetHorizonSnapshot` (`version: 2`):
  - `completedPeriodKeys`: precomputed `string[]` (`${islamicDate}:${periodId}` and `${islamicDate}:__nightly_digest__`, consumed verbatim by Rust & Kotlin) from `computeCompletedPeriodKeys()`.
  - `dayRollovers`: ordered `Array<[islamicDate: string, startInstantMs: number]>` (~17 entries covering offsets `-1..horizonDays+1`) so offline Kotlin resolves `currentIslamicDate` and Islamic rollover redraws with zero prayer/timezone math.
  - `actionsCatalog`: ordered `WidgetActionMeta[]` array (indexed `0..N-1`, pruned to referenced actions only) where each item holds `{ actionId, title, periodId, sortOrder, isMosqueAction, supportsPercentage, activeTargetVersionId, targetLabel }`.
  - `windows`: 14 days of resolved period windows (`periodId`, `periodKey`, `title`, `sortOrder`, `islamicDate`, `hijriLabel`, `isWhiteDay`, `startInstantMs`, `endInstantMs`, and a single compact tuple array `actions: Array<[actionIdx: number, flags: number]>` where `flags` is a 3-bit precomputed bitmask: `1 = completionRequired`, `2 = bulkMosque`, `4 = bulkPeriod` — keeping a 30-deed × 15-day horizon well under `64 KiB` raw!).
  - `logsByCell`: map of `"${actionId}::${islamicDate}" -> { status, availabilityOverride, percentValue, rowVersion, note, noteUpdatedAt, updatedAtMs }` (matching `makeCellKey()` & `DailyLog` 1:1).
- **Kotlin `WidgetStateResolver.kt` is 100% pure lookup:**
  1. Advances past any expired window (`nowMs >= endInstantMs`), determines `currentIslamicDate` from `dayRollovers` (latest `startInstantMs <= nowMs`), prefers open windows matching `currentIslamicDate` (fallback to all open windows), picks earliest `endInstantMs` (tie-break by `sortOrder`, then `periodId`) — matching `resolveActiveWindow()` 1:1 — and picks the first future window (`startInstantMs > nowMs`) as `nextWindow`, scheduling next wakeup at `min(earliestWindowEdge, nextDayRolloverMs, nowMs + 6h)`.
  2. Overlays `PendingMutationQueue` entries on top of `logsByCell` (matching `serverOrigin` & `userId` & `workspaceEpoch`).
  3. Computes remaining list, offline period completion (true iff every action with bit `1` `completionRequired` is logged with a completed status in `logsByCell` + pending overlay — pure set lookup, zero domain math, used directly by `AlarmTriggerReceiver` & follow-ups!), and remaining unlogged subsets for bit `2` (`🕌 تم المسجد`) and bit `4` (`✓ تم الكل`).
  4. Renders via **Jetpack Glance 1.1** (`QuickLogGlanceWidget` `4×2` & `CompactStatusGlanceWidget` `2×2`) using `AndroidRemoteViews` with native Android `<Chronometer>` (`setCountDown(true)` + `SystemClock.elapsedRealtime() + max(0L, endInstantMs - nowMs)`) for zero-battery second-by-second countdown!
  5. Schedules the single next period-boundary redraw via **`AlarmManager.setAndAllowWhileIdle()`** (no status-bar alarm icon, Doze-aware) so the widget flips to the next prayer period instead of ticking negative under Doze; any tap/render also advances past expired windows immediately if `nowMs >= endInstantMs`.

### 3.2 Zero-Race Reconciliation: Kotlin Queue <-> IndexedDB `OutboxEngine`
Two writers (`WorkManager` in background vs WebView `OutboxEngine` in foreground) MUST never fight over `row_version`, leak across accounts/origins, or drop offline taps:

1. **Invariant — Scoped 1:1 `SyncMutation` Contract, Non-Blocking Lock Split & Idempotent Queueing:**
   - Both `SnapshotStore` and `PendingMutationQueue` tag every record with `(serverOrigin, userId, workspaceEpoch)`. Every read, flush, and handoff enforces exact `(serverOrigin, userId)` equality (zero Staging↔Prod or User A->B bleed!).
   - **Two-Lock Non-Blocking Design (Zero Tap Loss Under Slow Network):** `queueMutex` is held **ONLY for microsecond local disk snapshot / enqueue / remove operations** — NEVER across OkHttp network I/O! Active HTTP flush synchronization uses a separate `syncInFlightMutex` / `CompletableDeferred` + in-memory `inFlightIds: Set<String>` so a widget tap inside Glance's `~10s` `goAsync()` budget always lands in `< 50ms` even during a 30s stalled network request!
   - Each widget tap calls `PendingMutationQueue.enqueueDone(...)` inside `queueMutex` (idempotent per `(action_id, log_date)` cell so rapid double-taps on a laggy widget coalesce cleanly). Each entry carries exact `SyncMutation` fields preserving any existing cell metadata from `logsByCell` (`mutation_id`, persisted Android installation UUIDv4 `device_id`, `parent_mutation_id`, `action_id`, `log_date`, `base_row_version = existing?.rowVersion`, `availability_override = existing?.availabilityOverride`, `status = "DONE"`, `percent_value = null` — strictly `null` for canonical `DONE` per Postgres CHECK constraint in `0001_init.sql`! — `qadaa_resolved_at = null`, `qadaa_dismissed_at = null`, `client_target_version_id = actionMeta.activeTargetVersionId`, `note = existing?.note`, `note_updated_at = existing?.noteUpdatedAt`, `client_updated_at`, `serverOrigin`, `userId`, `workspace_epoch`, `attentionNeeded: Boolean = false`). Disk entries stay `'pending'` until removed on confirmed outcome (zero disk `'syncing'` limbo).
2. **Background Flush (`WidgetSyncWorker` — `ExistingWorkPolicy.KEEP` + `NetworkType.CONNECTED` on OneTime taps, OkHttp `.cache(null)`):**
   - **Why `ExistingWorkPolicy.KEEP` (NOT `APPEND_OR_REPLACE`):** With `APPEND_OR_REPLACE`, 10 offline widget taps stack 10 chained workers behind a `CONNECTED`-blocked parent where a single `Result.retry()` stalls the entire chain with exponential backoff up to ~5 hours. Using `KEEP` coalesces all offline taps into a single worker, and after the drain loop completes the worker re-checks the queue under `queueMutex` (enqueueing one follow-up `KEEP` work only if new taps arrived after the final round).
   - **Pre-Flight:** Short-circuits immediately with `Result.success()` if `authRequired == true` OR in-memory `webViewActive.get() == true` OR token missing. Acquires `syncInFlightMutex` (NOT `queueMutex`) and tracks its active OkHttp `Call` in an atomic handle so `MainActivity.onStart()` can cancel it immediately.
   - **Step A (Bounded Drain Loop — `max 5` rounds with Zero-Progress Break):** Snapshots non-`attentionNeeded` pending items matching `(activeServerOrigin, activeUserId)` under `queueMutex`, releases `queueMutex`, and sends `POST /api/sync` with exact `SyncMutation[]` payload + `expected_workspace_epoch` (looping up to 5 rounds ONLY while a round makes forward progress and new taps arrived mid-HTTP; if a round makes **zero progress** — e.g. only `race_conflict` items remain — breaks immediately and returns `Result.retry()` instead of hammering 5 rapid back-to-back retries!).
     - On `200 OK`: parses **per-item `results[].outcome`** (`SyncResultItem`), matching `OutboxEngine` (`outbox-queue-ops.ts`) **1:1**:
       - `'applied' | 'already_applied'`: removes `mutation_id` under `queueMutex`, updates `logsByCell` in `SnapshotStore` with `resolved_row`, sets `backgroundSyncedSinceLastWebViewOpen = true`.
       - `'race_conflict'`: **keeps the mutation completely UNCHANGED (including its original `base_row_version`!)** and lets the zero-progress break yield to `Result.retry()` so server conflict resolution (`prepareCommitBatch`) compares against the tap's true original base instead of blindly overwriting a newer Desktop edit!
       - `'rejected'`: **does NOT silently delete** — flags `attentionNeeded = true` on that entry, displays a calm attention-needed count in the widget footer, and hands it off to IndexedDB as `attention_needed` when the user opens the app!
     - On `409 WORKSPACE_EPOCH_MISMATCH`: clears stale `PendingMutationQueue` for `(activeServerOrigin, activeUserId)` and forces fresh `GET /api/widget/snapshot` (no `If-None-Match`).
     - On `426 CLIENT_UPDATE_REQUIRED`: keeps mutations intact (non-destructive pause!), sets `clientUpdateRequired = true` flag rendered calmly on widget footer, returns `Result.success()`.
     - On `401 Unauthorized`: sets `authRequired = true` banner state on widget (preserving scoped queue ONLY for that exact `(serverOrigin, userId)`), **cancels periodic `WorkManager` job** until re-login (eliminating infinite 15m `401` polling storms!), and returns `Result.success()`.
     - On transient `5xx` / network error: returns `Result.retry()` (exponential backoff).
   - **Step B (Unified Refresh of Widget Horizon + 14-Day Alarm Schedule — `sessionEpoch` Guard & Verbatim Weak ETag):** Calls single unified `GET /api/widget/snapshot` sending the stored `ETag` header **verbatim** (`If-None-Match: <lastEtag>` — NEVER wrapping `W/"..."` in extra quotes!) and capturing `startEpoch = SnapshotStore.sessionEpoch` before HTTP:
     - `304 Not Modified`: `0` bytes parsed, returns `Result.success()`.
     - `200 OK`: commits `{ widgetHorizon, schedulerSnapshot }` atomically ONLY IF `SnapshotStore.sessionEpoch == startEpoch && !webViewActive.get()` (Kotlin **NEVER compares `serverRevision` numerically** because server revisions reset across Docker deploys, and **NEVER compares cross-clock `generatedAtMs`**!), stores new `ETag` verbatim, calls `AlarmScheduleManager.rescheduleAll()`, and refreshes all Glance widgets.
3. **Foreground Handoff (When User Opens Capacitor `MainActivity`):**
   - `webViewActive` is strictly an in-memory `AtomicBoolean` bound **exclusively to `MainActivity.onStart()` / `MainActivity.onStop()`** (NOT `ProcessLifecycleOwner` — so `AlarmRingingActivity` showing over the lock screen NEVER flips `webViewActive = true` or cancels background widget flushes!):
     - `MainActivity.onStart()`: sets `webViewActive = true` and **immediately cancels any in-flight `WidgetSyncWorker` OkHttp `Call`** so handoff never stalls 30s on 3G (safe because `POST /api/sync` is idempotent by `mutation_id`).
     - `MainActivity.onStop()`: sets `webViewActive = false`, and if `PendingMutationQueue` still has unsent non-`attentionNeeded` items, immediately enqueues a OneTime `ExistingWorkPolicy.KEEP` flush!
   - `CapacitorRuntimeBridge` calls `MohasbaWidgetBridge.acquirePendingQueueForHandoff(serverOrigin, userId)` BEFORE `OutboxEngine.drain()` starts:
     - Kotlin awaits cancellation/release of `syncInFlightMutex` (`< 200ms`), then snapshots under `queueMutex` and returns ONLY `{ unsentMutations[], backgroundSyncedSinceLastWebViewOpen }` matching `(serverOrigin, userId)` (including any `attentionNeeded` rejected entries).
     - WebView inserts `unsentMutations` into IndexedDB `outbox` (deduped by `mutation_id`, preserving `attention_needed` state, and **chaining `parent_mutation_id` onto the latest existing pending IDB outbox mutation for the same `(action_id, log_date)`** if one already exists!) and calls `confirmPendingQueueHandoff(mutationIds)` -> Kotlin deletes only those confirmed IDs **AND explicitly resets `backgroundSyncedSinceLastWebViewOpen = false`** inside confirm (preventing crash-window loss or permanent redundant `refreshDelta()`)!
     - If `backgroundSyncedSinceLastWebViewOpen` is true, WebView immediately triggers `refreshDelta()` so IndexedDB receives the server's latest `row_version`s before any user edit.
   - Whenever the user logs inside the WebView (or re-authenticates after `401`), `CapacitorSchedulerBridge` clears `authRequired`, re-enqueues the 15m periodic worker, and pushes the updated `WidgetHorizonSnapshot` + `NativeSchedulerSnapshot` back to Kotlin (`session_epoch` guarded), immediately updating Glance widgets with `0ms` network delay!

### 3.3 Server Zero-DB-Hit `304` ETag & Scale Math
- In `src/server/services/widget-cache.ts` + `device-token-service.ts` + `route-handler.ts`:
  - **Opt-In `60s`-TTL Bearer Token Cache:** Live-DB auth remains the strict default (`allowBearerCache: false`) in `guardAppRequest()`/`handleAuthedAppRoute()` so step-up reauth (`reauthVerifiedUntil`) and sensitive mutating routes NEVER read stale state; `allowBearerCache: true` is opted in **strictly** on `GET /api/widget/snapshot` and `GET/POST /api/alarms/ack` (`sha256(rawToken)` -> `{ userId, deviceTokenId, sessionVersion, isActive, expiresAtMs }`, immediately invalidated on revoke / logout / `signout-all` / password change / suspension / **step-up `reauth_verified_until` updates** / **`issueDeviceToken()` LRU evictions**) paired with split per-device in-memory rate-limit buckets (`GET` 240/5m, `POST` separate 60/5m) — guaranteeing **true `0` Supabase DB queries** on cached `304` and ringing-window polls while preventing `429` starvation!
  - Per-process `PROCESS_BOOT_ID = randomBytes(4).toString('hex')` + a single process-wide monotonic counter (`++globalSeq`) used on **every cache entry creation AND every bump** prevents both post-restart and post-LRU-eviction ETag collisions.
  - `userWidgetCache: LruMap<string, { revision: number; etag: string | null; nextTransitionMs: number; completedPeriodKeys: Set<string> | null; completedRevision: number }>` (max `5,000` users, `~500 KB` total RAM).
  - **Atomic Invalidation + CAS Cache Write + Centralized `2xx`-Only Revision Bumping:**
    - `bumpUserWidgetRevision(userId)` atomically sets `revision = ++globalSeq`, `etag = null`, `completedPeriodKeys = null`, `nextTransitionMs = 0`.
    - `route-handler.ts` automatically calls `bumpUserWidgetRevision(userId)` strictly when `response.status >= 200 && response.status < 300` on authenticated mutating routes with `affectsWidgetSnapshot !== false` (explicitly `false` on `/api/alarms/ack`, `/api/auth/*`, `/api/devices/*` so `POST /api/alarms/ack` never self-invalidates `completedPeriodKeys` or widget `ETag` mid-ring!; plus `withUserMutation(userId, fn)` for non-route writers), verified by an automated Vitest route-inventory test!
    - On any cache miss (`GET /api/widget/snapshot` or `GET /api/alarms/ack` `completedPeriodKeys` repopulation), the server captures `rev0 = entry.revision` **before** DB queries and commits `etag` / `completedPeriodKeys` back to cache **only if `entry.revision === rev0`** (compare-and-set; prevents read-then-write races from caching stale pre-mutation data!).
  - On `GET /api/widget/snapshot`:
    - If `entry.etag !== null` AND RFC 9110 weak comparison matches `If-None-Match` (stripping optional `W/` prefix) **AND** `nowMs < entry.nextTransitionMs` -> immediately return `304 Not Modified` (**true `0` Supabase queries, `< 0.5ms` CPU**).
    - Otherwise capture `rev0`, fetch user workspace data, compute unified `{ serverRevision: rev0, widgetHorizon, schedulerSnapshot }` (`deviceClass: 'mobile'`), compute `etag = W/"v2:${PROCESS_BOOT_ID}:${workspaceEpoch}:${rev0}:${activePeriodId}:${activeDate}"` and `nextTransitionMs`, store in cache iff `entry.revision === rev0` (CAS), and return `200 OK`.
  - **Scalability Proof:** At `500` active Android users polling every `15` minutes across 16 waking hours = `0.55 req/s`, of which `> 85%` resolve as true `0`-DB-hit `304 Not Modified` in `< 0.5ms`.

---

## 4. Offline Alarm Engine, Alarmy Reliability & Cross-Device `Synced Dismiss`

### 4.1 Alarm Scheduling & Doze Resistance
- **Horizon, Direct Boot Overnight-Reboot Mirror, Snoozes, Follow-Ups & Chaining:**
  - `SnapshotStore` persists the 14-day `NativeSchedulerSnapshot` (`deviceClass: 'mobile'`, `sessionEpoch`, `serverOrigin`, `userId`) in Credential-Encrypted storage, while `AlarmPrefsRepository` persists bounded `pendingSnoozes` (`snoozeIndex`, `fireAtMs`, `maxSnoozes`) and `pendingFollowUps` so active snoozes & follow-ups survive device reboots.
  - **Direct Boot Overnight-Reboot Safety & Strict `isUserUnlocked` Boundary (AOSP DeskClock Pattern):** Whenever `AlarmScheduleManager.rescheduleAll()` runs while unlocked, it mirrors ONLY the next `16` alarm instants, sound IDs, alert styles, `mutedUntilMs`, audio/volume/vibrate/autoSilence prefs, lightweight DE `firedLedger`/`pendingSnoozes`, and strictly neutral Arabic labels (`"تنبيه جدول المحاسبة"` — **zero Bearer tokens, zero deed/period titles, zero PII**) into `context.createDeviceProtectedStorageContext()`. Across ALL 5 `directBootAware="true"` components (`BootRescheduleReceiver`, `AlarmTriggerReceiver`, `AlarmActionReceiver`, `AlarmRingingService`, `AlarmRingingActivity`), every code path checks `UserManagerCompat.isUserUnlocked(context)` first: when locked (pre-PIN overnight OTA reboot), components **NEVER** touch CE `SnapshotStore`, CE `AlarmPrefsRepository`, CE `SecureTokenRepository`, `AlarmAckClient`, or `WorkManager` (skipping grace delay & network acks cleanly as if offline and writing fired/snooze markers strictly into the DE mirror). Because `ACTION_USER_UNLOCKED` is NEVER sent to manifest receivers on Android, an **idempotent, mutex-guarded `ensureDeReconciled()`** runs at the top of **every CE-path entry point** (`BootRescheduleReceiver` `BOOT_COMPLETED`, `AlarmTriggerReceiver`, `AlarmActionReceiver`, `AlarmRingingService`, and `AlarmScheduleManager.rescheduleAll()`), guaranteeing DE fired/snooze markers merge into CE storage even if an alarm/snooze fires immediately after unlock before `BOOT_COMPLETED` arrives!
  - **API Selection & `SecurityException` Safety by Alert Style:** `AlarmScheduleManager.rescheduleAll()` uses **`AlarmManager.setAlarmClock()` strictly for `alertStyle == 'alarm'`** (so gentle reminders never clutter the status bar or lock-screen "next alarm" slot!) and **`setExactAndAllowWhileIdle()` for `alertStyle == 'gentle'`**. **BOTH** calls are guarded behind `Build.VERSION.SDK_INT < 31 || alarmManager.canScheduleExactAlarms()` + `try/catch (SecurityException)` falling back cleanly to `setAndAllowWhileIdle()` (preventing crashes on fresh Android 14–16 `play` installs before exact-alarm grant!). `AlarmTriggerReceiver` explicitly calls `AlarmScheduleManager.rescheduleAll()` on **every fire** (reading DE mirror if locked, running `ensureDeReconciled()` + CE store if unlocked) so the 16-event window never runs dry!
- **Deterministic Request Codes:** `requestCode = stablePositiveInt31("mohasba_alarm:" + alarmKey)` with collision check so resyncing cleanly updates/cancels existing alarms without leaking orphaned `PendingIntent`s.
- **Boot & Timezone Safety (`BootRescheduleReceiver`):** `directBootAware="true"`. Handles `LOCKED_BOOT_COMPLETED`, `BOOT_COMPLETED`, `TIME_SET`, `TIMEZONE_CHANGED`, `MY_PACKAGE_REPLACED`, and `ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED`. Strictly reschedules via `AlarmManager` (+ runs `ensureDeReconciled()` and enqueues `WorkManager` refresh only when `UserManagerCompat.isUserUnlocked`) — **NEVER** launches a Foreground Service or Activity directly from boot broadcast (Android 14–16 compliant).

### 4.2 Natural Audio, Zero-Music Channel Guarantee, Anti-Riyaa Lock-Screen & Ringing Execution (`AlarmRingingService` + `AlarmRingingActivity`)
- **Zero-Music Guarantee (Channels, MediaPlayer & API 24–25 Strict Ban):**
  - Only the 12 bundled CC0 non-musical natural `.wav` files in `res/raw/mohasba_sound_<id>.wav` (plus `'silent'` no-op) are playable.
  - **Channel Sound Hygiene:** `RINGING_NOTIF_ID` (`IMPORTANCE_HIGH`, `CATEGORY_ALARM`) and `GRACE_NOTIF_ID` (`IMPORTANCE_LOW`) channels MUST explicitly call **`setSound(null, null)`** so Android's default melodic notification tone NEVER plays on top of `MediaPlayer`! The `ForegroundServiceStartNotAllowedException` fallback uses a dedicated versioned **`mohasba_alarm_<soundId>_v1`** channel (`IMPORTANCE_HIGH`, custom `raw` `.wav` URI with `AudioAttributes.USAGE_ALARM`, or `null` for `'silent'`) so it stays non-musical and bypasses DND like an alarm. On API 24–25, **`NotificationCompat.DEFAULT_SOUND` and `DEFAULT_ALL` are strictly banned** everywhere. Enforced by a Kotlin JUnit test asserting EVERY created channel's sound URI is either `null` or `.../raw/mohasba_sound_*`!
- **Anti-Riyaa Lock-Screen Privacy:** When `widgetPrivacyMode` / alarm privacy mode is enabled (or during pre-unlock Direct Boot), all lock-screen notifications use `NotificationCompat.VISIBILITY_PRIVATE` with a neutral public version (`"تنبيه جدول المحاسبة"`) and `AlarmRingingActivity` suppresses deed/period titles until unlocked.
- **Receiver Handoff, Offline Completion Check & Android 14–16 FGS Safety (`AlarmTriggerReceiver`):**
  - `directBootAware="true"`. Uses `goAsync()` + short `10s` handoff `PARTIAL_WAKE_LOCK` (released in `finally`) while checking `UserManagerCompat.isUserUnlocked(context)`: when unlocked, runs `ensureDeReconciled()` first; then (a) immediately invokes `AlarmScheduleManager.rescheduleAll()` (DE mirror when locked, CE store when unlocked) to chain-top the 16-event window, and (b) checks `mutedUntilMs` & `firedLedger` (from DE mirror when locked, CE prefs when unlocked) plus — ONLY when unlocked — local `completedPeriodKeys` + offline `WidgetStateResolver.isPeriodCompletedOffline(periodKey)` (checking bit `1` `completionRequired` against `logsByCell` + `PendingMutationQueue`!).
  - When invoking `ContextCompat.startForegroundService(ctx, serviceIntent)` for `alertStyle == 'alarm'`: catches **`IllegalStateException`** (`minSdk 24`-safe — checking `Build.VERSION.SDK_INT >= 31 && e is ForegroundServiceStartNotAllowedException` without referencing API 31 class unconditionally on API 24–30!) and falls back gracefully to posting a notification on the dedicated `mohasba_alarm_<soundId>_v1` (`USAGE_ALARM` + raw `.wav`) channel with inline `إيقاف` / `غفوة` / `فتح الآن` actions routed through `AlarmActionReceiver` instead of crashing!
- **Inline Notification Actions (`AlarmActionReceiver` — `exported="false"`, `directBootAware="true"`):**
  - All notification action buttons use `PendingIntent.getBroadcast(..., FLAG_IMMUTABLE)` targeting explicit `AlarmActionReceiver` (NEVER `getService()` / `getForegroundService()`, eliminating Android 8–16 crashes when a service has already auto-silenced!):
    - `ACTION_DISMISS`: stops `AlarmRingingService` (if running), cancels `RINGING_NOTIF_ID`/`GRACE_NOTIF_ID`, marks fired/dismissed in DE or CE store, and if unlocked fires async `POST /api/alarms/ack` (`dismissed`).
    - `ACTION_SNOOZE`: stops `AlarmRingingService`, cancels notification, enforces `maxSnoozes`, persists snooze in DE or CE store + schedules exact snooze, and if unlocked fires async `POST /api/alarms/ack` (`snoozed`).
    - `ACTION_GENTLE_COMPLETE` (`تم` on `gentle` notification): cancels notification; when **unlocked**, enqueues remaining unlogged bit-`4` `bulkPeriod` actions for that `periodKey` into `PendingMutationQueue` + triggers `WidgetSyncWorker` + fires async `POST /api/alarms/ack` (`completed`); when **locked in Direct Boot**, cleanly dismisses the notification without touching CE storage.
- **`gentle` Alert Style:**
  - Uses per-sound versioned channels `mohasba_gentle_<soundId>_v1` (`IMPORTANCE_HIGH`, custom `raw` URI, `USAGE_NOTIFICATION`) because Android freezes channel sound after creation.
  - Includes inline notification buttons (`تم` -> `AlarmActionReceiver.ACTION_GENTLE_COMPLETE`, `افتح الفترة` -> `MainActivity` deep-link) via `PendingIntent.FLAG_IMMUTABLE`. Respects OS DND / Silent mode.
- **`alarm` Alert Style (Lock-Screen Alarm & Dual Notification IDs for BAL-Safe FSI):**
  - **Overlapping Alarm Safety:** Before starting a new alarm in `onStartCommand()`, `AlarmRingingService` cancels any active `ringJob`, stops/releases any active `MediaPlayer` + `AudioFocusRequest`, and cancels prior notifications so two alarms can never play simultaneously or cancel each other's timer.
  - **Synchronous Foreground Start + Two Distinct Notification IDs:** Calls `ServiceCompat.startForeground(GRACE_NOTIF_ID, silentGraceNotif, FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)` synchronously when entering the grace phase (on a silent `IMPORTANCE_LOW` channel), and acquires a single bounded `PARTIAL_WAKE_LOCK` (`desktopPriorityDelaySec + autoSilenceSec + 15s`, released unconditionally in `onDestroy()`). When transitioning from grace -> ringing (or starting immediately without grace), promotes via **`ServiceCompat.startForeground(RINGING_NOTIF_ID, highPriorityAlarmNotifWithFsi, FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)`** on a **separate `IMPORTANCE_HIGH` + `CATEGORY_ALARM` channel** and calls `notificationManager.cancel(GRACE_NOTIF_ID)` — guaranteeing Android 14–16 fires `fullScreenIntent` reliably even after the 15s Desktop-First grace delay!
  - **Desktop-First Priority Grace Delay (Default `15s`, Configurable `0/10/15/30s`):**
    - Active ONLY when **`UserManagerCompat.isUserUnlocked(context)`**, `alertStyle == 'alarm'`, `targetDevices == 'all'`, `desktopPriorityDelaySec > 0`, AND `ConnectivityManager` reports active internet.
    - Polls `GET /api/alarms/ack?alarmKey=<canonicalKey>&periodKey=<periodKey>` immediately and every `3s`. If `ackedByOtherDevice || periodCompleted` -> stops service cleanly without ever ringing or waking the screen! If offline OR locked in Direct Boot -> skips grace delay (`0s`) and rings immediately!
  - **Ringing Phase (In-Call & AudioFocus Safe):**
    - Checks `audioManager.mode in (MODE_IN_CALL, MODE_IN_COMMUNICATION)`: if user is on a call, skips `USAGE_ALARM` loudspeaker blast and downgrades cleanly to gentle vibration + heads-up notification!
    - Otherwise requests audio focus via **`AudioManagerCompat.requestAudioFocus(..., AudioFocusRequestCompat.Builder(AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)...)`** (`minSdk 24`–`36` safe, abandoned in `onDestroy()` / on stop via `AudioManagerCompat.abandonAudioFocusRequest`) so playing Quran/media pauses cleanly, and loops chosen natural `.wav` via `MediaPlayer` with `AudioAttributes.USAGE_ALARM`.
    - **Gentle Volume Ramp (`15s`, default ON):** Linearly ramps `MediaPlayer.setVolume(v, v)` from `0.05` to `prefs.alarmVolume` over `15` steps (`1s` each).
    - **Auto-Silence (Default `120s` / `2 min`, configurable `30/60/120/180/300s`):** Coroutine timer stops audio/vibration after `autoSilenceSec` and downgrades to a quiet missed-reminder notification.
    - **Lock-Screen & Unlocked-Screen Notification Parity:** Always attaches `contentIntent` + inline `إيقاف` / `غفوة (<N> د)` (via `AlarmActionReceiver`) / `فتح الآن` actions to `RINGING_NOTIF_ID`. When `Build.VERSION.SDK_INT < 34 || notificationManager.canUseFullScreenIntent()`, ALSO attaches `fullScreenIntent` targeting explicit `AlarmRingingActivity` (API 27+ uses `setShowWhenLocked(true)` + `setTurnScreenOn(true)`; API 24–26 uses `WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | FLAG_TURN_SCREEN_ON`; `enableEdgeToEdge()`, RTL Arabic card with large `إيقاف`, `غفوة`, `فتح فترة الآن` buttons).
    - **Ringing-Window `Synced Dismiss` Poller:** Strictly while ringing (and ONLY for `targetDevices == 'all'` + online + `UserManagerCompat.isUserUnlocked(context)`), polls `GET /api/alarms/ack?alarmKey=<canonicalKey>&periodKey=<periodKey>` every `3s` (max `autoSilenceSec / 3` calls). If `ackedByOtherDevice || periodCompleted` -> stops ringing cleanly! On HTTP `429`, fails safe: stops polling for this ring instance and continues ringing locally until dismissed or `autoSilenceSec` expires.
    - On local **Dismiss / Snooze / Open & Complete**: when unlocked, runs `ensureDeReconciled()`, fires async `POST /api/alarms/ack` with snooze-scoped `formatAlarmAckKey(baseKey, snoozeIndex)`, persists snooze/follow-up entries in CE `AlarmPrefsRepository`, enforces Kotlin-authoritative `maxSnoozes`, and if `followUpCheckMin != null` schedules an exact follow-up alarm (`onlyIfUnlogged = true`); when locked in Direct Boot, writes strictly to DE mirror (reconciled lazily via `ensureDeReconciled()` on first post-unlock entry or `BOOT_COMPLETED`) with zero CE/network access.
  - **Desktop Counterpart (`src-tauri/src/scheduler/ack_client.rs` + `types.rs` + `daemon.rs` + `tauri-scheduler-bridge.ts`):** Runs inside the unthrottled Rust daemon (`reqwest` with `default-features = false, features = ["rustls-tls", "json"]` in `src-tauri/Cargo.toml` + active `server_origin` synced via `scheduler_set_server_origin` command + OS Keyring Bearer access, preserving `invariants.md` §1.7), posting & polling the exact same snooze-scoped `GET/POST /api/alarms/ack` contract and calling `SchedulerCore::alarm_dismiss(Some(&active_instance_id), now_ms)` on `ackedByOtherDevice || periodCompleted`.

### 4.3 Alarm Reliability Health Check (Alarmy-Inspired)
`MohasbaAlarmScheduler.getReliabilityStatus()` returns structured diagnostics rendered in `android-reliability-card.tsx`:
1. `exactAlarmGranted` (`AlarmManager.canScheduleExactAlarms()`) -> CTA opens `ACTION_REQUEST_SCHEDULE_EXACT_ALARM`.
2. `batteryOptimizationIgnored` (`PowerManager.isIgnoringBatteryOptimizations()`) -> CTA opens `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` (or app battery settings).
3. `notificationsGranted` (`POST_NOTIFICATIONS` on API 33+ & `areNotificationsEnabled()`) -> CTA requests runtime permission / opens notification settings.
4. `fullScreenIntentGranted` (`NotificationManager.canUseFullScreenIntent()` on API 34+) -> CTA opens `ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT`.
5. `oemVendorHint` (`Build.MANUFACTURER` matched for `samsung` / `xiaomi` / `huawei` / `oppo` / `vivo` / `oneplus`) -> concise Arabic card explaining exact vendor setting (e.g., Samsung "التطبيقات التي لا تدخل في السكون أبداً", Xiaomi "التشغيل التلقائي + بدون قيود للبطارية").

---

## 5. Dual-Flavor Packaging (`github` vs `play`), SHA-256 Updater & Release CI

### 5.1 Gradle Product Flavors (`android/app/build.gradle`) & Permission Matrix
- `flavorDimensions += "distribution"`
  - **Base (`src/main/AndroidManifest.xml`):** `INTERNET`, `ACCESS_NETWORK_STATE`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK`, `VIBRATE`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK`, and `USE_FULL_SCREEN_INTENT` (legitimate for alarm-clock apps on both flavors and user-gated on API 34+, keeping `android-reliability-card.tsx` consistent across `github` and `play`).
  - **`github` (`src/github/AndroidManifest.xml`):** `buildConfigField("boolean", "ENABLE_SELF_UPDATER", "true")`; adds `REQUEST_INSTALL_PACKAGES`, `USE_EXACT_ALARM` (auto-granted on Android 13–16; plus `SCHEDULE_EXACT_ALARM` `maxSdkVersion="32"`), `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, and scoped `FileProvider`.
  - **`play` (`src/play/AndroidManifest.xml`):** `buildConfigField("boolean", "ENABLE_SELF_UPDATER", "false")`; adds `SCHEDULE_EXACT_ALARM` only (zero `REQUEST_INSTALL_PACKAGES`, zero `USE_EXACT_ALARM`, zero `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` — uses `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` instead); Play-policy compliant out of the box.
- **R8 Minification & Keep Rules (`r8-analyzer`):**
  - Enable `minifyEnabled true` + `shrinkResources true` on release builds with minimal, explicit keep rules only for `@CapacitorPlugin` classes, `@PluginMethod` methods, and Glance `ActionCallback` / `BroadcastReceiver` entrypoints (zero broad `-keep class ** { *; }` rules; keep default R8 full mode enabled).

### 5.2 SHA-256 Verified In-App APK Updater (`github` flavor)
- Fetches `https://github.com/AhmedYasser332/Mohasba/releases/latest/download/android-latest.json`:
  ```json
  {
    "version": "2.4.0",
    "versionCode": 20400,
    "apkUrl": "https://github.com/AhmedYasser332/Mohasba/releases/download/v2.4.0/mohasba-android-v2.4.0.apk",
    "sha256": "<64-hex-lowercase>",
    "minAndroidSdk": 24,
    "publishedAt": "2026-12-16T00:00:00Z"
  }
  ```
- **Security Controls:**
  - Enforces HTTPS + GitHub host allowlist (`github.com` / `objects.githubusercontent.com` / `release-assets.githubusercontent.com` only) **on EVERY redirect hop** using `OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)` with an explicit max-5-hop validated loop (preventing 302 redirect bypasses!).
  - Enforces `manifest.versionCode > BuildConfig.VERSION_CODE` AND `Build.VERSION.SDK_INT >= manifest.minAndroidSdk` before offering/downloading an update.
  - Streams APK into `context.cacheDir/apk-updates/mohasba-update.apk` (deleting stale cached APKs on startup & after verification failure).
  - Computes streaming SHA-256 over downloaded file and compares constant-time against `android-latest.json.sha256` before ever calling `PackageInstaller` / `ACTION_VIEW`!
  - Checks `Build.VERSION.SDK_INT < 26 || packageManager.canRequestPackageInstalls()` first; if false, opens `Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES` scoped to `package:$packageName`.
  - Only launches installer intent from explicit foreground user tap ("تثبيت التحديث الآن").

### 5.3 Unified CI & 5-Way Version Parity
- **5-Way Version & Preflight Check (`prepare-release`):** Enforces exact parity across `package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, and `android/app/build.gradle` (`versionName` + exact `versionCode = major * 10000 + minor * 100 + patch` with `minor < 100 && patch < 100` collision guard) AND verifies all 4 `ANDROID_KEYSTORE_*` secrets before creating the Draft release.
- **Signing Secrets, Lint (`NewApi`), `aapt2` APK Permission Matrix Gate & Retry Safety (`publish-android`):** Decodes `ANDROID_KEYSTORE_BASE64` strictly into `${{ runner.temp }}/release.jks` (shredded in `if: always()`), runs `testGithubDebugUnitTest testPlayDebugUnitTest lintGithubDebug assembleGithubRelease assemblePlayRelease` (catching `minSdk 24` `NewApi` violations on releases too!), **asserts both final APKs exist and runs `aapt2 dump permissions`** against the per-flavor permission matrix (verifying `app-play-release.apk` has zero `REQUEST_INSTALL_PACKAGES`/`USE_EXACT_ALARM`/`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` and both APKs declare `FOREGROUND_SERVICE_MEDIA_PLAYBACK` + `USE_FULL_SCREEN_INTENT`), and deletes any existing same-name draft assets before uploading (`mohasba-android-vX.Y.Z.apk`, `android-latest.json`) so workflow retries never hit `422 already_exists`.
- **Release Gate (`publish-release`):** Depends on `[prepare-release, publish-tauri, publish-android]` with matching `if:` guard; publishes `Mohasba vX.Y.Z` as `Latest` only after Desktop (`windows` + `linux` + `latest.json`) AND Android (`mohasba-android-vX.Y.Z.apk` + `android-latest.json` with valid 64-hex SHA-256 & matching version/versionCode) are verified; `publish-tauri-macos` remains independent best-effort post-publish.

---

## 6. Module Size & Boundary Enforcement

- Every new `.ts`/`.tsx`/`.kt` file targets `150–400` LOC (strictly `< 600` LOC soft cap, `< 900` LOC hard cap).
- Zero imports from `next/*` or `src/server/*` inside `src/client/*`; zero React/DOM/Node imports inside `src/domain/*`.
- `src/client/components/settings/ntfy-section.tsx` and `/api/cron/tick` `ntfy` dispatch paths maintain **`0` diff**.

---

## 7. Risks, Edge Cases & Mitigations

- **Android 14–16 Exact Alarm, Full-Screen & Overnight Direct Boot OTA Reboots:** Fresh installs can deny `SCHEDULE_EXACT_ALARM` / `USE_FULL_SCREEN_INTENT`, and overnight OS updates reboot phones into locked Direct Boot before Fajr. **Mitigation:** `github` flavor declares `USE_EXACT_ALARM` (auto-granted on API 33–36), `play` flavor uses `SCHEDULE_EXACT_ALARM` + `ForegroundServiceStartNotAllowedException` fallback; dual `GRACE_NOTIF_ID` -> `RINGING_NOTIF_ID` promotion preserves FSI after the 15s grace delay; `directBootAware="true"` alarm components arm from a zero-PII Device-Encrypted mirror (`createDeviceProtectedStorageContext()`) on `LOCKED_BOOT_COMPLETED`, paired with the live **Alarm Reliability Health Check Card**.
- **Kotlin `WorkManager` vs WebView `OutboxEngine` Split-Brain & Slow-Network Tap Loss:** Holding a single lock across HTTP stalls widget taps inside Glance's 10s `goAsync()` budget, and concurrent writers risk `row_version` races or `race_conflict` overwrites. **Mitigation:** Split `queueMutex` (microsecond local disk ops only) from `syncInFlightMutex`; scope all queues/snapshots strictly by `(serverOrigin, userId)`; keep `race_conflict` mutations unchanged for server conflict resolution and flag `rejected` as `attentionNeeded`; perform two-phase handoff with `parent_mutation_id` chaining before `OutboxEngine.drain()`.
- **Prayer Rollover, Cache Races & Post-Restart ETag Collisions:** A naive `304` cache serves stale prayer periods after rollover or collides after a Docker restart/LRU eviction, and cross-clock or numeric `serverRevision` comparisons freeze updates. **Mitigation:** Include per-process `PROCESS_BOOT_ID` nonce + monotonic `++globalSeq` revisions, atomically clear `etag`/`completedPeriodKeys` on bump + CAS (`entry.revision === rev0`) cache population, send `If-None-Match` verbatim with RFC 9110 weak comparison, return true `0`-DB-hit `304` strictly while `nowMs < nextTransitionMs` (with opt-in `60s`-TTL Bearer cache + centralized `2xx`-only `route-handler.ts` revision bumping), guard Kotlin commits strictly by `sessionEpoch == startEpoch && !webViewActive`, and advance `<Chronometer>` via `AlarmManager.setAndAllowWhileIdle()` period-boundary redraws.
- **Android Keystore Invalidation on OEM / Biometric Reset:** Hardware keystore keys can throw `KeyPermanentlyInvalidatedException` or `AEADBadTagException` after OEM updates. **Mitigation:** Fail closed—delete corrupted ciphertext for that origin, never fall back to plaintext disk storage, downgrade to RAM-only session, and display a clear Arabic re-login notice.
- **Cross-Device Ringing Storms & `429` Starvation (`target_devices = 'all'`):** Simultaneous laptop + phone ringing or shared polling/dismiss rate limits can annoy the user or drop a dismiss `POST`. **Mitigation:** Default `15s` Desktop-First Priority Grace Delay (online-only, `0s` offline), Rust daemon + Android `Synced Dismiss` using snooze-scoped `alarm_key` and server-computed `ackedByOtherDevice` + `periodCompleted`, split per-device `GET`/`POST` rate-limit buckets, and fail-safe stop-polling on `429`.
- **Keystore Loss, Redirect Tampering & Play Permission Leakage:** Lost `.jks` breaks in-place upgrades, 302 redirects can bypass host checks, and leaked `REQUEST_INSTALL_PACKAGES` causes Play rejection. **Mitigation:** Permanent `.jks` kept outside repo in GitHub Secrets + user's encrypted backup; per-hop validated HTTPS GitHub redirect loop + streaming SHA-256 verification before `FileProvider` install; CI `aapt2 dump permissions` matrix check on both final built `github` and `play` APKs.

