# Architectural Invariants & Protected Paths (Baseline `v2.6.0`)

Any change violating these invariants or touching the protected paths below requires **Lane 3 (Architectural Evolution)** review (Mini-RFC `design.md`, targeted Stage 4/5/6 re-entry, Auto-OCD when forked, Adaptive Saturation `gemini-4-neon-high` + `Opus 5.5` review, and an immutable ADR).

---

## 1. Non-Negotiable Architectural & Security Invariants

1. **One-Way Dependency Boundaries & Domain Purity:**
   - `src/domain/*` MUST stay 100% pure TypeScript — zero imports from `react`, `next/*`, `@supabase/*`, DOM globals, or Node-only APIs — so Web (Next.js), Desktop (Tauri), and Android (Capacitor) share one deterministic source of truth.
   - `src/client/*` MUST NEVER import `src/server/*`.
   - Business formulas (prayer windows, 5-state availability, parent `Period` `active_from`/`archived_at` bounds, sync conflict precedence, scoring, Qadaa rules, Hijri White Days) MUST live once in `src/domain/*` — never duplicated in client/server/native wrappers.
2. **Server-Only Database & Default-Deny RLS:**
   - The browser and native clients NEVER talk directly to PostgreSQL/PostgREST/Supabase; zero `NEXT_PUBLIC_SUPABASE_*` keys.
   - All 25 PostgreSQL tables keep default-deny RLS (`anon` & `authenticated` get `401/403` / `42501`).
   - All 37 `public` PostgreSQL functions (35 atomic RPCs + 2 historical overloads) MUST use `SECURITY INVOKER` + `SET search_path = ''` + `REVOKE ALL FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE TO service_role` (zero `SECURITY DEFINER` functions in `public`; verified automatically via `scripts/verify-selfhost-db.sh`).
   - Every user-owned row is tenant-isolated via `user_id` and composite `(user_id, ...)` foreign keys; Owner Panel endpoints MUST structurally exclude friends' deeds, logs, and notes.
3. **Dual-Mode Auth, CORS, Token Storage, CSRF & SSRF Integrity:**
   - **Web Cookie Mode:** `mohasba_session` HMAC-SHA256 `v2` (`HttpOnly; Secure; SameSite=Lax`) validated against live `users.session_version` and `users.is_active`; MUST enforce same-origin CSRF (`verifyCsrf`) and standalone `415` JSON Content-Type validation.
   - **Native Bearer Mode (`v2.2+`):** Per-device tokens (`device_tokens`, SHA-256 hashed, cap `20` with LRU eviction) authenticated fail-closed whenever *any* `Authorization` header is present inside `guardAppRequest` (preserving `Bearer <CRON_SECRET>` on cron/health); isolated CORS in `src/proxy.ts` with exact Native origin allowlist and **zero `Access-Control-Allow-Credentials`**; Bearer responses MUST strip `Set-Cookie`.
   - **Client Token & Version Hygiene:** Native Bearer tokens MUST NEVER be persisted in `localStorage` or `IndexedDB` (`token-storage.ts` defaults to in-memory + `vite_native_dev` `sessionStorage`, overridden by OS Keyring / Android Keystore in `v2.3`/`v2.4`). `X-Mohasba-Client-Version` is sent strictly in Native mode so Web PWA tabs are never locked by `426 CLIENT_UPDATE_REQUIRED`; `426` pauses `OutboxEngine` non-destructively (`in_flight -> pending`, `0` attempt increment).
   - Password changes, recovery resets, `signout-all`, and owner suspensions MUST atomically rotate `session_version` / revoke `device_tokens` and prune older `push_subscriptions`.
   - Sensitive operations for Google-only accounts require fresh 10-minute Google re-auth (cookie on Web, single-use DB `reauth_verified_until` on Native); password-bearing accounts require `current_password`.
   - Outbound notification fetches (`Web Push`) MUST pass through the non-blocking `c-ares` DNS-pinned SSRF guard (`src/server/security/ssrf.ts`); `ntfy` is permanently retired as of `v2.5.0` (legacy `ntfy_*` keys in old backups/PATCH payloads are silently stripped).
   - Startup `src/instrumentation.ts` MUST fail fast in production if `SESSION_SECRET` (`>= 32` chars) is missing.
