# System Map — Mohasba Tracker v2 (`جدول المحاسبة`, Baseline `v2.1.9`)

- **Project:** Mohasba Tracker v2 (`جدول المحاسبة`) — Open-Source, Self-Hostable, Offline-First Arabic RTL PWA for personal & invite-only friend-group daily Islamic worship and habit accountability.
- **Baseline Version & Commit:** `v2.1.9` (`796169f`)
- **Baseline Status:** Confirmed Post-MVP Baseline (`2026-12-13`)
- **Authoritative Pre-Baseline Specs:** [docs/00-discovery-qa.md](../00-discovery-qa.md), [docs/01-requirements.md](../01-requirements.md), [docs/02-ux-design-system.md](../02-ux-design-system.md), [docs/02b-anti-ai-slop-guide.md](../02b-anti-ai-slop-guide.md), [docs/03-architecture.md](../03-architecture.md), [docs/04-data-and-security.md](../04-data-and-security.md), [docs/04b-sql-vs-app-best-practices.md](../04b-sql-vs-app-best-practices.md), [docs/07-roadmap.md](../07-roadmap.md), and [docs/project-state.legacy.md](../project-state.legacy.md).

---

## 1. Runtime & Deployment Topology

| Layer | Technology & Verified Files | Runtime Boundary |
| --- | --- | --- |
| **Web Application & API** | Next.js `16.4.6` (App Router, `output: 'standalone'`), React `19`, TypeScript `5.7`, Tailwind CSS v4 (`next.config.ts`, `src/instrumentation.ts`) | Single official server runtime: **Node.js 22 (`node:22-alpine`) Docker** (`Dockerfile`, `docker-compose.yml`, non-root `nextjs:1001`, `1024m` mem limit, `256` pids limit) |
| **Reverse Proxy & TLS** | Caddy (automatic Let's Encrypt HTTPS, strips untrusted `CF-Connecting-IP`, enforces `X-Forwarded-For`) or optional `cloudflared` tunnel profile | Strict security headers in `next.config.ts` (CSP, `X-Frame-Options: DENY`, `Permissions-Policy: geolocation=(self)`, production HSTS, `no-store` on SW/manifest & API routes) |
| **Database** | Supabase PostgreSQL `17.12` (18 default-deny RLS tables, 21 `service_role`-only atomic RPCs across `supabase/migrations/0001_init.sql`–`0013_v216_security_rpc_hardening.sql`) | **Server-only HTTP via `SUPABASE_SERVICE_ROLE_KEY`** (`src/server/db/supabase.ts`). Zero browser-to-Supabase access; zero `NEXT_PUBLIC_SUPABASE_*` env vars |
| **Offline Client Storage & SW** | IndexedDB (`mohasba-db` v1 via `idb` in `src/client/db/idb.ts`), `OutboxEngine` (`src/client/sync/outbox/*`), template-stamped Service Worker (`scripts/sw.template.js` + `scripts/generate-sw-manifest.mjs` -> `public/sw.js` & `public/sw-manifest.json`, `26` precached shell assets) | Local-first offline boot, Web Locks cross-tab drain serialization, `1.5s` navigation timeout fallback, runtime chunk caching |
| **Scheduled Ops & Backups** | Host `crontab` (`deploy/crontab.example`): 10-minute `POST /api/cron/tick` (Bearer `CRON_SECRET`) + weekly encrypted `pg_dump 17.12` + `age` (`scripts/backup-supabase.sh`) | Cron lease serialized in DB (`claim_cron_lease_atomic` / `release_cron_lease_atomic`), fail-closed `503` on lease RPC errors |
| **Live Dual Environments** | **Staging:** `https://test.medolingo.me` (`/srv/mohasba-test`, `mohasba-test-app:3001`, Supabase `mohasba-test`) · **Production:** `https://mohasba.medolingo.me` (`/srv/mohasba`, `mohasba-app:3000`, Supabase `Mohasba`) | Both environments stay strictly in sync on every code/migration deploy; shared staging data is protected against unapproved resets |

---

## 2. Layered Modular Monolith Architecture

Strict one-way dependency flow (`src/domain/*` ← `src/server/*` and `src/domain/*` ← `src/client/*`; `src/client/*` never imports `src/server/*`; `src/domain/*` has zero React/Next/Supabase/DOM/Node imports). All qualifying source modules (after Waves 1–3 decomposition) are strictly under the `900` LOC hard cap (target `200–450` LOC, soft cap `600` LOC), with `ntfy-section.tsx` (`1,860` LOC) intentionally retained untouched until native apps retire `ntfy` in `v2.5`, and `templates.ts` (`1,364` LOC) excluded as a static template dictionary.

### A. Pure Domain Core (`src/domain/` — 26 files)
- **Prayer & Islamic Calendar:** `prayer-engine.ts` (`adhan` local calculation, `128`-entry LRU cache, `±65°` high-latitude fallback, `FAJR` vs `MIDNIGHT` day rollover, prayer-anchored & `FIXED_TIME` cross-midnight DST windows), `hijri.ts` (Umm al-Qura `Intl.DateTimeFormat` with `resolvedOptions().calendar` Islamic guard + White Days `13–15` detection excluding Ramadan & `13` Dhul-Hijjah).
- **5-State Lifecycle & Availability:** `lifecycle.ts` + `lifecycle/{lifecycle-types,lifecycle-availability,lifecycle-mutation,lifecycle-expiration,lifecycle-planners}.ts` — `DONE`, `MISSED`, `QADAA`, `PERCENT`, `DISABLED`, `UNLOGGED_EXPIRED`, `INACTIVE` (enforcing both action AND parent `Period` `active_from`/`archived_at` bounds, single-appearance multi-period binding, versioned effective-from disabled days, Normal Day / Excuse Day / Defer-to-Qadaa bulk planners).
- **Sync, Qadaa, Targets & Analytics:** `conflict.ts` (deterministic sync & import merge precedence), `qadaa.ts` (48h Catch-Up, pending queue, per-occurrence `qadaa_dismissed_at`), `targets.ts` (versioned Target Evolution), `analytics.ts` (single source of truth for scoring, insights & adapting targets), `completion.ts` (4-tier non-musical celebration rules), `daily-wrapup.ts`, `reminders.ts`, `badge.ts` / `badge-counts.ts`, `shortcuts.ts` (14 customizable shortcuts + reserved grid shortcuts), `auth-rules.ts`, `changelog.ts` (`APP_VERSION = '2.1.9'`), `starter-pack.ts`, `templates.ts`, `i18n/ar.ts`.

### B. Server Layer (`src/server/` + `src/app/api/` — 54 Route Handlers)
- **Access & Security:** `access/guard.ts` (`mohasba_session` HMAC-SHA256 `v2` `HttpOnly; Secure; SameSite=Lax` 180-day cookie bound to `users.session_version`, `verifyCsrf`, `guardAppRequest`, `requireOwner`, `verifyCronSecret`, per-IP/per-user hashed rate-limit buckets, trusted proxy IP extraction), `access/password.ts` (PBKDF2-SHA256 `600k` iterations with transparent rehash), `security/ssrf.ts` (non-blocking `c-ares` DNS-pinned SSRF guard), `security/ntfy-url.ts`.
- **Auth & Accounts (`services/auth/*`, `services/oauth/*`, `services/recovery-codes.ts`):** Invite-gated registration (`create_user_with_settings_atomic_v2`), optional Google OAuth 2.0 + PKCE + 10-minute re-auth cookie for Google-only sensitive operations, 8 one-time SHA-256 recovery codes, one-time owner-issued reset tokens (`consume_reset_token_and_reset_password_atomic`), `signout-all` (`session_version` rotation + stale push subscription prune), self-service account deletion (`delete_user_account_atomic`, owner-protected).
- **Sync, CRUD & Backup (`services/sync-service.ts`, `services/bootstrap-service.ts`, `services/crud/*`, `services/export-import/*`):** Per-mutation validated `/api/sync` with deterministic `(action_id, log_date)` lock ordering + `commit_sync_batch` (`FOR SHARE` `workspace_epoch` + intra-batch ABA guard), full & delta `/api/bootstrap`, streaming keyset JSON export (`/api/export`), multi-chunk atomic JSON import (`/api/import` with `target_id_remap`, `probe_import_ownership`, and per-user entity caps `50 / 250 / 1000`).
- **Owner Panel & Notifications (`services/owner/*`, `services/notifications-service.ts`, `services/cron/*`, `services/web-push-service.ts`):** Privacy-preserving Owner Panel (zero access to friends' deeds, logs, notes, or `ntfy` plaintext), unified Bell Inbox + announcements + changelog, multi-channel cron dispatcher (`Web Push` via Node `web-push` with DNS-pinned `https.Agent` + optional `ntfy`, batch-prefetched periods & 3-day recent dispatches eliminating cron N+1 storms).
- **Observability:** `observability/logger.ts` + `http/route-handler.ts` (structured JSON logs, merged-interval `dbMs`/`dbCalls`, `Server-Timing`, `X-Request-Id`, secret scrubbing).

### C. Client & PWA Layer (`src/client/` + `src/app/`)
- **State & Sync:** `MohasbaProvider` (`src/client/store/mohasba-provider.tsx` + 10 hooks) + split `MohasbaClockContext` (isolating 60s clock ticks), serialized FIFO optimistic schema queue (`4s` timeout rollback), pessimistic schema-critical CRUD (`drainBeforeCrud()`), `OutboxEngine` (`src/client/sync/outbox/*`), chunked `import-runner.ts` (`<= 340 KiB` UTF-8 chunks + `413`/`429` backoff), local client diagnostics ring buffer (`observability/debug-log.ts`).
- **UI Views & Components:** *Al-Mizan Al-Ma'dani* Light/Dark matte design system, Dual Desktop (`1440px` / `125% DPI`) + Mobile (`360px @ 130%` font scale) parity, zero music/melodic audio:
  - `AppShell` + `FloatingStatusToast`/`UndoToast` fixed toast stack (`0px` layout shift on bulk actions, `v2.1.9`).
  - `NowView` (`<3s` street logging, overlapping live windows, Full-Day mode, Remaining-Only filter, Daily Wrap-Up, RTL swipe, White Days indicators).
  - `WeekView` (Standard, One-Glance split, Mobile Whoop Cards & Compact Table, 30-step session Undo/Redo, multi-select range/fill/copy/paste, 120fps GPU crosshair, Pointer DnD, inline rename, Quick Edit & CellEditor dialogs, White Days headers).
  - `QadaaView` (48h Catch-Up triage, date-grouped Pending queue, Non-Recoverable missed archive, per-occurrence dismiss/restore).
  - `AnalyticsView`, `SettingsView` (Master-Detail with General, Rollover/Location, Periods, Actions, Notifications/Push/`ntfy`, Backup/Audit/Diagnostics, Account Security, Owner Panel), `OnboardingWizard` (4 levels including calm `level_0`), `OnboardingTutorial` (9-step spotlight), `BellInbox` & `WhatsNewModal`.
- **Native-Ready Footprint:** Only `5` `next/*` imports exist across `src/client/*` (`3` `next/dynamic`, `2` `next/link`), enabling clean Vite static-bundle extraction in `v2.2` for Tauri Desktop (`v2.3`) and Capacitor Android (`v2.4`).

---

## 3. Data Persistence Summary (18 Tables, 21 RPCs)

- **Core Workspace Tables (user-scoped via composite `(user_id, id)` FKs):** `app_settings`, `periods`, `actions`, `target_versions`, `daily_logs`, `applied_mutations`, `reminder_dispatches`, `audit_logs`.
- **Auth, Security & System Tables:** `users`, `system_state`, `unlock_rate_limits`, `invite_codes`, `password_reset_tokens`, `user_recovery_codes`, `push_subscriptions`, `announcements`, `user_notifications`, `user_announcement_reads`.
- **External Integrations:** Supabase PostgREST/RPC (server-only HTTPS), Google OAuth 2.0 (`accounts.google.com` / `oauth2.googleapis.com`, optional), Web Push endpoints (VAPID via `web-push` + SSRF-pinned `https.Agent`), `ntfy` servers (optional, slated for retirement in `v2.5` after native Desktop/Android offline alarms ship).
