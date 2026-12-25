# Delta Specification — v2.5.2 Pre-Marketing Scale, Self-Hosted PG17 + PostgREST, Turnstile, GFS Backups & In-App Feedback

This delta spec defines exact observable behavior changes relative to Baseline `v2.5.1`.

---

## 1. Runtime Configuration (`src/server/config.ts` & `.env.example`)

All new settings are **server-only** and **strictly optional** so self-hosters keep zero-config defaults:

| Env Var | Type / Default | Purpose |
| --- | --- | --- |
| `POSTGREST_DIRECT_MODE` | boolean (`false`) | When `true`, `createServerSupabaseClient` strips leading `/rest/v1` from request URLs (`string \| URL`; throws explicit `TypeError` on `Request` objects since `postgrest-js` always passes URL strings) AND `scripts/set-user-password.mjs` omits `/rest/v1` from its REST base URL, so `@supabase/supabase-js` and admin utilities talk directly to self-hosted `postgrest` without a proxy container; explicitly permits internal `http://` `SUPABASE_URL` in production. Required property on `createServerSupabaseClient` config param so `tsc` audits every caller. |
| `TURNSTILE_SITE_KEY` | `string \| null` (`null`) | Public Cloudflare Turnstile site key delivered at runtime via `GET /api/auth/config` (zero `NEXT_PUBLIC_*` build-time keys). |
| `TURNSTILE_SECRET_KEY` | `string \| null` (`null`) | Server-only Cloudflare Turnstile secret for `siteverify`. |
| `TURNSTILE_HOSTNAMES` | `string[]` (defaults to `new URL(APP_URL).hostname` when valid) | Comma-separated lowercase hostname allowlist enforced during `siteverify` (never contains `localhost` in production unless explicitly set in non-prod). |
| `SIGNUP_VELOCITY_IP_MAX` | integer (`15`, clamped `1..500`) | Max **Web / Google** registrations per IP per fixed 1-hour window (`signup:ip:web:<ipHash>`). |
| `SIGNUP_VELOCITY_GLOBAL_OPEN_MAX` | integer (`300`, clamped `10..5000`) | Max global **Web / Google** registrations per fixed 1-hour window in `open` mode (`signup:global:open:web`). |
| `NATIVE_SIGNUP_VELOCITY_IP_MAX` | integer (`5`, clamped `1..100`) | Max unchallenged **Native password** registrations per IP per fixed 1-hour window (`signup:ip:native:<ipHash>`). |
| `NATIVE_SIGNUP_VELOCITY_GLOBAL_OPEN_MAX` | integer (`30`, clamped `5..500`) | Max global unchallenged **Native password** registrations per fixed 1-hour window in `open` mode (`signup:global:open:native`). |
| `REALTIME_MAX_GLOBAL_STREAMS` | integer (`2500`, clamped `100..10000`) | Global concurrent SSE stream cap in `event-bus.ts`. |
| `FEEDBACK_TELEGRAM_BOT_TOKEN` | `string \| null` (`null`) | Server-only Telegram bot token for private owner feedback alerts. |
| `FEEDBACK_TELEGRAM_CHAT_ID` | `string \| null` (`null`) | Target Telegram chat ID for private owner feedback alerts. |
| `GITHUB_FEEDBACK_TOKEN` | `string \| null` (`null`) | Fine-grained GitHub PAT (`Issues: Write` only) for automated public issue creation. |
| `GITHUB_FEEDBACK_REPO` | `string \| null` (`null`, validated `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`) | Target `owner/repo` (e.g. `AhmedYasser332/Mohasba`). |

**Partial-Configuration Fail-Closed Rules:**
- Turnstile gate activates whenever **EITHER** `TURNSTILE_SITE_KEY` **OR** `TURNSTILE_SECRET_KEY` is non-empty (`Boolean(config.turnstileSiteKey || config.turnstileSecretKey)`). If either key is missing OR `turnstileHostnames` is empty, `src/instrumentation.ts` logs a structured `WARN` at startup AND `POST /api/auth/register` fails closed (`503 TURNSTILE_MISCONFIGURED`).
- Feedback is considered **enabled** (`isFeedbackConfigured(config)`) whenever BOTH Telegram vars (`FEEDBACK_TELEGRAM_BOT_TOKEN` + `FEEDBACK_TELEGRAM_CHAT_ID`) OR BOTH GitHub vars (`GITHUB_FEEDBACK_TOKEN` + `GITHUB_FEEDBACK_REPO`) are valid and non-empty.

