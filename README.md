# Mohasba Tracker v2 (`جدول المحاسبة`)

Mohasba Tracker v2 (`v2.6.1`) is an open-source, self-hostable, offline-first Arabic RTL progressive web app, native desktop application (`Tauri v2`, including official Linux Nix/NixOS packaging), and native Android application (`Capacitor 8` + `Jetpack Glance` widgets + optional silent FCM wakeups) for daily Islamic worship and habit accountability. You can run it for personal use or for an invite-only group of friends sharing a single self-hosted instance, because it is built for quick one-thumb logging right after prayer (even in Airplane Mode) alongside a high-density weekly ledger on desktop.

## What Mohasba does

### Street logging and weekly accountability ledger

The `الآن` (Now) screen writes directly to local IndexedDB (`idb`) in under `50ms` with a 5-second undo bar, then drains changes through an offline outbox that uses frozen-on-send `mutation_id` and causal `parent_mutation_id` fields so edits survive flaky connections and cross-tab activity. A template-stamped Service Worker caches the application shell, self-hosted `Readex Pro` fonts, and bundled natural alert sounds so reloads and deep links continue working without network access.

On desktop, the weekly ledger (`الجدول الأسبوعي`) switches between Standard Mode (`العرض المريح`) and zero-scroll side-by-side One-Glance Mode (`نظرة واحدة`), paired with a collapsible RTL sidebar (`Ctrl+I`, matched by physical key across Arabic and English layouts) and per-device crosshair customisation covering mode, opacity (`20%` to `220%`), motion, and period-column highlights. Inside the Now screen, you can navigate actions with the arrow keys, log states directly via `1`, `Space`, `2`, `3`, `4`, `X`, and `Enter`, or trigger customisable bulk shortcuts (`Alt+M` for mosque completion and `Alt+A` for finishing the entire period, which includes percentage-tracked actions by default unless you opt into excluding them in Settings). On mobile viewports down to `360px`, the weekly view switches to compact 7-day cards with touch-sized controls, while Settings switches to a vertical drill-down home list paired with Arabic setting-level search and contextual advanced drawers.

### Prayer engine, Hijri calendar, and Qadaa

Prayer times are calculated locally with `adhan` so the day engine never depends on third-party prayer APIs, supporting `FAJR`, `MAGHRIB` (night-first Sharia day), and `MIDNIGHT` day rollovers, Egypt and global DST gap or overlap transitions, per-prayer minute offsets, and a `2px` Time-Window Horizon Rail. Dates also display the Umm al-Qura Hijri calendar when enabled, adding quiet visual markers for the White Days (13, 14, and 15 Hijri) while automatically excluding Ramadan and 13 Dhul-Hijjah.

New accounts can start from three progressive onboarding templates (`level_1`, `level_2`, and `level_3`), import an existing Excel or Google Sheets routine via the **2-Step AI Smart Import** (`AI Smart Import` guided prompt, defensive JSON pre-parser with one-click AI repair message, interactive checklist, Safe Merge vs Replace-Archive, and atomic RPC), merge net-new template actions non-destructively without touching existing logs, or reset schedules while keeping location, reminder, and shortcut preferences intact. Missed actions roll into cross-week Qadaa (`القضاء`) queues, and target evolution (`تطوير الهدف`) lets you raise daily targets over time (for example from 10 pages to 20 pages) while keeping historical logs and open Qadaa items pinned to the original day's target snapshot.

### Analytics v2, Weekly Muhasabah, and interactive export preview

The analytics view (`التحليلات`) organises accountability into three tabs: **Overview & Heatmap** (`نظرة عامة والخريطة`, with week-over-week `▲ / ▼` deltas, `7`/`30`/`90`-day activity intensity heatmap filterable by period or action, and cold-start-guarded weakness metrics), **Weekly Muhasabah** (`المراجعة الأسبوعية`, with unlimited historical week navigation aligned to your `week_start_day`, top-3/weakest-3 insights, Qadaa movement, rule-based target suggestions, and persisted weekly reflections), and **Notes Journal** (`سجل الملاحظات`, chronological searchable feed with on-demand older range loading). Clicking **Preview & Export Summary** (`معاينة وتصدير ملخص`) opens an interactive live-recalculating preview where you can hide private deeds or archived actions (with zero indirect trace in totals or scores), save local export presets, print a clean RTL PDF via `@media print` (Web, Tauri Desktop, and native Android `PrintManager`), or export a UTF-8 BOM formula-safe CSV.

