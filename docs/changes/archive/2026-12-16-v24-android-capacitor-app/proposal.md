# Proposal — `v2.4` Native Android App (`Capacitor 8` + `Jetpack Glance` Widgets + Offline Alarms)

- **Track ID:** `lane3-v24-android-capacitor-app`
- **Lane:** Lane 3 (Architectural Evolution — Post-MVP)
- **Target Version:** `v2.4.0` (built atop verified Post-MVP baseline `v2.3.3`)
- **Authoritative Roadmap Alignment:** Moves the Native Android App milestone ahead of `ntfy` retirement (`v2.5`), keeping `src/client/components/settings/ntfy-section.tsx` and `/api/cron/tick` `ntfy` dispatch strictly untouched (`0` diff) until Android offline alarms are proven in daily use.

---

## 1. Problem & Motivation

Mohasba Tracker v2 already delivers a fast Arabic RTL PWA (`v2.1`), Shared Native Foundation (`v2.2`), and a full-featured Tauri v2 Desktop App with offline alarms (`v2.3`–`v2.3.3`). However, the highest-frequency daily logging moment—**right after prayer on the street or away from the laptop**—still faces three structural limitations on mobile browsers/PWAs:

1. **No Native Home Screen Widget:** Logging a prayer or adhkar still requires unlocking the phone, opening the PWA, waiting for reload, and tapping—creating friction right when `< 3s` zero-friction logging matters most.
2. **No Doze-Resistant Offline Alarms:** Mobile browsers cannot guarantee exact offline prayer/deed alarms or lock-screen waking alarms with non-musical natural audio across Android 14–16 Doze mode and OEM battery killers.
3. **Browser Ergonomics & Auth Gaps:** PWAs lack hardware-backed Android Keystore Bearer storage, native Haptics, deterministic Android Back-button navigation, and smooth self-contained updates outside browser cache eviction.

---

## 2. Proposed Solution & Confirmed Scope (From Interactive `/grilling`)

Build a **first-class Native Android App (`me.medolingo.mohasba.android`)** using **Capacitor 8.5 (stable)** directly over the existing Vite 7 `dist-native/` static bundle (`~90%` UI/code reuse, `100%` `src/domain/*` purity), paired with focused, native Kotlin modules for the capabilities Android WebViews cannot perform:

1. **Capacitor 8.5 Android Shell & Native Ergonomics:**
   - Reuses `dist-native/` with `androidScheme: 'https'` (`https://localhost`, already CORS-allowlisted in `src/server/security/cors.ts`).
   - Supports `minSdk 24` (Android 7.0) through `targetSdk 36` / `compileSdk 36` (Android 16) with full **Edge-to-Edge** safe-area insets (`enableEdgeToEdge()`, `viewport-fit=cover`, Capacitor `SystemBars`, `adjustResize`), **Native Haptics**, **Android Back-button** modal/tab stack handling, **Chrome Custom Tabs Google OAuth PKCE** (`mohasba://oauth/callback`, already allowlisted in `native-oauth-helpers.ts`), and unified *Al-Mizan Petrol* Adaptive + Monochrome icons.
   - **Modern Hardware Security (Zero Deprecated APIs):** Per-origin Bearer token storage backed by **Hardware Android Keystore (`AES-256-GCM`) + Jetpack DataStore** (explicitly avoiding deprecated `EncryptedSharedPreferences`).
2. **Interactive `Jetpack Glance` Home Screen Widgets (Zero Split-Brain):**
   - **Primary Focus — Interactive Quick-Log Widget (`4×2`, resizable):** Displays active period, native Android `Chronometer` countdown (with Doze-safe rollover), precomputed **`🕌 تم المسجد`** (when unlogged `is_mosque_action` items exist) + **`✓ تم الكل`** (respecting `exclude_percentage_from_bulk_done` & `exclude_multi_bound_from_bulk_done`), refresh button `↻`, and deed rows tailored by deed type: standard `✓` (`48dp`), Mosque-tagged `is_mosque_action` deeds (`🕌` badge + `✓`), and Percentage deeds (`✓` for canonical `DONE` — 100% completion with `percent_value: null` per DB invariant — + tap title/`%` badge to deep-link into `الآن` via buffered cold/warm intent for partial entry).
   - **Compact Privacy-First Widget (`2×2` / `4×1`):** Neutral status/Hijri date, remaining count, and `Chronometer` countdown with one-tap open to `الآن`.
   - **Anti-Riyaa Privacy Mode:** Per-widget/global privacy toggle hiding deed & period titles behind neutral status indicators.
   - **Zero-DB-Hit `304` Background Freshness (Zero Firebase):** `src/domain/*` builds a compact indexed 14-day `WidgetHorizonSnapshot` (`~12–16 KB` raw, including `completedPeriodKeys` and precomputed bitmask eligibility flags); Kotlin executes zero Islamic-calendar/lifecycle math. `WorkManager` syncs every **15 minutes** (+ immediately on widget tap, app resume, or `↻` tap) against a unified `GET /api/widget/snapshot` endpoint (returning both `widgetHorizon` and compact 14-day `schedulerSnapshot` under a single boot-nonced `ETag`, backed by an opt-in `60s`-TTL Bearer cache + in-memory rate limiter + next-period-transition cache so unchanged ticks return `304 Not Modified` in `< 1ms` with **true `0` DB queries**). Offline widget taps enqueue into a per-`(serverOrigin, userId)` two-lock Kotlin pending queue aligned 1:1 with `SyncMutation`, flushed via `POST /api/sync` with per-item outcome handling, and reconciled cleanly with IndexedDB `OutboxEngine` on app open.
