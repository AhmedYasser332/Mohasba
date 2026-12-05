# Mohasba `v2.1.2` — Engineering, Security, Scale, Sync & Performance Hardening Plan

- **Target Release:** `v2.1.2` *(Milestone 1 of 2 — followed by `v2.1.3` New-User Magic, Daily Ergonomics, UI Craft & SaaS Trust)*
- **Baseline:** `v2.1.1` (`commit 84a4294`, synced on Staging & Production)
- **Authoritative Input:** `docs/audit-v21/MASTER-STABILIZATION-MATRIX.md` (`10` lenses · `29` `gemini-4-neon-high` passes)
- **Target Scale:** `100 – 2,000` active public users on single Oracle ARM64 VPS Docker (`node:22-alpine`) + Supabase PostgreSQL `17.12` (server-only HTTP)

---

## Locked Product Decisions (Across `v2.1.2` + `v2.1.3`)

1. **Q1 — Password Recovery (`v2.1.3` Batch F):** Option A — Google re-auth for Google-linked accounts + one-time SHA-256-hashed **Recovery Codes** at signup/Settings (zero email/SMTP infra).
2. **Q2 — Self-Service Account Deletion (`v2.1.3` Batch F):** Approved (`DELETE /api/auth/account` with re-auth + export-first nudge).
3. **Q3 — Google OAuth 100-User Verification (`v2.1.3` Batch F):** Approved (static Arabic+English `/privacy` and `/terms` routes + 2-sentence public app intro on `AuthGate`).
4. **Q4 — Calm Day-1 Starter Pack (`v2.1.3` Batch D):** Approved (~10–12 deed `level_0` starter pack as default choice while keeping Levels 1–3 available).
5. **Q5 — Subtle Native Hijri Date (`v2.1.3` Batch F):** Approved (`Intl` `islamic-umalqura`, 0 KB) **with an explicit Settings toggle (`عرض التاريخ الهجري` ON/OFF)** so users can enable/disable it freely.
6. **Q6 — Release Cadence:** 2 clean milestones (`v2.1.2` Batches A+B+C → dual deploy; then `v2.1.3` Batches D+E+F → dual deploy).

---

## Non-Negotiable Guardrails

- **Architecture:** `src/domain/*` remains 100% pure TypeScript (zero React/Next/Node/DOM/Supabase imports); `src/client/*` never imports `src/server/*`; zero `NEXT_PUBLIC_SUPABASE_*`; default-deny RLS on all 17 tables; Docker `node:22-alpine` single server target.
- **Database Safety:** Migration `0009` is 100% additive/idempotent — zero user-data deletion. Apply sequentially via `supabase_mcp:apply_migration` to `mohasba-test` first, verify, then `Mohasba`. Never run `resetTestDb()` against shared Staging or Production.
- **Swarm Execution Discipline:** Max `2–3` concurrent workers per sub-batch (`gemini-4-neon-high` per user override); check quota via `swarm(action="models", all=true)` before spawning; kill every worker immediately on completion.

---

## Batch A — Security, Scale Cliffs, Backup Hygiene & Migration `0009`

**Canonical Packages:** `M-01`, `M-02`, `M-08` *(Infra/Ops/Security)*, `M-10` *(DB Migration `0009`)*

