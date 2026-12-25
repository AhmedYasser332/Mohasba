# Proposal — v2.5.2 Pre-Marketing Scale, Self-Hosted PG17 + PostgREST, Turnstile, GFS Backups & In-App Feedback

- **Track:** `lane3-v252-scale-selfhost-db-turnstile-feedback`
- **Baseline:** `v2.5.1` → Target Release `v2.5.2` (`versionCode: 20502`)
- **Date:** `2026-12-22`
- **Trigger & Evidence:** Empirical isolated capacity benchmark on the production Oracle ARM64 VPS (`capacity-load-test-report-v251.md`, 503 synthetic users, 480,000 `daily_logs`, Grafana `k6` + SSE FD tests).

---

## 1. Problem Statement

Empirical load testing proved that Mohasba's Next.js 16 + PostgreSQL 17 application layer is fast (`100%` success at `150 VUs` peak and `250 VUs` after-prayer spikes, `p95 = 275 ms`), **but four operational and configuration bottlenecks block public marketing launch**:

1. **Supabase Cloud Free (`$0`) Ceiling:** Hard `500 MB` database limit (~`280 KB / active user / month` → fills in ~3 months at 500 DAU), `5 GB` egress cap, `60` connections, and `~189 ms` cross-internet RTT per DB hop.
2. **VPS Container & OS Limits:**
   - Both Caddy and `mohasba-app` run with `ulimit -n = 1024`, causing SSE connections through Caddy to hit a hard wall at `~480` concurrent streams.
   - VPS disk is `81%` full (`78/96 GB`) due to `34.79 GB` of stale Docker build cache; host swap is `0 B`; co-located `n8n` and `cultivation-tracker` have no `mem_limit` caps; `mohasba-app` lacks explicit `NODE_OPTIONS=--max-old-space-size` alignment with cgroup memory caps.
