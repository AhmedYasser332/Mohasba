# Architectural Design — v2.5.2 Scale, Self-Hosted PG17 + PostgREST, Turnstile, GFS Backups & Feedback

---

## 1. System Topology (Post-Migration)

```mermaid
flowchart LR
  Users["Web / Desktop / Android Clients"] -->|HTTPS + HTTP/2| Caddy["Caddy Reverse Proxy\nulimit -n 65535\nencode zstd gzip"]
  Caddy -->|127.0.0.1:3000| AppProd["Prod App (Node 22)\nmem 2048m · heap 1536m\nulimit 65535 · mohasba_net + db_internal"]
  Caddy -->|127.0.0.1:3001| AppStg["Staging App (Node 22)\nmem 1024m · heap 768m\nulimit 65535 · mohasba_net + db_internal"]

  subgraph ProdInternal["Prod db_internal (internal: true)"]
    AppProd -->|HTTP :3000 + HS256 JWT| PgrstProd["postgrest v12.2.3\npool=40 · max_rows=50000\nulimit 65535 · :3001/ready"]
    PgrstProd -->|TCP :5432| PgProd["postgres:17-alpine\nC.UTF-8 · log_param=0\nmax_conn=150 · mem 2048m"]
  end

  subgraph StgInternal["Staging db_internal (internal: true)"]
    AppStg -->|HTTP :3000 + HS256 JWT| PgrstStg["postgrest v12.2.3\npool=20 · max_rows=50000\nulimit 65535 · :3001/ready"]
    PgrstStg -->|TCP :5432| PgStg["postgres:17-alpine\nC.UTF-8 · log_param=0\nmax_conn=80 · mem 1024m"]
  end

  AppProd -.->|mohasba_net egress: siteverify| CF["Cloudflare Turnstile"]
  AppProd -.->|mohasba_net egress: feedback| TG["Telegram Bot API (Private)"]
  AppProd -.->|mohasba_net egress: feedback| GH["GitHub Issues API (PII-scrubbed)"]
  PgProd -.->|Daily cron: docker exec pg_dump -> zstd -9 -> age| GDrive["Google Drive (scope=drive.file)\n--drive-use-trash=false\nGFS: 14D / 4W / 6M"]
```

---

## 2. Key Architectural Decisions & Trade-Offs

### Decision 1: `POSTGREST_DIRECT_MODE` Inside `createServerSupabaseClient` + Strict Project-Scoped Compose Isolation
- **Choice:** Strip leading `/rest/v1` inside `src/server/db/supabase.ts`'s existing `customFetch` wrapper when `config.postgrestDirectMode === true`.
  - For `string` / `URL`: parse `new URL(input)`, rewrite `pathname = url.pathname.replace(/^\/rest\/v1(?=\/|$)/, '') || '/'`, pass rewritten `URL` with existing `init`.
  - For `Request`: `postgrest-js` always calls `fetch(urlString, init)`, so throw an explicit `TypeError('POSTGREST_DIRECT_MODE does not support Request input')` (covered by unit test) instead of carrying dead `Request`/undici `duplex` reconstruction code.
  - Make `postgrestDirectMode` **required** (`Pick<RuntimeConfig, 'supabaseUrl' | 'supabaseServiceRoleKey' | 'postgrestDirectMode'>`) so TypeScript audits every call site at compile time with zero silent fallbacks. Also update `scripts/set-user-password.mjs` to omit `/rest/v1` when `POSTGREST_DIRECT_MODE=true` (runnable inside the app container via `docker exec`).