### A1. Additive Migration `supabase/migrations/0009_v212_scale_security_sync.sql`
1. **Scale & Prune Indexes (`DB-06`, `DB-16`, `DB-P2-06`, `PERF-14`):**
   - Replace `daily_logs_user_date_idx` with `daily_logs_user_date_action_idx (user_id, log_date, action_id)`.
   - Replace `daily_logs_open_qadaa_idx` with partial `daily_logs_user_open_qadaa_idx (user_id, action_id, log_date) WHERE status = 'MISSED' AND qadaa_dismissed_at IS NULL AND availability_override IS DISTINCT FROM 'DISABLED'`.
   - Add `reminder_dispatches_islamic_date_idx (islamic_date)` and partial `reminder_dispatches_backup_nudge_idx (user_id, islamic_date DESC) WHERE reminder_kind = 'backup_nudge' AND period_id IS NULL`.
   - Add `user_notifications_created_at_idx (created_at)`, `password_reset_tokens_expires_at_idx (expires_at)`, `users_invited_by_code_idx (invited_by_code_id) WHERE invited_by_code_id IS NOT NULL`, `users_last_seen_at_idx (last_seen_at DESC) WHERE last_seen_at IS NOT NULL`, `announcements_active_created_idx (created_at DESC) WHERE is_active = true`, `user_announcement_reads_announcement_idx (announcement_id)`, and plain `UNIQUE (code)` on `public.invite_codes`.
   - Drop **only the 5** truly redundant `0001` indexes (`daily_logs_log_date_idx`, `daily_logs_updated_at_idx`, `actions_period_sort_idx`, `target_versions_action_effective_desc_idx`, `audit_logs_warn_error_idx`). **KEEP `audit_logs_created_at_desc_idx`!**
2. **Constraints & Cron Lease Columns (`DB-02`, `DB-P2-05`, `OPS-04`):**
   - Normalize any anomalous `daily_logs` rows where `status IS DISTINCT FROM 'MISSED' AND qadaa_dismissed_at IS NOT NULL`, then replace `daily_logs_qadaa_dismissed_check` with `CHECK (qadaa_dismissed_at IS NULL OR status IS NOT DISTINCT FROM 'MISSED')`.
   - Add `cron_lease_until TIMESTAMPTZ`, `cron_lease_holder TEXT`, `last_cron_ok_at TIMESTAMPTZ`, `last_cron_failed_count INT NOT NULL DEFAULT 0` to `public.system_state`.
3. **RPC Hardening & New Atomic Helpers (`DB-04`, `DB-05`, `DB-08`, `DB-09`, `DB-11`, `DB-12`, `DB-13`, `DB-P2-01..07`):**
   - `DROP FUNCTION IF EXISTS public.create_user_with_settings_atomic(TEXT, TEXT);`
   - Add `claim_cron_lease_atomic(p_holder TEXT, p_ttl_seconds INT)` & `release_cron_lease_atomic(p_holder TEXT)`.
   - Add `fetch_daily_logs_by_cells(p_user_id UUID, p_cells JSONB)` (exact PK lookup, eliminates 1,000-row Cartesian truncation).
   - Add `probe_import_ownership(p_user_id UUID, p_period_ids UUID[], p_action_ids UUID[], p_tv_ids UUID[])` (eliminates `414 URI Too Long` on Chunk 1 probes).
   - Add `run_daily_maintenance_batch(p_batch_limit INT DEFAULT 5000)` + upgrade `trim_audit_logs_if_needed` (chunked `5,000`-row batches, `pg_class.reltuples`/`pg_total_relation_size`, `30d` normal / `24h` emergency override when `v_bytes > p_emergency_bytes`, plus abandoned `push_subscriptions` cleanup).
   - Add `reorder_schema_atomic(p_user_id UUID, p_target TEXT, p_items JSONB)` & `update_target_version_if_unreferenced_atomic(...)`.
   - Upgrade `commit_sync_batch`: track poisoned cells (`MC001` / `rejected`) in a local set so subsequent items for the same `(action_id, log_date)` emit `race_conflict` instead of overwriting concurrent multi-device writes (`DB-P2-01`).
   - Upgrade `delete_action_atomic`, `delete_period_atomic`, and `upsert_import_entities_atomic`: acquire `app_settings FOR UPDATE` at entry (`DB-P2-04`), `ORDER BY id` (`DB-08`), validate every UUID in `bound_time_period_ids` belongs to `p_user_id` with `side = 'TIME_BOUND'` (`DB-11`), and bump `workspace_epoch` on forced destructive deletes (`DB-08`).
   - Upgrade `create_user_with_settings_atomic_v2`: re-check `registration_mode` / `allowed_auth_methods` atomically and only lock `system_state (id = 1) FOR UPDATE` when `max_users IS NOT NULL` (`DB-13`).
   - Enforce `SECURITY INVOKER`, `SET search_path = ''`, and `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role;` on every RPC.