3. **Marketing Signup Blockers & Bot Risk:**
   - Hardcoded `signupVelocityGlobalOpen = 30 / hour` (locks out the entire server for `30 min` on signup #31) and `signupVelocityIp = 3 / hour` (blocks mosque/university/family shared Wi-Fi).
   - Hardcoded `MAX_GLOBAL_STREAMS = 1000` in `event-bus.ts`.
   - Zero bot protection (Cloudflare Turnstile) on public Web password registration, and shared velocity buckets between Web and Native signup routes.
4. **Missing User Feedback Loop & Off-VPS Disaster Recovery:**
   - No built-in way for logged-in users to report bugs or feature ideas directly from the app to the maintainer (Telegram + PII-scrubbed GitHub Issue).
   - Backups are not yet running daily encrypted off-VPS with GFS retention (`14` daily + `4` weekly + `6` monthly), `zstd` compression, Drive-trash-free pruning, restore verification, or Telegram alerting (`scripts/backup-supabase.sh` still references retired `ntfy`).

---

## 2. Proposed Solution & Confirmed Decisions

1. **Stage 1 — VPS Hardening:**
   - Reclaim `~34.8 GB` Docker build cache (`docker builder prune -af`).
   - Raise `ulimit -n` to `65535` on Caddy (`/opt/n8n-docker-caddy/docker-compose.yml`), Production (`mohasba-app`), and Staging (`mohasba-test-app`); verify Caddy `encode zstd gzip` is active.
   - Set explicit container memory caps + aligned V8 heap caps (`mohasba-app: 2048m` + `NODE_MAX_OLD_SPACE_MB=1536`, `mohasba-test-app: 1024m` + `768`, `n8n: 4096m`, `cultivation-tracker: 512m`) and configure a `4 GB` host swapfile via passwordless `sudo` (`fallocate`/`mkswap`/`swapon`/`fstab`).
   - Verify `/api/cron/tick` crontab execution on both Staging and Production.
2. **Stage 2 — Application Code (`v2.5.2`) + Atomic Quota RPC Migration (`0019`):**
   - **Direct Self-Hosted PostgREST Compatibility:** Add optional `POSTGREST_DIRECT_MODE=true` in `src/server/db/supabase.ts` (`customFetch` strips `/rest/v1` prefix cleanly across `string | URL` and rejects unsupported `Request` objects) AND make `scripts/set-user-password.mjs` mode-aware so self-hosted `postgres:17-alpine` + `postgrest/postgrest:v12.2.3` needs **zero extra proxy container** and **zero changes to `src/server/*` queries**, while staying 100% backward-compatible with Supabase Cloud.
   - **Single Atomic Fixed-Window Multi-Bucket Quota RPC (`supabase/migrations/0019_v252_rate_limit_quotas.sql`):** Add one small `SECURITY INVOKER` `service_role`-only RPC (`reserve_rate_limit_quotas_atomic`) on the existing `rate_limit_buckets` table (still 22 tables, now 30 RPCs). Prevents short locks from resetting hourly quotas early, eliminates off-by-one thresholds, and guarantees zero sibling-bucket consumption when any bucket rejects — leaving `record_unlock_failure_atomic` dedicated strictly to auth-failure backoff.
   - **Optional Cloudflare Turnstile (Web Password Signup Only) + Complete Web/Native Channel Isolation:** Runtime-configured (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `TURNSTILE_HOSTNAMES`) — zero `NEXT_PUBLIC_*` build-time keys; exposed via `GET /api/auth/config`; fails closed on partial configuration; verified server-side in `POST /api/auth/register` (`success`, `action: 'register'`, `hostname`, `remoteip`, 5s timeout, NAT-safe classification of provider/secret `error-codes` as `503`). **Full channel isolation:** split registration-failure buckets (`register:ip:web` vs `register:ip:native`), widened Web/Google fixed-window quotas (`signup:ip:web` `15/hr`, `signup:global:open:web` `300/hr`, covering BOTH Web Google and `native-oauth-complete.ts` BEFORE account provisioning), and isolated Native password quotas (`signup:ip:native` `5/hr`, `signup:global:open:native` `30/hr`).
   - **Configurable SSE Global Cap:** `REALTIME_MAX_GLOBAL_STREAMS` (default `2500`, clamped `100..10000`).
   - **Authenticated In-App Feedback (`POST /api/feedback` + Modal):** Logged-in users only (`affectsWidgetSnapshot: false`), exposed via BOTH `/api/bootstrap` and `/api/auth/config`, atomic multi-bucket fixed-window quotas (`3/hr` & `5/day` per user + `5/hr` per IP + `25/hr` global) + honeypot; sends private Telegram notification to owner (sender `@username`, `display_name`, category, message, optional non-PII tech info, and GitHub Issue URL) AND optionally opens a strictly PII-scrubbed, Markdown/HTML-defanged public GitHub Issue (`AhmedYasser332/Mohasba`, zero user identity, Mohasba-specific `v2.*`/`mhs_dt_*`/recovery-code credential blocker, explicit user opt-out checkbox + bilingual privacy policy update) gated by account maturity (`user.isOwner` OR `users.created_at <= now() - 24h` OR `>= 1` `daily_logs` row) and a dedicated `10/day` global GitHub quota (`feedback:github:global:d`).
3. **Stage 3 — Backup Pipeline Hardening, Self-Hosted Staging Cutover & Verified Staging Restore Drill (BEFORE Production Cutover):**
   - Author `deploy/selfhost-db/00-roles.sh` (explicit roles + `app_meta.schema_migrations` + global `REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` for `postgres`; drops unneeded `pgcrypto`), `docker-compose.selfhost-db.yml` (mandatory `COMPOSE_PROJECT_NAME`, PG17 `C.UTF-8` builtin locale, `log_parameter_max_length=0` + bounded Docker log rotation, zero invalid `--ready` healthcheck), `scripts/verify-selfhost-db.sh` (full structural + privilege parity manifest + internal `http://postgrest:3001/ready` + JWT probe), `scripts/apply-migration.sh` (advisory-locked single-transaction runner for transaction-free `v2.5.2+` migrations), and upgraded `scripts/backup-supabase.sh` (`--schema=public --schema=app_meta`, fail-closed mandatory `AGE_RECIPIENT` whenever `RCLONE_REMOTE` is set, `zstd -9`, count-based GFS `14D/4W/6M` on `rclone` Google Drive `scope = drive.file` with `--drive-use-trash=false`, Telegram failure alerts).
   - Set up `age` encryption + `rclone` Google Drive (`scope = drive.file`, OAuth app "In Production") on VPS, migrate **Staging (`mohasba-stg`)** using `PGPASSFILE` (zero DB password in process args) + `--force-recreate`, and execute a real **Staging Encrypted Backup + Restore Drill** (verifying catalog/privilege manifest AND no-op `apply-migration.sh`) BEFORE touching Production.
4. **Stage 4 — Production Cutover, Verified Prod First-Backup, Watchdog & Release `v2.5.2`:**
   - Migrate **Production (`mohasba-prod`)** with brief cutover (`--force-recreate`, no conflicting `.env.local` DB overrides, verified effective DB destination + full parity manifest), immediately capture and verify the first encrypted local-PG17 Production backup to Google Drive (`gdrive:mohasba-backups/prod`), and keep Supabase Cloud untouched for 7 days as a **two-mode restorable rollback** (instant `.env` revert pre-go-live; ACL-preserving reverse-dump rollback post-go-live — NEVER `--no-privileges`).
   - Deploy `scripts/vps-watchdog.sh` (5-min cron with transition deduplication) + document optional external uptime heartbeat outside the VPS failure domain, run post-implementation review + baseline sync, and tag `v2.5.2`.

---

## 3. Non-Goals & Scope Boundaries (YAGNI)

- **No multi-replica Node cluster / `PG LISTEN/NOTIFY` yet:** Single `mohasba-app` on Oracle ARM64 handles `~2,000–3,500 DAU` (`6,000–10,000` registered users) comfortably; horizontal scaling stays deferred until needed.
- **No new tables or RLS schema changes:** All 22 tables stay unchanged; only ONE additive, transaction-free `service_role`-only RPC (`reserve_rate_limit_quotas_atomic` in `0019_v252_rate_limit_quotas.sql`, bringing RPC count from 29 to 30) is added on the existing `rate_limit_buckets` table for exact fixed-window multi-bucket quotas.
- **No user profile contact-channel schema yet:** Future profile contact fields (Telegram/WhatsApp handle) remain out of scope for `v2.5.2`; current feedback Telegram alerts include `@username` and `display_name`.
- **No `/api/bootstrap` pagination rewrite:** `/api/bootstrap` already windows `daily_logs` to 90 days + open Qadaa and supports `?since=` delta sync; cold payload is only `10.1 KB` gzipped.
- **No Turnstile on Native Desktop/Android registration:** Web password signup only; Google OAuth is already protected by Google, and native signup is protected by isolated tighter rate-limit buckets (`signup:ip:native`, `signup:global:open:native`).

---

## 4. Expected Impact

- **Projected Safe Operating Capacity:** Targets increasing from `~150–250 DAU` (Supabase Free) to **`~2,000–3,500 DAU`** (`6,000–10,000` registered users) at **`$0/month`** (projected estimate — confirmed by an optional post-migration integrated Staging benchmark combining SSE + sync + backup compression).
- **DB Round-Trip Latency:** Drops from `~189 ms` (VPS → Supabase Cloud) to `< 2 ms` (local Docker internal network).
- **SSE Capacity:** Increases from `~480` concurrent streams (Caddy FD wall) to **`2,500+`** concurrent streams.
- **Disaster Recovery:** Daily encrypted 6-month GFS history off-VPS on Google Drive + verified restore procedure + 5-minute automated outage alerting.