- **Compose Parameterization, Project Isolation, Log Safety & Collation Parity:**
  - `docker-compose.yml` parameterizes `container_name: ${MOHASBA_CONTAINER_NAME:-mohasba-app}` and `ports: ["127.0.0.1:${MOHASBA_HOST_PORT:-3000}:3000"]` (Staging sets `mohasba-test-app` / `3001`), plus `ulimits.nofile: 65535`, `mem_limit: ${MOHASBA_MEM_LIMIT:-2048m}`, and `NODE_OPTIONS=--max-old-space-size=${NODE_MAX_OLD_SPACE_MB:-1536}`.
  - `docker-compose.selfhost-db.yml` keeps ALL `postgres`/`postgrest` names Compose-project-scoped AND requires an explicit distinct `COMPOSE_PROJECT_NAME` (`mohasba-prod` vs `mohasba-stg`) passed via `-p` in every script and runbook command so Staging can NEVER collide with Production's `pgdata` volume or container. Both `postgres` and `postgrest` configure bounded Docker `json-file` log rotation (`max-size: 10m`, `max-file: 3`).
  - `postgres:17-alpine` sets `POSTGRES_INITDB_ARGS: "--locale-provider=builtin --builtin-locale=C.UTF-8"`, `shm_size: ${PG_SHM_SIZE:-256m}` (`128m` Staging), `log_min_duration_statement=500`, **`log_parameter_max_length=0`**, and **`log_parameter_max_length_on_error=0`** (zero sensitive RPC JSON payloads in PG logs). `mohasba` attaches to `[mohasba_net, db_internal]` with `depends_on: { postgres: { condition: service_healthy }, postgrest: { condition: service_started } }`, and `postgres`/`postgrest` attach ONLY to `[db_internal]` (`internal: true`, zero published ports).
  - `postgrest/postgrest:v12.2.3`: pins `PGRST_DB_MAX_ROWS=50000`, `PGRST_DB_SCHEMAS=public`, `PGRST_DB_ANON_ROLE=anon`, `PGRST_JWT_SECRET_IS_BASE64=false`, `ulimits.nofile: 65535`, `PGRST_ADMIN_SERVER_PORT=3001` (NO invalid `--ready` CLI healthcheck — readiness is probed via HTTP `GET http://postgrest:3001/ready` inside `scripts/verify-selfhost-db.sh`). Self-hosted `service_role` JWT omits `exp`.
- **Role Bootstrap & Post-Cutover Migrations (`deploy/selfhost-db/00-roles.sh` + `scripts/apply-migration.sh`):**
  - `00-roles.sh` validates `$PGRST_AUTHENTICATOR_PASSWORD` (`^[A-Za-z0-9_-]+$`, `openssl rand -hex 24`), injects via `psql -v` + `SELECT format(...) \gexec`, creates `anon`/`authenticated`/`service_role` (`NOLOGIN BYPASSRLS`)/`authenticator` (`NOINHERIT LOGIN`), executes **`GRANT anon, authenticated, service_role TO authenticator;`**, creates `app_meta.schema_migrations` (outside `public`), revokes global default function execution from `PUBLIC` for `postgres` (`ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;`), and configures least-privilege `ALTER DEFAULT PRIVILEGES` for `service_role`. (Omits unneeded `pgcrypto` since PG17 `gen_random_uuid()` is native.)
  - `scripts/apply-migration.sh` acquires a Postgres advisory lock, rejects top-level `BEGIN`/`COMMIT` in new migrations, and executes `{ migration SQL + ledger insert + NOTIFY pgrst, 'reload schema' }` in ONE runner-owned `BEGIN...COMMIT` via `psql -v ON_ERROR_STOP=1 -f -`.