### A2. Scale Cliffs: Cron Tick & Owner Panel (`M-01`)
- **`src/server/db/pagination.ts`:** Add generic keyset pagination helper and `chunkArray<T>(items, size = 100)`; replace `DailyLogQueryFilter = (query: any) => any` with typed filter options (`ARCH-12`).
- **`src/server/services/ntfy-dispatcher.ts`:**
  - Claim/release DB lease via `claim_cron_lease_atomic` / `release_cron_lease_atomic`; stamp `last_cron_ok_at` & `last_cron_failed_count` at the **end** of `runCronTick` (`OPS-04`).
  - Paginate `app_settings` and `push_subscriptions` in pages of `500`, chunk `.in('user_id', ...)` by `<= 100`, and filter `open_qadaa` badge count by `qadaaActionIds` using `{ count: 'exact', head: true }` (`DB-01`, `DB-10`, `REL-P3-01`).
  - Add `.is('period_id', null)` to `backup_nudge` lookup, pre-filter/batch user schedule loading where possible, cache `computePrayerTimesForDay` across shared city/method tuples, raise concurrency (`BATCH_SIZE = 15–20`), batch push outcome DB updates (`DB-02`, `DB-09`), and run `run_daily_maintenance_batch` + `trim_audit_logs_if_needed` with per-step error isolation (`DB-05`).
- **`src/server/services/owner-service.ts` & `src/app/api/owner/users/route.ts` & `src/client/components/settings/owner-panel-section.tsx`:**
  - `getOwnerOverview`: switch to `{ count: 'exact', head: true }` (plus `.gte('last_seen_at', cutoffIso)` for 7d active, plus `errors_24h` & `active_rate_lockouts` KPIs per `OPS-12`).
  - `listOwnerUsers`: add `?q=&status=all|active|suspended&page=1&limit=50` with `.range()` + `{ count: 'exact' }`, querying `push_subscriptions` / `app_settings` strictly `.in('user_id', pageUserIds)`; add search + status filter + Prev/Next pagination UI in `OwnerPanelSection`.
  - `listOwnerInvites`: return `uses_count` + latest 20 users preview per invite (`DB-03`).

### A3. Security, SSRF, IP Trust, Body Caps & Shared-Device Privacy (`M-02`)
- **`src/server/security/ssrf.ts` (New shared module — `SEC-01`, `SEC-05`, `ARCH-05`):**
  - Consolidate IPv4/IPv6 CIDR validation, `dns.lookup(..., { all: true })` (with 60s host cache for push gateways), pinned `https.Agent`, port `443`-only enforcement, hard wall-clock `5,000ms` deadline (`agent.destroy()` on expiry), and `16 KiB` response body cap.
  - Apply to **both** `ntfy-url.ts` / `ntfy-dispatcher.ts` (save-time + dispatch-time + generic 502 error message + per-user rate limit on `POST /api/settings/test-ntfy`) AND `web-push-service.ts` (restrict push endpoints to official browser push gateway suffix allowlist + optional `PUSH_EXTRA_ALLOWED_HOSTS` env).
- **`src/server/access/guard.ts` & `src/server/config.ts` (`SEC-02`, `SEC-12`, `OPS-P2-05`):**
  - Add explicit `CLIENT_IP_HEADER_MODE` (`caddy` | `cloudflare` | `direct`, defaulting cleanly to match deployed reverse proxy — verify live Caddy/Cloudflare setup before deploy!), validate extracted IP via `node:net` `isIP()`, and parse rightmost untrusted XFF hop when applicable.
  - Pin `verifyCsrf` (`getAllowedOrigins`) strictly to `APP_URL` when configured (`SEC-12`).
  - On `401` revoked/suspended sessions, emit `buildLogoutSetCookieHeader` + distinct `ACCOUNT_SUSPENDED` vs `SESSION_REVOKED` error codes (`OPS-P2-05`); preserve exact guard `error.code` (`SETUP_INCOMPLETE` vs `SERVICE_UNAVAILABLE`) for `route-handler.ts` (`ARCH-P2-01`).
  - Select `last_seen_at` in `guardAppRequest`'s `users` query to eliminate the redundant `SELECT` in `bootstrap-service.ts` (`DB-15`).
