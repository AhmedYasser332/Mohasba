# Architectural Mini-RFC & Design: v2.2 Shared Native Foundation

- **Track ID:** `lane3-v22-shared-native-foundation`
- **Triggered Tripwires:** `data_schema_rls`, `auth_security`, `api_contracts`, `state_sync_concurrency`, `platform_native`, `new_core_dependency`, `cross_cutting_blast`
- **Baseline Reference:** `v2.1.9` ([system-map.md](../../baseline/system-map.md), [invariants.md](../../baseline/invariants.md), [ADR-000](../../baseline/adrs/ADR-000-mvp-baseline.md))

---

## 1. Architecture Options & Trade-Offs

### Decision 1: Per-Device Native Bearer Token Architecture
| Criterion | **Option A (Chosen): Opaque Hashed `device_tokens` Table (Cap 20 + LRU Eviction)** | Option B: Stateless Short-Lived JWT + Rotating Refresh Token | Option C: Stateless Long-Lived HMAC Token |
|---|---|---|---|
| **Per-device revocation** | Instant (`revoked_at = now()`) for one lost phone without logging out Desktop/Web | Requires refresh DB table + 15m access JWT revocation lag | Impossible without revoking ALL devices |
| **Offline parallel sync safety** | **Zero refresh-race bugs** when `OutboxEngine` + background `WorkManager` flush concurrently | High risk of false-positive refresh reuse revocation | Safe |
| **DB query cost** | **Zero extra queries** — `guardAppRequest` already queries `users`; single indexed join/lookup on `device_tokens` + `users` | Same DB hit on refresh + extra endpoints | 1 query on `users` |
| **Cap-20 UX** | Prunes expired/revoked first, then LRU-evicts oldest `last_used_at` (audited) — zero lockout | Same | N/A |

### Decision 2: Native Google OAuth Strategy (`Tauri v2` + `Capacitor 8`)
| Criterion | **Option A (Chosen): Server-Mediated Single Web Client ID + `oauth_native_flows` + Native PKCE** | Option B: Separate Google Cloud Desktop & Android Client IDs + Native SDKs | Option C: Defer Native Google OAuth (`v2.3+`) |
|---|---|---|---|
| **Self-hoster friction** | **Zero extra Google setup** — one `GOOGLE_CLIENT_ID` serves Web, Desktop, and Android | Every self-hoster configures 3 OAuth clients + Android keystore SHA-1s | Breaks Google-only accounts on Native Day 1 |
| **RFC 8252 security** | System browser / Custom Tab + client S256 PKCE + strict redirect allowlist + single-use 2m ticket | High, coupled to Google Play Services | N/A |
| **Google-only sensitive re-auth** | Stamped on `device_tokens.reauth_verified_until` (`10m`) after live Bearer re-check | Custom header plumbing | Blocked for Google-only users |

### Decision 3: Custom Alarm Rules & Quiet Windows Data Model
| Criterion | **Option A (Chosen): `public.alarm_rules` Relational Table + Typed Bounded JSONB Quiet Windows on `app_settings`** | Option B: All Rules as JSONB on `app_settings` | Option C: 3 Separate Tables |
|---|---|---|---|
| **Referential integrity to `periods`** | Composite FK `(user_id, period_id) REFERENCES periods(user_id, id) ON DELETE CASCADE` — zero dangling alarms | Orphaned `period_id` on period delete | Same, unnecessary joins for 5 fixed prayer keys |
| **Concurrent edits (Desktop + Android)** | Per-rule CRUD (`/api/alarm-rules/[id]`) prevents whole-array clobbering | Last-write-wins overwrites entire rules array | Over-normalized for `<= 20` quiet slots |
| **Delta sync & offline cold start** | `<= 60` rows returned in full on both full & delta `/api/bootstrap` and cached in IDB `snapshot['alarm_rules']` | Same | Extra joins |