### Decision 2: Runtime Turnstile Key + NAT-Safe Provider-Error Split + Atomic Fixed-Window Channel Isolation
- **Choice:** Deliver `TURNSTILE_SITE_KEY` at runtime via `GET /api/auth/config` (zero `NEXT_PUBLIC_*` build-time env vars) and verify in `src/server/security/turnstile.ts` ONLY on Web password signup (`POST /api/auth/register`).
- **Fail-Closed & NAT-Safe Security Controls:**
  - Enter gate on `Boolean(config.turnstileSiteKey || config.turnstileSecretKey)`: if either key or `turnstileHostnames` is empty, fail closed (`503 TURNSTILE_MISCONFIGURED`) and log startup warning in `src/instrumentation.ts`.
  - Verify `res.ok`, `data.success === true`, `typeof data.action === 'string' && data.action === 'register'`, and `typeof data.hostname === 'string' && allowedHostnames.includes(data.hostname.toLowerCase())`.
  - Pass raw validated client IP (`extractClientIp`, stripping `::ffff:`) as `remoteip`; omit `idempotency_key`; 5s timeout.
  - **Distinguish client rejection vs provider/transport failure:** Inspect `data['error-codes']` on `success === false`. Transport errors, timeouts, non-2xx, AND Cloudflare provider/secret errors (`internal-error`, `invalid-input-secret`, `missing-input-secret`) log an operational `ERROR` and return `503 TURNSTILE_UNAVAILABLE` **WITHOUT charging `register:ip:web`**. Only genuine client token failures or validated `action`/`hostname` mismatches charge `register:ip:web` and return `403 TURNSTILE_FAILED`.
- **Single Atomic Multi-Bucket Fixed-Window Quota RPC (`0019_v252_rate_limit_quotas.sql`) & Full Web/Native Isolation:**
  - `reserve_rate_limit_quotas_atomic(p_buckets jsonb, p_now timestamptz)` replaces login-backoff abuse for ALL fixed-window quotas (Web signup, Native signup, Native Google signup, Feedback 4-bucket submission, Feedback GitHub daily cap): locks requested rows in sorted `bucket_key` order, checks every window cleanly (never resetting early on short lock expiry, never double-locking 24h buckets), and increments ALL buckets atomically ONLY when EVERY bucket passes (zero sibling burn, zero off-by-one!).
  - Split failure buckets (`register:ip:web` vs `register:ip:native`) AND wire `src/server/services/oauth/native-oauth-complete.ts` through the Web/Google quota helper (`signup:ip:web` `15/hr` + `signup:global:open:web` `300/hr`) BEFORE `complete_oauth_native_register_atomic`. Native password signup uses isolated `signup:ip:native` (`5/hr`) + `signup:global:open:native` (`30/hr`).

### Decision 3: Hardened Privacy-Split In-App Feedback Pipeline (`src/domain/feedback.ts` + `src/server/services/feedback-service.ts`)
- **Atomic Quotas & Anti-Spam / Credential-Leak Gates:**
  - `POST /api/feedback` passes **`affectsWidgetSnapshot: false`** to `handleAuthedAppRoute` and enforces `maxBytes: 16_384` via `parseJsonBody`.
  - Pre-checks delivery feasibility for GitHub-only installs BEFORE reserving quota.
  - Reserves `[feedback:user:h (3/60m), feedback:user:d (5/24h), feedback:ip:h (5/60m), feedback:global:h (25/60m)]` in ONE atomic `reserveRateLimitQuotas` RPC call (zero sibling burn).
  - **Public GitHub Issue Gate:** Requires (a) user opt-in (`publish_public_issue: true`, default checked with explicit opt-out checkbox in modal + synced bilingual privacy policy in `legal-content.tsx`), (b) account maturity (`user.isOwner` OR `users.created_at <= now() - 24h` OR `>= 1` tenant-scoped `daily_logs` row), (c) `hasSensitiveCredential === false` (blocks public GitHub Issue completely if Mohasba `v2.*` session cookie, `mhs_dt_*` device token, recovery code, JWT, Bearer, or API key is detected), AND (d) `feedback:github:global:d` (`10 / 24h`) atomic quota. Declined/blocked submissions degrade cleanly to **Telegram-only**.
