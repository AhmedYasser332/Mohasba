# Mohasba Tracker v2 (`جدول المحاسبة`)

An **open-source, self-hostable, offline-first PWA** for daily Islamic accountability (single owner or invite-only small group of friends sharing one instance) — designed for `<3s` one-thumb street logging right after prayer (even in Airplane Mode) and a high-density desktop weekly ledger.

## Key Capabilities

- **Instant Offline-First PWA (`الآن` Street Mode):** Local IndexedDB (`idb`) writes in `<50ms` with 5-second Undo, frozen-on-send `mutation_id` + causal `parent_mutation_id` conflict resolution, cross-tab sync, and Service Worker shell caching for offline reloads & deep links.
- **Dual-Mode Weekly Ledger (`الجدول الأسبوعي`):** Switch between Desktop Standard Mode (`العرض المريح`) and zero-scroll side-by-side **One-Glance Mode (`نظرة واحدة`)** with `Ctrl+I` (`Ctrl+ه`) collapsible RTL sidebar, per-device **Crosshair** customization (mode, `20%–220%` opacity, motion, period-column coverage), and Mobile WHOOP-style 7-day boxes.
- **3-Level Onboarding, Template Merge & Safe Reset:** Start from 3 progressive Islamic accountability templates (`level_1` / `level_2` / `level_3`), upgrade/merge net-new actions non-destructively via `TemplateMergeDialog` without touching existing logs, or safely reset workspace schedules while keeping location/`ntfy`/shortcut preferences.
- **Prayer-Aware Islamic Day Engine:** Offline astronomical calculation (`adhan`) supporting `FAJR` or `MIDNIGHT` day rollover, Egypt/global DST gap & overlap handling, manual per-prayer offsets, and the `2px` Time-Window Horizon Rail.
- **Cross-Week Qadaa (`القضاء`) & Target Evolution (`تطوير الهدف`):** Upgrade action targets over time (e.g., `10 صفحات` → `20 صفحة`) while preserving historical logs and open Qadaa items under their original day's target snapshot.
- **3 Lean Weakness Insights (`التحليلات`):** Cold-start & `"هدف جديد"` adaptation guard, isolated `TIME_BOUND` vs `DAILY_GROUP` metrics separating `الجماعة الأولى` from Sunan, and Qadaa velocity / anti-`مراكمة` logging coverage.
- **Lightweight Multi-User Invite-Only Security:** Server-only Supabase PostgreSQL (`SERVICE_ROLE_KEY`, default-deny RLS, composite tenant FKs, zero `NEXT_PUBLIC_*` DB keys), `username + password` (Web-Crypto PBKDF2-SHA256) + `INVITE_CODE` registration gate, fail-closed `SESSION_SECRET` 180-day `HttpOnly` `v2` HMAC cookies with instant multi-device revocation on password change (`session_version`), per-IP/user rate limiting, CSRF guard, and `POST /api/logout` local IndexedDB wipe.
- **Smart Per-User `ntfy` Push Reminders:** Configured privately per account inside Settings (never via global `.env`), with per-period pre-expiry / post-start triggers, quiet hours, nightly catch-up digest, anti-flood expiry bounds, and Supabase keep-alive piggybacked on a 10-minute cron tick.

---

## Architecture & Portability

- **Stack:** Next.js App Router (TypeScript strict, `output: 'standalone'`), Tailwind CSS v4, pure TypeScript `src/domain/*`, Supabase PostgreSQL 15+/17 (HTTP `@supabase/supabase-js` only, 11 tables + 8 logic-free persistence/security RPCs).
- **Primary Self-Hosting Target:** Any Linux / Oracle Always-Free VPS running **Docker (`node:22-alpine`, `127.0.0.1:3000`) + Caddy / Cloudflare Tunnel** with zero open inbound ports (`80`/`443`).
- **Clean Layered Codebase:** `src/domain/*` is 100% pure TypeScript with zero runtime dependencies (reusable across Web, Desktop, and Android), while `src/server/*` targets standard Node.js Docker (`output: 'standalone'`) with HTTP Supabase — zero Vercel or serverless edge-runtime lock-in.

---

## 5-Minute Self-Hosting Setup