### Decision 4: Dual Build Coexistence (`Next.js 16` + `Vite` + `Tailwind CSS v4`)
- **Option A (Chosen):** Keep root `postcss.config.mjs` untouched for Next.js `16.4.6`; add `vite.config.ts` with `@vitejs/plugin-react` + `@tailwindcss/vite` + explicit `css: { postcss: { plugins: [] } }` and `tsconfig.vite.json` + `src/native-app/` outputting to gitignored `dist-native/`. Share `@fontsource-variable/readex-pro` (~145 KB WOFF2) across Web and Native.
- **Option B (Rejected):** Next.js `output: 'export'` — incompatible with `output: 'standalone'` + 57 API routes.

---

## 2. Detailed Technical Design

### 2.1 Database Migration (`supabase/migrations/0014_v22_shared_native_foundation.sql`)

All new tables enable **default-deny RLS** (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`, zero `anon`/`authenticated` policies). All new/updated RPCs use **`SECURITY INVOKER` + `SET search_path = ''` + explicit `public.*` / `pg_catalog.*` + `REVOKE ALL FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE TO service_role`**.

#### Table 1: `public.device_tokens`
```sql
CREATE TABLE public.device_tokens (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  session_version INTEGER NOT NULL CHECK (session_version >= 1),
  device_label TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(device_label)) BETWEEN 1 AND 80),
  platform TEXT NOT NULL CHECK (platform IN ('desktop_win','desktop_linux','desktop_mac','android','ios','web_native_dev')),
  client_version TEXT NULL CHECK (client_version IS NULL OR pg_catalog.char_length(client_version) <= 32),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  expires_at TIMESTAMPTZ NOT NULL,
  reauth_verified_until TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX idx_device_tokens_user_active ON public.device_tokens (user_id, revoked_at, expires_at);
```
- Token string: `mhs_dt_<uuid>.<43-char-base64url-256bit-secret>`.
- Server parses `<uuid>` (strict UUID regex) and `<secret>`, queries `device_tokens` joined with `users` by `id`, compares `SHA-256(secret)` via `crypto.timingSafeEqual`, verifies `revoked_at IS NULL AND expires_at > now() AND dt.session_version = u.session_version AND u.is_active = true`.
- Atomic RPC `issue_device_token_atomic(p_user_id, p_token_hash, p_session_version, p_device_label, p_platform, p_client_version, p_expires_at, p_max_active DEFAULT 20)`:
  - Locks `public.users` row `FOR UPDATE`, deletes expired/revoked rows older than 7 days (or all expired/revoked rows if active count `>= p_max_active`), and if still `>= p_max_active`, **LRU-evicts** (`UPDATE ... SET revoked_at = pg_catalog.now()`) the oldest `last_used_at` active row(s) until `< p_max_active`, then inserts the new token and returns `(id, created_at, expires_at, evicted_count)`.

#### Table 2: `public.oauth_native_flows`
```sql
CREATE TABLE public.oauth_native_flows (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  flow_state_hash TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('login','register','link','reauth')),
  user_id UUID NULL REFERENCES public.users(id) ON DELETE CASCADE,
  device_token_id UUID NULL REFERENCES public.device_tokens(id) ON DELETE CASCADE,
  google_code_verifier_enc TEXT NOT NULL,
  native_code_challenge TEXT NOT NULL,
  native_redirect_uri TEXT NOT NULL,
  device_label TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(device_label)) BETWEEN 1 AND 80),
  platform TEXT NOT NULL CHECK (platform IN ('desktop_win','desktop_linux','desktop_mac','android','ios','web_native_dev')),
  status TEXT NOT NULL DEFAULT 'started' CHECK (status IN ('started','ticket_ready','awaiting_invite','consumed')),
  exchange_ticket_hash TEXT NULL UNIQUE,
  pending_token_hash TEXT NULL UNIQUE,
  complete_attempts SMALLINT NOT NULL DEFAULT 0 CHECK (complete_attempts BETWEEN 0 AND 10),
  result_payload JSONB NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);
