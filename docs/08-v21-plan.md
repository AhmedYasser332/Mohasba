# Mohasba Tracker `v2.1.0` Implementation Plan

> **For agentic workers:** Execute this plan task-by-task using `/swarm` (non-overlapping file ownership per worker, `gemini-4-hydrogen-high` default, `gemini-4-neon-high` for security-critical review passes). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver `v2.1.0` — Optional Google OAuth 2.0 + PKCE Login & Dual Identity (`display_name` + `@username`), Rich Privacy-Preserving Owner Panel (`OWNER_USERNAME`), Unified Bell Inbox + Simplified/Detailed `What's New` Changelog + App Version Visibility, Native Node.js `web-push` Notifications + PWA Polish (Shortcuts, Maskable/Badge Icons, Configurable App Badge), and Atomic `workspace_epoch` Offline Sync Safety.

**Architecture:** Single additive Supabase PostgreSQL migration (`0008_v21_auth_owner_bell_push.sql`) with default-deny RLS and `service_role`-only atomic RPCs; standard **Node.js 20/22 Docker** server runtime (Cloudflare Workers retired) using official `web-push` and direct Google OAuth 2.0 + PKCE; 100% pure TypeScript `src/domain/*` for changelog, version, identity rules, and badge computation; zero modifications to core accountability views (`NowView`, `WeekView`, `QadaaView`, `AnalyticsView`).

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript 5.7 strict, Tailwind CSS v4, Supabase PostgreSQL (`@supabase/supabase-js` server-only), `web-push`, `zod`, `idb`, Vitest, Playwright.