4. **Offline-First Sync & `workspace_epoch` Safety:**
   - Client outbox mutations use frozen-on-send `mutation_id`, causal `parent_mutation_id`, integer `row_version`, Web Locks cross-tab drain serialization, UTF-8 payload caps (`<= 180 KiB` sync, `<= 340 KiB` import), and server-side deterministic `(action_id, log_date)` lock ordering.
   - `commit_sync_batch` holds `FOR SHARE` on `app_settings` and rejects stale `workspace_epoch` writes so offline devices cannot overwrite a reset or restored workspace.
   - Delta bootstrap watermark (`last_bootstrap_at`) MUST remain separate from UI display timestamp (`last_synced_at`), and delta pulls MUST reject epoch upgrades (`epoch_requires_full_bootstrap`).
   - Schema-critical mutations (`delete*`, `batchUpdateActions`, `updateTargetVersion`, `updatePeriod` with `active_from`/`archived_at`) MUST drain outbox (`drainBeforeCrud()`) and await real HTTP responses (`optimistic: false`).
5. **Single Official Server Runtime & Dual-Environment Deploy Hygiene:**
   - Official server target is **Oracle / Linux VPS Docker (`node:22-alpine`, `output: 'standalone'`)** — NO Vercel, NO Cloudflare Workers (`workerd`) server target, NO external Auth SaaS (Clerk/Supabase Auth), NO Redis/Kafka/MCP bloat.
   - Every code or migration change MUST deploy sequentially to BOTH Staging (`test.medolingo.me` / `mohasba-test`) and Production (`mohasba.medolingo.me` / `Mohasba`); NEVER run destructive resets (`resetTestDb()`) against shared live staging/production databases without explicit user approval.
   - Public OSS repo MUST NEVER track `_archive_v1_sheets/`, `.env*` secrets, `public/sw.js`, `public/sw-manifest.json`, personal IPs, or backup dumps.
6. **UI, Accessibility, Religious Audio & Anti-Monolith Guardrails:**
   - Dual Desktop (`1440px` / `125% DPI`) and Mobile (`360px @ 130%` font scale, `>= 44px` tap targets, `0px` horizontal overflow) parity + WCAG AA contrast in Light & Dark modes.
   - **Zero music or melodic audio** in any notification, celebration, or native alarm (natural non-musical sounds only, plus strict `'silent'` audio no-op).
   - Cohesive modules target `200–450` LOC (`600` LOC soft cap, `900` LOC hard cap for new/refactored `.ts`/`.tsx` files; extract before appending to files `> 600` LOC).
7. **Tauri v2 Desktop Security, Scheduler & Updater Invariants (`v2.3+`):**
   - `src-tauri/tauri.conf.json` MUST pin `useHttpsScheme: false` and `visible: false` on both windows (`focus: false` on `alarm-popup`), `withGlobalTauri: false`, and `createUpdaterArtifacts: false` (signing overlay lives strictly in `tauri.release.conf.json`).
   - Capabilities MUST remain least-privilege and split: `alarm-popup` MUST NEVER be granted `core:window:allow-hide`, `core:window:allow-set-focus`, `main-commands`, keyring, dialog, opener, or updater access; Rust commands MUST enforce `ensure_main_window` / `ensure_alarm_popup_window` in addition to `AppManifest::commands`.
   - OS Keyring tokens MUST be isolated per normalized `server_origin` (`sha256(origin)`), probed with real write→read→delete sentinel, and fail closed to RAM with a visible notice when unavailable.
   - Rust offline alarm state MUST enforce monotonic `session_epoch` + `server_origin` + `user_id` isolation, lock-ordered FIFO persistence & effect dispatch, off-lock presence sampling, `instance_id` TOCTOU checks, Rust-authoritative `maxSnoozes` & `deepLinkUrl`, and unconditional cold-start `staged-update.bin` cleanup + SHA-256 re-verification prior to `update.install()`.
   - Release pipeline (`.github/workflows/desktop-release.yml`) MUST verify 5-way version + `versionCode` parity (`tauri.conf.json`, `Cargo.toml`, `package.json`, `src/domain/changelog.ts`, `android/app/build.gradle`) and non-empty `plugins.updater.pubkey` + `ANDROID_KEYSTORE_*` secrets before publishing signed releases, and auto-publishes only after Desktop (Windows + Linux + `latest.json`) and Android (`mohasba-android-vX.Y.Z.apk` + `android-latest.json` + `aapt2` permission matrix) pass verification.
   - Desktop Ergonomics & Rust Hardening (`v2.3.2+`, extended `v2.4.2`): keep `productName: "Mohasba"` unchanged for in-place NSIS upgrades alongside UTF-8 BOM `src-tauri/nsis/installer-hooks.nsh` (`${MAINBINARYNAME}.exe`, `!insertmacro SetLnkAppUserModelId`); keep all window-control commands synchronous (`window_report_view_context` included under `ensure_main_window`) with non-blocking `TransitionGuard::try_acquire`, strict lock order (`prefs_disk_lock -> prefs`, zero data locks across OS window calls), and visible-only `revert_forced_fullscreen_locked` before any `window.hide()` so `OpenOneGlance`'s forced fullscreen never leaks into `ToggleWindow` or triggers hidden-window Win32 maximization; enforce width-aware `CompactNow` effective zoom (`>= 360px` CSS floor); keep System Tray tooltip strictly neutral (zero deed/period titles, expiring `Complete`/`Pending` on `period_end_ms`); validate & deduplicate all 4 global hotkeys (`ToggleWindow`, `OpenNow`, `OpenOneGlance`, `OpenQadaa`) via parsed `Shortcut::from_str`; maintain `rust-version = "1.82"` and `[lints]` (`unsafe_op_in_unsafe_fn`, `undocumented_unsafe_blocks`, `unwrap_used`) with `cargo clippy --all-targets -- -D warnings`.