### Custom alarms, quiet windows, and natural audio

Users can define up to 60 synced alarm rules anchored to prayers, worship periods, or fixed clock times, choosing between a brief ~3-second gentle chime and a persistent ringing alarm with customisable snooze durations (`1` to `30` minutes) and snooze caps (`0` to `10` or unlimited). Each rule can target all devices, desktop only, or mobile only to avoid duplicate ringing across devices, and ringing alarms support an optional post-dismissal follow-up check if the period is still unlogged.

Audio stays strictly non-musical across the whole application, bundling 12 CC0 natural `.wav` files locally alongside a strict silent mode and validated custom local audio files on desktop. Automatic prayer quiet windows are active by default (`40` minutes for Fajr, `30` minutes for Dhuhr, Asr, and Isha, and `25` minutes for Maghrib) so alarms do not interrupt prayer, and you can add up to 20 custom quiet windows for lectures, work, or sleep while inspecting the resolved 7-day or 14-day schedule directly in Settings.

### Multi-user security, owner controls, feedback, and notifications

All database traffic stays strictly server-side over HTTP to either **self-hosted Docker PostgreSQL 17 + PostgREST v12.2.3** (`POSTGREST_DIRECT_MODE=true`, default for high-scale zero-egress VPS deployments) or **Supabase Cloud PostgreSQL 17** (`POSTGREST_DIRECT_MODE=false`) using `SUPABASE_SERVICE_ROLE_KEY`, with default-deny RLS across all 25 tables, composite tenant foreign keys, 35 `service_role`-only atomic RPCs, and zero `NEXT_PUBLIC_*` database keys in the client bundle. Users sign in with a username and PBKDF2-SHA256 password (protected on web signups by optional Cloudflare Turnstile + atomic multi-bucket signup quotas) or optional Sign in with Google (Web OAuth 2.0 and server-mediated native PKCE, with 1-step automatic account creation when `registration_mode = open`), backed by 8 single-use account recovery codes, an optional skippable 1-step post-signup profile (`display_name`, `birth_year`, `gender`, `telegram_handle`, `whatsapp_phone` with fixed-LTR phone input), fail-closed 180-day `HttpOnly` HMAC cookies on web, and revocable per-device Bearer tokens (`device_tokens`, capped at 20 per user and manageable from Security settings) for native clients.

Setting `OWNER_USERNAME` unlocks a privacy-preserving Owner Panel (`إدارة السيرفر`) for managing dynamic invite codes, registration policies, live DB-backed runtime limits (signup, feedback, and Android FCM hourly caps with per-group Reset-to-Default and `ⓘ` technical tooltips on every control), announcements delivered instantaneously through the in-app Bell Inbox (via SSE `/api/realtime/stream` with configurable `REALTIME_MAX_GLOBAL_STREAMS` default `2500`, plus optional silent Android FCM), a **Two-Way Feedback Inbox** (`بلاغات المستخدمين`) with status filters, quick replies, and manual GitHub publish, and user administration without exposing personal worship logs. Signed-in users can submit bug reports or feature suggestions (including pasted/dropped screenshots compressed client-side and sent privately to Telegram only) and track developer replies in real time inside **My Reports** (`بلاغاتي`) via `feedback_update` SSE events. Server-side reminders use native Web Push (`VAPID`) alongside offline local alarm daemons on desktop and Android (`ntfy` was retired in `v2.5.0`), and mobile/desktop shells support smooth Pull-to-Refresh plus `Ctrl+R` / `F5` clean sync.

## Desktop app (Tauri v2)

Mohasba Tracker ships a standalone native desktop app (`src-tauri/`) for Windows, Linux, and macOS built on top of the shared Vite native bundle (`dist-native/`) and a Rust background daemon, packaged with the unified Al-Mizan icon and bilingual Windows Start Menu shortcuts (`Mohasba` and `جدول المحاسبة`). It stores session credentials per server origin in the OS Keyring (falling back to fail-closed RAM storage with a visible notice if the keyring is unavailable), handles Google sign-in via a local loopback PKCE listener, and keeps running quietly in the System Tray with a privacy-first neutral status tooltip (showing only remaining task counts and time left, never deed or period titles), quick timers, and four customisable toggle global hotkeys (`Ctrl+Alt+M` to toggle or restore the app, `Ctrl+Alt+N` for the Now view, `Ctrl+Alt+G` for fullscreen One-Glance mode, and `Ctrl+Alt+,` for Qadaa).

