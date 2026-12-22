# ADR-009: Real-Time Sync Engine (SSE + Optional Zero-PII FCM), Maghrib Rollover, `ntfy` Retirement, Mobile OAuth Stability & Linux Nix Packaging (`v2.5.0`)

- **Date:** 2026-12-21
- **Status:** Accepted
- **SFS Track:** `lane3-v25-realtime-maghrib-ntfy-retire-nix` (`v2.5.0`, Android `versionCode: 20500`)

## Context

Following the completion of Tauri v2 Desktop (`v2.3`) and Capacitor 8 Android (`v2.4`), five high-leverage gaps remained in daily cross-device usage:
1. **Cross-Device Sync & Widget Latency:** Logging a deed on Web/Desktop or publishing an owner announcement required manual refresh or waiting for Android's 15-minute `WorkManager` cycle; tapping `↻` on Android widgets relied on queued `WorkManager` jobs and could stall.
2. **Sharia Night-First Day Rollover (`MAGHRIB`):** Users observing the Islamic day from Maghrib to Maghrib had only `FAJR` and `MIDNIGHT` rollover modes.
3. **Legacy `ntfy` Surface Debt:** `ntfy-section.tsx` (`1,860` LOC) and server `ntfy` routes/columns were frozen only until native Desktop/Android alarms matured.
4. **Mobile Google OAuth Loops & Two-Step Open Signup:** Stale `pending_logout` flags in IndexedDB and in-memory PKCE loss across Android Activity recreation caused repeated returns to the login screen; in `open` registration mode, new Google users faced an unnecessary second signup screen.
5. **Linux Nix Distribution & Everyday UX Friction:** NixOS/Linux Nix users lacked reproducible source packaging, CompactNow countdown digits jittered horizontally, Weekly Grid lost focus after `Enter → Note → Enter`, shortcut keycaps showed cluttered dual `S / س` legends, and `[QF-019]`/`[QF-020]`/`[QF-021]` remained open.

## Decisions

1. **In-Process SSE + Optional Zero-PII Pure-Node FCM HTTP v1 (Zero Redis/SDK Bloat):**
   - Added `globalThis`-anchored `event-bus.ts` (`GET /api/realtime/stream`, `8/user`, `1000` global cap, `25s` heartbeats, `30m` rotation, zero-DB-hit `ready` frame, instant teardown on revocation) and client `realtime-client.ts` (`65s` sliding heartbeat watchdog, monotonic `connectionGen`, `15s` sustained-health backoff reset, per-tab `X-Mohasba-Client-Id` self-echo skip).
   - Added zero-dependency RS256 FCM HTTP v1 sender (`fcm-sender.ts`) gated strictly on `FCM_*` env vars, with 2s coalesced `sync` pings (intersection device exclusion, 30/hr cap applied strictly after confirming non-empty non-source targets, 5-minute negative cache for non-Android users), immediate `alarm_ack`, detached paginated `announcement` broadcasts (`fcm_broadcasted_at` idempotency), and exact `UNREGISTERED` token pruning.
   - Added `supabase/migrations/0018_v25_maghrib_ntfy_retire_fcm.sql` introducing `device_tokens.fcm_*`, `announcements.fcm_broadcasted_at`, partial unique active `fcm_token` index, and the 29th atomic `service_role`-only RPC `register_device_push_token_atomic`.