**Spec:** Locked via `/grilling` Rounds 1–3 (Q1–Q16, 2026-12-04) & [docs/07-roadmap.md](file:///d:/Ahmed/Projects/mohasba/docs/07-roadmap.md) Phase 1 (`v2.1`).

---

## Global Constraints

- **Single Official Server Runtime:** Docker `node:22-alpine` (`output: 'standalone'`); standard Node libraries (`web-push`, `node:dns/promises`) allowed in `src/server/*`; zero Vercel or Cloudflare Workers (`workerd`) constraints.
- **One-Way Boundaries:** `src/domain/*` MUST stay 100% pure TypeScript (zero `react`, `next/*`, `@supabase/*`, DOM, or Node imports). `src/client/*` MUST NEVER import `src/server/*`.
- **Zero Exposure of Secrets:** Zero `NEXT_PUBLIC_SUPABASE_*` keys; zero `VAPID_PRIVATE_KEY` or `GOOGLE_CLIENT_SECRET` in client bundles; Postgres RLS default-deny on every new table; all new/updated RPCs `REVOKE ALL FROM PUBLIC, anon, authenticated` and `GRANT EXECUTE TO service_role`.
- **Strict Owner Privacy:** Owner Panel endpoints MUST NEVER query `periods`, `actions`, `target_versions`, `daily_logs`, or `ntfy_topic_url`/`ntfy_access_token` plaintext.
- **UI & Accessibility:** *Al-Mizan Al-Ma'dani* design tokens (anti-AI-slop), Dual Desktop (`1440px`) + Mobile (`360px`, `>=44px` tap targets, zero horizontal overflow), Arabic RTL copy, `<bdi dir="ltr">` around `@username`/emails/codes/URLs/versions, zero musical audio.
- **Non-Destructive Offline Guarantee:** Never silently discard queued outbox mutations on `409 WORKSPACE_EPOCH_MISMATCH`; always export **local IndexedDB snapshot + pending outbox** (`buildOfflineExport()`) before clearing and refreshing.
- **Dual-Environment Safety:** Never run destructive DB resets against `Mohasba` (Production) or shared live `mohasba-test` (Staging) without explicit user confirmation; keep unit tests fully isolated/mocked and prepare `0008` SQL cleanly for dual-environment manual execution.

---

## Review Focus

1. **Google OAuth Link CSRF, Reverse-Proxy `redirect_uri` & Unverified Email:** Behind Docker/Caddy, `req.url` is `http://localhost:3000`; an attacker could attempt cross-site `intent=link` CSRF or unverified-email login. **Expected:** `isGoogleOAuthConfigured` requires `config.appUrl` (strict source for `redirect_uri` & all callback `302`s); linking starts via CSRF-verified `POST /api/auth/google/link-start` binding `expectedUserId` into a `SameSite=Lax` signed `HttpOnly` cookie cleared on every callback exit path; `https://openidconnect.googleapis.com/v1/userinfo` rejects `email_verified !== true`; authentication keys strictly on immutable `google_sub`.
2. **Last-Auth-Method Lockout, `allowed_auth_methods` Lockout & Suspended Reset Bypass:** A Google-only user attempts unlink without a password, Owner sets `allowed_auth_methods = 'google_only'` while password accounts exist, or a suspended user redeems an old reset token. **Expected:** Unlink returns `400 PASSWORD_REQUIRED_BEFORE_UNLINK`; initial password creation is gated strictly on `password_hash === '!GOOGLE_ONLY!'`; `allowed_auth_methods` applies **strictly to new registrations** (Sign-In tab always permits existing accounts); reset-token issuance and redemption require `is_active === true`; reset links use URL fragment `/#reset_token=...&user=...` scrubbed via `history.replaceState`.
3. **Concurrent Invite-Code Exhaustion, `max_users` Cap & PL/pgSQL Sub-Block Rollback Trap:** Two users race on the last invite slot, or a duplicate username hits `unique_violation` after incrementing `uses_count`. **Expected:** `create_user_with_settings_atomic_v2` locks `system_state` (`FOR UPDATE`) and `invite_codes` (`FOR UPDATE`), executes `INSERT INTO public.users` inside a sub-block inspecting `CONSTRAINT_NAME` (`users_username_key` vs `users_google_sub_uidx`), and increments `invite_codes.uses_count` **strictly after** `INSERT INTO public.users` succeeds.
4. **Web Push SSRF, Shared-Device Cross-User Leak, Caller Preservation on `signout-all` & Ghost Cron Claims:** A malicious endpoint uses DNS rebinding (`nip.io` → `169.254.169.254`), two users share one browser, caller runs `signout-all`/`change-password`, or a Web-Push-only user has only stale subscriptions during `cron/tick`. **Expected:** `push_subscriptions` enforces `UNIQUE (endpoint)` (reassigned on subscribe) + max `10` subscriptions/user + Node `dns.lookup({ all: true })` private-IP rejection at subscribe & send time; `signout-all`/`change-password` accept `current_push_endpoint` to advance caller's device to `new_session_version` before pruning older rows; `runCronTick` filters & prunes stale `session_version` subscriptions **before** eligibility check or `tryClaimDispatch`.
5. **Atomic `workspace_epoch` TOCTOU & Chunked Import Self-Conflict:** A concurrent reset/import races with `POST /api/sync`, or Chunk 1 of an import bumps `workspace_epoch` while the importing client's background outbox flushes. **Expected:** `commit_sync_batch` takes optional `p_expected_workspace_epoch`, locks `app_settings FOR SHARE` (serializing against `FOR UPDATE` in `reset_workspace_atomic` and `increment_workspace_epoch_atomic`), and returns `workspace_epoch_mismatch` atomically; client pauses outbox flush during import/reset and persists returned `workspace_epoch` immediately; `What's New` modal never opens during Onboarding/Tutorial or for `patch` releases.

---

## File Structure & Task Map

| Task | Scope | Key Files |
|---|---|---|
| **Task 1** | DB Migration `0008`, `web-push` dep, `.env.example`, `config.ts`, VAPID generator script | `supabase/migrations/0008_v21_auth_owner_bell_push.sql`, `package.json`, `.env.example`, `src/server/config.ts`, `scripts/generate-vapid-keys.mjs` |
| **Task 2** | Pure Domain (`changelog`, `APP_VERSION`, `DisplayNameSchema`, `AppBadgeMode`, `badge.ts`, updated `types.ts`) | `src/domain/{changelog,badge,auth-rules,types,index}.ts`, `tests/domain/{changelog,badge,auth-rules-v21}.test.ts` |
| **Task 3** | Auth, Profile, Google OAuth 2.0 + PKCE, Reset Password, Sign-Out All, Atomic `workspace_epoch` Sync & `/api/health` | `src/server/services/{auth-service,google-oauth,sync-service,bootstrap-service,export-import-service,crud-service}.ts`, `src/server/{db/normalizers,access/guard}.ts`, `src/app/api/auth/**`, `src/app/api/{health,sync,logout}/route.ts` |
| **Task 4** | Owner Panel Services/Routes + Bell Inbox & Announcements Services/Routes | `src/server/services/{owner-service,notifications-service}.ts`, `src/app/api/owner/**`, `src/app/api/notifications/**` |
| **Task 5** | Node `web-push` Service + Unified Multi-Channel Reminder Dispatcher + Daily Prune + SW/Manifest/Icons | `src/server/services/{web-push-service,ntfy-dispatcher}.ts`, `src/app/api/push/**`, `public/{sw.js,manifest.webmanifest}`, `public/icons/{icon-maskable-512.png,badge-96.png}` |
| **Task 6** | Client IndexedDB (`workspace_epoch`), `OutboxEngine` (`409 WORKSPACE_EPOCH_MISMATCH`), `MohasbaProvider`, Upgraded `AuthGate` | `src/client/db/idb.ts`, `src/client/sync/outbox-engine.ts`, `src/client/store/mohasba-provider.tsx`, `src/client/components/auth-gate.tsx` |
| **Task 7** | Frontend UI: Bell Inbox, `What's New` Modal, Announcement Banner, `EpochMismatchDialog`, Settings Split (`AccountSecuritySection`, `OwnerPanelSection`, Unified `NtfySection`+Web Push, `GeneralSection` Badge Mode, Version Footer) | `src/client/components/{bell-inbox,whats-new-modal,announcement-banner,epoch-mismatch-dialog,app-shell,icons}.tsx`, `src/client/components/settings/{account-security-section,owner-panel-section,ntfy-section,general-section,backup-audit-section}.tsx`, `src/client/components/views/settings-view.tsx`, `src/app/ux-v21.css`, `src/app/layout.tsx` |
| **Task 8** | Full Verification (`typecheck`, `lint`, `test:unit`, `build`, Playwright Desktop `1440px` + Mobile `360px` Visual QA) + 2 Sequential `gemini-4-neon-high` Reviews + Docs Sync | `tests/**`, `docs/project-state.md`, `README.md` |

---

### Task 1: DB Migration `0008`, Runtime Config & `web-push` Setup

**Files:**
- Create: `supabase/migrations/0008_v21_auth_owner_bell_push.sql`
- Create: `scripts/generate-vapid-keys.mjs`
- Modify: `package.json`
- Modify: `.env.example`
- Modify: `src/server/config.ts`
- Test: `tests/server/config-v21.test.ts`

**Interfaces:**
- Produces:
  - `RuntimeConfig` extended fields: `ownerUsername: string | null`, `googleClientId: string | null`, `googleClientSecret: string | null`, `vapidPublicKey: string | null`, `vapidPrivateKey: string | null`, `vapidSubject: string | null`
  - `isGoogleOAuthConfigured(config: RuntimeConfig): boolean` (requires `googleClientId`, `googleClientSecret`, AND valid `appUrl`)
  - `isWebPushConfigured(config: RuntimeConfig): boolean` (requires `vapidPublicKey`, `vapidPrivateKey`, AND `vapidSubject`)
  - Exact DDL contracts below for `0008_v21_auth_owner_bell_push.sql`

- [ ] **Step 1: Install `web-push` and `@types/web-push`, bump `package.json` version to `2.1.0`, and add `"generate:vapid": "node scripts/generate-vapid-keys.mjs"`**
  - Run: `npm install web-push && npm install -D @types/web-push`

- [ ] **Step 2: Author `supabase/migrations/0008_v21_auth_owner_bell_push.sql`**
  - Transactional (`BEGIN; ... COMMIT;`), idempotent (`IF NOT EXISTS`), zero bare `UPDATE`/`DELETE` without `WHERE` (`pg_safeupdate` safe).
  - **`public.users` alterations:**
    - Drop old `users_password_hash_check` constraint and re-add allowing `'!BOOTSTRAP_LOCKED!'`, `'!GOOGLE_ONLY!'`, or `^pbkdf2_sha256\$[0-9]+\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$` (all `ADD CONSTRAINT` statements wrapped with `DROP CONSTRAINT IF EXISTS` so `0008` is 100% idempotent).
    - Add `display_name TEXT NULL CHECK (display_name IS NULL OR (char_length(btrim(display_name)) BETWEEN 1 AND 60))`
    - Add `google_sub TEXT NULL CHECK (google_sub IS NULL OR length(btrim(google_sub)) > 0)` + named `CONSTRAINT users_google_sub_uidx UNIQUE (google_sub)`
    - Add `google_email TEXT NULL CHECK (google_email IS NULL OR length(btrim(google_email)) <= 254)`
    - Add `last_seen_at TIMESTAMPTZ NULL`
    - Add `invited_by_code_id UUID NULL` (FK added after `invite_codes` created: `REFERENCES public.invite_codes(id) ON DELETE SET NULL`)
  - **`public.system_state` alterations:**
    - Ensure singleton row `id = 1` exists via `INSERT INTO public.system_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING`.
    - Add `registration_mode TEXT NOT NULL DEFAULT 'invite_only' CHECK (registration_mode IN ('closed', 'invite_only', 'open'))`
    - Add `allowed_auth_methods TEXT NOT NULL DEFAULT 'both' CHECK (allowed_auth_methods IN ('both', 'google_only', 'password_only'))`
    - Add `max_users INTEGER NULL CHECK (max_users IS NULL OR max_users >= 1)`
    - Add `env_invite_fallback_disabled BOOLEAN NOT NULL DEFAULT false` (flipped `true` on first DB invite code creation so deleting all DB codes later never resurrects static `.env` `INVITE_CODE`)
    - Add `last_cron_tick_at TIMESTAMPTZ NULL`
  - **`public.app_settings` alterations:**
    - Add `workspace_epoch INTEGER NOT NULL DEFAULT 1 CHECK (workspace_epoch >= 1)`
    - Add `web_push_enabled BOOLEAN NOT NULL DEFAULT true`
    - Add `app_badge_mode TEXT NOT NULL DEFAULT 'current_period' CHECK (app_badge_mode IN ('off', 'current_period', 'today_remaining', 'open_qadaa'))`
    - Add `last_seen_changelog_version TEXT NULL CHECK (last_seen_changelog_version IS NULL OR char_length(last_seen_changelog_version) <= 32)`
  - **Exact 6 New Tables:**
    1. `public.invite_codes`:
       - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `code TEXT NOT NULL CHECK (code ~ '^[A-Z0-9_-]{4,48}$')`, `note TEXT NULL CHECK (note IS NULL OR char_length(note) <= 120)`, `max_uses INTEGER NULL CHECK (max_uses IS NULL OR max_uses >= 1)`, `uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0)`, `expires_at TIMESTAMPTZ NULL`, `is_active BOOLEAN NOT NULL DEFAULT true`, `created_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
       - Unique index: `CREATE UNIQUE INDEX IF NOT EXISTS invite_codes_upper_code_uidx ON public.invite_codes (upper(code));`
    2. `public.password_reset_tokens`:
       - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`, `token_hash TEXT NOT NULL UNIQUE`, `created_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL`, `expires_at TIMESTAMPTZ NOT NULL`, `used_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
       - Index: `(user_id, expires_at)`.
    3. `public.push_subscriptions`:
       - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`, `endpoint TEXT NOT NULL UNIQUE`, `p256dh TEXT NOT NULL`, `auth TEXT NOT NULL`, `device_label TEXT NOT NULL DEFAULT 'جهاز غير مسمى' CHECK (char_length(device_label) BETWEEN 1 AND 80)`, `session_version INTEGER NOT NULL DEFAULT 1 CHECK (session_version >= 1)`, `failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0)`, `last_used_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
       - Index: `(user_id, session_version)`.
    4. `public.announcements`:
       - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120)`, `body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 1000)`, `display_mode TEXT NOT NULL DEFAULT 'bell_only' CHECK (display_mode IN ('bell_only', 'banner', 'modal'))`, `cta_label TEXT NULL CHECK (cta_label IS NULL OR char_length(btrim(cta_label)) <= 60)`, `cta_href TEXT NULL CHECK (cta_href IS NULL OR cta_href ~ '^/(\?.*)?$')`, `is_active BOOLEAN NOT NULL DEFAULT true`, `expires_at TIMESTAMPTZ NULL`, `created_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`, `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
    5. `public.user_notifications`:
       - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`, `kind TEXT NOT NULL CHECK (kind IN ('security', 'system', 'account'))`, `title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120)`, `body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 500)`, `cta_href TEXT NULL CHECK (cta_href IS NULL OR cta_href ~ '^/(\?.*)?$')`, `read_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
       - Index: `(user_id, created_at DESC)`.
    6. `public.user_announcement_reads`:
       - `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`, `announcement_id UUID NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE`, `read_at TIMESTAMPTZ NULL`, `dismissed_at TIMESTAMPTZ NULL`, `PRIMARY KEY (user_id, announcement_id)`.
  - **Atomic RPCs (`SECURITY INVOKER`, `SET search_path = ''`, `service_role` ONLY):**
    - `create_user_with_settings_atomic_v2(p_username TEXT, p_password_hash TEXT, p_display_name TEXT DEFAULT NULL, p_google_sub TEXT DEFAULT NULL, p_google_email TEXT DEFAULT NULL, p_invite_code_id UUID DEFAULT NULL, p_enforce_max_users BOOLEAN DEFAULT true, p_initial_changelog_version TEXT DEFAULT NULL) RETURNS JSONB`:
      1. Locks `public.system_state` (`WHERE id = 1 FOR UPDATE`).
      2. If `p_enforce_max_users` and `v_max_users IS NOT NULL`: counts `public.users`, returns `{'outcome': 'user_limit_reached'}` if `>= v_max_users`.
      3. If `p_invite_code_id IS NOT NULL`: locks `public.invite_codes` (`WHERE id = p_invite_code_id FOR UPDATE`), checks `is_active = true`, `expires_at IS NULL OR expires_at > now()`, `max_uses IS NULL OR uses_count < max_uses` (returning `'invite_invalid'` or `'invite_exhausted'` without mutating anything).
      4. Inside nested `BEGIN ... EXCEPTION WHEN unique_violation THEN GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME; ... END;`: inserts into `public.users`. Returns `'google_sub_taken'` if `v_constraint = 'users_google_sub_uidx'`, else `'username_taken'`.
      5. **STRICTLY AFTER** `INSERT INTO public.users` succeeds: executes `UPDATE public.invite_codes SET uses_count = uses_count + 1 WHERE id = p_invite_code_id` (if non-null) and `INSERT INTO public.app_settings (user_id, last_seen_changelog_version) VALUES (v_user_id, p_initial_changelog_version)`.
    - Update `commit_sync_batch(p_user_id UUID, p_items JSONB, p_expected_workspace_epoch INTEGER DEFAULT NULL) RETURNS JSONB`:
      - Drops legacy 2-arg `commit_sync_batch(UUID, JSONB)` overload so zero ambiguous signature conflict exists, while `DEFAULT NULL` keeps 2-arg callers compatible.
      - Locks `public.app_settings WHERE user_id = p_user_id FOR SHARE` at start; if `p_expected_workspace_epoch IS NOT NULL AND v_epoch <> p_expected_workspace_epoch`, immediately returns canonical JSONB object `{"workspace_epoch_mismatch": true, "server_workspace_epoch": v_epoch}` before mutating any row! Otherwise returns the existing JSONB array of outcomes.
    - Update `reset_workspace_atomic(p_user_id UUID)`: locks `app_settings FOR UPDATE`, deletes schedule/logs, increments `workspace_epoch = workspace_epoch + 1`, sets `onboarding_completed = false`, returns `'workspace_epoch', v_new_epoch` in JSONB.
    - Add `increment_workspace_epoch_atomic(p_user_id UUID) RETURNS INTEGER`: locks `app_settings FOR UPDATE`, increments `workspace_epoch = workspace_epoch + 1`, returns `v_new_epoch`.
    - Add `delete_user_account_atomic(p_user_id UUID) RETURNS JSONB`: locks `public.users WHERE id = p_user_id FOR UPDATE` and `public.app_settings WHERE user_id = p_user_id FOR UPDATE`, deletes tenant rows in strict FK order (`daily_logs`, `target_versions`, `actions`, `reminder_dispatches`, `periods`, `applied_mutations`, `audit_logs`, `push_subscriptions`, `password_reset_tokens`, `user_notifications`, `user_announcement_reads`, `app_settings`, `users`), returns counts.
  - Default-deny RLS + `REVOKE ALL ... FROM PUBLIC, anon, authenticated` + `GRANT ... TO service_role` on all 6 new tables and all new/updated RPCs (note exact 3-arg signature for `commit_sync_batch(UUID, JSONB, INTEGER)` AND revoke/drop the old 2-arg overload `commit_sync_batch(UUID, JSONB)` so Postgres has zero ambiguous overload conflict!).

- [ ] **Step 3: Write failing test `tests/server/config-v21.test.ts`**
  - Assert `loadRuntimeConfig` normalizes `OWNER_USERNAME` to lowercase trimmed, `isGoogleOAuthConfigured` requires `googleClientId` + `googleClientSecret` + `appUrl`, `isWebPushConfigured` requires `vapidPublicKey` + `vapidPrivateKey` + `vapidSubject`.

- [ ] **Step 4: Update `src/server/config.ts`, `.env.example`, and create `scripts/generate-vapid-keys.mjs`**
- [ ] **Step 5: Verify**
  - Run: `npx vitest run tests/server/config-v21.test.ts` → PASS.

---

### Task 2: Pure Domain Layer (`APP_VERSION`, Changelog, Identity, Badge Calculator, Types)

**Files:**
- Create: `src/domain/changelog.ts`
- Create: `src/domain/badge.ts`
- Modify: `src/domain/auth-rules.ts`
- Modify: `src/domain/types.ts`
- Modify: `src/domain/index.ts`
- Test: `tests/domain/changelog.test.ts`
- Test: `tests/domain/badge.test.ts`
- Test: `tests/domain/auth-rules-v21.test.ts`

**Interfaces:**
- Produces:
  - `APP_VERSION = '2.1.0'`
  - `ChangelogItem`: `{ area: string; text: string; ctaLabel?: string; ctaHref?: string }`
  - `ChangelogRelease`: `{ version: string; date: string; kind: 'major' | 'minor' | 'patch'; title: string; summary: string; highlights: string[]; sections: { new: ChangelogItem[]; improved: ChangelogItem[]; fixed: ChangelogItem[] } }`
  - `CHANGELOG_RELEASES: readonly ChangelogRelease[]` (includes `2.1.0` and `2.0.0`)
  - `compareSemver(a: string, b: string): number`
  - `shouldShowWhatsNewModal(params: { lastSeenVersion: string | null; onboardingCompleted: boolean; tutorialCompletedAt: string | null; latestRelease?: ChangelogRelease }): boolean`
  - `hasUnreadChangelog(lastSeenVersion: string | null): boolean`
  - `DisplayNameSchema` (`1..60` trimmed Arabic/English/spaces), `suggestUsernameFromEmail(email: string): string`
  - Extended `AuthUserSchema` / `AuthUser`: `{ id: string; username: string; display_name?: string | null; is_owner?: boolean; has_password?: boolean; google_linked?: boolean; google_email?: string | null }` (optional defaults keep existing tests backwards-compatible!)
  - `AppBadgeModeSchema` (`'off' | 'current_period' | 'today_remaining' | 'open_qadaa'`), `RegistrationModeSchema` (`'closed' | 'invite_only' | 'open'`), `AllowedAuthMethodsSchema` (`'both' | 'google_only' | 'password_only'`), `AnnouncementDisplayModeSchema` (`'bell_only' | 'banner' | 'modal'`)
  - `isSafeInternalHref(href: string | null | undefined): boolean` (strictly matches `^/(\?.*)?$` and rejects `//`, `http:`, `javascript:`)
  - `computeAppBadgeCount(params: { mode: AppBadgeMode; activePeriodRemaining: number; todayTotalRemaining: number; openQadaaCount: number }): number`

- [ ] **Step 1: Write failing unit tests (`tests/domain/changelog.test.ts`, `tests/domain/badge.test.ts`, `tests/domain/auth-rules-v21.test.ts`)**
- [ ] **Step 2: Implement `src/domain/changelog.ts`, `src/domain/badge.ts`, and update `auth-rules.ts`, `types.ts`, `index.ts`**
  - Update `AppSettingsSchema` with `workspace_epoch: z.number().int().min(1).default(1)`, `web_push_enabled: z.boolean().default(true)`, `app_badge_mode: AppBadgeModeSchema.default('current_period')`, `last_seen_changelog_version: z.string().nullable().default(null)`.
- [ ] **Step 3: Verify**
  - Run: `npx vitest run tests/domain/changelog.test.ts tests/domain/badge.test.ts tests/domain/auth-rules-v21.test.ts` → PASS.

---

### Task 3: Auth, Profile, Google OAuth 2.0 + PKCE, Reset Password, Sign-Out All & Atomic `workspace_epoch` Backend

**Files:**
- Create: `src/server/services/google-oauth.ts`
- Create: `src/app/api/auth/config/route.ts`
- Create: `src/app/api/auth/signout-all/route.ts`
- Create: `src/app/api/auth/profile/route.ts`
- Create: `src/app/api/auth/reset-password/route.ts`
- Create: `src/app/api/auth/google/start/route.ts`
- Create: `src/app/api/auth/google/link-start/route.ts`
- Create: `src/app/api/auth/google/callback/route.ts`
- Create: `src/app/api/auth/google/pending/route.ts`
- Create: `src/app/api/auth/google/complete/route.ts`
- Create: `src/app/api/auth/google/unlink/route.ts`
- Modify: `src/server/access/guard.ts`
- Modify: `src/server/db/normalizers.ts`
- Modify: `src/server/services/auth-service.ts`
- Modify: `src/server/services/bootstrap-service.ts`
- Modify: `src/server/services/crud-service.ts`
- Modify: `src/server/services/sync-service.ts`
- Modify: `src/server/services/export-import-service.ts`
- Modify: `src/app/api/auth/register/route.ts`
- Modify: `src/app/api/auth/change-password/route.ts`
- Modify: `src/app/api/logout/route.ts`
- Modify: `src/app/api/sync/route.ts`
- Modify: `src/app/api/bootstrap/reset/route.ts`
- Modify: `src/app/api/import/route.ts`
- Modify: `src/app/api/health/route.ts`
- Test: `tests/server/auth-v21.test.ts`
- Test: `tests/server/google-oauth.test.ts`
- Test: `tests/server/workspace-epoch.test.ts`

**Interfaces:**
- Consumes: Task 1 (`RuntimeConfig`, `isGoogleOAuthConfigured`, `isWebPushConfigured`, `0008` schema/RPCs), Task 2 (`APP_VERSION`, `DisplayNameSchema`, `AuthUser`, `AppBadgeMode`, `suggestUsernameFromEmail`).
- Produces:
  - `AuthenticatedUser` in `guard.ts` enriched with `displayName`, `isOwner`, `hasPassword`, `googleLinked`, `googleEmail`; adds `requireOwner(user, requestId)` helper returning `403 OWNER_REQUIRED` when `!user.isOwner`.
  - `GET /api/health` → `{ ok: true, app_version: APP_VERSION }`.
  - `GET /api/auth/config` → `{ google_enabled, registration_mode, allowed_auth_methods, app_version }` (public, zero secrets).
  - `POST /api/auth/register` → `{ username, password, display_name?, invite_code? }`, enforces `registration_mode` (`closed` / `invite_only` / `open`), `allowed_auth_methods` (`google_only` blocks password **registration** only), DB `invite_codes` (with `.env` `INVITE_CODE` fallback strictly when `!system_state.env_invite_fallback_disabled` AND `invite_codes` count === `0`), and atomic `create_user_with_settings_atomic_v2(..., p_initial_changelog_version: APP_VERSION)`.
  - `POST /api/auth/signout-all` → accepts optional `{ current_push_endpoint?: string }`, bumps `session_version` via CAS, updates caller's `current_push_endpoint` to `new_version`, deletes all `push_subscriptions` with `session_version < new_version`, writes security entry to `user_notifications`, returns fresh `Set-Cookie` keeping caller signed in.
  - `PATCH /api/auth/profile` → updates `display_name` (trimmed `1..60` or `null`).
  - `POST /api/auth/change-password` → accepts `{ current_password?, new_password, current_push_endpoint? }`; skips `current_password` **strictly when `userRow.password_hash === '!GOOGLE_ONLY!'`**; bumps `session_version`, preserves caller's `current_push_endpoint`, prunes older push subscriptions, writes security notification.
  - `POST /api/auth/reset-password` → accepts `{ username, token, new_password }`, rate-limited (`resetIp` + `resetUser`), verifies `users.is_active === true`, atomically claims `password_reset_tokens` (`WHERE token_hash = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now()`), updates `password_hash`, bumps `session_version`, prunes all older `push_subscriptions`, writes security notification, issues fresh session cookie.
  - Google OAuth 2.0 + PKCE (all `redirect_uri` & `302` targets strictly derived from `config.appUrl`):
    - `GET /api/auth/google/start?invite=...` → login/signup initiation only; sets `mohasba_google_state` (`HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=600`) with signed `{ state, codeVerifier, intent: 'login', expectedUserId: null, inviteCode, exp }`.
    - `POST /api/auth/google/link-start` → authenticated + CSRF-checked! Sets `mohasba_google_state` (`SameSite=Lax; HttpOnly`) with `{ state, codeVerifier, intent: 'link', expectedUserId: user.id, expectedSessionVersion: user.sessionVersion, inviteCode: null, exp }`, returns `{ authorize_url }`.
    - `GET /api/auth/google/callback` → **always** expires `mohasba_google_state` (`Max-Age=0`) on every exit path; verifies state + exchanges PKCE code at `https://oauth2.googleapis.com/token` + fetches `https://openidconnect.googleapis.com/v1/userinfo` asserting `email_verified === true` and non-empty `sub`:
      - `intent === 'link'`: verifies active session cookie (`SameSite=Lax`) belongs to `expectedUserId` AND DB `users.session_version === expectedSessionVersion && is_active === true`, links `google_sub` + `google_email` (on any link error such as cancelled consent, already-bound `google_sub`, or unverified email, redirects `${appUrl}/?view=settings&section=account&google_error=<code>` — never `/?auth_error=`), writes security notification, redirects `${appUrl}/?view=settings&section=account&google_linked=1`.
      - `intent === 'login'` + existing user with `google_sub`: verifies `is_active === true`, updates `last_seen_at`, issues session cookie, redirects `${appUrl}/`.
      - `intent === 'login'` + new user: checks `registration_mode !== 'closed'` and `allowed_auth_methods !== 'password_only'`, sets signed `HttpOnly` `mohasba_google_pending` cookie (`SameSite=Lax; Path=/api/auth/google; Max-Age=600`), redirects `${appUrl}/?google_signup=1`.
    - `GET /api/auth/google/pending` → reads & verifies `mohasba_google_pending`, returns `{ email, suggested_display_name, suggested_username, invite_code }` (`404` when absent/expired).
    - `POST /api/auth/google/complete` → CSRF + `registerIp` rate-limited; verifies `mohasba_google_pending` + `{ username, display_name?, invite_code? }`; enforces `registration_mode`, `allowed_auth_methods`, DB `invite_codes` (or env fallback strictly when `!env_invite_fallback_disabled && count === 0`), and atomic `create_user_with_settings_atomic_v2(..., p_password_hash: '!GOOGLE_ONLY!', p_initial_changelog_version: APP_VERSION)`; clears pending cookie **only on success or invalid/expired cookie** (preserving it on retryable errors like `username_taken` / `invite_invalid`); issues session cookie.
    - `POST /api/auth/google/unlink` → requires `password_hash.startsWith('pbkdf2_sha256$')` (returns `400 PASSWORD_REQUIRED_BEFORE_UNLINK` otherwise), clears `google_sub` & `google_email`, writes security notification.
  - `POST /api/logout` → accepts optional JSON `{ push_endpoint?: string }` (if provided & user resolved, deletes matching `(user_id, endpoint)` row from `push_subscriptions`), clears session cookie AND expires `mohasba_google_state` + `mohasba_google_pending`.
  - `POST /api/sync` → `processSyncBatch` checks `app_settings.workspace_epoch` **up-front BEFORE `prepareCommitBatch`** (so even if every queued `action_id` was wiped by a workspace reset, server returns `409 WORKSPACE_EPOCH_MISMATCH` instead of `200 rejected`!) AND passes `p_expected_workspace_epoch` to BOTH initial and `race_conflict`-retry `commit_sync_batch` calls (`FOR SHARE` lock closes TOCTOU); responds `409` `{ code: 'WORKSPACE_EPOCH_MISMATCH', details: { server_workspace_epoch } }`.
  - `POST /api/bootstrap/reset` → returns updated `settings` including incremented `workspace_epoch` from `reset_workspace_atomic`.
  - `POST /api/import` → accepts optional `bump_workspace_epoch?: boolean` (chunk 1 sets `true`, incrementing once via `increment_workspace_epoch_atomic`) and always returns final `workspace_epoch` in response.
  - `GET /api/bootstrap` → returns `app_version`, enriched `user`, `web_push_configured`, updated `settings` (with `workspace_epoch`, `web_push_enabled`, `app_badge_mode`, `last_seen_changelog_version`), and throttled `last_seen_at` stamp (best-effort if null or >15 min old).

- [ ] **Step 1: Write failing tests (`tests/server/auth-v21.test.ts`, `tests/server/google-oauth.test.ts`, `tests/server/workspace-epoch.test.ts`)**
- [ ] **Step 2: Implement `guard.ts`, `normalizers.ts`, `google-oauth.ts`, `auth-service.ts`, `bootstrap-service.ts`, `crud-service.ts`, `sync-service.ts`, `export-import-service.ts`, and all route handlers**
- [ ] **Step 3: Verify**
  - Run: `npx vitest run tests/server/auth-v21.test.ts tests/server/google-oauth.test.ts tests/server/workspace-epoch.test.ts tests/server/password-auth.test.ts` → PASS.

---

### Task 4: Owner Panel, Announcements & Bell Inbox Backend

**Files:**
- Create: `src/server/services/owner-service.ts`
- Create: `src/server/services/notifications-service.ts`
- Create: `src/app/api/owner/overview/route.ts`
- Create: `src/app/api/owner/settings/route.ts`
- Create: `src/app/api/owner/invites/route.ts`
- Create: `src/app/api/owner/invites/[id]/route.ts`
- Create: `src/app/api/owner/users/route.ts`
- Create: `src/app/api/owner/users/[id]/route.ts`
- Create: `src/app/api/owner/users/[id]/reset-token/route.ts`
- Create: `src/app/api/owner/users/[id]/signout-all/route.ts`
- Create: `src/app/api/owner/announcements/route.ts`
- Create: `src/app/api/owner/announcements/[id]/route.ts`
- Create: `src/app/api/notifications/route.ts`
- Create: `src/app/api/notifications/read/route.ts`
- Test: `tests/server/owner-and-notifications.test.ts`

**Interfaces:**
- Consumes: Task 1 (`0008` tables/RPCs), Task 2 (`RegistrationMode`, `AllowedAuthMethods`, `AnnouncementDisplayMode`, `isSafeInternalHref`, `UsernameSchema`), Task 3 (`requireOwner` guard).
- Produces:
  - `GET /api/owner/overview` → `{ health: { total_users, active_7d_users, web_push_devices, last_cron_tick_at }, system: { registration_mode, allowed_auth_methods, max_users, google_oauth_configured, web_push_configured, using_env_invite_fallback } }`.
  - `PATCH /api/owner/settings` → updates `{ registration_mode?, allowed_auth_methods?, max_users? }` on `system_state`.
  - `GET / POST /api/owner/invites`, `PATCH / DELETE /api/owner/invites/[id]` → creates/lists/updates/deletes invite codes (`code` auto-uppercased, `note`, `max_uses`, `expires_at`, `is_active`, plus `used_by: Array<{ username, display_name, created_at }>`). On first invite creation, sets `system_state.env_invite_fallback_disabled = true`.
  - `GET /api/owner/users` → strictly administrative projection ONLY: `{ id, username, display_name, is_active, is_owner, google_linked, has_password, created_at, last_seen_at, invited_by_code, web_push_device_count, ntfy_configured }` (computes `ntfy_configured` via `supabase.from('app_settings').select('user_id').not('ntfy_topic_url', 'is', null)` so `ntfy_topic_url` plaintext NEVER leaves Postgres; ZERO queries to `periods`/`actions`/`target_versions`/`daily_logs`!).
  - `PATCH /api/owner/users/[id]` → toggle `is_active` OR correct `username` (blocks self-modification on BOTH `is_active` and `username` with `400 CANNOT_MODIFY_SELF`; forbids renaming anyone to `config.ownerUsername`; suspending bumps `session_version` + deletes target `push_subscriptions`).
  - `DELETE /api/owner/users/[id]` → requires exact `{ confirm_username }`, blocks self-deletion, runs `delete_user_account_atomic`.
  - `POST /api/owner/users/[id]/reset-token` → verifies target `is_active === true`, invalidates any prior unused reset tokens for that user, inserts new 30-min SHA-256 `token_hash`, returns `{ token, reset_url: "${appUrl}/#reset_token=${token}&user=${username}", expires_at }` ONCE.
  - `POST /api/owner/users/[id]/signout-all` → bumps target `session_version`, deletes all target `push_subscriptions`, writes security notification to target user.
  - `GET / POST /api/owner/announcements`, `PATCH / DELETE /api/owner/announcements/[id]` → validates `cta_href` via `isSafeInternalHref`.
  - `GET /api/notifications` → returns user's `user_notifications` (latest 50) + active unexpired `announcements` joined with `user_announcement_reads` (`read_at`, `dismissed_at`), plus `unread_count`.
  - `POST /api/notifications/read` → marks specific notification IDs read, marks/dismisses announcement IDs (`ON CONFLICT (user_id, announcement_id) DO UPDATE` preserving `dismissed_at` when marking read!), or `mark_all_read: true`.

- [ ] **Step 1: Write failing tests `tests/server/owner-and-notifications.test.ts`**
- [ ] **Step 2: Implement `owner-service.ts`, `notifications-service.ts`, and all `/api/owner/*` + `/api/notifications/*` routes**
- [ ] **Step 3: Verify**
  - Run: `npx vitest run tests/server/owner-and-notifications.test.ts` → PASS.

---

### Task 5: Node.js `web-push` Service, Unified Multi-Channel Reminder Dispatcher & PWA Assets

**Files:**
- Create: `src/server/services/web-push-service.ts`
- Create: `src/app/api/push/vapid-key/route.ts`
- Create: `src/app/api/push/subscribe/route.ts`
- Create: `src/app/api/push/unsubscribe/route.ts`
- Create: `src/app/api/push/subscriptions/route.ts`
- Create: `src/app/api/push/subscriptions/[id]/route.ts`
- Create: `src/app/api/push/test/route.ts`
- Modify: `src/server/services/ntfy-dispatcher.ts`
- Modify: `public/sw.js`
- Modify: `public/manifest.webmanifest`
- Create: `public/icons/icon-maskable-512.png`
- Create: `public/icons/badge-96.png`
- Test: `tests/server/web-push-service.test.ts`
- Test: `tests/server/ntfy-dispatcher.test.ts`

**Interfaces:**
- Consumes: Task 1 (`web-push`, `RuntimeConfig`, `isWebPushConfigured`, `push_subscriptions`), Task 2 (`computeAppBadgeCount`).
- Produces:
  - `validatePushEndpointSafe(endpoint: string, dnsLookupImpl?)`: requires `https:`, standard port (`''` or `'443'`), rejects IP-literal hostnames, resolves via `node:dns/promises.lookup(hostname, { all: true })`, unwraps `::ffff:` IPv4-mapped IPv6 addresses into IPv4 checks, and rejects loopback (`127.0.0.0/8`, `::1`), `0.0.0.0/8`, `::`, RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local/IMDS (`169.254/16`, `fe80::/10`), CGNAT (`100.64/10`), multicast/reserved (`224/4`, `240/4`, `ff00::/8`), and IPv6 ULA (`fc00::/7`) — invoked at **both** subscribe-time and send-time (including `POST /api/push/test`), with a `5000ms` timeout on `web-push`.
  - `GET /api/push/vapid-key` → `{ configured: boolean, public_key: string | null }`.
  - `POST /api/push/subscribe` → validates SSRF + enforces max `10` subscriptions per user **only when `endpoint` is not already owned by `userId`** (so silent re-upsert at cap never fails!) + upserts on **`endpoint`** (reassigning `user_id` & `session_version` and resetting `failure_count = 0`).
  - `POST /api/push/unsubscribe`, `GET /api/push/subscriptions`, `DELETE /api/push/subscriptions/[id]`, `POST /api/push/test` (rate-limited per user via `RATE_LIMIT_POLICIES.pushTestUser`, e.g. 5/15m).
  - Refactored `runCronTick` in `ntfy-dispatcher.ts`:
    - Stamps `system_state.last_cron_tick_at = nowIso` on every tick.
    - Daily prune ALSO deletes expired `password_reset_tokens` (`expires_at < now - 24h`) and old `user_notifications` (`created_at < now - 90d`).
    - Loads candidate users via **two parallel PostgREST queries merged by `user_id`**: (a) active `app_settings` rows with `ntfy_topic_url IS NOT NULL`, and (b) distinct `user_id`s from `push_subscriptions` (fetching their `app_settings` + `users.session_version` + `users.is_active = true`).
    - **Before** evaluating eligibility or calling `tryClaimDispatch`: filters `push_subscriptions` by `sub.session_version === user.session_version` and prunes any older rows!
    - Computes explicit per-channel flags (`sendPeriodViaPush`, `sendPeriodViaNtfy`, `sendBackupViaPush`, `sendBackupViaNtfy`) so Web-Push-only users (with `ntfy_topic_url = null`, `ntfy_master_enabled = false`) receive all period reminders, nightly digests, and backup nudges cleanly!
    - Marks `dispatch_status = 'sent'` if `>= 1` delivery across channels succeeded, `'failed'` only if all attempted deliveries failed; deletes `404`/`410` subscriptions immediately, increments `failure_count` on other errors (auto-pruning when `failure_count >= 10`), and resets `failure_count = 0` + updates `last_used_at` on success.
    - Omits `badgeCount` from push payload when `settings.app_badge_mode === 'off'`; when `app_badge_mode === 'open_qadaa'`, runs a dedicated lightweight count query for open Qadaa items (instead of the 4-day window) so `badgeCount` is never undercounted, and loads today's state if needed on `backup_nudge`.
  - `public/sw.js`:
    - `push` listener: inside `event.waitUntil(...)`, safely parses JSON payload (falling back to generic Arabic title/body on malformed JSON), ALWAYS calls `self.registration.showNotification(...)` (iOS Safari mandate), uses `/icons/icon-192.png` + `/icons/badge-96.png`, and wraps `navigator.setAppBadge?.(data.badgeCount).catch(() => {})` only when `typeof data.badgeCount === 'number'`.
    - `notificationclick` listener: validates target URL resolves to `self.location.origin` (same-origin guard), focuses existing window + `try { await client.navigate(targetUrl) } catch { await clients.openWindow(targetUrl) }` (iOS fallback).
    - Keeps all `/api/*` paths strictly NetworkOnly.
  - `public/manifest.webmanifest`: adds `shortcuts` («الآن», «أعمال اليوم», «القضاء») and `icon-maskable-512.png` (`purpose: "maskable"`).

- [ ] **Step 1: Generate valid PNGs `public/icons/icon-maskable-512.png` and `public/icons/badge-96.png` matching *Al-Mizan Al-Ma'dani* teal `#0F5257`**
- [ ] **Step 2: Write failing tests `tests/server/web-push-service.test.ts` and extend `tests/server/ntfy-dispatcher.test.ts`**
- [ ] **Step 3: Implement `web-push-service.ts`, `/api/push/*` routes, refactor `ntfy-dispatcher.ts`, update `public/sw.js` & `public/manifest.webmanifest`**
- [ ] **Step 4: Verify**
  - Run: `npx vitest run tests/server/web-push-service.test.ts tests/server/ntfy-dispatcher.test.ts` → PASS.

---

### Task 6: Client Data Layer (`workspace_epoch`), `MohasbaProvider` & Upgraded `AuthGate`

**Files:**
- Modify: `src/client/db/idb.ts`
- Modify: `src/client/sync/outbox-engine.ts`
- Modify: `src/client/store/mohasba-provider.tsx`
- Modify: `src/client/components/auth-gate.tsx`
- Test: `tests/client/outbox-epoch.test.ts`

**Interfaces:**
- Consumes: Task 2 (`APP_VERSION`, `AppBadgeMode`, `computeAppBadgeCount`), Task 3 (`/api/auth/*`, `409 WORKSPACE_EPOCH_MISMATCH`), Task 4 (`/api/notifications*`, `/api/owner/*`), Task 5 (`/api/push/*`).
- Produces:
  - `idb.ts`: adds `'workspace_epoch'` (`number | null`) to `MetaKey` / `MetaValueMap`.
  - `outbox-engine.ts`: sends `expected_workspace_epoch` in `POST /api/sync`; on `409 WORKSPACE_EPOCH_MISMATCH`, leaves 100% of outbox rows intact and returns `{ ok: false, reason: 'workspace_epoch_mismatch', serverWorkspaceEpoch }`; exposes `setLocalWorkspaceEpoch(epoch)` and `clearOutboxForEpochRefresh()`.
  - `mohasba-provider.tsx`:
    - **Bootstrap-vs-Outbox Epoch Guard:** Before applying `/api/bootstrap` data to IDB, check `localEpoch` and `outboxCount`. If `localEpoch !== null && bootstrapData.settings.workspace_epoch !== localEpoch && outboxCount > 0`, DO NOT overwrite IDB or `localEpoch` — immediately raise `epochMismatch` (`EpochMismatchDialog`) so `buildOfflineExport()` preserves the full pre-reset workspace + pending outbox!
    - Pauses background outbox flush during multi-chunk import & workspace reset; sends `bump_workspace_epoch: true` on Chunk 1 and immediately saves returned `workspace_epoch` to IDB.
    - Post-bootstrap push hygiene: when `webPushConfigured && settings.web_push_enabled` and `registration.pushManager.getSubscription()` exists, silently re-upserts it; when `!settings.web_push_enabled` (and on client `signOut()`), calls `sub.unsubscribe()` locally if a browser subscription exists (closing shared-browser cross-user leak!).
    - Sends current browser `push_endpoint` on `signOut()`, `signOutAllDevices()`, and `changePassword()`.
    - Exposes `appVersion`, `webPushConfigured`, `epochMismatch`, `resolveEpochMismatch(exportFirst: boolean)` (using `buildOfflineExport()` from local IDB when `exportFirst === true`!), `bellData` (`notifications`, `announcements`, `unreadCount`, `refreshBell`, `markBellRead`, `dismissAnnouncement`, `markAllBellRead`), `markChangelogSeen(version)`, `updateProfile(displayName)`, `signOutAllDevices()`, `unlinkGoogle()`, `completeGoogleSignup(...)`, `resetPasswordWithToken(...)`.
    - Live `useEffect` calling `navigator.setAppBadge` / `navigator.clearAppBadge` via `computeAppBadgeCount`.
  - `auth-gate.tsx`:
    - Loads `/api/auth/config` on mount; keeps Sign-In tab always permitting Password + Google (when `google_enabled`); adapts Register tab to `registration_mode` (`closed` / `invite_only` / `open`) and `allowed_auth_methods`.
    - Handles `/?invite=CODE` (pre-fills invite code on Register tab & passes to Google signup), `/?google_signup=1` (fetches `/api/auth/google/pending` for 1-step Display Name + `@username` + optional Invite Code), `/#reset_token=...&user=...` (immediately scrubs URL fragment with `history.replaceState` and shows Set New Password form), and `/?auth_error=...`.

- [ ] **Step 1: Write failing test `tests/client/outbox-epoch.test.ts`**
- [ ] **Step 2: Implement `idb.ts`, `outbox-engine.ts`, `mohasba-provider.tsx`, and `auth-gate.tsx`**
- [ ] **Step 3: Verify**
  - Run: `npx vitest run tests/client/outbox-epoch.test.ts tests/client/outbox-engine.test.ts` → PASS.

---

### Task 7: Frontend UI — Bell Inbox, `What's New`, Announcements, Account/Owner Settings & Web Push UI

**Files:**
- Create: `src/client/components/bell-inbox.tsx`
- Create: `src/client/components/whats-new-modal.tsx`
- Create: `src/client/components/announcement-banner.tsx`
- Create: `src/client/components/epoch-mismatch-dialog.tsx`
- Create: `src/client/components/settings/account-security-section.tsx`
- Create: `src/client/components/settings/owner-panel-section.tsx`
- Create: `src/app/ux-v21.css`
- Modify: `src/client/components/icons.tsx`
- Modify: `src/client/components/app-shell.tsx`
- Modify: `src/client/components/settings/ntfy-section.tsx`
- Modify: `src/client/components/settings/general-section.tsx`
- Modify: `src/client/components/settings/backup-audit-section.tsx`
- Modify: `src/client/components/views/settings-view.tsx`
- Modify: `src/app/layout.tsx`

**Interfaces:**
- Consumes: Task 2 (`CHANGELOG_RELEASES`, `APP_VERSION`, `shouldShowWhatsNewModal`, `hasUnreadChangelog`), Task 6 (`useMohasba()` extended hooks).
- UI Specs:
  - **Bell Inbox (`bell-inbox.tsx`):** Single calm Bell icon (`🔔`) in header beside Sync/Theme with subtle dot when unread > 0 or unread changelog exists; Desktop popover / Mobile bottom-sheet with 2 tabs: **(1) «الإشعارات»** (Owner Announcements + Security/System notifications, mark read / mark all read) and **(2) «ما الجديد»** (current version header `v2.1.0` + simplified summary per release + «عرض التفاصيل الكاملة» expanding `✨ جديد` · `⚡ تحسين` · `🛠️ إصلاح` with direct deep-link CTAs).
  - **`What's New` Modal (`whats-new-modal.tsx`):** Calm 1-time modal shown ONLY when `shouldShowWhatsNewModal(...) === true` (never during Onboarding/Tutorial, never for `patch`); shows top highlights + «عرض التفاصيل الكاملة» (opens Bell Inbox on «ما الجديد») + «تمام» (persists `last_seen_changelog_version`).
  - **Announcement Banner & Modal (`announcement-banner.tsx`):** Renders active undismissed `banner` announcements cleanly above workspace and active undismissed `modal` announcements once per user (never colliding with Onboarding/Tutorial).
  - **`EpochMismatchDialog` (`epoch-mismatch-dialog.tsx`):** Non-destructive modal with «تصدير التعديلات المعلّقة (JSON) ثم تحديث الجدول» (local IDB export) and «تجاهل التعديلات القديمة وتحديث الجدول الآن».
  - **Modal Priority Queue in `app-shell.tsx`:** Gate overlays behind one strict priority order so modals never collide on page load: `EpochMismatchDialog` > `Onboarding / Tutorial` > `Announcement Modal` > `What's New Modal`.
  - **Settings Split (`settings-view.tsx`):**
    - Adds **«الحساب والأمان»** (`account`) tab inside `النظام`: edit `display_name`, Google Link (`POST /api/auth/google/link-start`) / Unlink (disabled with explanation when `!has_password`), handles & scrubs `?google_linked=1` and `?google_error=...` feedback banners, Change or Set Initial Password, Sign Out, Sign Out All Other Devices.
    - Adds **«إدارة السيرفر»** (`owner`) tab visible ONLY when `currentUser.is_owner === true`: (1) Server Health Card (4 KPIs: total users, active 7d, push devices, last Cron), (2) Registration Policy (`مغلق` / `بدعوة فقط` / `مفتوح` + optional `max_users` + `allowed_auth_methods`), (3) Invite Codes & Direct Invite Links (`/?invite=CODE`) with usage details, (4) Friend Accounts Admin Cards (strictly administrative metadata + 30-min Reset Link generator + Force Sign-Out All + Suspend/Reactivate + Safe Username Fix + Confirm-to-Delete), (5) Announcements Manager (`bell_only` / `banner` / `modal`).
    - Upgrades **`ntfy-section.tsx` («التنبيهات»):** Primary **Web Push** card at top (1-click toggle, subscribed devices list + delete, «إرسال إشعار تجريبي», automatic iOS Safari non-standalone A2HS guide) + collapsible **«قناة بديلة متقدمة (ntfy)»** card below with independent toggle.
    - Adds **«عدّاد أيقونة التطبيق (`App Badge`)»** 4-mode selector in `general-section.tsx` + clean **Version Footer (`v2.1.0`)** in `settings-view.tsx` with «سجل التحديثات» & «التحقق من وجود تحديث».
    - Supports `?view=settings&section=account|ntfy|owner|general` deep-linking from Bell/Changelog/OAuth callbacks.

- [ ] **Step 1: Build `bell-inbox.tsx`, `whats-new-modal.tsx`, `announcement-banner.tsx`, `epoch-mismatch-dialog.tsx`, `ux-v21.css`, and new icons**
- [ ] **Step 2: Build `account-security-section.tsx`, `owner-panel-section.tsx`, and update `ntfy-section.tsx`, `general-section.tsx`, `backup-audit-section.tsx`, `settings-view.tsx`, `app-shell.tsx`, `layout.tsx`**
- [ ] **Step 3: Verify**
  - Run: `npm run typecheck && npm run lint` → 0 errors, 0 warnings.

---

### Task 8: Full Verification, Visual QA (Desktop `1440px` + Mobile `360px`), 2 Sequential `gemini-4-neon-high` Reviews & Docs Sync

**Files:**
- Modify: `docs/project-state.md`, `README.md`
- Test: Full check suite + Playwright Visual QA + 2 Sequential `gemini-4-neon-high` Final Code Reviews

- [ ] **Step 1: Run `npm run typecheck`, `npm run lint`, `npm run test:unit`, and `npm run build` — verify 0 errors, 0 warnings, 100% unit pass, clean standalone build + `sw-manifest.json`**
- [ ] **Step 2: Run Playwright Visual QA on Desktop (`1440x900`) & Mobile (`360x800`) (Light & Dark themes) covering AuthGate, Bell Inbox (both tabs + detailed changelog), What's New modal, Account & Security, Owner Panel, Unified Web Push + ntfy, App Badge setting, and Version footer; delegate screenshot inspection to a read-only subagent returning text-only findings; fix any visual/overflow/RTL/tap-target defects**
- [ ] **Step 3: Run 2 Strictly Sequential `gemini-4-neon-high` Final Code Review Passes (`v21-code-neon-1` → fix & re-verify → `v21-code-neon-2` → fix & re-verify)**
- [ ] **Step 4: Sync `docs/project-state.md` & `README.md`, commit cleanly, and hand off exact SQL (`0008`) + Google OAuth + VAPID `.env` steps for Staging & Production dual deploy.**