8. **Capacitor 8 Android, Glance Widgets, Direct Boot Alarms & Dual-Flavor Invariants (`v2.4.0+`):**
   - **Zero Plaintext Tokens & Backup Exclusion:** Android Bearer tokens MUST use hardware `AndroidKeyStore` AES-256-GCM per `sha256(origin)` with fail-closed RAM fallback on invalidation; `data_extraction_rules.xml` (`<cloud-backup>` + `<device-transfer>`) and `allowBackup="false"` MUST exclude all tokens, snapshots, queues, DE mirrors, and WebView IDB.
   - **Widget & Sync Boundaries:** Kotlin `WidgetStateResolver` MUST remain a pure lookup over `WidgetHorizonSnapshot` (zero duplicated prayer/domain math); `PendingMutationQueue` keeps `queueMutex` separate from `syncInFlightMutex` and enforces `(serverOrigin, userId)` isolation + atomic two-phase handoff with `parent_mutation_id` chaining.
   - **Zero-Music & Direct Boot Alarm Safety:** Every Android notification channel MUST set sound strictly to `null` or `.../raw/mohasba_sound_*` (API 24–25 `DEFAULT_SOUND`/`DEFAULT_ALL` strictly banned); all 5 alarm components stay `directBootAware="true"` using a zero-PII DE mirror while locked and running `ensureDeReconciled()` on unlock.
   - **Dual-Flavor Permission & Updater Separation:** `play` flavor APK MUST NEVER declare `REQUEST_INSTALL_PACKAGES`, `USE_EXACT_ALARM`, or `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` (CI-verified via `aapt2 dump permissions`); `github` flavor APK self-updater MUST enforce per-hop HTTPS + GitHub host allowlist (`followRedirects(false)`, max 5 hops) + constant-time SHA-256 verification before `FileProvider` install.