CREATE INDEX idx_oauth_native_flows_expires ON public.oauth_native_flows (expires_at);
```
- Atomic RPCs (**both return structured JSONB `{ ok, error_code, ... }` and NEVER `RAISE EXCEPTION` for expected domain rejections**, guaranteeing PKCE burns and `complete_attempts + 1` commits are never rolled back by PostgreSQL):
  - `consume_oauth_native_ticket_atomic(p_ticket_hash TEXT, p_computed_challenge TEXT, p_pending_token_hash TEXT)`:
    - Locks matching row `WHERE exchange_ticket_hash = p_ticket_hash AND status = 'ticket_ready' AND consumed_at IS NULL AND expires_at > pg_catalog.now() FOR UPDATE`.
    - If `native_code_challenge <> p_computed_challenge`: **burns ticket immediately** (`status = 'consumed', consumed_at = pg_catalog.now()`) and returns `{ ok: false, error_code: 'PKCE_MISMATCH' }` with zero payload.
    - If valid and `(result_payload->>'outcome') = 'needs_invite'`: atomically updates `status = 'awaiting_invite'`, `pending_token_hash = p_pending_token_hash`, **`expires_at = pg_catalog.now() + interval '10 minutes'`**, and returns `{ ok: true, flow, payload }`.
    - Otherwise atomically sets `status = 'consumed', consumed_at = pg_catalog.now()` and returns `{ ok: true, flow, payload }`.
  - `complete_oauth_native_register_atomic(...)`:
    - Locks `WHERE pending_token_hash = p_pending_token_hash AND status = 'awaiting_invite' AND consumed_at IS NULL AND expires_at > pg_catalog.now() FOR UPDATE`.
    - Increments `complete_attempts = complete_attempts + 1`; if `complete_attempts > 5` OR `native_code_challenge <> p_computed_challenge`, burns the flow (`status = 'consumed', consumed_at = pg_catalog.now()`) and returns `{ ok: false, error_code }`.
    - Calls `create_user_with_settings_atomic_v2` and **maps its structured `outcome` explicitly** (since `create_user_with_settings_atomic_v2` already catches `unique_violation` internally):
      - `invite_invalid`, `invite_exhausted`, `username_taken` → return `{ ok: false, error_code }` while committing `complete_attempts` (keeping `status = 'awaiting_invite'` retryable up to 5 attempts).
      - `google_sub_conflict`, `user_limit_reached` → burn flow (`status = 'consumed', consumed_at = pg_catalog.now()`) and return `{ ok: false, error_code }`.
      - `created` (success) → atomically mark `status = 'consumed', consumed_at = pg_catalog.now()` and return `{ ok: true, user_id, ... }` in the same transaction.
- **Normative Callback vs Exchange Boundary & Hardening:**
  - `GET /api/auth/google/callback` NEVER performs user/device mutations: it stores ONLY verified Google identity `{ sub, email, name }` (plus read-only lookup hint `outcome: 'needs_invite' | 'ready'`) in `result_payload` and tightens **`expires_at = pg_catalog.least(expires_at, pg_catalog.now() + interval '2 minutes')`** when setting `status = 'ticket_ready'`. Every state mutation (`device_token` issuance, `google_sub` linking, `reauth_verified_until` stamp) runs exclusively inside `POST /api/auth/native/google/exchange` AFTER PKCE-verified consume and live Bearer/`deviceTokenId` re-check.
  - `mode = 'reauth'` strictly checks `returnedGoogleSub === flowUser.google_sub && !flowUser.hasPassword` (`invariants.md:21`) before stamping `device_tokens.reauth_verified_until`; `mode = 'link'` returns `409` on cross-user `google_sub` collision.
  - `/api/auth/google/callback` native handoff: `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`) for Tauri loopback `http://127.0.0.1:<port>/oauth/callback`; **zero-JS HTML** (`<meta http-equiv="refresh">` + explicit Arabic gesture button + per-response CSP `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'`) for `mohasba://oauth/callback`; native cancel/error paths also hand off `?error=<safe_code>` and consume the flow so native listeners never hang.
