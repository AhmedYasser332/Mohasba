# ADR-006: `v2.4.0` Native Android App (`Capacitor 8` + `Jetpack Glance` Widgets + Offline Alarms + Cross-Device `Synced Dismiss`)

- **Status:** Accepted (`v2.4.0` Baseline)
- **Date:** 2026-12-16
- **Track:** `lane3-v24-android-capacitor-app`

---

## 1. Context & Problem

After shipping the Shared Native Foundation (`v2.2.0`, `ADR-001`) and Tauri v2 Desktop (`v2.3.x`, `ADR-002`–`ADR-005`), mobile users still relied on Web PWA / `ntfy` without:
1. Interactive Android Home Screen Widgets for `< 2s` offline street logging (`4×2` Quick-Log + `2×2` Anti-Riyaa Privacy-First Compact Status).
2. Doze-resistant, reboot-surviving (`Direct Boot`) offline natural-audio alarms that coordinate cleanly with Desktop (`Synced Dismiss` + Desktop-First Priority Grace Delay) without hammering Supabase.
3. Hardware-backed Android Keystore Bearer storage, Chrome Custom Tabs PKCE Google OAuth, and dual-flavor (`github` SHA-256 self-updater vs Play-compliant `play`) signed APK releases.

## 2. Decisions

1. **Zero-Rebuild Capacitor 8.7.1 Shell + Pure-TS Single Source of Truth:**
   - Reuses the exact `dist-native/` Vite 7 SPA bundle (`capacitor.config.ts`, `androidScheme: 'https'`, `allowMixedContent: false`, env-gated dev settings).
   - Pure TS `src/domain/scheduler/widget-horizon.ts` builds a compact indexed `WidgetHorizonSnapshot` (`version: 2`, `<= 64 KiB` for 30 deeds × 15 days) + `NativeSchedulerSnapshot` (`deviceClass: 'mobile'`); Kotlin `WidgetStateResolver` performs pure lookup + pending-queue overlay with zero duplicated Islamic calendar or business math.
2. **Server Zero-DB-Hit `304` Widget Cache & `alarm_acks` (Migration `0017`):**
   - Added 22nd table `public.alarm_acks` (default-deny RLS) + 27th/28th `SECURITY INVOKER` + `SET search_path = ''` + `service_role`-only RPCs (`upsert_alarm_ack_atomic`, `cleanup_expired_alarm_acks_atomic`).
   - Added `GET /api/widget/snapshot` (process `PROCESS_BOOT_ID` + monotonic `++globalSeq` + RFC 9110 weak `ETag` returning true `0`-DB-hit `304` while `nowMs < nextTransitionMs`, centralized `2xx`-only revision bumping in `route-handler.ts`, opt-in 60s Bearer token cache strictly on `/api/widget/snapshot` & `/api/alarms/ack` with instant revocation/epoch invalidation).
   - Added `GET`/`POST /api/alarms/ack` with snooze-scoped `formatAlarmAckKey(baseKey, snoozeIndex)`, server-computed `ackedByOtherDevice` + `periodCompleted`, and split per-device rate limits (`GET 240/5m`, `POST 60/5m`).
3. **Hardware `AndroidKeyStore` + Two-Lock Glance/WorkManager Engine:**
   - Bearer tokens are encrypted per `sha256(origin)` via hardware `AndroidKeyStore` AES-256-GCM + DataStore (isolated probe alias `mohasba_keystore_probe_v1`, read-only `decrypt()`, fail-closed to RAM on `KeyPermanentlyInvalidatedException`, full `<cloud-backup>` + `<device-transfer>` exclusion).
   - `PendingMutationQueue` splits `queueMutex` (microsecond local taps) from `syncInFlightMutex` (network/handoff), scoped strictly by `(serverOrigin, userId)`, with atomic two-phase WebView IDB handoff chaining `parent_mutation_id`.
   - `QuickLogGlanceWidget` (`4×2`) & `CompactStatusGlanceWidget` (`2×2`, Anti-Riyaa neutral default) use native `<Chronometer>` countdowns + `AlarmManager.setAndAllowWhileIdle()` boundary redraws + BAL-safe `actionStartActivity` deep links.
4. **Doze-Resistant, Direct-Boot-Aware Offline Alarms & Cross-Device `Synced Dismiss`:**
   - All 5 alarm components (`BootRescheduleReceiver`, `AlarmTriggerReceiver`, `AlarmActionReceiver`, `AlarmRingingService`, `AlarmRingingActivity`) are `directBootAware="true"`, arming from a zero-PII Device-Encrypted mirror when locked and running idempotent `ensureDeReconciled()` on unlock.
   - Strict zero-music guarantee: `setSound(null, null)` on grace/ringing channels, `mohasba_gentle_<id>_v1` & `mohasba_alarm_<id>_v1` raw `.wav` channels, API 24–25 ban on `DEFAULT_SOUND`/`DEFAULT_ALL`, in-call vibrate downgrade, `AudioManagerCompat` focus, 15s gentle ramp, and configurable auto-silence (default 120s).
   - Desktop Rust daemon (`src-tauri/src/scheduler/ack_client.rs`, `reqwest` rustls-tls) polls/posts the exact same snooze-scoped `/api/alarms/ack` contract using OS Keyring Bearer auth (preserving `invariants.md` §1.7 where `alarm-popup` never gets Keyring access).
5. **Dual-Flavor Packaging (`github` vs `play`) & Unified Release CI:**
   - `github` flavor ships `USE_EXACT_ALARM`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `REQUEST_INSTALL_PACKAGES`, and per-hop redirect-validated (`followRedirects(false)`, max 5 hops) GitHub HTTPS + constant-time SHA-256 APK self-updater (`FileProvider`).
   - `play` flavor strips all three restricted permissions (`SCHEDULE_EXACT_ALARM` only, no-op updater) — enforced on every release build via `aapt2 dump permissions` matrix gate in `.github/workflows/desktop-release.yml` alongside 5-way version + `versionCode` parity.
   - `src/client/components/settings/ntfy-section.tsx` and `/api/cron/tick` `ntfy` dispatch paths remain strictly `0` diff until `v2.5`.

## 3. Consequences

- **Positive:** Single pure-TS domain powers Web, Desktop, and Android (incl. Widgets & Alarms); `304` caching keeps background widget traffic near-zero DB load; cross-device ringing storms are eliminated cleanly; Play Store compliance is CI-verified from Day 1.
- **Trade-offs:** Permanent Android release keystore (`.jks`) must be securely backed up outside the repo and stored in GitHub Actions Secrets (`ANDROID_KEYSTORE_*`); losing it breaks in-place APK upgrades.