9. **Real-Time SSE, Optional Zero-PII FCM, Maghrib Rollover & FOSS Build Invariants (`v2.5.0+`):**
   - **Zero-PII Real-Time Signaling:** SSE frames (`/api/realtime/stream`) and optional FCM data payloads (`fcm-sender.ts`) MUST NEVER transmit deed titles, logs, notes, or private user content — only opaque revision numbers (`rev`, `announcementRev`, `alarmKey`) and public announcement copy for opted-in users.
   - **Bounded Streams & Revocation Teardown:** `event-bus.ts` and `widget-cache.ts` MUST stay `globalThis`-anchored with hard stream caps (`8/user`, configurable `REALTIME_MAX_GLOBAL_STREAMS` default `2500`), `25s` heartbeats, `30m` rotation, and instant teardown on logout/revocation/suspension/deletion; `realtime-client.ts` MUST enforce a sliding `65s` heartbeat watchdog, monotonic `connectionGen`, and sustained-health backoff reset.
   - **Optional FOSS-Clean FCM & Direct-Boot Safety:** Android builds MUST compile cleanly both WITH (`fcmEnabled` + standard `debug`/`release` `sourceSets` manifest overlays under `src/fcmEnabled/{debug,release}/AndroidManifest.xml`, avoiding AGP 8.13 `addStaticManifestFile` Lint shadowing) and WITHOUT (`fcmDisabled`) `google-services.json`; `MohasbaFirebaseMessagingService` MUST guard CE storage behind `isUserUnlocked`, respect mirrored `pendingLogout`, enforce Zero-Music `IMPORTANCE_LOW` (`setSound(null, null)`) on announcements, scope `alarm_ack` by `alarmKey` + persist `markFiredCe`, and keep FCM quota consumption strictly after confirming non-empty non-source targets.
   - **Maghrib Night-First Rollover Integrity:** `MAGHRIB` rollover (`Maghrib(D-1) → Maghrib(D)`) MUST keep all `MAGHRIB(>=0)`/`ISHA` and evening `FIXED_TIME` periods anchored on `D-1`, pre-Maghrib negative offsets on `D`, skip 1-day DST fall-back `FIXED_TIME` gaps cleanly, reject `<2.5.0` native clients on `MAGHRIB` accounts with `426 CLIENT_UPDATE_REQUIRED` (zero extra DB hit on cached `304`), and keep `open`-mode Google auto-signup strictly `google_sub`-first (never auto-linking password accounts by email).
10. **Self-Hosted PG17 + PostgREST, Turnstile, In-App Feedback & Encrypted Off-VPS Backup Invariants (`v2.5.2+`):**
   - **Self-Host DB Isolation & Parity:** `docker-compose.selfhost-db.yml` MUST run under explicit distinct `COMPOSE_PROJECT_NAME` (`mohasba-prod` / `mohasba-stg`), keep `postgres` + `postgrest` strictly on an `internal: true` bridge (`db_internal`), disable SQL parameter logging (`log_parameter_max_length=0`, `log_parameter_max_length_on_error=0`), and pass `scripts/verify-selfhost-db.sh` after every migration or cutover; `POSTGREST_DIRECT_MODE` MUST remain cleanly toggleable for Supabase Cloud compatibility.
   - **Web-Only Turnstile & Split Signup Quotas:** `TURNSTILE_SITE_KEY` is served strictly at runtime via `GET /api/auth/config` (never `NEXT_PUBLIC_*`); Turnstile applies ONLY to Web password signup (`POST /api/auth/register`), fails closed on partial config, classifies transport/provider errors as `503 TURNSTILE_UNAVAILABLE` without burning `register:ip:web`, and isolates Native password signup velocity (`5/hr` IP, `30/hr` global) from Web/Google (`15/hr` IP, `300/hr` global); `native-oauth-complete.ts` MUST validate PKCE + username availability before consuming Web/Google quota.
   - **Authenticated Feedback Privacy & Credential Hard-Block:** `POST /api/feedback` MUST stay authenticated-only (`affectsWidgetSnapshot: false`), enforce the maturity gate (`isOwner || >=24h || >=1 daily_log` -> `422 FEEDBACK_ACCOUNT_TOO_NEW`), hard-block Mohasba session cookies (`v2.*`), device tokens (`mhs_dt_*`), and recovery codes (using SSOT `RECOVERY_CODE_ALPHABET` from `src/domain/auth-rules.ts`), redact PII/URLs/`@mentions` before any public GitHub Issue, and cap public GitHub Issues atomically at `10/24h`.
   - **Zero-Plaintext Off-VPS Backups:** `scripts/backup-supabase.sh` MUST fail closed if `RCLONE_REMOTE` is configured without `AGE_RECIPIENT`, compress (`zstd -9`) and encrypt (`age`) before upload (`scope = drive.file`, `--drive-use-trash=false`, GFS `14D/4W/6M`), and the VPS MUST NEVER retain the `age` private decryption key after restore drills.