- Cleanup: opportunistic prune on insert + `/api/cron/tick` deletes rows with `expires_at < pg_catalog.now() - interval '1 hour'`.

#### Table 3: `public.alarm_rules` & `public.app_settings` Additions
- `public.app_settings` additive columns (`NOT NULL` with defaults):
  - `prayer_quiet_enabled BOOLEAN NOT NULL DEFAULT true`
  - `prayer_quiet_windows JSONB NOT NULL DEFAULT '{"fajr":{"enabled":true,"start_offset_min":0,"duration_min":40,"behavior":"defer"},"dhuhr":{"enabled":true,"start_offset_min":0,"duration_min":30,"behavior":"defer"},"asr":{"enabled":true,"start_offset_min":0,"duration_min":30,"behavior":"defer"},"maghrib":{"enabled":true,"start_offset_min":0,"duration_min":25,"behavior":"defer"},"isha":{"enabled":true,"start_offset_min":0,"duration_min":30,"behavior":"defer"}}'::jsonb`
  - `quiet_windows JSONB NOT NULL DEFAULT '[]'::jsonb`
- **One-time migration backfill inside `0014`:** For existing `app_settings` rows where `quiet_start_hhmm IS NOT NULL AND quiet_end_hhmm IS NOT NULL AND quiet_start_hhmm <> quiet_end_hhmm`, populate `quiet_windows` with one explicit editable `kind: 'sleep'` entry (`id: gen_random_uuid()`, `label: 'ساعات هدوء النوم'`, `kind: 'sleep'`, `enabled: true`, `start_hhmm: quiet_start_hhmm`, `end_hhmm: quiet_end_hhmm`, `days_of_week: [0,1,2,3,4,5,6]`, `behavior: 'skip'`), leaving `quiet_start_hhmm`/`quiet_end_hhmm` untouched for `ntfy`.
- `public.alarm_rules`:
```sql
CREATE TABLE public.alarm_rules (
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (pg_catalog.char_length(pg_catalog.btrim(title)) BETWEEN 1 AND 80),
  enabled BOOLEAN NOT NULL DEFAULT true,
  anchor_type TEXT NOT NULL CHECK (anchor_type IN ('prayer','period','fixed_time')),
  prayer_anchor TEXT NULL CHECK (prayer_anchor IS NULL OR prayer_anchor IN ('FAJR','SUNRISE','DHUHR','ASR','MAGHRIB','ISHA')),
  period_id UUID NULL,
  period_edge TEXT NULL CHECK (period_edge IS NULL OR period_edge IN ('start','end')),
  offset_min INTEGER NOT NULL DEFAULT 0 CHECK (offset_min BETWEEN -360 AND 360),
  fixed_hhmm TEXT NULL CHECK (fixed_hhmm IS NULL OR fixed_hhmm ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  days_of_week SMALLINT[] NOT NULL DEFAULT ARRAY[0,1,2,3,4,5,6]::SMALLINT[]
    CHECK (pg_catalog.cardinality(days_of_week) BETWEEN 1 AND 7 AND days_of_week <@ ARRAY[0,1,2,3,4,5,6]::SMALLINT[]),
  alert_style TEXT NOT NULL DEFAULT 'gentle' CHECK (alert_style IN ('gentle','alarm')),
  snooze_min INTEGER NOT NULL DEFAULT 5 CHECK (snooze_min BETWEEN 1 AND 30),
  sound_id TEXT NOT NULL DEFAULT 'water_drop' CHECK (sound_id IN ('water_drop','cave_drops','soft_wood','pebble_tap','rain_pulse','rain_window','rain_leaves','ocean_wave','mountain_stream','gentle_breeze','desert_breeze','paper_rustle','silent','custom_local')),
  only_if_unlogged BOOLEAN NOT NULL DEFAULT false,
  bypass_sleep_quiet BOOLEAN NOT NULL DEFAULT false,
  respect_prayer_quiet BOOLEAN NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (user_id, id),
  CONSTRAINT fk_alarm_rules_period FOREIGN KEY (user_id, period_id)
    REFERENCES public.periods(user_id, id) ON DELETE CASCADE,
  CONSTRAINT chk_alarm_anchor_shape CHECK (
    (anchor_type = 'prayer' AND prayer_anchor IS NOT NULL AND period_id IS NULL AND period_edge IS NULL AND fixed_hhmm IS NULL AND only_if_unlogged = false) OR
    (anchor_type = 'period' AND period_id IS NOT NULL AND period_edge IS NOT NULL AND prayer_anchor IS NULL AND fixed_hhmm IS NULL) OR
    (anchor_type = 'fixed_time' AND fixed_hhmm IS NOT NULL AND prayer_anchor IS NULL AND period_id IS NULL AND period_edge IS NULL AND offset_min = 0 AND only_if_unlogged = false)
  )
);
CREATE INDEX idx_alarm_rules_user_sort ON public.alarm_rules (user_id, sort_order, id);
```
- **Updated & New RPCs in `0014` (Strict Zero-Overload Hygiene):**
  - **Rule for every RPC whose parameter list changes:** `DROP FUNCTION IF EXISTS public.<name>(<old_arg_types>);` → `CREATE FUNCTION public.<name>(<new_arg_types>) ...` → `REVOKE ALL ON FUNCTION public.<name>(<new_arg_types>) FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;` → `NOTIFY pgrst, 'reload schema';`. This prevents PostgreSQL from creating duplicate overloads that cause PostgREST `PGRST203` ambiguity and leak default `PUBLIC EXECUTE` grants. `schema-security.test.ts` will assert **exactly 1 overload per RPC name**.
  - `create_alarm_rule_atomic(...)`: locks `public.users` row `FOR UPDATE`, verifies `COUNT(*) < 60` on `public.alarm_rules` for `p_user_id` (else returns `{ ok: false, error_code: 'ALARM_RULE_LIMIT_REACHED' }`), verifies `period_id` ownership when non-null, and inserts atomically (eliminating check-then-insert cap races).
  - `advance_session_and_prune_devices_atomic(p_user_id, p_expected_version, p_keep_device_token_id, p_keep_push_endpoint, p_new_password_hash DEFAULT NULL)`: atomically updates `users.password_hash` (when `p_new_password_hash IS NOT NULL`), increments `users.session_version` (CAS on `p_expected_version`), preserves `p_keep_device_token_id` (updating its `session_version` and clearing `reauth_verified_until = NULL`) while revoking all other active `device_tokens`, AND preserves `p_keep_push_endpoint` while deleting older `push_subscriptions` — all in ONE transaction (`invariants.md:19`).
  - `DROP FUNCTION IF EXISTS public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB);` then `CREATE FUNCTION public.upsert_import_entities_atomic(..., p_alarm_rules JSONB DEFAULT '[]'::jsonb)`: locks `public.users` row `FOR UPDATE`, enforces cumulative `<= 60` `alarm_rules` cap atomically, and upserts `periods` → `actions` → `target_versions` → `alarm_rules` (guarded by `WHERE alarm_rules.user_id = p_user_id`) in one transaction; `DEFAULT '[]'::jsonb` + single-overload drop preserves zero-downtime `v2.1.9` rollback cleanly.
  - Update `consume_recovery_code_and_reset_password_atomic`, `consume_reset_token_and_reset_password_atomic` (also revoke all active `device_tokens` + prune `push_subscriptions`), `reset_workspace_atomic` (keeps quiet-window settings and user-level `prayer`/`fixed_time` alarms intact; `period`-anchored alarms cascade cleanly via `fk_alarm_rules_period`), and `delete_user_account_atomic` (explicitly deletes `alarm_rules`, `device_tokens`, `oauth_native_flows`).
  - **Sleep Quiet Mirroring:** One shared domain helper mirrors the first enabled `kind: 'sleep'` entry in `quiet_windows` ↔ legacy `quiet_start_hhmm`/`quiet_end_hhmm` inside `PATCH /api/settings` so `ntfy`/Web Push and native sleep quiet never diverge.