- **`src/server/services/auth-service.ts` & `src/server/access/password.ts` & routes (`SEC-03`, `SEC-06`, `SEC-08..11`, `SEC-P2-02..03`, `DB-14`):**
  - Separate non-cleared signup velocity bucket (`signup:ip:*`: max 3/hr + global open-mode circuit breaker 30/hr) so `registration_mode = 'open'` cannot be bot-drained (`SEC-03`).
  - Reject public signup for `config.ownerUsername` (`403 USERNAME_RESERVED`) (`SEC-P2-03`).
  - Revoke unused `password_reset_tokens` on `changeUserPassword`, `signOutAllOtherSessions`, `ownerSignoutAllUser`, suspension, and `scripts/set-user-password.mjs` (`SEC-P2-02`, `OPS-10`).
  - Verify session against DB in `POST /api/logout` before writing `audit_logs` or deleting `push_subscriptions` (delegating to `web-push-service.ts`); zero DB writes for invalid/missing cookies (`SEC-08`, `ARCH-08`).
  - Fix `push_subscriptions` cross-tenant upsert takeover (`DELETE WHERE endpoint = $1 AND user_id <> $2` before insert) (`DB-14`).
  - Require `current_password` on `POST /api/auth/google/unlink` (`SEC-11`); add rate limits on `/api/auth/google/*`, `/api/push/subscribe`, `/api/export`, and `/api/import` (`SEC-10`, `DB-10`); replace global `login:user` / `reset:user` 20-request lockout DoS with per-(IP, user) lockouts (`SEC-10`).
  - Raise `NewPasswordSchema` minimum to `8` chars + support transparent `scrypt` / `600k` PBKDF2 upgrade while keeping `100k` PBKDF2 verify compatibility (`SEC-09`); gate `createOwnerPasswordResetToken` against Google-only accounts and notify target user immediately upon issuance (`SEC-06`).
- **Streaming Body Caps & `zod` CVE (`SEC-04`, `SEC-P2-04`):**
  - Add streaming byte-limit reader (`16 KiB` auth/logout/signout-all/delete, `256 KiB` CRUD/sync, `512 KiB` import) in `src/server/http/response.ts` (and `logout/route.ts`, `signout-all/route.ts`), returning `413 PAYLOAD_TOO_LARGE`.
  - Add `.max(...)` bounds to `ImportChunkInputSchema` and `ActionSchema` + per-user entity caps (50 periods, 250 actions, 1,000 target versions).
  - Upgrade `zod` to `>= 4.6.7` (fixing `GHSA-mrhx-c7xc-m3w5` cleanly and verifying all tests/typecheck; `npm audit --omit=dev` → `0` High/Critical).
- **Shared-Device Privacy (`SEC-P2-01`, `OPS-P2-05`, `ARCH-P2-05`):**
  - On `401 AUTH_REQUIRED` with `outbox.length === 0`, immediately wipe IDB + `localStorage` + `disclosure-storage.ts` in-memory caches + `resetCelebrationSessionHistory()`.
  - Remove unauthenticated full-workspace `"تصدير نسخة طوارئ"` from `AuthGate` (offer only destructive `"مسح البيانات المحلية والمتابعة لحساب آخر"` if unsynced items remain; same-user login already preserves & flushes outbox).