11. **Analytics v2, Two-Way Feedback, Optional Profile, Live Owner Controls, AI Import & Glance Reactive Invariants (`v2.6.0+`):**
   - **Zero-Leak Export Preview & CSV Safety:** `computeFilteredExportReport()` MUST exclude hidden periods/actions BEFORE computing overall rates, daily rows, Qadaa counts, notes, PDF tables, and CSV rows (zero indirect trace of hidden deeds); CSV text cells MUST neutralize Excel formulas (`=+-@\t\r` -> `'`) without mangling numeric/delta cells; ranges > 366 days MUST clamp `effectiveToIso` uniformly across fetch, UI checklist, preview, PDF, and CSV.
   - **Two-Way Feedback & Ephemeral Private Images:** Uploaded feedback images MUST be magic-byte validated (`PNG`/`JPEG`/`WebP`, `<= 1.25 MiB`), delivered strictly to private Telegram (never persisted in DB/disk and never published to GitHub); `github_block_reason` (`user_opt_out` / `credential_detected`) is immutable and blocks BOTH auto and manual GitHub publication; `POST /api/feedback` MUST check `!limits.feedback_enabled || !isFeedbackConfigured(config)` BEFORE buffering multipart bytes.
   - **Optional Profile Privacy & Fixed-LTR Phone Input:** User profile fields (`birth_year`, `gender`, `telegram_handle`, `whatsapp_phone`) are visible strictly to the account owner, Owner Panel, and private Telegram feedback (never public GitHub or other users); WhatsApp phone inputs MUST keep country-code selector on the LEFT and digits on the RIGHT (`dir="ltr"`).
   - **Live Runtime Policy Cache & `ⓘ` Transparency:** `runtime-policy-cache.ts` MUST enforce monotonic `generation` checks (preventing stale in-flight DB reads from re-poisoning invalidated kill switches) and fail closed on cold-start DB errors (`feedback_github_auto_publish: false`); every technical Owner Panel limit and health indicator MUST expose an accessible `ⓘ` (`InfoHint`) tooltip.
   - **Android Glance Mutex-Free `updateAll()` & `ExportFileProvider`:** Neither `WidgetUiStateHub.refreshMutex` nor `PendingMutationQueue.syncInFlightMutex` may EVER be held across `GlanceAppWidget.updateAll()`; `WidgetSyncRunner` MUST read `SnapshotStore.getMeta()` + `SecureTokenRepository` inside `syncInFlightMutex` and gate `setAuthRequired` on `sessionEpoch == startEpoch`; `ExportFileProvider` MUST stay a dedicated `FileProvider` subclass in `src/main` (`${applicationId}.exports.fileprovider`) purging `cacheDir/exports/` on logout and after 1h.
   - **Bulletproof AI Smart Import:** `ai_import_workspace_atomic` MUST enforce `workspace_epoch`, idempotency via `applied_mutations`, `ON CONFLICT (action_id, log_date)` (real PK), zero `CREATE TEMP TABLE`, active caps (`<= 40` periods / `<= 250` actions), duplicate-title & `side`/`measurement_type` conflict checks, overlapping-history protection, and `onboarding_completed = TRUE`.

---

## 2. Additional Protected Globs (Additive to Built-In SFS Tripwires)

Built-in SFS tripwires already protect `supabase/migrations/**`, `**/auth/**`, `src/app/api/**/route.{ts,js}`, `next.config.*`, `vite.config.*`, `src-tauri/**`, `android/**`, `ios/**`, and `capacitor.config.*`. The project-specific globs below protect Mohasba's remaining security, sync, tenant-isolation, PWA, and container boundaries:

```sfs-globs
# Auth, CORS, session cookies, PBKDF2, CSRF, rate limits & SSRF boundaries
src/proxy.ts
src/server/access/**
src/server/security/**
src/server/db/supabase.ts
src/server/services/auth/**
src/server/services/auth-service.ts
src/server/services/oauth/**
src/server/services/google-oauth.ts
src/server/services/recovery-codes.ts
src/server/services/owner/**
src/server/services/owner-service.ts

# Native runtime transport, token storage & live sync / IndexedDB schema
src/client/runtime/**
src/client/api/**
src/server/services/sync-service.ts
src/client/sync/**
src/client/db/idb.ts
src/client/db/emergency-export.ts

# Deterministic conflict-resolution, prayer/rollover & offline scheduler domain core
src/domain/conflict.ts
src/domain/prayer-engine.ts
src/domain/scheduler/**

# Service Worker caching/push lifecycle & production container topology
scripts/sw.template.js
Dockerfile
docker-compose.yml
src/instrumentation.ts
```
