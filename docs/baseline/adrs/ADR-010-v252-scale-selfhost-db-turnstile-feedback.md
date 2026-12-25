# ADR-010: Pre-Marketing Scale — Self-Hosted PostgreSQL 17 + PostgREST, Cloudflare Turnstile, GFS Google Drive Backups, VPS Watchdog & In-App Feedback (`v2.5.2`)

- **Date:** 2026-12-25
- **Status:** Accepted
- **SFS Track:** `lane3-v252-scale-selfhost-db-turnstile-feedback` (`v2.5.2`, Android `versionCode: 20502`)

## Context

Capacity load-testing of `v2.5.1` against the Oracle ARM64 VPS + Supabase Free tier identified three structural ceilings before public marketing (`~150–250 DAU` ceiling on Supabase Free):
1. **Database Free-Tier Ceiling:** Supabase Free's `500 MB` database / `5 GB` egress / connection limits would saturate well below `~2,000–3,500 DAU`, while the existing Oracle ARM64 VPS (`4 OCPU`, `24 GB RAM`) had `20 GB` free RAM.
2. **Signup Abuse & SSE Ceiling:** Open-registration web signups had no anti-bot challenge, web/native signup rate limits shared buckets, and the in-process SSE bus was hard-capped at `1,000` global streams.
3. **Off-VPS Disaster Recovery & User Feedback Loop:** Weekly backups lacked encrypted off-VPS GFS rotation and host watchdog monitoring, and signed-in users had no frictionless in-app channel to report bugs or feature ideas without leaking private worship/credential data.

## Decisions

1. **Optional Self-Hosted PostgreSQL 17 + PostgREST v12.2.3 (`POSTGREST_DIRECT_MODE`):**
   - Kept full backward compatibility with Supabase Cloud (`POSTGREST_DIRECT_MODE=false` default) while enabling zero-egress local `postgres:17-alpine` + `postgrest/postgrest:v12.2.3` via `docker-compose.selfhost-db.yml` + `deploy/selfhost-db/00-roles.sh` on isolated `db_internal` networks with explicit distinct `COMPOSE_PROJECT_NAME` (`mohasba-prod` / `mohasba-stg`).
   - Added `POSTGREST_DIRECT_MODE` `/rest/v1` path stripping in `src/server/db/supabase.ts` and `scripts/set-user-password.mjs` without altering any repository query code.
   - Added advisory-locked, checksum-verified single-transaction migration runner `scripts/apply-migration.sh` (backed by `app_meta.schema_migrations`) and structural/security verifier `scripts/verify-selfhost-db.sh` (enforcing `22` default-deny RLS tables, `32` `SECURITY INVOKER` `SET search_path = ''` `service_role`-only functions, `anon` denial, and PostgREST `:3001/ready` + JWT role probes).
   - Hardened VPS containers (`ulimits.nofile: 65535`, explicit `mem_limit`, `4 GB` swapfile, Caddy `encode zstd gzip`, fixed `CLIENT_IP_HEADER_MODE=caddy` on both Prod and Staging) and completed Staging cutover + mandatory encrypted round-trip Restore Drill before Production cutover (keeping Supabase Cloud untouched for 7 days as an ACL-preserving rollback).
2. **Atomic Fixed-Window Quotas (`0019`), Web-Only Cloudflare Turnstile & Configurable SSE Cap:**
   - Added `supabase/migrations/0019_v252_rate_limit_quotas.sql` (`reserve_rate_limit_quotas_atomic`) for deadlock-free multi-bucket fixed-window reservations with zero sibling-bucket burn on rejection.
   - Added runtime-configured Web-only Cloudflare Turnstile (`src/server/security/turnstile.ts`, `TURNSTILE_SITE_KEY` exposed via `GET /api/auth/config` with zero `NEXT_PUBLIC_*`, `action: 'register'`, hostname check, fail-closed partial config, NAT-safe `503 TURNSTILE_UNAVAILABLE` on transport/provider errors without burning `register:ip:web`).
   - Split Web/Google (`15/hr` IP, `300/hr` global) from Native password signup (`5/hr` IP, `30/hr` global) and verified PKCE + username availability before consuming Web/Google quota in `native-oauth-complete.ts`.
   - Made global SSE stream cap configurable via `REALTIME_MAX_GLOBAL_STREAMS` (default `2500`).
3. **Authenticated In-App Feedback (`POST /api/feedback`) with Privacy & Credential Hard-Blocking:**
   - Added pure-TS `src/domain/feedback.ts` (Zod schemas, SSOT `RECOVERY_CODE_ALPHABET` shared with `recovery-codes.ts`, Mohasba `v2.*`/`mhs_dt_*`/recovery-code credential detector, Arabic/ASCII PII redactor, HTML/Markdown/bare-URL defanger, `@mention` neutralizer).
   - Added `src/server/services/feedback-service.ts` + `src/app/api/feedback/route.ts` (`affectsWidgetSnapshot: false`, authenticated users only, maturity gate `isOwner || >=24h || >=1 daily_log` with distinct `422 FEEDBACK_ACCOUNT_TOO_NEW`, atomic 4-bucket quota + `feedback:github:global:d` `10/24h` cap, private Telegram notification + opt-out PII-scrubbed public GitHub Issue on `AhmedYasser332/Mohasba`, `feedback_channels` exposed via `/api/auth/config` & `/api/bootstrap`).
4. **Encrypted GFS Google Drive Backups & 5-Minute VPS Watchdog:**
   - Upgraded `scripts/backup-supabase.sh` to dual Docker/URI mode (`public` + `app_meta`), mandatory fail-closed `age` encryption when `RCLONE_REMOTE` is set, `zstd -9` compression, count-based GFS retention (`14` daily / `4` Friday weekly / `6` 1st-of-month monthly with `--drive-use-trash=false`), dedicated Google Cloud `drive.file`-scoped OAuth client (`In production`), `.last-remote-success` freshness marker, and Telegram alerts (`ntfy` permanently retired).
   - Added `scripts/vps-watchdog.sh` (5-min cron checking Prod/Staging `/api/health`, PG17 health, disk `< 85%`, RAM `>= 1536 MB`, backup freshness `< 36h`, container restart spikes, deduplicated Telegram alerts & recovery notices).

## Consequences

- Projected capacity rises from `~150–250 DAU` (Supabase Free) to `~2,000–3,500 DAU` at `$0/month` on the existing Oracle ARM64 VPS (`~20 GB` free RAM, `~41 GB` free disk after cutover).
- Zero decryption private keys remain on the VPS (`age` encryption uses public key only; private key is stored offline on the operator's machine).
- Self-hosters can choose either Supabase Cloud or local Docker PostgreSQL 17 + PostgREST with identical application code and security invariants.