For fast street-style logging on desktop, the Now view supports a stateful Compact Floating overlay (`440x660` default, Always on Top, optional auto-hide on blur, independent saved window position) that remembers whether you prefer compact or full mode on your next `Ctrl+Alt+N`, alongside persisted UI zoom (`70%` to `175%` via `Ctrl + / - / 0` or `Ctrl+Wheel`), `F11` fullscreen, smart `Esc` precedence, and automatic first-unlogged keyboard focus. Its offline Rust scheduler evaluates the 14-day alarm snapshot every second in UTC, detects OS idle and lock state to suppress or downgrade alerts when you are away, plays natural audio via `rodio`, and opens a non-activating mini alarm popup (`420x340`) without stealing focus from whatever you are typing. Signed background updates verify Ed25519 signatures from GitHub Releases before staging and installing cleanly.

### Downloading a release

Pre-built signed installers are published on [GitHub Releases](https://github.com/AhmedYasser332/Mohasba/releases) for Windows (`.exe` NSIS), Linux (`.AppImage` and `.deb`), and macOS (`.dmg`). Because this is an open-source project distributed without paid OS code-signing certificates, your operating system may prompt on first run while in-app updates remain cryptographically verified via Tauri's Ed25519 signature (`latest.json` and `.sig`):

1. On Windows, if SmartScreen shows "Windows protected your PC", click **More info** and then **Run anyway**.
2. On macOS, if Gatekeeper blocks the unsigned bundle on first launch, run `xattr -cr /Applications/Mohasba.app` or right-click the app and choose **Open**.
3. On Linux, use the `.AppImage` bundle if you want automatic in-app updates, because `.deb` installations direct you to GitHub Releases when a newer version is available.

### Installing or developing with Nix / NixOS (Linux)

Mohasba Tracker ships an official source-built Nix flake (`flake.nix`, `nix/package.nix`, `default.nix`, `shell.nix`) for Linux (`x86_64-linux` and `aarch64-linux`):

```bash
# Run directly with Nix Flakes
nix run github:AhmedYasser332/Mohasba

# Build locally from a checkout
nix build .#mohasba-desktop

# Enter a complete Linux Tauri v2 development shell
nix develop
```

Non-flake users can run `nix-build` (via `default.nix`) or `nix-shell` (via `shell.nix`).

### Building the desktop app locally

Local builds use `src-tauri/tauri.conf.json` with `createUpdaterArtifacts: false`, which means you can develop or compile an installer locally without generating a signing key:

```bash
npm ci
npm run tauri dev
npm run tauri build
```

### Signed auto-updater setup and rollback (for forks)

If you fork this repository and want to publish signed releases from your own GitHub Actions pipeline, follow these steps once:

1. Generate an Ed25519 keypair outside the repository:
   ```bash
   npm run tauri -- signer generate -w "$HOME/.tauri/mohasba.key"
   ```
2. Paste the contents of `mohasba.key.pub` into `plugins.updater.pubkey` inside [`src-tauri/tauri.conf.json`](src-tauri/tauri.conf.json), update the `endpoints` URL to point to your fork, and commit the change to `main`.
3. Add `TAURI_SIGNING_PRIVATE_KEY` (the full contents of `mohasba.key`) and optionally `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (only if you set a password) under your repository's **Settings -> Secrets and variables -> Actions**.
4. Tag and push a release matching the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `android/app/build.gradle` (plus exact `versionCode = major * 10000 + minor * 100 + patch`), and `src/domain/changelog.ts` (for example `git tag v2.5.0 && git push origin v2.5.0`) to trigger [`.github/workflows/desktop-release.yml`](.github/workflows/desktop-release.yml), which builds Desktop + Android bundles, verifies signed assets, `latest.json`, `android-latest.json`, and the `aapt2` per-flavor APK permission matrix, and publishes the GitHub Release automatically.
5. For rollback, keep in mind that Tauri's updater only installs versions strictly newer than the installed build (`installed < latest`). Reverting or editing `latest.json` stops new clients from downloading a faulty build, whereas rolling back machines that already upgraded requires publishing a higher patch release (for example `v2.5.1`) containing the fix or revert.

## Android app (Capacitor 8 + Jetpack Glance)

Mohasba Tracker also ships a native Android app (`android/`, `minSdk 24`, `targetSdk 36`) sharing the exact Vite static bundle (`dist-native/`) with native Kotlin security, widgets, and alarms:

- **Hardware security & sign-in:** Encrypts per-origin Bearer tokens in hardware-backed `AndroidKeyStore` AES-256-GCM + DataStore (fail-closed to RAM if invalidated, excluded from Android cloud backup and device transfer), supports Chrome Custom Tabs PKCE Google OAuth (`mohasba://oauth/callback`), Edge-to-Edge safe areas, hardware back-button LIFO navigation, and optional tactile haptics.
- **Interactive home-screen widgets (`Jetpack Glance`) & real-time sync:** Ships a resizable `4×2` Quick-Log widget (with `X / Y` progress bar, one-tap offline `✓`, `🕌 تم المسجد`, `✓ تم الكل`, reactive `WidgetUiStateHub` `StateFlow` updates with direct single-flight `↻` refresh and monotonic CAS recovery, percentage deep-link into `الآن`, and Anti-Riyaa privacy toggle) and a privacy-first `2×2` Compact Status widget with a native `<Chronometer>` countdown, backed by `WidgetSyncRunner`, `WorkManager` background sync, a `0`-DB-hit `304` `ETag` snapshot cache (`/api/widget/snapshot`), live SSE updates inside the app, native `PrintManager` / `ExportFileProvider` PDF & CSV sharing, and optional silent FCM wakeups (`sync`, `alarm_ack`, and quiet zero-music announcements).
- **Doze-resistant & Direct-Boot offline alarms:** Arms exact alarms (`setAlarmClock` for ringing alarms, `setExactAndAllowWhileIdle` for gentle chimes) from a zero-PII Device-Encrypted mirror after overnight reboots, strictly enforces zero music across every notification channel and `MediaPlayer`, downgrades to vibrate during phone calls, ramps volume gently over 15 seconds, and coordinates across Desktop and Android via **Desktop-First Priority Grace Delay** (default `15s` online, `0s` offline) and **`Synced Dismiss`** (`/api/alarms/ack`).
- **Dual distribution flavours & SHA-256 self-updater:** The `github` flavour includes `USE_EXACT_ALARM`, battery-optimisation request shortcut, and an in-app SHA-256 verified APK updater (validating HTTPS and GitHub hosts on every redirect hop). The `play` flavour omits all restricted permissions (`SCHEDULE_EXACT_ALARM` only, no-op updater) and is verified automatically in CI via `aapt2 dump permissions`.

### Android signing setup (for forks)

To sign release APKs in GitHub Actions, generate a permanent release keystore outside the repository once (`keytool -genkeypair -v -keystore mohasba-release.jks -alias mohasba -keyalg RSA -keysize 4096 -validity 10000`), back it up safely, and add four repository secrets under **Settings -> Secrets and variables -> Actions**:

- `ANDROID_KEYSTORE_BASE64` (base64-encoded contents of `mohasba-release.jks`)
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`
- `ANDROID_GOOGLE_SERVICES_JSON_BASE64` *(optional — base64-encoded `google-services.json` to enable silent FCM wakeups; omit to build a pure FOSS APK without Firebase dependencies)*

## Architecture and portability

The codebase is organised as a layered modular monolith with strict one-way boundaries so the same pure TypeScript domain logic drives web, desktop, and Android targets:

- `src/domain/*` contains 100% pure TypeScript with zero imports from `react`, `next/*`, `@supabase/*`, the DOM, or Node-only APIs, covering the prayer engine, Hijri calendar, 5-state lifecycle, conflict resolution, Qadaa, target evolution, analytics, and the 14-day alarm/quiet-window scheduler.
- `src/server/*` and `src/app/api/*` target standard **Node.js 22 Docker** (`Next.js 16` App Router with `output: 'standalone'`) talking to Supabase PostgreSQL over HTTP, with zero Vercel or edge-runtime lock-in.
- `src/client/*` and `src/native-app/*` never import `src/server/*` or `next/*` (enforced by ESLint), allowing Next.js to serve the web PWA while Vite 7 compiles `dist-native/` for Tauri v2 desktop and Capacitor 8 Android builds.
- `src-tauri/*` hosts the Rust `1.82+` desktop shell, OS Keyring adapter, loopback OAuth receiver, offline alarm daemon with cross-device `Synced Dismiss`, `rodio` audio player, System Tray, global hotkeys, window controls, and signed updater.
- `android/*` hosts the Capacitor 8 Kotlin Android shell, hardware `AndroidKeyStore` token storage, `Jetpack Glance` widgets, `WorkManager` offline sync, Direct-Boot offline alarm engine, and dual-flavour SHA-256 updater.

For a deeper technical inventory of tables, RPCs, modules, and invariants, see [`docs/baseline/system-map.md`](docs/baseline/system-map.md) and [`docs/baseline/invariants.md`](docs/baseline/invariants.md).

## Self-hosting setup

### 1. Database setup (Self-Hosted Docker PG17 + PostgREST OR Supabase Cloud)

You can run Mohasba against either a **self-hosted Docker PostgreSQL 17 + PostgREST v12.2.3** stack (`docker-compose.selfhost-db.yml` + `POSTGREST_DIRECT_MODE=true`) or a managed **Supabase Cloud** project (`POSTGREST_DIRECT_MODE=false`):

- **Self-Hosted Docker PG17 + PostgREST (recommended for VPS scale):** First configure `POSTGRES_PASSWORD`, `PGRST_AUTHENTICATOR_PASSWORD`, `PGRST_JWT_SECRET`, and a minted HS256 `service_role` JWT in `.env` (see Step 2 below), then start `postgres` and `postgrest` with the same explicit project name and overlay you will use for the app:
  ```bash
  docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml up -d postgres postgrest
  COMPOSE_PROJECT_NAME=mohasba-prod ./scripts/apply-migration.sh
  set -a && source .env && set +a
  COMPOSE_PROJECT_NAME=mohasba-prod VERIFY_SERVICE_ROLE_JWT="$SUPABASE_SERVICE_ROLE_KEY" ./scripts/verify-selfhost-db.sh
  ```
- **Supabase Cloud:** Set **Enable Data API** to `ON`, **Grant API access to new tables automatically** to `OFF`, and **Enable Row Level Security (RLS) on new tables automatically** to `ON`, then run all 21 SQL migrations in exact numerical order:

1. [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql) (core workspace tables, `commit_sync_batch`, `trim_audit_logs_if_needed`, default-deny RLS, and privilege lockdown)
2. [`supabase/migrations/0002_ux_preferences.sql`](supabase/migrations/0002_ux_preferences.sql) (UX preferences, `enter_key_mode`, `keyboard_shortcuts`, and per-user `ntfy` columns)
3. [`supabase/migrations/0003_atomic_delete_rpcs.sql`](supabase/migrations/0003_atomic_delete_rpcs.sql) (atomic `delete_action_atomic` and `delete_period_atomic` RPCs)
4. [`supabase/migrations/0004_atomic_workspace_and_unlock.sql`](supabase/migrations/0004_atomic_workspace_and_unlock.sql) (atomic `reset_workspace_atomic` and `record_unlock_failure_atomic` RPCs)
5. [`supabase/migrations/0005_qadaa_dismissed.sql`](supabase/migrations/0005_qadaa_dismissed.sql) (per-occurrence Qadaa dismissal support)
6. [`supabase/migrations/0006_multi_user_accounts.sql`](supabase/migrations/0006_multi_user_accounts.sql) (lightweight `users` and `system_state`, tenant-scoped composite FKs, and zero-data-loss primary user backfill)
7. [`supabase/migrations/0007_stage10_power_ux.sql`](supabase/migrations/0007_stage10_power_ux.sql) (multi-period binding, versioned disabled-days schedules, and spotlight tutorial state)
8. [`supabase/migrations/0008_v21_auth_owner_bell_push.sql`](supabase/migrations/0008_v21_auth_owner_bell_push.sql) (Google OAuth identity, Owner Panel, dynamic invite codes, announcements and Bell Inbox, Web Push subscriptions, and atomic `workspace_epoch`)
9. [`supabase/migrations/0009_v212_scale_security_sync.sql`](supabase/migrations/0009_v212_scale_security_sync.sql) (multi-tenant indexes, cron lease RPCs, exact-cell lookup, deadlock-free tenant lock hierarchy, and intra-batch ABA conflict guard)
10. [`supabase/migrations/0010_v213_recovery_codes_and_hijri.sql`](supabase/migrations/0010_v213_recovery_codes_and_hijri.sql) (hashed single-use recovery codes and Hijri date display preference)
11. [`supabase/migrations/0011_v214_recovery_rpcs_security_invoker.sql`](supabase/migrations/0011_v214_recovery_rpcs_security_invoker.sql) (aligns recovery RPCs with `SECURITY INVOKER`, empty `search_path`, and `service_role`-only grants)
12. [`supabase/migrations/0012_v215_audit_trim_and_import_logs_atomic.sql`](supabase/migrations/0012_v215_audit_trim_and_import_logs_atomic.sql) (fixes `BIGINT` audit log overflow pruning and adds atomic `upsert_import_daily_logs_atomic`)
13. [`supabase/migrations/0013_v216_security_rpc_hardening.sql`](supabase/migrations/0013_v216_security_rpc_hardening.sql) (closes env-invite fallback TOCTOU and adds atomic `consume_reset_token_and_reset_password_atomic`)
14. [`supabase/migrations/0014_v22_shared_native_foundation.sql`](supabase/migrations/0014_v22_shared_native_foundation.sql) (prayer and custom quiet windows, `device_tokens`, `oauth_native_flows`, `alarm_rules`, and native atomic RPCs)
15. [`supabase/migrations/0015_v23_alarm_controls.sql`](supabase/migrations/0015_v23_alarm_controls.sql) (additive `target_devices`, `max_snoozes`, and `follow_up_check_min` columns and single-overload RPC updates)
16. [`supabase/migrations/0016_v231_bulk_done_percentage_setting.sql`](supabase/migrations/0016_v231_bulk_done_percentage_setting.sql) (additive `exclude_percentage_from_bulk_done` preference on `app_settings`)
17. [`supabase/migrations/0017_v24_android_widget_and_alarm_acks.sql`](supabase/migrations/0017_v24_android_widget_and_alarm_acks.sql) (`alarm_acks` default-deny RLS table + `upsert_alarm_ack_atomic` and `cleanup_expired_alarm_acks_atomic` RPCs for cross-device `Synced Dismiss`)
18. [`supabase/migrations/0018_v25_maghrib_ntfy_retire_fcm.sql`](supabase/migrations/0018_v25_maghrib_ntfy_retire_fcm.sql) (`MAGHRIB` day-rollover check constraint, permanent drop of legacy `ntfy` columns/index, `device_tokens` FCM columns & partial unique index, `announcements.fcm_broadcasted_at`, and atomic `register_device_push_token_atomic` RPC)
19. [`supabase/migrations/0019_v252_rate_limit_quotas.sql`](supabase/migrations/0019_v252_rate_limit_quotas.sql) (atomic multi-bucket fixed-window quota RPC `reserve_rate_limit_quotas_atomic` backing split Web/Native signup velocity and In-App Feedback caps)
20. [`supabase/migrations/0020_v252_quota_maintenance_lock_fix.sql`](supabase/migrations/0020_v252_quota_maintenance_lock_fix.sql) (concurrency-safe `FOR UPDATE SKIP LOCKED` maintenance pruning and lock-retry in `reserve_rate_limit_quotas_atomic`)
21. [`supabase/migrations/0021_v260_profile_feedback_limits_reflections.sql`](supabase/migrations/0021_v260_profile_feedback_limits_reflections.sql) (optional user profile columns, 14 live Owner runtime limit columns on `system_state`, default-deny RLS `user_feedback_reports`, `feedback_messages`, and `weekly_reflections` tables, and 5 atomic RPCs including `ai_import_workspace_atomic`)

After applying all 21 files, run `scripts/verify-selfhost-db.sh` (self-hosted) or check **Database -> Advisors** (Supabase Cloud) to confirm zero exposed-table warnings.

### 2. Configure environment variables

Copy [`.env.example`](.env.example) to `.env` (or `.env.local` for local development), restrict file permissions, and generate strong random secrets for `SESSION_SECRET` and `CRON_SECRET`:

```bash
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
openssl rand -hex 32
```

Required server-only variables:

- `SUPABASE_URL`: your Supabase project URL (`https://<ref>.supabase.co`).
- `SUPABASE_SERVICE_ROLE_KEY`: your Supabase secret `service_role` key (server-only, never exposed to the browser).
- `SESSION_SECRET`: 64-character random hex secret (minimum 32 characters; production fails closed with `503` if missing or short) used to sign `v2` session cookies and IP rate-limit hashes.
- `CRON_SECRET`: 32+ character random secret authenticating `POST /api/cron/tick`.
- `APP_URL`: public HTTPS origin of your deployment (for example `https://mohasba.yourdomain.com`).
- `INVITE_CODE` *(optional)*: initial bootstrap invite code used before creating dynamic invite codes in the Owner Panel.

Optional feature variables:

- `OWNER_USERNAME`: lowercase username granted access to the Owner Panel (`إدارة السيرفر`).
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`: enable optional Sign in with Google for web and native clients (register `${APP_URL}/api/auth/google/callback` in Google Cloud Console).
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` (`mailto:...` or `https://...`): enable native Web Push reminders (generate keys with `npm run generate:vapid`).
- `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, and `FCM_PRIVATE_KEY`: enable optional zero-dependency Firebase Cloud Messaging HTTP v1 silent wakeups (`sync`, `alarm_ack`) and quiet announcements for Android devices (omit all three to run completely Firebase-free).
- `SUPPORT_URL`: optional support/contact link shown in the app footer and legal modal.
- `NATIVE_EXTRA_CORS_ORIGINS`: optional comma-separated extra origins for custom Vite or Tauri dev hosts (standard Tauri and Capacitor origins are allowed automatically).
- `MIN_CLIENT_VERSION`: optional runtime override for the minimum native client SemVer allowed on mutating API calls (defaults to `2.2.0`).
- `POSTGREST_DIRECT_MODE`: set to `true` when using the local `docker-compose.selfhost-db.yml` PostgREST container (`SUPABASE_URL=http://postgrest:3000`); omit or set `false` for Supabase Cloud. In self-hosted mode, also set `COMPOSE_PROJECT_NAME=mohasba-prod`, `POSTGRES_PASSWORD`, `PGRST_AUTHENTICATOR_PASSWORD`, `PGRST_JWT_SECRET`, and set `SUPABASE_SERVICE_ROLE_KEY` to an HS256 JWT signed with `PGRST_JWT_SECRET` (`{"role":"service_role","iss":"mohasba-selfhost"}`).
- `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, and `TURNSTILE_HOSTNAMES`: optional runtime Cloudflare Turnstile verification for Web password signups (served via `/api/auth/config`, zero `NEXT_PUBLIC_*`).
- `REALTIME_MAX_GLOBAL_STREAMS`: optional cap on concurrent in-process SSE streams (defaults to `2500`).
- `FEEDBACK_TELEGRAM_BOT_TOKEN` & `FEEDBACK_TELEGRAM_CHAT_ID` and/or `GITHUB_FEEDBACK_TOKEN` & `GITHUB_FEEDBACK_REPO`: enable authenticated In-App Feedback delivery to private Telegram and optional PII-scrubbed public GitHub Issues.
- `CLOUDFLARE_TUNNEL_TOKEN`: optional tunnel token used when deploying with the `tunnel` Docker Compose profile.

If an administrator ever needs to reset a user's password directly on the server without passing credentials on the command line, run:

```bash
npm run auth:set-password -- --username <username> --env .env
```

### 3. Run locally and run verification

Install dependencies and start the Next.js development server:

```bash
npm ci
npm run dev
```

You can run the full TypeScript, ESLint, unit test, production build, native bundle, and Rust verification suite locally:

```bash
npm run typecheck
npm run typecheck:native
npm run lint
npm run test:unit
npm run build
npm run build:native
```

To verify the Rust desktop crate inside `src-tauri/`:

```bash
cd src-tauri
cargo test
cargo clippy --all-targets -- -D warnings
```

Integration tests (`npm run test:integration`) require a dedicated staging Supabase project with `ALLOW_TEST_DB_RESET=true` and `TEST_SUPABASE_REF=<staging-ref>` in `.env.local`, so never point them at a production or shared database.

### 4. Deploy with Docker on a Linux or Oracle Always-Free VPS

The single official hosting target is Docker (`node:22-alpine`) bound to `127.0.0.1:3000` behind Caddy or a Cloudflare Tunnel so port `3000` is never exposed directly to the internet. If you host on Oracle Cloud Always-Free, upgrading your account to Pay-As-You-Go (PAYG) with a `$1` budget alert keeps Always-Free ARM/AMD shapes at `$0/month` while preventing automatic idle reclamation.

1. Clone this repository into `/srv/mohasba` and create `chmod 600 /srv/mohasba/.env`.
2. If you use Cloudflare Zero Trust Tunnels, add `CLOUDFLARE_TUNNEL_TOKEN` to `.env`, route your domain to `http://mohasba:3000`, and start the stack with zero open inbound ports (`80`/`443`):
   ```bash
   # Self-hosted PG17 + PostgREST:
   docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml --profile tunnel up -d --build
   # Or with Supabase Cloud:
   docker compose --profile tunnel up -d --build
   ```
3. If you terminate TLS with Caddy on the host instead, start the app with the **same** Compose project and overlay (`docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml up -d --build` for self-hosted PG17 + PostgREST, or `docker compose up -d --build mohasba` for Supabase Cloud), point Caddy at `127.0.0.1:3000`, strip any untrusted `CF-Connecting-IP` header on ingress, and verify `http://127.0.0.1:3000/api/health`.

### 5. Automated cron, daily encrypted GFS backups, and VPS watchdog

1. Install `zstd`, `age`, and `rclone` on the VPS (configured with a dedicated `scope = drive.file` OAuth client published **In Production**), generate an `age` keypair, keep ONLY the public key (`AGE_RECIPIENT`) on the VPS, and store the private key offline.
2. Create `chmod 600 /srv/mohasba/.backup.env` with `BACKUP_DOCKER_CONTAINER=mohasba-prod-postgres-1`, `AGE_RECIPIENT="age1..."`, `RCLONE_REMOTE="gdrive:mohasba-backups/prod"`, and `OPS_TELEGRAM_BOT_TOKEN`/`OPS_TELEGRAM_CHAT_ID` (or `SUPABASE_DB_BACKUP_URL` for Supabase Cloud).
3. Install host cron entries (`crontab -e`) for:
   - 10-minute `POST http://127.0.0.1:3000/api/cron/tick` (Web Push reminders, DB-leased cron coordination, daily maintenance pruning),
   - Daily `03:15 UTC` [`scripts/backup-supabase.sh`](scripts/backup-supabase.sh) (`zstd -9` + `age` encryption + GFS retention `14` daily / `4` weekly / `6` monthly to Google Drive with Telegram failure alerts),
   - 5-minute [`scripts/vps-watchdog.sh`](scripts/vps-watchdog.sh) (monitors Prod/Staging `/api/health`, PG17 health, disk `< 85%`, RAM `>= 1536 MB`, backup freshness `< 36h`, and container restart spikes with deduplicated Telegram alerts).

## Roadmap

- `v2.3.x` (shipped): Web PWA, Shared Native Foundation (`v2.2`), and standalone Tauri v2 Desktop App with offline Rust alarms, Compact Floating overlay, System Tray, global hotkeys, and signed Ed25519 updates.
- `v2.4.x` (shipped): Capacitor 8 Android app with `Jetpack Glance` interactive widgets, Doze & Direct-Boot offline alarms, cross-device `Synced Dismiss`, hardware Keystore auth, interactive guided tour, 4-hotkey desktop toggles, and dual-flavour signed APK releases.
- `v2.5.x` (shipped): Real-Time Sync engine (SSE + optional silent FCM wakeups), `MAGHRIB` night-first day rollover, permanent `ntfy` retirement, Android widget UI overhaul with direct `↻` refresh, mobile Google OAuth stability & open-mode auto-signup, Linux Nix/NixOS packaging, and `v2.5.2` pre-marketing scale (self-hosted PostgreSQL 17 + PostgREST v12.2.3, Cloudflare Turnstile, atomic signup/feedback quotas, authenticated In-App Feedback, encrypted GFS Google Drive backups, and VPS watchdog).
- `v2.6.x` (shipped): Analytics v2 (week-over-week deltas, 7/30/90-day activity heatmap, notes journal), unlimited-history Weekly Muhasabah (`المراجعة الأسبوعية`), One-Glance multi-week PDF/CSV Export Studio with direct in-preview eye toggles and private-deed exclusion, 2-step AI Smart Import from Excel/Google Sheets, Two-Way In-App Feedback (`بلاغاتي` + Owner Inbox + Mobile Feedback entry points + private Telegram screenshots), standalone Onboarding Step 3 User Profile + clickable Account shortcut, live DB-backed Owner Runtime Controls with `ⓘ` hints, Pull-to-Refresh, narrow-mobile ergonomics, automated structured GitHub Release notes, and reactive `WidgetUiStateHub` Android Glance widgets.
- `v2.7` (next): Scoped Accountability Sharing (`المتابعة الخاصة للأوراد`) and quiet Time-Boxed Friend Challenges (`تحديات الأصحاب الهادئة`).

## Licence

[MIT](LICENSE)