- **Dual-Channel Privacy & Injection Defenses:**
  - **Public GitHub Issue:** Runs `inspectAndScrubForPublicIssue()`: normalizes Arabic-Indic (`٠-٩`) & Eastern Arabic (`۰-۹`) digits for phone matching, detects & redacts Mohasba `v2.*` cookies, `mhs_dt_*` device tokens, recovery codes, emails/phones/`wa.me`/`t.me`/JWTs/Bearer, escapes `<`/`>`, strips inline & reference-style Markdown images/links, defangs **all** bare `https?://` and `www.` substrings (`[redacted-url]`), wraps `@mentions` in backticks, and includes **zero** user identifiers.
  - **Private Owner Telegram:** Includes `@username`, `display_name`, 8-char `user_id` prefix, category, title, message, optional non-PII tech metadata, and clickable GitHub Issue URL. Truncates raw strings by Unicode code points BEFORE `escapeTelegramHtml` and shrinks raw body slice until escaped payload is `<= 3500` chars BEFORE wrapping in HTML tags.
  - **Timeout Budget & Cold-Start Visibility:** Server caps GitHub and Telegram at `5000 ms` each; `FeedbackModal` passes `timeoutMs: 18_000` to `apiFetchJson`. Expose `feedback_enabled` on BOTH `GET /api/auth/config` AND `GET /api/bootstrap`.

### Decision 4: Modular File Decomposition (Anti-Monolith Compliance)
Both `auth-gate.tsx` (744 LOC) and `app-shell.tsx` (1,014 LOC) are already above the 600 LOC soft cap. All new functionality goes into focused new modules (`< 250 LOC` each):
- `src/domain/feedback.ts` (~170 LOC): Zod schemas, Arabic/ASCII PII scrubber, full HTML/Markdown/bare-URL/`@mention` defanger, code-point truncation helper (100% pure TS).
- `src/server/security/turnstile.ts` (~120 LOC): Canonical Turnstile `siteverify` helper.
- `src/server/services/feedback-service.ts` (~240 LOC): 2-stage 4-bucket rate limit + honeypot + GitHub Issues + safe Telegram HTML delivery + audit log.
- `src/app/api/feedback/route.ts` (~75 LOC): Route handler.
- `src/client/components/auth/turnstile-widget.tsx` (~140 LOC): Lazy script loader, explicit render, theme sync, reset hook.
- `src/client/components/feedback/feedback-modal.tsx` (~240 LOC): Accessible RTL modal with `timeoutMs: 18_000`, category selector, char counter, transparent tech-info checkbox + preview, privacy notice, offline guard, success state.
- Tiny wiring edits (`< 20 lines` each) in `auth-gate.tsx`, `auth-standard-view.tsx`, `app-shell.tsx`, `desktop-sidebar-rail.tsx`, and `help-install-support-card.tsx`.