---

## 2. Public Auth Config & Authenticated Bootstrap Contracts

### 2.1 `GET /api/auth/config` (`PublicAuthConfig`)
Adds two backward-compatible fields:
```json
{
  "google_enabled": true,
  "registration_mode": "open",
  "allowed_auth_methods": "both",
  "app_version": "2.5.2",
  "min_client_version": "2.2.0",
  "support_url": "https://github.com/AhmedYasser332/Mohasba/issues",
  "turnstile_site_key": "0x4AAAAAAA...",
  "feedback_enabled": true
}
```
- `turnstile_site_key`: non-null ONLY when BOTH `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` and `turnstileHostnames.length > 0` are configured.
- `feedback_enabled`: `boolean`.

### 2.2 `GET /api/bootstrap` (`BootstrapResponse`)
Adds `feedback_enabled: boolean` directly to `BootstrapResponse` so already-authenticated Web, Desktop, and Android users immediately render the Feedback trigger without waiting on an extra `/api/auth/config` request on cold start.

---

## 3. Cloudflare Turnstile on Web Password Registration (`POST /api/auth/register`)

- **Scope:** Web cookie signup route `POST /api/auth/register` ONLY. Native `/api/auth/native/register` stays smooth without a WebView Turnstile challenge, isolated behind its own tighter rate-limit buckets (§4).
- **Request Schema:** Adds optional `turnstile_token: z.string().trim().max(4096).optional()`.
- **Verification Order:**
  1. Parse & validate request body (`MAX_AUTH_BODY_BYTES`).
  2. Check existing `registerIp` / `signup:ip:web` lockouts (fail fast on already-locked IPs).
  3. If `config.turnstileSiteKey || config.turnstileSecretKey`:
     - If `!config.turnstileSiteKey || !config.turnstileSecretKey || config.turnstileHostnames.length === 0` → return `503 TURNSTILE_MISCONFIGURED`.
     - If `turnstile_token` is missing/empty → return `400 TURNSTILE_REQUIRED` (does NOT burn `signup:ip:web` or run PBKDF2).
     - Call `POST https://challenges.cloudflare.com/turnstile/v0/siteverify` with `application/x-www-form-urlencoded` (`secret`, `response`, and `remoteip` if valid IP with any `::ffff:` prefix stripped; omit `idempotency_key`), `5000 ms` timeout.
     - Safely parse JSON and verify ALL of: `res.ok`, `data.success === true`, `typeof data.action === 'string' && data.action === 'register'`, and `typeof data.hostname === 'string' && allowedHostnames.includes(data.hostname.toLowerCase())`.
     - **Failure classification (NAT-safe & provider-error aware):**
       - On transport/upstream errors (network error, `AbortError` timeout, non-2xx HTTP status, malformed JSON) **OR** when `data.success === false` contains Cloudflare server/config `error-codes` (`internal-error`, `invalid-input-secret`, `missing-input-secret`) → log operational `ERROR` and return `503 TURNSTILE_UNAVAILABLE` (`خدمة التحقق غير متاحة مؤقتًا — حاول بعد قليل.`) **WITHOUT touching `register:ip:web` or any rate-limit bucket** so Cloudflare/VPS blips or bad secrets never lock out shared mosque/university NATs.
       - On genuine client rejection (`data.success === false` with client `error-codes` like `invalid-input-response`/`timeout-or-duplicate`/`bad-request`, OR `action` mismatch, OR `hostname` mismatch) → record `register:ip:web` failure (NOT `signup:ip:web`) and return `403 TURNSTILE_FAILED` with clear Arabic client message (`تعذر التحقق الأمني — أعد المحاولة.`).
  4. Proceed to `registerUser({ ..., channel: 'web' })`.