### 2.2 Auth, CORS & Request Flow

```mermaid
flowchart LR
  Web["Web Browser (Same-Origin)"] -->|"Cookie + Origin === Host"| Proxy["src/proxy.ts (/api/*)"]
  Native["Tauri / Capacitor WebView"] -->|"Authorization: Bearer mhs_dt_..."| Proxy
  Proxy -->|"OPTIONS allowlisted origin -> 204 (NO Allow-Credentials)"| Native
  Proxy -->|"Preserves CORS headers on 2xx/4xx/5xx"| Guard["guardAppRequest (guard.ts)"]
  Guard -->|"Any Authorization header -> Bearer-only (fail-closed, ignore Cookie, no Set-Cookie)"| DB["device_tokens JOIN users"]
  Guard -->|"No Auth header + Cross-Origin Origin -> 401/403"| Reject["Fail-Closed Reject"]
  Guard -->|"No Auth header + Same-Origin -> Cookie + verifyCsrf"| Users["users (session_version)"]
  Guard -->|"Any POST/PATCH/DELETE (via route-handler.ts) + ClientVer < min -> 426"| OutboxPause["OutboxEngine Pause + Local IDB JSON Export"]
```

### 2.3 Client Runtime, `apiClient`, IDB & `OutboxEngine`
- `src/client/runtime/platform.ts`: detects `web` | `tauri` | `capacitor` | `vite_native_preview`.
- `src/client/runtime/token-storage.ts`: pluggable `SecureTokenStorage` interface (`getToken()`, `setToken()`, `clearToken()`); default in-memory (+ optional dev-only `sessionStorage` in Vite preview; **NEVER** `localStorage` or `IndexedDB`); `v2.3` Tauri Keychain & `v2.4` Android Keystore register their native adapters before React mounts.
- `src/client/runtime/server-config.ts`: normalizes URL strictly to origin (`new URL(raw).origin`, stripping path/query/hash); enforces `https://` for external hosts and permits `http://` strictly for `localhost`/`127.0.0.1`; validates `GET {origin}/api/health` (`5s` timeout, asserting `ok === true && typeof min_client_version === 'string'`) before persisting.
- `src/client/api/api-client.ts`: single transport for all 52 client API call sites:
  - Prepends `resolveApiUrl(path)` (`''` in Web, origin in Native).
  - Native Bearer Mode: attaches `Authorization: Bearer <token>`, `X-Mohasba-Client-Version`, `X-Mohasba-Platform`, `X-Requested-With: fetch`, `credentials: 'omit'`, and **never** sets `keepalive: true`.
  - Web Cookie Mode: preserves `credentials: 'same-origin'`, `X-Requested-With: fetch`, and same-origin `keepalive`.
  - Detects `X-Mohasba-Min-Client-Version` and `426 CLIENT_UPDATE_REQUIRED` globally, invoking `onClientUpdateRequired`.