### Decision 5: Backup-First Ordering, Zero-Lock Staging → Production Cutover & Structural/Privilege Verification
1. **DR Pipeline & Staging Restore Drill MUST Complete BEFORE Production Cutover:** Build/configure `scripts/backup-supabase.sh` (mandatory `AGE_RECIPIENT` in remote mode), `age` keys, and `rclone` Google Drive (`scope = drive.file`), migrate **Staging (`mohasba-stg`)** first, AND run a full Staging encrypted backup + Restore Drill (including catalog/privilege manifest & no-op `apply-migration.sh`) BEFORE migrating Production.
2. **Exact Cutover Sequence (identical per environment, zero password in process args):**
   - Verify NO conflicting `SUPABASE_*`/`POSTGREST_*` overrides exist in `.env.local`.
   - Bring up `postgres` only (`docker compose -p "$COMPOSE_PROJECT_NAME" ... up -d postgres`) → wait for healthy `pg_isready` + `00-roles.sh` completion.
   - Stop **BOTH** `mohasba` AND `postgrest`.
   - Take fresh dump from live Supabase Cloud DB via an ephemeral `docker run --rm postgres:17-alpine pg_dump` on the default bridge network supplying credentials via a `chmod 600` read-only mounted **`PGPASSFILE`** (and credential-free URI — zero password in `ps`/`docker inspect`!), piped through the extended `awk` filter (preserving all `REVOKE ALL ... FROM PUBLIC, anon, authenticated` and `GRANT ... TO service_role`).
   - Restore into local `postgres:17-alpine` with `psql -v ON_ERROR_STOP=1`, apply `0019_v252_rate_limit_quotas.sql` if not yet on source, seed `app_meta.schema_migrations` from ALL `supabase/migrations/*.sql` (`0001..0019` with real SHA-256 hashes), and run **`ANALYZE;`**.
   - Start `postgrest` → run **`scripts/verify-selfhost-db.sh`** (explicitly injecting target `SUPABASE_URL=http://postgrest:3000`, `SUPABASE_SERVICE_ROLE_KEY=<new_jwt>`, `POSTGREST_DIRECT_MODE=true`): polls `http://postgrest:3001/ready` (`200`), validates 22 table row counts, 30 RPCs (signatures + `prosecdef` + `search_path`), constraints/indexes/triggers/policies + effective `PUBLIC`/`anon`/`authenticated`/`service_role` privilege parity manifest, Arabic collation smoke, `app_meta.schema_migrations` count, and PostgREST `service_role` `200` / `anon` `401|403`.
   - Switch `.env` (`SUPABASE_URL=http://postgrest:3000`, `SUPABASE_SERVICE_ROLE_KEY=<new_jwt>`, `POSTGREST_DIRECT_MODE=true`; keep `.env.supabase-backup` `chmod 600`) → **`docker compose -p "$COMPOSE_PROJECT_NAME" ... up -d --force-recreate --no-deps mohasba`** (NEVER `restart`, which ignores `.env` edits!) → verify container's effective `POSTGREST_DIRECT_MODE=true` & `SUPABASE_URL=http://postgrest:3000` → smoke test health, login, sync, SSE, Turnstile, and feedback → immediately capture & verify first encrypted local-PG17 backup to Google Drive!
   - **7-Day Restorable Rollback (Two Explicit Modes — ACL-Preserving, Zero Silent Data Loss):**
     - *(a) Pre-go-live / Smoke-failure rollback (no live writes served on local PG17):* Restore `.env` from `.env.supabase-backup` and run `up -d --force-recreate --no-deps mohasba`.
     - *(b) Post-go-live rollback (after serving live traffic):* Stop `mohasba`, dump local `public` (`--clean --if-exists --no-owner`, **NEVER `--no-privileges`**!) through the extended ACL-preserving `awk` filter, ensure Supabase Cloud is awake/unpaused, restore into Supabase Cloud inside a transaction with privilege verification across all 22 tables + 30 RPCs, THEN revert `.env` and run `up -d --force-recreate --no-deps mohasba`. Keep Supabase Cloud untouched for 7 days.