- **Client UI (`AuthGate` + `TurnstileWidget`):**
  - Rendered strictly on Web (`!isNativeRuntime()`) in the `register` tab when `showPasswordRegisterForm && Boolean(authConfig.turnstile_site_key)`.
  - Loads `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` lazily ONLY when needed; explicit render with `action: 'register'`, `language: 'ar'`, `theme` synced to `dark`/`light`.
  - Disables submit button until token is ready; auto-resets widget on failed registration response or `expired-callback`/`error-callback`.
- **CSP (`next.config.ts`):**
  - Extends global security headers strictly to allow `https://challenges.cloudflare.com` in `script-src`, `frame-src`, and `connect-src`. Keeps `object-src 'none'`, `frame-ancestors 'none'`, `default-src 'self'`.

---

## 4. Atomic Fixed-Window Multi-Bucket Quotas, Complete Web/Native Isolation & SSE Cap

- **New Atomic Quota RPC (`supabase/migrations/0019_v252_rate_limit_quotas.sql` — 30th RPC):**
  - `reserve_rate_limit_quotas_atomic(p_buckets jsonb, p_now timestamptz)` (`SECURITY INVOKER`, `SET search_path = ''`, `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role;`) operating on existing `public.rate_limit_buckets`.
  - Transaction-free SQL migration (runner wraps in a single transaction).
  - Inside one SQL transaction, locks every requested bucket in **deterministic sorted `bucket_key` order** (preventing deadlocks), computes each bucket's fixed-window counter (`if window_started_at + window_ms <= p_now then count = 0`), checks if ANY bucket has `count >= limit`, and:
    - If ANY bucket is full → returns `{ allowed: false, blocked_bucket, retry_after_ms: remaining_window_ms }` **WITHOUT mutating ANY bucket** (zero sibling-bucket burn, zero early reset before window expiry, zero 47-hour double locks on daily buckets!).
    - If ALL buckets pass → upserts/increments ALL requested buckets atomically in the same transaction and returns `{ allowed: true, blocked_bucket: null, retry_after_ms: 0 }`.
  - `record_unlock_failure_atomic` remains untouched and dedicated strictly to login/unlock failure backoff.
  - All TypeScript quota callers share one centralized helper `reserveRateLimitQuotas(client, buckets, now)` in `src/server/access/rate-limit.ts` (distinguishing DB errors from quota denial cleanly).
- **Complete Web vs Native Channel Isolation (`rate-limit.ts`, `registration-service.ts`, `native-oauth-complete.ts`):**
  - Centralized channel-aware key builders:
    - Auth/registration failure buckets split by channel: `register:ip:web:<ipHash>` vs `register:ip:native:<ipHash>` (so failed attempts on one channel never impose 2-minute lockouts on the other channel behind shared NAT).
    - **Web / Google channel (`channel === 'web'`):** `signup:ip:web:<ipHash>` (`SIGNUP_VELOCITY_IP_MAX`, default `15 / 60m`) + `signup:global:open:web` (`SIGNUP_VELOCITY_GLOBAL_OPEN_MAX`, default `300 / 60m`) reserved atomically in ONE `reserveRateLimitQuotas` call. Covers Web password signup, Web Google `completeGoogleSignup`, **AND** Native Google `src/server/services/oauth/native-oauth-complete.ts` (reserving capacity **BEFORE** calling `complete_oauth_native_register_atomic`, right after validating OAuth credentials!).
    - **Native password channel (`channel === 'native'`):** `signup:ip:native:<ipHash>` (`NATIVE_SIGNUP_VELOCITY_IP_MAX`, default `5 / 60m`) + `signup:global:open:native` (`NATIVE_SIGNUP_VELOCITY_GLOBAL_OPEN_MAX`, default `30 / 60m`) reserved atomically in ONE `reserveRateLimitQuotas` call.