- **IndexedDB, Offline Emergency Export & `OutboxEngine` (`src/client/db/idb.ts`, `src/client/db/emergency-export.ts`, `src/client/sync/outbox/*`):**
  - Add `'alarm_rules'` to `SnapshotKey`/`SnapshotValueMap` (no `DB_VERSION` bump) and `'server_origin'` to `MetaKey`.
  - `MohasbaProvider` normalizes cached `AppSettings` on IDB load (filling default `prayer_quiet_enabled`, `prayer_quiet_windows`, `quiet_windows` for `v2.1.9` offline cold starts), prunes `alarm_rules` matching `deletedPeriodId` from React state + IDB on `deletePeriod`, and clears `alarm_rules` on `resetWorkspace`.
  - `exportLocalEmergencyBackupFromIdb()` (`src/client/db/emergency-export.ts`) emits the exact **restorable `/api/import` (`schema_version: 1`)** backup payload directly from IDB `snapshot` + `logs` **with pending/attention `outbox` mutations folded into `daily_logs`** (zero network calls) — wired into `ClientUpdateModal` (`426`) and logout/server-switch pending-outbox warnings so unsynced logs are never trapped in an un-importable dump.
  - `OutboxEngine` treats HTTP `426` distinctly from other `4xx` errors: reverts `in_flight -> pending`, does **not** increment `attempt_count`, does **not** quarantine to `attention_needed`, adds `'client_update_required'` to both `FlushResult` and `DrainBeforeCrudResult['reason']`, and halts auto-flush timers until app update.