3. **Doze-Resistant Offline Alarms & Cross-Device Coordination:**
   - Native `AlarmManager.setAlarmClock()` scheduler consuming the 14-day `NativeSchedulerSnapshot` (`deviceClass: 'mobile'`), with `BootRescheduleReceiver` (`BOOT_COMPLETED`, `TIME_SET`, `TIMEZONE_CHANGED`, `MY_PACKAGE_REPLACED`, exact-alarm grant state changes).
   - Bundles all 12 CC0 strictly non-musical natural `.wav` sounds into `res/raw/`.
   - **`gentle` style:** Versioned Android notification channels (`mohasba_gentle_<soundId>_v1`) with quick actions respecting DND/Silent mode.
   - **`alarm` style:** Native `AlarmRingingActivity` over lock screen (`USE_FULL_SCREEN_INTENT` with graceful fallback) + `AlarmRingingService` (`foregroundServiceType="mediaPlayback"`, `USAGE_ALARM`), featuring Alarmy-inspired reliability UX without gimmicks: **Alarm Reliability Health Check Card** (including Samsung/Xiaomi guidance), **Gentle Volume Ramp (`15s`, default ON)**, **Auto-Silence (default `2 minutes`, configurable `30s–5m`)**, **Follow-Up Check**, and **Temporary Mobile Mute**.
   - **Cross-Device `Synced Dismiss` + Desktop-First Priority Delay:** Lightweight `alarm_acks` table (`0017` migration, 24h TTL pruned by daily cron) + `/api/alarms/ack` (`GET`/`POST`, RAM-cached) so dismissing/logging on Desktop or Android silences the other device within `~3s` strictly during the active ring window (zero idle polling). Android defaults to **Desktop-First 15s Grace Delay** (configurable `0/10/15/30s`, skipped when offline) for `target_devices = 'all'` alarms so active laptop users aren't interrupted by their phone.
4. **Dual-Flavor Builds (`github` & `play`) & Unified `v2.4.0` Release CI:**
   - `github` flavor (default CI release): In-app GitHub Releases updater (`android-latest.json` + **SHA-256 checksum verification** + `FileProvider` + `REQUEST_INSTALL_PACKAGES`).
   - `play` flavor: Cleanly strips `REQUEST_INSTALL_PACKAGES` and self-installer code paths for future Google Play Store publishing with zero rewrites.
   - Unified `.github/workflows/desktop-release.yml` (or paired `android-release` job in the unified release workflow) triggered by a single `vX.Y.Z` tag, verifying 5-way version parity and publishing signed `mohasba-android-vX.Y.Z.apk` + `android-latest.json` alongside Desktop bundles.

---

## 3. Explicit Non-Goals & Deferred Items

- **No `ntfy` Removal Yet:** `ntfy-section.tsx` and `/api/cron/tick` `ntfy` paths stay 100% untouched until `v2.5`.
- **No Firebase / FCM in `v2.4`:** Avoids Google Firebase vendor lock-in and self-hosting friction; 15-minute `WorkManager` + Zero-DB-Hit `304` ETag + `↻` + idempotent sync scales cleanly to hundreds/thousands of users.
- **No iOS App (`v3.0+`)** and **No Google Play Store automated upload credentials yet** (build flavor readiness only).
- **No Alarmy Math/Shake/Barcode Missions** and **No Musical Audio**.

---

## 4. Rollout & Verification Summary