### A4. Ops, Health, Backup & Staging Safety (`M-08` Technical)
- **`.gitignore` & `.dockerignore` (`OPS-P2-03`):** Add `*.env` and `.*.env` (keeping `!.env.example`).
- **`scripts/backup-supabase.sh` & `deploy/crontab.example` (`OPS-08`, `OPS-P2-04`):** Full UTC timestamp filename, `--clean --if-exists` restore readiness, tracked `ENC_TMP` + cleanup of plaintext dump on `age` failure, `COPY public.users` sanity check, optional `OPS_ALERT_NTFY_URL` `ERR` trap, daily schedule + `flock` + safe `CRON_SECRET` extraction + `--max-time 180`.
- **`src/app/api/health/route.ts`, `src/server/db/supabase.ts`, `src/instrumentation.ts`, `next.config.ts`, `docker-compose.yml` (`OPS-04`, `OPS-07`, `SEC-07`, `DB-15`):**
  - Real config + cached 3s DB check on `/api/health` (503 on failure).
  - Default `AbortSignal.timeout(15_000)` in `createServerSupabaseClient`.
  - Startup env validation in `src/instrumentation.ts`.
  - Add `Content-Security-Policy`, `Strict-Transport-Security` (when `APP_URL` is `https://`), and `Permissions-Policy` in `next.config.ts` (move `ANTI_FOUC_THEME_SCRIPT` to `/theme-init.js` or hash it for strict `script-src`).
  - Add `mem_limit: 1024m`, `pids_limit: 256`, `stop_grace_period: 20s` to `docker-compose.yml`.
- **`tests/helpers/reset-test-db.ts` (`OPS-09`, `OPS-P2-06`):** Require explicit ephemeral shell flag `I_UNDERSTAND_THIS_WIPES_DB=yes` (never read from `.env.local`), clear all 6 `0008` tables + reset `system_state` policy columns, and update `seedTestUser()` to `create_user_with_settings_atomic_v2`.

---

## Batch B — Offline-First Boot, Zero White-Screen Crashes, Sync & Import Integrity

**Canonical Packages:** `M-03`, `M-04`, `M-05`, `M-10` *(Client Sync/PWA/Rollover)*

### B1. True Offline-First Boot, SW Versioning & `503` Handling (`M-03`)
- **`src/client/store/mohasba-provider.tsx` & `src/client/components/app-shell.tsx` (`REL-01`, `PERF-02`, `REL-P2-01`, `ARCH-P2-01`):**
  - In `boot()`, unlock immediately (`authStatus = 'unlocked'`) right after `syncStateFromIdb()` whenever a valid local user + settings snapshot exists (stale-while-revalidate), running `refreshBootstrap()` (allowing delta `?since=` when fresh) + `flushOutbox()` asynchronously in the background.
  - Wrap `boot()` in `try/catch` with an actionable Arabic storage-error recovery screen (`REL-04`).
  - Parse JSON on HTTP `503`: set `setup_incomplete` **only** when `error.code === 'SETUP_INCOMPLETE'`; treat `503 SERVICE_UNAVAILABLE` and proxy `503`s as transient offline errors (`REL-P2-01`). Update stale v1 `APP_PASSCODE` copy in `src/domain/i18n/ar.ts`.
  - Add `fetchWithTimeout` (`AbortController` + `setTimeout`, Safari-safe) across all client fetches (`REL-07`).
- **`src/client/db/idb.ts` (`REL-04`, `ARCH-P2-03`):**
  - Evict failed `dbPromises.delete(dbName)` / `openInstances.delete(dbName)` in `.catch(...)` so transient IDB open failures never permanently lock the tab; retry closed-connection `InvalidStateError` cleanly.
- **`scripts/generate-sw-manifest.mjs`, `scripts/sw.template.js` → `public/sw.js`, `src/client/pwa/register-sw.ts` (`REL-02`, `OPS-03`, `PERF-P2-03`, `REL-P2-06`):**
  - Stamp `const SW_BUILD_ID = '<buildId>';` into `public/sw.js` during build so every Docker deploy changes `/sw.js` bytes and triggers `updatefound`.
  - Use embedded `SW_BUILD_ID` in both `install` and `activate` (never re-fetch `/sw-manifest.json` during `activate`!).
  - Race `/` navigation fetch against a `1,500ms` timeout (or Cache-First from active build precache) so lie-fi opens in `<200ms`.
  - Add `pushsubscriptionchange` handler and switch `notificationclick` on open windows from hard `client.navigate()` to `client.postMessage({ type: 'NOTIFICATION_NAVIGATE', url })` (`REL-P2-06`).
  - Guard `window.location.reload()` on SW update so only the tab invoking `applySwUpdate()` reloads (`REL-09`).