### 1. Create a Free Supabase Project
In the Supabase Dashboard when creating your project:
1. **Enable Data API:** `ON`
2. **Grant API access to new tables automatically:** `OFF`
3. **Enable Row Level Security (RLS) on new tables automatically:** `ON`
4. Open the **SQL Editor** and run all 8 migrations in **exact numerical order**:
   1. [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql) *(core tables, `commit_sync_batch` + `trim_audit_logs_if_needed`, default-deny RLS, `REVOKE`/`GRANT` lockdown)*
   2. [`supabase/migrations/0002_ux_preferences.sql`](supabase/migrations/0002_ux_preferences.sql) *(UX preference columns, `enter_key_mode`, `keyboard_shortcuts`, in-app `ntfy` columns)*
   3. [`supabase/migrations/0003_atomic_delete_rpcs.sql`](supabase/migrations/0003_atomic_delete_rpcs.sql) *(atomic `delete_action_atomic` + `delete_period_atomic` RPCs)*
   4. [`supabase/migrations/0004_atomic_workspace_and_unlock.sql`](supabase/migrations/0004_atomic_workspace_and_unlock.sql) *(atomic `reset_workspace_atomic` + `record_unlock_failure_atomic` RPCs)*
   5. [`supabase/migrations/0005_qadaa_dismissed.sql`](supabase/migrations/0005_qadaa_dismissed.sql) *(per-occurrence Qadaa dismissal)*
   6. [`supabase/migrations/0006_multi_user_accounts.sql`](supabase/migrations/0006_multi_user_accounts.sql) *(lightweight `users` + `system_state`, tenant-scoped composite FKs & RPCs, zero-data-loss primary user backfill)*
   7. [`supabase/migrations/0007_stage10_power_ux.sql`](supabase/migrations/0007_stage10_power_ux.sql) *(multi-period binding, versioned disabled-days schedules, spotlight tutorial state)*
   8. [`supabase/migrations/0008_v21_auth_owner_bell_push.sql`](supabase/migrations/0008_v21_auth_owner_bell_push.sql) *(dual identity + Google OAuth, privacy-preserving Owner Panel, dynamic invite codes, announcements & Bell Inbox, Web Push subscriptions, atomic `workspace_epoch`)*
5. Verify in **Database → Advisors** that there are zero exposed-table warnings.

### 2. Configure Environment Variables
Copy `.env.example` to `.env` (or `.env.local` for local dev) and fill the 6 server-only variables:

```bash
cp .env.example .env
chmod 600 .env
```

Generate strong random secrets for `SESSION_SECRET` and `CRON_SECRET`:
```bash
openssl rand -hex 32
openssl rand -hex 32
```

Required variables:
- `SUPABASE_URL` — Project URL (`https://<ref>.supabase.co`)
- `SUPABASE_SERVICE_ROLE_KEY` — Secret / `service_role` key (server-only, never exposed to browser)
- `SESSION_SECRET` — 64-char random hex secret (`>= 32` chars; fail-closed `503` in production if missing/short; signs `v2` session cookies & IP rate-limit hashes)
- `CRON_SECRET` — 64-char random hex secret (authenticates `POST /api/cron/tick`)
- `APP_URL` — Public HTTPS origin (e.g., `https://mohasba.yourdomain.com`)
- `INVITE_CODE` *(optional)* — Initial bootstrap invite code used strictly before creating DB invite codes in the Owner Panel

Optional `v2.1` feature variables (enable seamlessly when set):
- `OWNER_USERNAME` — Account username granted access to the **Owner Panel** (`إدارة السيرفر`) for invites, registration policy, announcements, and privacy-preserving user administration
- `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` — Enable optional **Sign in with Google** (OAuth 2.0 + PKCE; callback URL: `${APP_URL}/api/auth/google/callback`)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` & `VAPID_SUBJECT` (`mailto:...` or `https://...`) — Enable native **Web Push** reminders (generate a fresh pair via `npm run generate:vapid`)

Admin password reset CLI (server-only, reads password interactively or via `NEW_PASSWORD` env — never pass passwords in CLI args):
```bash
npm run auth:set-password -- --username <username> --env .env
```

### 3. Run Locally (Development / Verification)
```bash
npm ci
npm run dev
```

Run checks & tests:
```bash
npm run typecheck
npm run lint
npm run test:unit
npm run build
```

*(Integration tests in `npm run test:integration` require a dedicated staging Supabase project with `ALLOW_TEST_DB_RESET=true` and `TEST_SUPABASE_REF=<staging-ref>` in `.env.local` — never run integration tests against your production database.)*

### 4. Deploy on Oracle Always-Free / Linux VPS (Docker + Cloudflare Tunnel)

