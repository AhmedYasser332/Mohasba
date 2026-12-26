# Self-Hosting & Operations Guide — Mohasba Tracker (`جدول المحاسبة`)

Mohasba Tracker runs on a single official server target: **Docker (`node:22-alpine`)** behind **Caddy** or a **Cloudflare Zero Trust Tunnel**, backed by either **Self-Hosted Docker PostgreSQL 17 + PostgREST v12.2.3** (recommended for high-scale, zero-egress VPS deployments) or **Supabase Cloud PostgreSQL 17**.

> Back to [README.md](../README.md) · [العربية (README.ar.md)](../README.ar.md) · [Development & Forking Guide](DEVELOPMENT.md)

---

## 1. Choose a Database Backend

### Option A: Self-Hosted Docker PostgreSQL 17 + PostgREST (Recommended)

Zero third-party database limits or egress quotas. The Next.js container talks exclusively over an internal Docker network to PostgREST (`POSTGREST_DIRECT_MODE=true`).

1. Configure `COMPOSE_PROJECT_NAME=mohasba-prod`, `POSTGRES_PASSWORD`, `PGRST_AUTHENTICATOR_PASSWORD`, `PGRST_JWT_SECRET`, and a minted HS256 `service_role` JWT in `.env` (see [Section 2](#2-environment-variables)).
2. Start PostgreSQL and PostgREST with the self-host overlay, apply all 21 SQL migrations, and verify DB + PostgREST lockdown:

```bash
docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml up -d postgres postgrest
COMPOSE_PROJECT_NAME=mohasba-prod ./scripts/apply-migration.sh
set -a && source .env && set +a
COMPOSE_PROJECT_NAME=mohasba-prod VERIFY_SERVICE_ROLE_JWT="$SUPABASE_SERVICE_ROLE_KEY" ./scripts/verify-selfhost-db.sh
```

### Option B: Supabase Cloud PostgreSQL 17

1. In Supabase Dashboard -> **Settings -> API**, verify:
   - **Enable Data API**: `ON`
   - **Grant API access to new tables automatically**: `OFF`
   - **Enable Row Level Security (RLS) on new tables automatically**: `ON`
2. Set `POSTGREST_DIRECT_MODE=false` (or omit it) in `.env`.
3. Apply all 21 SQL migrations in [`supabase/migrations/`](../supabase/migrations/) in exact numerical order, then check **Database -> Advisors** to verify zero exposed-table warnings.

> **Why is the migrations directory named `supabase/migrations/`?**
> Both database modes share the exact same PostgreSQL 17 schema, default-deny RLS policies, and PostgREST HTTP RPC client (`@supabase/supabase-js`). Keeping `supabase/migrations/` and `SUPABASE_*` variable names preserves 100% compatibility across self-hosted VPS deployments and Supabase Cloud without breaking existing `.env` configurations.

<details>
<summary><strong>Full SQL Migration Inventory (0001 → 0021)</strong></summary>

| # | Migration File | Purpose |
|---|---|---|
| 01 | [`0001_init.sql`](../supabase/migrations/0001_init.sql) | Core workspace tables, `commit_sync_batch`, `trim_audit_logs_if_needed`, default-deny RLS, privilege lockdown |
| 02 | [`0002_ux_preferences.sql`](../supabase/migrations/0002_ux_preferences.sql) | UX preferences, `enter_key_mode`, `keyboard_shortcuts` |
| 03 | [`0003_atomic_delete_rpcs.sql`](../supabase/migrations/0003_atomic_delete_rpcs.sql) | Atomic `delete_action_atomic` and `delete_period_atomic` RPCs |
| 04 | [`0004_atomic_workspace_and_unlock.sql`](../supabase/migrations/0004_atomic_workspace_and_unlock.sql) | Atomic `reset_workspace_atomic` and `record_unlock_failure_atomic` RPCs |
| 05 | [`0005_qadaa_dismissed.sql`](../supabase/migrations/0005_qadaa_dismissed.sql) | Per-occurrence Qadaa dismissal support |
| 06 | [`0006_multi_user_accounts.sql`](../supabase/migrations/0006_multi_user_accounts.sql) | Lightweight `users` & `system_state`, composite tenant FKs, zero-data-loss primary user backfill |
| 07 | [`0007_stage10_power_ux.sql`](../supabase/migrations/0007_stage10_power_ux.sql) | Multi-period binding, versioned disabled-days schedules, spotlight tutorial state |
| 08 | [`0008_v21_auth_owner_bell_push.sql`](../supabase/migrations/0008_v21_auth_owner_bell_push.sql) | Google OAuth identity, Owner Panel, dynamic invite codes, Bell Inbox, Web Push subscriptions, `workspace_epoch` |
| 09 | [`0009_v212_scale_security_sync.sql`](../supabase/migrations/0009_v212_scale_security_sync.sql) | Multi-tenant indexes, cron lease RPCs, exact-cell lookup, deadlock-free tenant lock hierarchy, ABA conflict guard |
| 10 | [`0010_v213_recovery_codes_and_hijri.sql`](../supabase/migrations/0010_v213_recovery_codes_and_hijri.sql) | Hashed single-use recovery codes and Hijri date preference |
| 11 | [`0011_v214_recovery_rpcs_security_invoker.sql`](../supabase/migrations/0011_v214_recovery_rpcs_security_invoker.sql) | Aligns recovery RPCs with `SECURITY INVOKER`, empty `search_path`, and `service_role`-only grants |
| 12 | [`0012_v215_audit_trim_and_import_logs_atomic.sql`](../supabase/migrations/0012_v215_audit_trim_and_import_logs_atomic.sql) | `BIGINT` audit-log overflow pruning fix + atomic `upsert_import_daily_logs_atomic` |
| 13 | [`0013_v216_security_rpc_hardening.sql`](../supabase/migrations/0013_v216_security_rpc_hardening.sql) | Closes env-invite TOCTOU + atomic `consume_reset_token_and_reset_password_atomic` |
| 14 | [`0014_v22_shared_native_foundation.sql`](../supabase/migrations/0014_v22_shared_native_foundation.sql) | Prayer & custom quiet windows, `device_tokens`, `oauth_native_flows`, `alarm_rules`, native atomic RPCs |
| 15 | [`0015_v23_alarm_controls.sql`](../supabase/migrations/0015_v23_alarm_controls.sql) | Additive `target_devices`, `max_snoozes`, `follow_up_check_min` columns + single-overload RPC updates |
| 16 | [`0016_v231_bulk_done_percentage_setting.sql`](../supabase/migrations/0016_v231_bulk_done_percentage_setting.sql) | Additive `exclude_percentage_from_bulk_done` preference on `app_settings` |
| 17 | [`0017_v24_android_widget_and_alarm_acks.sql`](../supabase/migrations/0017_v24_android_widget_and_alarm_acks.sql) | `alarm_acks` default-deny RLS table + `Synced Dismiss` atomic RPCs |
| 18 | [`0018_v25_maghrib_ntfy_retire_fcm.sql`](../supabase/migrations/0018_v25_maghrib_ntfy_retire_fcm.sql) | `MAGHRIB` day-rollover check, permanent `ntfy` removal, FCM token columns & atomic registration RPC |
| 19 | [`0019_v252_rate_limit_quotas.sql`](../supabase/migrations/0019_v252_rate_limit_quotas.sql) | Atomic multi-bucket fixed-window quota RPC `reserve_rate_limit_quotas_atomic` |
| 20 | [`0020_v252_quota_maintenance_lock_fix.sql`](../supabase/migrations/0020_v252_quota_maintenance_lock_fix.sql) | Concurrency-safe `FOR UPDATE SKIP LOCKED` maintenance pruning in quota RPC |
| 21 | [`0021_v260_profile_feedback_limits_reflections.sql`](../supabase/migrations/0021_v260_profile_feedback_limits_reflections.sql) | Optional user profiles, 14 live Owner runtime limit columns, `user_feedback_reports`, `feedback_messages`, `weekly_reflections`, and `ai_import_workspace_atomic` |

</details>

---

## 2. Environment Variables

Copy [`.env.example`](../.env.example) to `.env`, lock permissions, and generate strong random secrets:

```bash
cp .env.example .env
chmod 600 .env
openssl rand -hex 32   # SESSION_SECRET
openssl rand -hex 32   # CRON_SECRET
```

### Required Server Variables

| Variable | Description |
|---|---|
| `SUPABASE_URL` | `http://postgrest:3000` (self-hosted Docker) or `https://<ref>.supabase.co` (Supabase Cloud) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only `service_role` JWT (minted HS256 with `PGRST_JWT_SECRET` for self-hosted, or Supabase service key) |
| `SESSION_SECRET` | 64-char random hex secret (minimum 32 chars; production fails closed with `503` if missing) |
| `CRON_SECRET` | 32+ char random secret authenticating `POST /api/cron/tick` |
| `APP_URL` | Public HTTPS origin (e.g. `https://mohasba.yourdomain.com`) |

### Self-Hosted PG17 + PostgREST Variables

| Variable | Description |
|---|---|
| `POSTGREST_DIRECT_MODE` | Set `true` for local `docker-compose.selfhost-db.yml` (`false`/omit for Supabase Cloud) |
| `COMPOSE_PROJECT_NAME` | Explicit Compose project name (e.g. `mohasba-prod`) |
| `POSTGRES_PASSWORD` | Strong password for the internal PostgreSQL superuser |
| `PGRST_AUTHENTICATOR_PASSWORD` | Strong password for the PostgREST authenticator role |
| `PGRST_JWT_SECRET` | 32+ char secret used by PostgREST to verify HS256 `service_role` JWTs (`{"role":"service_role","iss":"mohasba-selfhost"}`) |

### Optional Feature Variables

| Group | Variables | Purpose |
|---|---|---|
| **Owner & Invites** | `OWNER_USERNAME`, `INVITE_CODE` | Unlocks Owner Panel (`إدارة السيرفر`) and optional bootstrap invite code |
| **Google OAuth** | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Sign in with Google on Web & Native (register `${APP_URL}/api/auth/google/callback`) |
| **Web Push (VAPID)** | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Server-side Web Push reminders (`npm run generate:vapid`) |
| **Android Silent FCM** | `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` | Zero-PII silent `sync` / `alarm_ack` wakeups (omit all three to stay 100% Firebase-free) |
| **Bot Protection** | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `TURNSTILE_HOSTNAMES` | Cloudflare Turnstile for Web password signups (served via `/api/auth/config`, zero `NEXT_PUBLIC_*`) |
| **In-App Feedback** | `FEEDBACK_TELEGRAM_BOT_TOKEN`, `FEEDBACK_TELEGRAM_CHAT_ID`, `GITHUB_FEEDBACK_TOKEN`, `GITHUB_FEEDBACK_REPO` | Private Telegram delivery (+ screenshots) and optional PII-scrubbed public GitHub Issues |
| **Realtime & Clients** | `REALTIME_MAX_GLOBAL_STREAMS` (default `2500`), `MIN_CLIENT_VERSION` (default `2.2.0`), `NATIVE_EXTRA_CORS_ORIGINS`, `SUPPORT_URL` | SSE concurrency ceiling, native client SemVer floor, custom dev CORS, footer support URL |
| **Cloudflare Tunnel** | `CLOUDFLARE_TUNNEL_TOKEN` | Enables the optional `tunnel` Compose profile with zero open inbound ports |

---

## 3. Deploy with Docker on a Linux VPS

Port `3000` binds strictly to `127.0.0.1:3000` so the app is never exposed directly without TLS.

> **Oracle Cloud Always-Free Tip:** Upgrading an Always-Free account to Pay-As-You-Go (PAYG) with a `$1` budget alert keeps Always-Free ARM/AMD shapes at `$0/month` while preventing automatic idle instance reclamation.

### Option A: Cloudflare Zero Trust Tunnel (Zero Open Ports)

Add `CLOUDFLARE_TUNNEL_TOKEN` to `.env`, route your domain to `http://mohasba:3000`, and start:

```bash
# Self-hosted PG17 + PostgREST:
docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml --profile tunnel up -d --build

# Or Supabase Cloud:
docker compose --profile tunnel up -d --build
```

### Option B: Host Caddy Reverse Proxy

```bash
# Self-hosted PG17 + PostgREST:
docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml up -d --build

# Or Supabase Cloud:
docker compose up -d --build mohasba
```

Point Caddy at `127.0.0.1:3000`, strip any untrusted `CF-Connecting-IP` header on ingress, and confirm health:

```bash
curl -fsS http://127.0.0.1:3000/api/health
```

---

## 4. Cron, Encrypted GFS Backups & VPS Watchdog

1. **Backups Prerequisites:** Install `zstd`, `age`, and `rclone` (with a dedicated `scope = drive.file` Google Drive OAuth client published **In Production**). Generate an `age` keypair, store ONLY the public key (`AGE_RECIPIENT`) on the VPS, and keep the private key offline.
2. Create `chmod 600 /srv/mohasba/.backup.env`:
   - `BACKUP_DOCKER_CONTAINER=mohasba-prod-postgres-1` (or `SUPABASE_DB_BACKUP_URL` for Supabase Cloud)
   - `AGE_RECIPIENT="age1..."`
   - `RCLONE_REMOTE="gdrive:mohasba-backups/prod"`
   - `OPS_TELEGRAM_BOT_TOKEN` & `OPS_TELEGRAM_CHAT_ID`
3. Add host cron jobs (`crontab -e`):
   - **Every 10 minutes:** `POST http://127.0.0.1:3000/api/cron/tick` with header `Authorization: Bearer <CRON_SECRET>` (Web Push reminders, DB-leased cron coordination, daily pruning).
   - **Daily `03:15 UTC`:** [`scripts/backup-supabase.sh`](../scripts/backup-supabase.sh) (`zstd -9` + `age` encryption + GFS retention: `14` daily / `4` weekly / `6` monthly to Google Drive with Telegram failure alerts).
   - **Every 5 minutes:** [`scripts/vps-watchdog.sh`](../scripts/vps-watchdog.sh) (monitors `/api/health`, PG17 health, disk `< 85%`, RAM `>= 1536 MB`, backup freshness `< 36h`, and container restart spikes with deduplicated Telegram alerts).

---

## 5. Admin Maintenance Commands

Reset any user's password directly on the server without passing secrets on the command line:

```bash
npm run auth:set-password -- --username <username> --env .env
```