### Decision 6: Encrypted `zstd` + `age` Least-Privilege Count-Based GFS Google Drive Backups
- **Capture, Fail-Closed Encryption & Compression:** `BACKUP_DOCKER_CONTAINER` executes `docker exec "$BACKUP_DOCKER_CONTAINER" pg_dump -U "${BACKUP_PG_USER:-postgres}" -d "${BACKUP_PG_DB:-postgres}" --schema=public --schema=app_meta --clean --if-exists --no-owner --format=plain` (no `-i`, no host `pg_dump` needed) piped through the extended ACL-preserving `awk` filter into `zstd -9 -T2` (fallback `gzip -9`). Integrity verified via `zstd -t` + full-EOF `awk '/^COPY public\.users /'` BEFORE `age -r "$AGE_RECIPIENT"` encryption and plaintext deletion. **Fail-closed:** if `RCLONE_REMOTE` is set and `AGE_RECIPIENT` is missing/empty, abort immediately (never upload plaintext dumps).
- **Least-Privilege Drive Access & Trash Hygiene:**
  - `rclone` Google Drive MUST be configured with **`scope = drive.file`** (`option 3`) so even a compromised VPS can ONLY ever read/delete backup files created by `rclone` and can NEVER touch any personal file in the owner's Google Drive!
  - Count-based GFS pruning (`14` daily / `4` weekly / `6` monthly via `rclone lsf --files-only` sorted reverse) runs `weekly/` pruning ONLY inside the Friday branch and `monthly/` pruning ONLY inside the 1st-of-month branch, using **`rclone deletefile --drive-use-trash=false`** ONLY AFTER verified upload succeeds.
  - All new `.sh` scripts (`deploy/selfhost-db/00-roles.sh`, `scripts/verify-selfhost-db.sh`, `scripts/apply-migration.sh`, `scripts/vps-watchdog.sh`, `scripts/backup-supabase.sh`) are committed with LF (`\n`) and executable mode (`git update-index --chmod=+x`), and `00-roles.sh` avoids bare `exit 0` on success.
  - Touch `${BACKUP_DIR}/.last-remote-success` ONLY after `rclone` upload succeeds; `scripts/vps-watchdog.sh` alerts Telegram if missing or `> 36h` old. Complement with an optional external uptime heartbeat (outside the VPS failure domain) to detect total VPS outage.
  - **Google OAuth Token Longevity:** Publish personal Google Cloud OAuth app to **"In Production"** during setup so refresh token never expires after 7 days (`invalid_grant`).
  - **Restore Drill (`--db-only`):** Ephemeral `postgres:17-alpine` container mounts `deploy/selfhost-db/00-roles.sh` + `$PGRST_AUTHENTICATOR_PASSWORD`, restores the decrypted `.sql.zst.age` dump (`public` + `app_meta`) pulled straight from Google Drive, runs `scripts/verify-selfhost-db.sh --db-only` (full structural & privilege parity manifest + `SET LOCAL ROLE anon/service_role` + `app_meta.schema_migrations` count) AND a no-op `scripts/apply-migration.sh` pass, then destroys the container.

---

## 3. Risks & Mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| Self-hosted PG17 migration fails on privileges, collation drift, stale `.env`, or missing `postgrest --ready` | High | No invalid `--ready` healthcheck (probe `:3001/ready` via Node), mandatory `COMPOSE_PROJECT_NAME`, PG17 `C.UTF-8` + `log_parameter_max_length=0`, `--force-recreate` + `.env.local` check, `PGPASSFILE` (no password in args), full catalog/privilege parity manifest, Staging + Restore Drill BEFORE Prod cutover, ACL-preserving rollback. |
| Rate-limit reset bug, Native signup bypass, or sibling-bucket burn weakens abuse controls | High | Single atomic fixed-window multi-bucket RPC (`0019_v252_rate_limit_quotas.sql`), split `register:ip:web`/`native`, unified Web/Google quota in `native-oauth-complete.ts`, account maturity (`isOwner`/`created_at`/`daily_logs`) + `10/day` GitHub cap. |
| Feedback leaks Mohasba credentials (`v2.*`/`mhs_dt_*`/recovery codes), PII, or triggers SSE/FCM on honeypot | High | `affectsWidgetSnapshot: false`, Mohasba-specific credential hard-block (routes to private Telegram only), opt-out public GitHub checkbox + bilingual privacy policy sync, Arabic/ASCII PII + bare-URL/HTML defanger, `18s` client timeout. |
| Compromised VPS or Drive Trash breaks personal Google Drive / 15 GB quota | High | Least-privilege `scope = drive.file` (`option 3`), count-based GFS with `--drive-use-trash=false`, OAuth app "In Production", `.last-remote-success` watchdog check, verified Restore Drill. |
| Node V8 heap or PostgREST response size OOM-kills container | Medium | `NODE_OPTIONS=--max-old-space-size=1536` (`768` Staging), `PGRST_DB_MAX_ROWS=50000`, `ulimits.nofile: 65535` on Caddy + app + PostgREST. |