### B2. Error Boundaries & Guaranteed Client Crash Fixes (`M-04`)
- **Error Boundaries (`REL-03`, `OPS-06`):** Add `src/app/error.tsx`, `src/app/global-error.tsx`, and an Arabic RTL `ViewErrorBoundary` in `app-shell.tsx` with Reload, Copy Diagnostic Report, and once-per-session `ChunkLoadError` recovery.
- **Timezone & High-Latitude Guards (`REL-03`, `REL-P2-02`):**
  - Validate draft `ianaTimezone` inside `RolloverLocationSection` `try/catch` before formatting; guard `formatHhmmInTz` / `formatInstant12hAr` against invalid `tz` and `!Number.isFinite(instantMs)`.
  - In `src/domain/prayer-engine.ts:computePrayerTimesForDay`, detect any `NaN` / non-finite instant at `|lat| >= 66°` and fall back deterministically (clamping effective calc latitude to `±65°`), guaranteeing finite timestamps across `[-90, 90]`.
- **URL & Dialog Hardening (`REL-P3-03`):**
  - Validate `?date=` with `isValidCalendarIsoDate(rawDate)` in `app-shell.tsx:parseUrlParams`.
  - In `AppDialog.onClose`, re-open via `showModal()` when `open && !canDismiss` to neutralize Chromium repeated-`Esc` dismissal of `EpochMismatchDialog`.

### B3. Sync, Multi-Chunk Import, Outbox & Rollover Integrity (`M-05`, `M-10`)
- **Exact-Cell Sync & Import Lookups (`DB-04`, `DB-P2-02`, `DB-P2-03`, `PERF-P2-01`):**
  - Replace Cartesian `.in(action_id).in(log_date)` in `sync-service.ts` and `export-import-service.ts` with `fetch_daily_logs_by_cells` RPC; deterministically sort `commitItems` by `(action_id, log_date, mutation_id)` (`DB-08`).
  - Use `probe_import_ownership` RPC on Chunk 1 + verify `side = 'TIME_BOUND'` on `bound_time_period_ids` (`DB-11`).
  - Return `target_id_remap` from Chunk 1 and forward it on Chunks `2..N`; move `bump_workspace_epoch: true` strictly to the **final** chunk in both Settings & Onboarding imports; pass `skipRefresh: true` inside `importBackupChunk` (single `refreshBootstrap({ full: true })` in `finally`) + retry failed chunk once (`OPS-11`); add a confirmation preview dialog before starting import on file pick (`UX-P3-03`).
- **Outbox & Multi-Tab Hardening (`REL-08`, `REL-09`, `REL-10`, `REL-11`, `REL-P2-03`, `REL-P2-04`, `REL-P2-05`):**
  - Route schema-validity-critical mutations (`createTargetVersion`, `deleteTargetVersion`, `updateAction` touching `archived_at`/`supports_percentage`/`is_qadaa_eligible`, and `RolloverLocationSection.handleSave`) through `executeOnlineCrud` (`drainBeforeCrud()`) instead of optimistic fire-and-forget (`REL-P2-03`).
  - Capture immediate prior log snapshot before offline outbox coalescing so Undo never wipes earlier offline edits (`REL-P2-04`).
  - Per-mutation validation isolation in `POST /api/sync` (validating each mutation individually after envelope check so 1 bad item never poisons all 50 into `attention_needed`) (`REL-11`).
  - Guard `promoteExpiredHolds()` `in_flight` recovery under `withDrainLock`, add `{ type: 'workspace_reset' }` cross-tab broadcast, track `clockOffsetMs` from `server_now` + cap `hold_until` skew, fix `QadaaView` multi-day Defer-All single-batch Undo + `resolveDisabledDaysForDate` (`REL-P2-05`), and fix `WeekView` >80d historical range fetch error handling (`REL-13`).
  - Centralize `downloadJsonBlob` with `60_000ms` deferred `URL.revokeObjectURL` (`REL-08`), add `viewportFit: 'cover'` + `appleWebApp` metadata (`REL-12`), check VAPID `applicationServerKey` mismatch + `Notification.permission === 'denied'` (`REL-15`), and fix `MIDNIGHT` rollover cross-midnight cell logging + shared pure `computeRemainingCountsForBadge` in `src/domain/badge.ts` (`REL-06`, `ARCH-05`) + `FIXED_TIME` cross-midnight DST rollover (`REL-14`).