- **Feedback Atomic Multi-Bucket Quotas (Zero Sibling Burn & GitHub Anti-Spam Cap):**
  - Submission quota reserved in ONE atomic `reserveRateLimitQuotas` call across all 4 buckets:
    - `feedback:user:h:<userId>`: `limit: 3`, `windowMs: 60m`
    - `feedback:user:d:<userId>`: `limit: 5`, `windowMs: 24h`
    - `feedback:ip:h:<ipHash>`: `limit: 5`, `windowMs: 60m`
    - `feedback:global:h`: `limit: 25`, `windowMs: 60m`
  - Public GitHub Issue daily cap reserved separately (ONLY when user opted in, account passes maturity, and content passes sensitive-leak check):
    - `feedback:github:global:d`: `limit: 10`, `windowMs: 24h` (when full, degrades gracefully to Telegram-only without returning `429`).
- **Realtime SSE Cap (`src/server/services/realtime/event-bus.ts`):**
  - `registerRealtimeClient` accepts optional `maxGlobalStreams?: number` (default `DEFAULT_MAX_GLOBAL_STREAMS = 2_500`, wired from `config.realtimeMaxGlobalStreams` in `src/app/api/realtime/stream/route.ts`).

---

## 5. Authenticated In-App Feedback (`POST /api/feedback` + UI Modal)

### 5.1 API Contract
- **Endpoint:** `POST /api/feedback`
- **Auth & Security:** `handleAuthedAppRoute` (`requireAuth: true`, `requireCsrf: true`, `requireJsonContentType: true`, **`affectsWidgetSnapshot: false`** so honeypot/feedback requests NEVER bump widget revisions, SSE broadcasts, or FCM!). Enforce `16_384` bytes via `parseJsonBody(request, { maxBytes: 16_384 })`. Works on Web (Cookie + CSRF) and Native Desktop/Android (Bearer).
- **Request Payload (`FeedbackSubmissionSchema` in `src/domain/feedback.ts`):**
  ```ts
  {
    category: 'bug' | 'enhancement' | 'feedback',
    title: string,         // 5..120 chars, trimmed, no CR/LF/control chars
    message: string,       // 10..2000 chars, trimmed
    include_tech_info: boolean,    // default true
    publish_public_issue: boolean, // default true (explicit user opt-out for private Telegram-only feedback)
    tech_info?: {          // strictly allowlisted, ignored when include_tech_info=false
      app_version?: string,   // <= 32 chars
      platform?: 'web' | 'desktop' | 'android',
      viewport?: string,      // /^[0-9]{2,5}x[0-9]{2,5}$/
      language?: 'ar' | 'en',
      theme?: 'dark' | 'light',
      display_mode?: 'browser' | 'standalone'
    },
    website?: string       // hidden honeypot field; max 200 chars
  }
  ```