2. **Android Direct Single-Flight Widget Refresh, Glance UI Overhaul & FOSS-Clean Conditional FCM:**
   - Extracted `WidgetSyncRunner.kt` (app-scoped `SupervisorJob`, single-flight `Deferred` with trailing flag-merged rerun, `pendingLogout` guard, flushes pending taps before snapshot fetch) wired directly into `ForceWidgetSyncAction` (`5.5s` `withTimeoutOrNull` inside `goAsync()`, expedited `REPLACE` fallback, `getForegroundInfo()` for API 24–30).
   - Upgraded `4×2` Quick-Log (header `X / Y` progress + native `3dp` `ProgressBar` + `48dp` `↻` + Al-Mizan row cards + `>= 44dp` tap targets) and `2×2` Compact Status (progress pill + `44dp` `↻`) widgets and regenerated launcher previews.
   - Isolated Firebase Messaging cleanly behind conditional Gradle `fcmEnabled`/`fcmDisabled` sourceSets + separate `debug`/`release` `manifest.srcFile` overlays (`src/fcmEnabled/{debug,release}/AndroidManifest.xml`, refined in `v2.5.1` to avoid AGP 8.13 `addStaticManifestFile` Lint shadowing) so FOSS builds compile with zero Firebase dependencies when `google-services.json` is absent. Enforced Direct-Boot `isUserUnlocked`, Zero-Music `IMPORTANCE_LOW` (`setSound(null, null)`) announcements, and `alarmKey`-scoped `AlarmRingingService.stopIfMatchingAlarmKey` + `markFiredCe`.
3. **Night-First `MAGHRIB` Rollover & Full `ntfy` Retirement:**
   - Extended `prayer-engine.ts`, `reminders.ts`, and `cron-user-tick.ts` for `MAGHRIB` (`Maghrib(D-1) → Maghrib(D)` with negative-offset Maghrib guard, 1-day DST fall-back `FIXED_TIME` skip, post-midnight digest civil-day alignment, and `<2.5.0` `426 CLIENT_UPDATE_REQUIRED` via cached `rolloverMode` preserving zero-DB-hit `304`).
   - Dropped `ntfy_topic_url`/`ntfy_access_token`/`app_settings_ntfy_active_idx`, deleted all `ntfy` server/client code (`1,860`-LOC `ntfy-section.tsx` replaced by modular `notifications-section.tsx` + `web-push-controls.tsx`), and kept silent legacy `ntfy_*` stripping in `/api/import` and `PATCH /api/settings`.
4. **Mobile Google OAuth Stability, Open-Mode 1-Step Auto-Signup & UX Polish:**
   - Persisted 10-minute Capacitor PKCE in native Android DataStore (`MohasbaPushPlugin`/`RuntimeMetaRepository`) with `MainActivity` callback buffering, cold-boot recovery after `hydrateServerOriginFromIdb()`, `6s` Custom Tabs close grace, `clearCapacitorWidgetState()`, and `200`-gated `pending_logout` clearing across Web (`/?google_login=1`) and Native.
   - Added `google-open-autosignup.ts` reusing `completeGoogleSignup` (`create_user_with_settings_atomic_v2`) with sanitized ASCII + CSPRNG candidates and `google_sub`-first idempotency (never auto-linking password accounts by email).
   - Fixed CompactNow monospace countdown jitter, stable `<Tooltip>` DOM identity + coordinate focus restore on `CellEditorDialog` close, Latin-only shortcut keycaps, and backlog items `[QF-019]`/`[QF-020]`/`[QF-021]`.
5. **Pure-Source Linux Nix Packaging:**
   - Added `nix/package.nix` (`buildNpmPackage` with `importNpmLock` -> `rustPlatform.buildRustPackage` with `cargoLock`, `tauri/custom-protocol`, `wrapGAppsHook3`, `webkitgtk_4_1`, `libayatana-appindicator` `LD_LIBRARY_PATH`, desktop entry, icons, and natural sound resources), `flake.nix`, `default.nix`, `shell.nix`, and CI `nix-eval-check`.

## Consequences

- Cross-device mutations, announcements, and alarm dismissals propagate in `<1s` on active sessions and wake background Android widgets reliably without Redis or paid third-party realtime SaaS.
- All 22 tables remain default-deny RLS and all 29 RPCs remain `service_role`-only with zero `NEXT_PUBLIC_*` keys and zero melodic audio.
- Both self-hosted FOSS builds (no Firebase) and official signed releases (with optional `ANDROID_GOOGLE_SERVICES_JSON_BASE64`) build reproducibly from the same repository.