### 2.4 Pure-TS Offline Scheduler & Audio Pack (`src/domain/scheduler/*`)
- **Zero-duplication reuse:** Imports prayer/rollover/DST functions from `src/domain/prayer-engine.ts`, lifecycle rules from `src/domain/lifecycle/*`, and catch-up helpers from `src/domain/qadaa.ts`.
- **Quiet Resolution & Candidate Horizon Algorithm (`quiet-resolver.ts` + `snapshot-builder.ts`):**
  1. Iterate BOTH quiet-window materialization AND candidate alarm anchors over `[startDate - 1 .. endDate + 1]` (capturing post-midnight Isha `+offset` alarms and `FAJR`-rollover periods started yesterday evening), then filter final resolved trigger instants to `[nowMs, horizonEndMs]`.
  2. Bind each alarm's `islamicDate` accurately: target `periodIslamicDate` for `period`-anchored rules, `resolveIslamicDate(anchorPrayerInstantMs, settings)` for `prayer`-anchored rules, and `resolveIslamicDate(triggerInstantMs, settings)` for `fixed_time` rules (preventing pre-Fajr negative-offset alarms from resolving to yesterday `D-1`!).
  3. Materialize UTC quiet intervals `[startMs, endMs)` (dropping any collapsed DST interval where `endMs <= startMs`) for active `prayer_quiet_windows` and active `quiet_windows` matching that day's civil weekday (`days_of_week`), handling overnight wrap via `zonedWallClockToUtc`.
  4. Evaluate candidate trigger instant respecting rule flags (`respect_prayer_quiet`, `bypass_sleep_quiet` which bypasses ONLY `kind === 'sleep'`):
     - Inside matching `'skip'` interval → drop.
     - Inside matching `'defer'` interval → shift to `interval.endMs + 60_000` (`+1 min`) and re-evaluate (max `8` iterations for chained windows).
     - For period-bound alarms, drop on `>= periodWindowEndMs` **ONLY when `deferredByQuiet && originalTriggerInstantMs < periodWindowEndMs`** (never killing intentional `period_edge: 'end'` with positive offset).
- **Forward-Compatible Bridge Contract (`NativeSchedulerSnapshot` v1):**
  - Auto-suppresses `period_legacy` reminder for any `periodId` with `>= 1` enabled custom `period`-anchored `alarm_rules` (zero double-ringing).
  - Emits `version: 1`, `generatedAtMs`, `horizonDays`, `ianaTimezone`, `rolloverMode`, `workspaceEpoch`, `alarms[]` (deterministic `alarmKey`, `source`, `ruleId`, `periodId`, `islamicDate`, `triggerInstantMs`, `originalTriggerInstantMs`, `deferredByQuiet`, `windowEndInstantMs`, `alertStyle`, `snoozeMin`, `soundId`, `titleAr`, `bodyAr`, `deepLinkUrl`, `onlyIfUnlogged`), and `widgetSnapshot` (for Tauri tray + Jetpack Glance).
  - Exposes `sliceRollingAlarmWindow(snapshot, rollingDays = 3, maxCount = 150)` for Android's 500-alarm cap.