- **Behavior:**
  1. If `!isFeedbackConfigured(config)` → return `503 FEEDBACK_NOT_CONFIGURED`.
  2. If `website` honeypot is non-empty → log `WARN` and return `200 { ok: true, accepted: true }` silently without calling Telegram/GitHub (and with `affectsWidgetSnapshot: false`, zero side effects).
  3. **Pre-Quota Delivery Feasibility Check (for GitHub-only installs):** Load `users.created_at` by `user.userId` + check tenant-scoped `daily_logs` existence (`eq('user_id', user.userId).limit(1)`), and run `inspectAndScrubForPublicIssue(title, message)`. If Telegram is NOT configured (`!hasTelegram`) AND the submission cannot go to GitHub (user set `publish_public_issue: false`, or account fails maturity, or `hasSensitiveCredential === true`) → fail cleanly (`422 FEEDBACK_PRIVATE_CHANNEL_UNAVAILABLE`) **BEFORE consuming submission quota**.
  4. Enforce atomic 4-bucket DB submission quota (`reserveRateLimitQuotas`, §4) BEFORE any outbound HTTP call.
  5. **GitHub Issue (when `GITHUB_FEEDBACK_TOKEN` + `GITHUB_FEEDBACK_REPO` configured AND `publish_public_issue === true`):**
     - **Anti-Spam & Credential-Leak Gate:** Public GitHub Issues are created ONLY when ALL of the following hold:
       1. Account maturity passes: **`user.isOwner`** **OR** `users.created_at <= now() - 24h` **OR** user has `>= 1` row in `daily_logs` (tenant-scoped by `user.userId`).
       2. **`hasSensitiveCredential === false`:** Pure-TS `inspectAndScrubForPublicIssue` scans for Mohasba-specific credentials (`v2\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){4,}` session cookies, `mhs_dt_[A-Za-z0-9_-]{16,}` device tokens, hyphenated/compact 8-char recovery codes in recovery context) plus generic secrets (`eyJ*` JWTs, `Bearer `, `ghp_`/`github_pat_`, `sk-`, PEM private key headers). If ANY credential pattern is detected, **public GitHub publication is blocked** and routed strictly to private Telegram with `[GitHub blocked: credential pattern detected]`.
       3. `feedback:github:global:d` (`10 / 24h`) atomic quota reservation succeeds.
       - If any gate declines, skip GitHub gracefully and proceed to **Telegram** with an explicit internal note (`GitHub skipped: <reason>`), returning `201 { ok: true, issue_number: null, issue_url: null }` when Telegram succeeds.
     - Run deterministic pure-TS sanitizer (`scrubTextForPublicIssue`) over `title` and `message`:
       - Normalizes Arabic-Indic (`٠-٩`) and Extended Arabic-Indic (`۰-۹`) digits to ASCII during phone-number detection so Egyptian/Arab phone numbers are redacted alongside ASCII phones.
       - Redacts email addresses (`[redacted-email]`), phone numbers (`[redacted-phone]`), `wa.me/` & `t.me/` contact links/handles (`[redacted-contact]`), Mohasba session cookies (`v2.*`), device tokens (`mhs_dt_*`), Bearer/JWT/API tokens (`[redacted-token]`), and recovery codes (`XXXX-XXXX` → `[redacted-code]`).
       - Escapes raw HTML angle brackets (`<` → `&lt;`, `>` → `&gt;`).
       - Strips inline & reference-style Markdown images (`![alt](...)` / `![alt][id]`), strips Markdown links (`[text](...)` / `[id]: url`), AND defangs **all** bare `https?://` and `www.` URL substrings (`[redacted-url]`) so GFM autolinks, tracking pixels, and phishing URLs cannot render on the public repo.
       - Neutralizes GitHub `@mentions` (`@handle` → `` `@handle` ``).
     - NEVER includes `user.username`, `user.displayName`, `user.userId`, `user.googleEmail`, or IP address.
     - Calls `POST https://api.github.com/repos/${owner}/${repo}/issues` (`Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, `User-Agent: Mohasba-Feedback-Bot/2.5.2`, **`5000 ms` timeout**) with labels `['user-feedback', category]`.
     - Captures `{ issueNumber, issueUrl }` on `201`; logs structured warning on failure without blocking Telegram.
  6. **Private Telegram Alert (when `FEEDBACK_TELEGRAM_BOT_TOKEN` + `FEEDBACK_TELEGRAM_CHAT_ID` configured):**
     - Truncates raw strings by Unicode code points BEFORE `escapeTelegramHtml` AND shrinks raw body slice until escaped payload is `<= 3500` chars BEFORE wrapping in `<b>`/`<i>`/`<a>` HTML tags — guaranteeing zero broken HTML entities or Telegram `400` errors.
     - Includes: category badge, sender `@username`, `display_name` (if set), 8-char `user_id` prefix, title, message, optional non-PII tech metadata, and clickable GitHub Issue URL (or GitHub skip/error note).
     - `parse_mode: 'HTML'`, `disable_web_page_preview: true`, **`5000 ms` timeout**.
  7. **Audit & Response:**
     - Writes `INFO` audit log (`category: 'SYSTEM'`, `event_name: 'feedback_submitted'`, storing ONLY `{ category, github_issue_number, telegram_sent, github_sent }` — zero raw message text in DB audit logs).
     - Returns `201 { ok: true, issue_number, issue_url }` if at least one configured channel succeeded; `502 FEEDBACK_DELIVERY_FAILED` if ALL configured channels failed.

### 5.2 UI Requirements & Bilingual Privacy Policy Sync (Dual Desktop + Mobile Parity)
- **Trigger Points:**
  - Desktop: Sidebar footer button (`إبلاغ / اقتراح`, `min-h-[44px]`) in `DesktopSidebarRail` (visible when `feedbackEnabled` is true).
  - Mobile & Desktop: Primary CTA (`إرسال بلاغ أو اقتراح`) inside Settings → `HelpInstallSupportCard` (when `feedbackEnabled`), retaining `SUPPORT_URL` as secondary link when configured.
- **Modal (`FeedbackModal`):**
  - Clean RTL dialog (`role="dialog"`, `aria-modal="true"`, Escape-to-close, focus restoration, `0px` horizontal overflow at `360px` @ `130%` font scale, all controls `>= 44px`).
  - Passes **`timeoutMs: 18_000`** to `apiFetchJson`.
  - Category segmented buttons, title input, message textarea with live char counter, hidden honeypot input, opt-out tech-info checkbox with exact preview values, **explicit opt-out public GitHub Issue consent checkbox (`publish_public_issue`, default checked, with clear Arabic privacy disclosure explaining user can uncheck to send privately to maintainer only)**, offline guard, and success confirmation state (clickable GitHub Issue link when published, or clean private confirmation when Telegram-only).
- **Legal Privacy Policy Sync (`src/client/components/legal/legal-content.tsx`):**
  - Update BOTH Arabic and English privacy policy sections to transparently disclose that optional user-initiated feedback submitted through the in-app form is sent to the server maintainer (Telegram) and, unless opted out, as a sanitized public issue on GitHub (never including worship logs or identity).

---

## 6. Self-Hosted PostgreSQL 17 + PostgREST & Encrypted GFS Backups

- **Base Compose Parameterization (`docker-compose.yml`):**
  - `container_name: ${MOHASBA_CONTAINER_NAME:-mohasba-app}` (Staging sets `mohasba-test-app`)
  - `ports: ["127.0.0.1:${MOHASBA_HOST_PORT:-3000}:3000"]` (Staging sets `3001`)
  - `mem_limit: ${MOHASBA_MEM_LIMIT:-2048m}`, `ulimits.nofile: 65535`, `environment: NODE_OPTIONS=--max-old-space-size=${NODE_MAX_OLD_SPACE_MB:-1536}` (Staging sets `1024m` / `768`).
- **Self-Host DB Overlay (`docker-compose.selfhost-db.yml`):**
  - **Explicit Project Isolation (Prevents Staging→Prod Collision):** Zero hardcoded `container_name` on `postgres`/`postgrest`; every environment MUST define a distinct `COMPOSE_PROJECT_NAME` (`mohasba-prod` vs `mohasba-stg`) in `.env` AND every runbook/script command passes `-p "${COMPOSE_PROJECT_NAME}"` (refusing to execute if `COMPOSE_PROJECT_NAME` is unset or unexpected).
  - **Network Isolation & Boot Ordering (No Invalid `--ready` Flag):** `mohasba` attaches to **BOTH** `[mohasba_net, db_internal]` and declares `depends_on: { postgres: { condition: service_healthy }, postgrest: { condition: service_started } }` (`postgrest` itself declares `depends_on: { postgres: { condition: service_healthy } }`). Because PostgREST `v12.2.3` is distroless and its CLI does **not** implement `--ready`, readiness is verified via HTTP `GET http://postgrest:3001/ready` inside `scripts/verify-selfhost-db.sh` (using the internal one-shot Node container). `postgres` and `postgrest` attach **ONLY** to `[db_internal]` (`internal: true`, zero published host ports) and both configure bounded Docker `json-file` log rotation (`max-size: 10m`, `max-file: 3`).
  - `postgres` (`postgres:17-alpine`): `POSTGRES_INITDB_ARGS: "--locale-provider=builtin --builtin-locale=C.UTF-8"` (PG17 deterministic built-in UTF-8 collation immune to musl vs glibc drift), `PG_MEM_LIMIT:-2048m`, `shm_size: ${PG_SHM_SIZE:-256m}` (`128m` Staging), `PG_SHARED_BUFFERS:-512MB`, `PG_EFFECTIVE_CACHE_SIZE:-2GB`, `PG_MAX_CONNECTIONS:-150`, `PG_WORK_MEM:-8MB`, `random_page_cost=1.1`, `log_min_duration_statement=500`, **`log_parameter_max_length=0`**, **`log_parameter_max_length_on_error=0`** (preventing sensitive JSON RPC bind payloads from leaking into PG container logs!), `pg_isready` healthcheck, mounted `deploy/selfhost-db/00-roles.sh` (LF, `chmod +x`, no bare `exit 0`).
  - `postgrest` (`postgrest/postgrest:v12.2.3`): `PGRST_MEM_LIMIT:-512m`, `ulimits.nofile: 65535`, `PGRST_DB_POOL:-40`, `PGRST_DB_POOL_ACQUISITION_TIMEOUT=10`, `PGRST_DB_MAX_ROWS=50000`, `PGRST_DB_SCHEMAS=public`, `PGRST_DB_ANON_ROLE=anon`, `PGRST_JWT_SECRET_IS_BASE64=false`, `PGRST_ADMIN_SERVER_PORT=3001`.
- **Role & Ledger Bootstrap (`deploy/selfhost-db/00-roles.sh`):**
  - Validates `PGRST_AUTHENTICATOR_PASSWORD` is non-empty and strictly URL-safe (`^[A-Za-z0-9_-]+$`, generated via `openssl rand -hex 24`).
  - Uses `psql -v auth_pass="$PGRST_AUTHENTICATOR_PASSWORD"` with `SELECT format(...) \gexec` to create/update `authenticator` (`LOGIN NOINHERIT`), creates `anon`, `authenticated`, `service_role` (`NOLOGIN BYPASSRLS`), executes **`GRANT anon, authenticated, service_role TO authenticator;`**, creates schema `app_meta` + `app_meta.schema_migrations(filename text primary key, sha256 text not null, applied_at timestamptz not null default now())` (outside `public` so PostgREST never exposes it), revokes global default function execution from `PUBLIC` for `postgres` (`ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;`), and sets least-privilege `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public` for `service_role`. (Omits unneeded `pgcrypto` since PG17 `gen_random_uuid()` is native.)
- **Post-Cutover Migration Runner (`scripts/apply-migration.sh`):**
  - Requires explicit `COMPOSE_PROJECT_NAME` (`mohasba-stg` / `mohasba-prod`), accepts a migration `.sql` file or directory, acquires a PostgreSQL session advisory lock (`pg_advisory_lock`), skips already-recorded filenames in `app_meta.schema_migrations` (aborting if SHA-256 drifted), rejects top-level `BEGIN`/`COMMIT` in new migrations (`v2.5.2+` migrations MUST be transaction-free), wraps `{ migration SQL + INSERT INTO app_meta.schema_migrations + NOTIFY pgrst, 'reload schema' }` in ONE runner-owned `BEGIN ... COMMIT` via `psql -v ON_ERROR_STOP=1 -f -`. Seeded during Phase 3 from ALL existing `supabase/migrations/*.sql` (`0001` through `0019`) with real SHA-256 hashes.
- **Deterministic Verification & Structural/Privilege Parity (`scripts/verify-selfhost-db.sh`):**
  - Requires explicit `COMPOSE_PROJECT_NAME` (or `--container` in `--db-only` mode; never silently defaults).
  - Checks all 22 table row counts, 30 RPCs (signatures + `prosecdef` + `proconfig` `search_path = ''`), `rowsecurity = true` on all 22 tables, constraints/indexes/triggers/policies parity manifest, effective `has_table_privilege`/`has_sequence_privilege`/`has_function_privilege` lockdown matrix (`PUBLIC`/`anon`/`authenticated` denied; `service_role` allowed), `app_meta.schema_migrations` ledger count, AND an Arabic collation smoke query (`ORDER BY` + `lower()` confirming `C.UTF-8` builtin locale).
  - **Full Cutover Mode (default):** Explicitly injects target `SUPABASE_URL=http://postgrest:3000`, `SUPABASE_SERVICE_ROLE_KEY=<target_jwt>`, and `POSTGREST_DIRECT_MODE=true` into an ephemeral one-shot Node probe on `<project>_db_internal` (`docker compose -p "$COMPOSE_PROJECT_NAME" ... run --rm --no-deps --entrypoint node ... mohasba -e "..."`) that polls `http://postgrest:3001/ready` (`200`) and verifies PostgREST `service_role` JWT returns `200` and `anon` returns `401`/`403`.
  - **`--db-only` Mode (for Restore Drill):** Verifies RLS/role isolation directly inside `psql` (`SET LOCAL ROLE anon` → `42501`, `SET LOCAL ROLE service_role` → match) plus structural/privilege manifest and a no-op `scripts/apply-migration.sh` pass.
- **Upgraded Backup Script (`scripts/backup-supabase.sh`):**
  - Dual capture mode: `BACKUP_DOCKER_CONTAINER` (`docker exec "$BACKUP_DOCKER_CONTAINER" pg_dump -U "${BACKUP_PG_USER:-postgres}" -d "${BACKUP_PG_DB:-postgres}" --schema=public --schema=app_meta --clean --if-exists --no-owner --format=plain`, without `-i`, skipping host `pg_dump` check) OR `SUPABASE_DB_BACKUP_URL` (preserving credential-free URI + `PGPASSFILE`).
  - **Fail-Closed Encryption Guard:** When `RCLONE_REMOTE` is configured, **REQUIRE** `AGE_RECIPIENT` to be non-empty (abort immediately before uploading if missing — zero plaintext remote dumps ever!).
  - Extended `awk` sanitizer: rewrites `^CREATE SCHEMA public;$` → `CREATE SCHEMA IF NOT EXISTS public;`, `^CREATE SCHEMA app_meta;$` → `CREATE SCHEMA IF NOT EXISTS app_meta;`, drops `^DROP SCHEMA IF EXISTS (public|app_meta);$`, drops `rls_auto_enable()`, drops `ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin`, drops `^ALTER DEFAULT PRIVILEGES .* TO (anon|authenticated);$`, and drops `GRANT`/`REVOKE` lines targeting Supabase-only roles (`supabase_admin`, `dashboard_user`, `supabase_read_only_user`, `supabase_auth_admin`, `supabase_storage_admin`, `pgbouncer`) while **preserving** all `REVOKE ALL ... FROM PUBLIC, anon, authenticated` and `GRANT ... TO service_role` statements!
  - Compresses with `zstd -9 -T2` (`.sql.zst`, auto-fallback to `gzip -9` `.sql.gz`); verifies decompression + `COPY public.users` via full-EOF `awk` BEFORE `age -r "$AGE_RECIPIENT"` encryption and plaintext deletion.
  - **Count-Based GFS Off-VPS Pruning (`--drive-use-trash=false` + `scope = drive.file`):**
    - `rclone` Google Drive configured strictly with **`scope = drive.file`** (`option 3`).
    - Uploads to `${RCLONE_REMOTE}/daily/` and prunes `daily/` (`> 14`); copies to `weekly/` and prunes `weekly/` (`> 4`) **only inside the Friday branch**; copies to `monthly/` and prunes `monthly/` (`> 6`) **only inside the 1st-of-month branch**.
    - Prunes by count (`rclone lsf --files-only` sorted newest-first) using `rclone deletefile --drive-use-trash=false` ONLY AFTER verified upload succeeds.
    - Touches `${BACKUP_DIR}/.last-remote-success` ONLY after successful `rclone` upload.
  - Failure alerting via Telegram (`OPS_TELEGRAM_BOT_TOKEN` + `OPS_TELEGRAM_CHAT_ID`), retiring `OPS_ALERT_NTFY_URL`.
- **Watchdog Script (`scripts/vps-watchdog.sh`):**
  - 5-minute host cron checking Prod & Staging `/api/health`, PG container health, disk `>= 85%`, available RAM `< 1536 MB`, `.last-remote-success` age `< 36h`, and container restart spikes; deduplicates Telegram alerts on state transitions (`ALERT` / `RESOLVED`). Document optional external uptime heartbeat (outside the VPS failure domain, e.g., Healthchecks.io free tier / Cloudflare Worker cron) to detect full VPS outages.