---

## Batch C — Performance (`CWV`), Bundle Splitting, Clean Architecture & CI

**Canonical Packages:** `M-09`, `M-11`

### C1. Bundle Splitting, Context Partitioning & 3-Year Hot-Path Perf (`M-09`)
- **Code Splitting & Zero-Zod `/` (`PERF-01`, `PERF-08`):**
  - Dynamically import (`next/dynamic`) `SettingsView` (and lazy-split settings sections including `OwnerPanelSection`), `WeekView`, `AnalyticsView`, `QadaaView`, `OnboardingWizard`, `OnboardingTutorial`, `AuthGate`, `CellEditorDialog`, `WhatsNewModal`, `BellInbox`, and `QuickEditDialogs`.
  - Split pure types (`src/domain/types.ts`) from Zod schemas (`src/domain/schemas.ts`) so `@/domain` barrel stays Zod-free on initial `/`.
  - Resolve the 9 CSS selector collisions (`ARCH-07`), remove trailing `@import`s from `globals.css:3550-3551` and relative leaf imports, and import view-scoped CSS inside their lazy views (`ux-settings.css` + `ux-periods.css` in `SettingsView`, `ux-week.css` in `WeekView`, `ux-tutorial.css` in `OnboardingTutorial`) + add `content-visibility: auto` on off-screen mobile panels (`PERF-08`).
- **Context Split & Rendering Speed (`PERF-04`, `PERF-05`, `PERF-06`, `PERF-09..13`, `ARCH-02`):**
  - Partition `MohasbaProvider` into focused contexts (`Auth`, `Schema`, `Logs`, `Sync`, `ClockAndBell`, stable ref-backed `Commands`) while keeping a backwards-compatible `useMohasba()` facade during migration so hot consumers subscribe narrowly.
  - Mount only Desktop **or** Mobile subtree in `WeekView` via `useIsDesktop()`, add 128-entry LRU cache to `computePrayerTimesForDay()`, short-circuit `isActionCellExpired` when already logged/disabled, memoize the weekly display matrix + `MatrixRow`s, and replace ~550 per-cell `<Tooltip>` wrappers (and 7 `.week-dots` tooltips in `NowView`) with lightweight delegated/title hints.
  - Fix `usePointerDnd` (dynamic listeners only during active drag, cached rects, rAF-throttled hit testing, `translate3d` ghost), `TableCrosshairStage` primitive `focusRowIndex`/`focusColIndex` props, `PeriodCountdown` minute-aligned tick when `!showSeconds`, `AppDialog` `{open ? children : null}`, and replace `document.body` `MutationObserver` with `onOpenChange` (`ARCH-10`, `PERF-11`).
- **3-Year IDB, Bootstrap, SW & Export Perf (`PERF-02`, `PERF-03`, `PERF-07`, `PERF-14`, `PERF-P2-04`, `PERF-P2-05`, `DB-10`):**
  - Patch React `logs`/`logsByKey`/`outbox` incrementally on tap/ack instead of calling `logsStore.getAll()` on every tap; add `readMetaState()`/`readOutboxState()`; pass `logsByKey` into `get48hCatchUpItems` and `computeAnalytics`; skip unchanged rows in `mergeBootstrapIntoIdb`; filter `openQadaaLogs` in `bootstrap-service.ts` by `is_qadaa_eligible` action IDs; paginate `QadaaView` (50/page).
  - Defer `registerServiceWorker()` to `load` + idle, use `{ cache: 'default' }` for immutable `/_next/static/*` assets, exclude unused Vietnamese/Latin-ext `.woff2` subsets from `sw-manifest.json`, and fingerprint-throttle `POST /api/push/subscribe` to changes/24h (`PERF-P2-05`).
  - Stream `/api/export` via `ReadableStream` (page-by-page 1,000 rows, constant RAM) and download `await res.blob()` directly on client without `res.json()` + pretty-print (`PERF-P2-04`).