- **Audio Pack (`public/sounds/natural/`):**
  - 12 CC0 natural non-musical 16-bit mono PCM `.wav` sounds (22.05 kHz, 2.0–2.8s, total `~1.24 MB`, user-expanded from 5 inspired by `3abatoro`) loaded strictly from local origin (`/sounds/natural/*.wav`), never `API_BASE_URL` (and never precached by SW; cached lazily on preview via runtime CacheFirst).
  - Pure-TS `resolvePlayableSoundId(soundId, hasLocalCustomFile)` falls back to `'water_drop'` if a synced `custom_local` sound has no file on the receiving device (NEVER silently muting an alarm unless `sound_id === 'silent'`), emitting the resolved fallback in `NativeSchedulerSnapshot`.
  - Pure-TS `validateCustomAudioBytes(bytes)` enforces magic bytes + `<= 2 MB`; client preview decodes exclusively via `AudioContext.decodeAudioData()` (`<= 15s`, CSP-compliant without `blob:` media-src).

---

## 3. Migration, Dual-Env Rollout & Exact Rollback Plan

### Migration Sequence (Zero Downtime)
1. Apply `supabase/migrations/0014_v22_shared_native_foundation.sql` to **Staging (`mohasba-test`)** first (strictly non-destructive; never call `resetTestDb()`).
2. Deploy `v2.2.0` to **Staging (`test.medolingo.me`)** → verify `/api/health`, Web Cookie regressions, Bearer/CORS/OAuth/426/alarm-rules checks, and Vite native bundle against Staging API.
3. Apply `0014_v22_shared_native_foundation.sql` to **Production (`Mohasba`)** → deploy `v2.2.0` to **Production (`mohasba.medolingo.me`)** → verify live health.

### Exact Rollback Plan
- **Instant App Rollback (`< 2 min`):** Roll Docker image back to `v2.1.9` (`796169f`). All `0014` additions are strictly additive (`DEFAULT`-backed columns + new tables) and legacy `quiet_start_hhmm`/`quiet_end_hhmm` remain untouched, so `v2.1.9` continues running with zero errors and zero data loss.
- **Schema Rollback (Only if ever needed):** `DROP FUNCTION IF EXISTS public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB, JSONB);` + `DROP FUNCTION IF EXISTS public.create_alarm_rule_atomic(...), public.issue_device_token_atomic(...), public.advance_session_and_prune_devices_atomic(...), public.consume_oauth_native_ticket_atomic(...), public.complete_oauth_native_register_atomic(...);` + `DROP TABLE IF EXISTS public.oauth_native_flows, public.device_tokens, public.alarm_rules;` + drop the 3 additive columns on `public.app_settings` + restore prior 4-arg `upsert_import_entities_atomic` and RPCs from `0008`/`0009`/`0010`/`0013` + `NOTIFY pgrst, 'reload schema'`.

---

## 4. Research & Evidence

- **Codebase Facts Verified (`v2.1.9`):** `next@16.4.6`, `tailwindcss@^4.0.0`, `postcss.config.mjs`, `next.config.ts:28-54` (`CSP`, `Referrer-Policy`), `src/app/layout.tsx:2-13`, 57 API routes, 5 `next/*` client imports, 52 `/api/*` fetch sites, `src/client/store/use-schema-crud.ts:283` (`keepalive: true`), `src/server/access/guard.ts:17-27,50-141,551-796`, `src/client/db/idb.ts:16-69`, `src/server/services/export-import/import-schemas.ts:27-65`, `supabase/migrations/0008`/`0009`/`0010`/`0013`.
- **2025–2026 Platform Standards Verified:** Next.js 16 `src/proxy.ts` CORS without `Access-Control-Allow-Credentials`; Tauri v2 (`tauri://localhost`, `http/https://tauri.localhost`) & Capacitor 8 (`https://localhost`, `capacitor://localhost`) origins & mixed content; RFC 8252 Native PKCE + Chrome Custom Tabs gesture handoff; Android `AlarmManager` 500-alarm cap & `SCHEDULE_EXACT_ALARM`; Tauri `tokio` monotonic sleep freeze; Linux WebKitGTK missing GStreamer codecs (`16-bit mono .wav`).

---

## 5. Planned ADR

- **Target file:** `docs/baseline/adrs/ADR-001-shared-native-foundation-v22.md` (authored with `docs/baseline/system-map.md` & `docs/baseline/invariants.md` updates before `sfs_archive_track`).