> **Oracle Cloud Tip (Preventing Idle Reclamation):** Oracle's Always-Free tier may reclaim instances with very low CPU/network utilization over 7 days. Upgrading your Oracle account to **Pay-As-You-Go (PAYG)** while setting a **`$1` Budget Alert** keeps Always-Free ARM/AMD shapes at **`$0/month`** while disabling automatic idle reclamation.

1. Clone this repo into `/srv/mohasba` and configure `chmod 600 /srv/mohasba/.env`.
2. Add `CLOUDFLARE_TUNNEL_TOKEN=...` to `.env` (from Cloudflare Zero Trust → Tunnels, routing your custom domain to `http://mohasba:3000`).
3. Start the app + tunnel (zero inbound ports `80`/`443` needed on your VPS firewall):
   ```bash
   docker compose --profile tunnel up -d --build
   ```
   *(To test locally without a tunnel token, run `docker compose up -d --build mohasba` and verify `http://127.0.0.1:3000/api/health`.)*
4. **Proxy Header Trust (`CF-Connecting-IP`):** Auth endpoints derive per-IP rate-limit buckets from `CF-Connecting-IP` (injected by Cloudflare Tunnel) or reverse-proxy `X-Forwarded-For`. Always keep the app bound to `127.0.0.1:3000` behind your proxy/tunnel (never expose port `3000` directly to the internet) so clients cannot spoof IP headers.

### 5. Automated Cron & Encrypted Weekly Backups
1. Install `postgresql-client-17` (from the official PGDG repo so `pg_dump` major version matches Supabase PostgreSQL 17), plus `age` or `rclone` (`rclone crypt`) for off-VPS encryption.
2. Create `chmod 600 /srv/mohasba/.backup.env` containing your Supabase **Session Pooler URI (port `5432`, IPv4-safe — NEVER Transaction Pooler `6543`)**:
   ```bash
   SUPABASE_DB_BACKUP_URL="postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"
   AGE_RECIPIENT="age1..."
   RCLONE_REMOTE="mohasba-crypt:mohasba-backups"
   ```
3. Install the cron entries from [`deploy/crontab.example`](deploy/crontab.example) (`crontab -e`):
   - Every 10 minutes: `POST http://127.0.0.1:3000/api/cron/tick` (`ntfy` reminders + Supabase keep-alive + daily ring-buffer prune).
   - Weekly Sunday `03:15 UTC`: [`scripts/backup-supabase.sh`](scripts/backup-supabase.sh) (`set -euo pipefail`, `gzip -t` integrity verification before promotion/rotation, encrypted off-VPS upload, 12-snapshot retention).

---

## Desktop App (Windows / Linux / macOS — Tauri v2)

Mohasba Tracker v2.3+ includes a standalone native desktop app (`src-tauri/`) with an offline Rust alarm daemon, OS Keyring authentication, loopback PKCE Google sign-in, System Tray integration, customizable Global Hotkeys (`Ctrl+Alt+M/N/G`), and signed background updates.

### Local Desktop Build
```bash
npm ci
npm run tauri build
```
*(Local builds use `src-tauri/tauri.conf.json` with `createUpdaterArtifacts: false`, so no signing key is required to build or run `npm run tauri dev`.)*

### Unsigned Installer Notes (Open-Source Zero-Cost Distribution)
- **Windows SmartScreen:** Because installers are not signed with a paid Authenticode certificate, Windows SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway**. Cryptographic integrity for in-app updates is verified via Tauri's Ed25519 signature (`latest.json` + `.sig`).
- **macOS Gatekeeper:** If macOS blocks the unsigned DMG on first launch, run `xattr -cr /Applications/Mohasba.app` or right-click → **Open**.
- **Linux:** Use the `.AppImage` bundle for automatic in-app updates; `.deb` installations display a direct link to GitHub Releases when a new version is available.

### Signed Auto-Updater Setup & Rollback Runbook
1. Generate an Ed25519 keypair once locally: `npx tauri signer generate -w ~/.tauri/mohasba.key`.
2. Paste the **public** key string into `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`.
3. Add `TAURI_SIGNING_PRIVATE_KEY` (and optional `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) to GitHub Repository Secrets, then push a tag `git tag v2.3.0 && git push origin v2.3.0` to trigger `.github/workflows/desktop-release.yml`.
4. **Desktop Rollback Runbook:** Tauri's updater strictly upgrades forward (`installed < latest`). Reverting `latest.json` halts *new* downloads of a faulty release, while rolling back users who already upgraded requires publishing a superseding higher patch release (e.g., `v2.3.1` containing the fix or revert).

---

## License

[MIT](LICENSE)