### C2. Clean Architecture Decomposition, Safety Rails & CI (`M-11`)
- **Client HTTP & Typed DTOs (`ARCH-04`, `ARCH-11`, `OPS-P3-01`):**
  - Add `src/client/api/http-client.ts` (`apiFetchJson<T>` with uniform `401` locking, `fetchWithTimeout`, and debug telemetry) and route settings/owner/backup/auth calls through it (fixing the 12 uncaught `OwnerPanelSection` fetches).
  - Add Owner Panel safety rails: reject `google_only` when Google OAuth is unconfigured + confirmation prompts before suspend, signout-all, delete invite, and delete announcement (`OPS-P3-01`).
  - Move pure CRUD Zod DTO schemas to `src/domain/contracts.ts` (separate from Zod-free `@/domain` barrel!) and type `MohasbaContextValue` CRUD methods.
- **Server Hygiene & Domain Portability (`ARCH-06`, `ARCH-08`, `ARCH-09`, `ARCH-12`, `ARCH-P2-04`, `ARCH-P2-06`):**
  - Extract pure reminder scheduling (`resolvePeriodReminderTriggerInstant`, `resolveNightlyDigestInstant`, etc.) into `src/domain/reminders.ts` (ready for `v2.3` Tauri / `v2.5` Capacitor).
  - Add `handleOwnerAppRoute`, `parseUuidParam`, `ServiceError` optional `headers`, `src/server/security/encoding.ts`, and `normalizeAnnouncementRow`; unify `RATE_LIMIT_POLICIES.pushTestUser` & `writeUserNotification`.
  - Peel modular slices off god-files incrementally without behavior drift: `owner-panel-section.tsx` (4 cards), `ntfy-dispatcher.ts` (`cron-prune-service`, `ntfy-delivery`, `cron-tick-service`), and `week-view.tsx` (`WeekDesktopTable`, `WeekMobileCards`, pure selection/history hooks).
- **CI & Automated Test Coverage (`OPS-09`):**
  - Add `.github/workflows/ci.yml` (`typecheck`, `lint`, `test:unit`, `build`, plus a `postgres:17-alpine` job replaying `0001..0009` migrations and verifying default-deny RLS & revoked grants across all 17 tables + RPCs).
  - Update `tests/db/schema-security.test.ts` for all `0008`/`0009` tables & RPCs, and add targeted unit/server tests for every Batch A/B/C fix (`cron` pagination/lease, SSRF/IP/body-cap, `commit_sync_batch` ABA cell-poisoning, `target_id_remap`, high-lat `NaN` guard, `MIDNIGHT` rollover, offline boot & undo coalescing).

---

## `v2.1.2` Release Verification & Dual-Deploy Gate

1. **Automated Checks:** `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm audit --omit=dev` (0 High/Critical), `npm run build` (verify `/` initial JS drops from `1.43 MB` to `~450–550 KB` raw).
2. **Air-Gapped Playwright Smoke:** Verify cold boot, offline logging, `WeekView` desktop/mobile rendering, Settings timezone backspace (no crash), and zero JS console errors.
3. **2 Sequential `gemini-4-neon-high` Code-Review Passes:** Fresh Pass 1 → fix valid findings → re-verify → Fresh Pass 2 → confirm clean.
4. **Version Bump & Docs Sync:** Bump `package.json` + `src/domain/changelog.ts` to `2.1.2`, sync `docs/project-state.md`, commit cleanly (zero secrets/scratch files), push to `origin/main`.
5. **Dual-Environment Deploy (`AGENTS.md`):**
   - Apply `0009_v212_scale_security_sync.sql` sequentially via `supabase_mcp:apply_migration` to Staging (`mohasba-test`) first, verify, then Production (`Mohasba`).
   - Deploy Docker builds via `ssh vps` to BOTH `/srv/mohasba-test` and `/srv/mohasba`, verify `/api/health?deep=1` returns `200` on both domains, and smoke-test live!