- **Migrations & Dual-Environment Deploy:** Migration `0017_v24_android_widget_and_alarm_acks.sql` and server endpoints (`/api/widget/snapshot`, `/api/alarms/ack`) will be verified with unit + migration replay tests and deployed sequentially to **Staging (`test.medolingo.me`)** and **Production (`mohasba.medolingo.me`)** without ever resetting Staging data.
- **Release Signing:** Permanent Android Release Keystore (`.jks`) generated strictly outside the repo and stored in GitHub Actions Secrets (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`).
- **Verification Gate:** `npx tsc --noEmit`, `npm run typecheck:native`, `npx eslint src`, `npm run test:unit`, `npm run build`, `npm run build:native`, Cargo tests/clippy (for Desktop `Synced Dismiss` Rust daemon), Playwright `360px` mobile visual QA, and GitHub Actions Android Gradle `testGithubDebugUnitTest` + `testPlayDebugUnitTest` + `lintGithubDebug` + signed `assembleGithubRelease` + `assemblePlayRelease` + `aapt2 dump permissions` matrix verification.

---

## Risks & Edge Cases

1. **Android 14–16 Exact Alarm, Full-Screen & Overnight Direct Boot OTA Reboots:**
   - *Mitigation:* `github` flavor declares `USE_EXACT_ALARM` (auto-granted on API 33–36), `play` flavor uses `SCHEDULE_EXACT_ALARM`; both `setAlarmClock()` and `setExactAndAllowWhileIdle()` guard `canScheduleExactAlarms()` + `SecurityException` with `setAndAllowWhileIdle()` fallback + `minSdk 24`-safe `IllegalStateException` FGS fallback using a dedicated non-musical `mohasba_alarm_<soundId>_v1` channel; `USE_FULL_SCREEN_INTENT` is declared cleanly in base manifest for both flavors (user-gated on API 34+); dual `GRACE_NOTIF_ID` -> `RINGING_NOTIF_ID` promotion (with `setSound(null, null)`) keeps lock-screen FSI working after the 15s Desktop-First delay; all `directBootAware="true"` alarm components enforce strict `UserManagerCompat.isUserUnlocked()` boundaries using a zero-PII Device-Encrypted mirror (`createDeviceProtectedStorageContext()`) with idempotent `ensureDeReconciled()` at every CE entry point.
2. **Kotlin `WorkManager` vs WebView `OutboxEngine` Split-Brain & Slow-Network Tap Loss:**
   - *Mitigation:* Two-lock split (`queueMutex` strictly for microsecond disk ops, `syncInFlightMutex` for HTTP/handoff), `(serverOrigin, userId)` scoping, `MainActivity`-only `webViewActive` (never blocked by `AlarmRingingActivity`), `ExistingWorkPolicy.KEEP` + post-drain queue re-check (preventing `APPEND_OR_REPLACE` backoff chains), unchanged retry on `race_conflict`, `attentionNeeded` flagging on `rejected`, and two-phase handoff with `parent_mutation_id` chaining before `OutboxEngine.drain()`.
3. **Prayer Rollover, Cache Races & Post-Restart ETag Collisions:**
   - *Mitigation:* Per-process `PROCESS_BOOT_ID` ETag nonce + monotonic process-wide `++globalSeq` revisions, atomic `bumpUserWidgetRevision()` clearing `etag`/`completedPeriodKeys` + compare-and-set (`entry.revision === rev0`) cache population, verbatim `If-None-Match` with RFC 9110 weak comparison, `opt-in 60s`-TTL Bearer cache + centralized `route-handler.ts` revision bumping, true `0`-DB-hit `304` strictly while `nowMs < nextTransitionMs`, `sessionEpoch`-only commit guard in Kotlin, and `AlarmManager.setAndAllowWhileIdle()` period-boundary `<Chronometer>` redraws.
4. **Android Keystore OEM Invalidation & Cross-Device Ringing Storms:**
   - *Mitigation:* Fail-closed RAM fallback on Keystore crypto errors (zero plaintext disk writes), default `15s` Desktop-First grace delay (online-only), snooze-scoped `alarm_key` + server-computed `ackedByOtherDevice` + `periodCompleted` checked from Rust daemon & Android service with split per-device `GET`/`POST` rate limits.
5. **Keystore Loss, APK Redirect Tampering & Play Permission Leakage:**
   - *Mitigation:* Permanent `.jks` outside repo in GitHub Secrets + encrypted user backup, per-hop validated GitHub HTTPS redirect loop + streaming SHA-256 verification before `FileProvider` install, and CI `aapt2 dump permissions` enforcement on both final built `github` and `play` APKs.
