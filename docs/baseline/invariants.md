# Architectural Invariants & Protected Paths (Baseline `v2.1.9`)

Any change violating these invariants or touching the protected paths below requires **Lane 3 (Architectural Evolution)** review (Mini-RFC `design.md`, targeted Stage 4/5/6 re-entry, Auto-OCD when forked, Adaptive Saturation `gemini-4-neon-high` + `Opus 5.5` review, and an immutable ADR).

---

## 1. Non-Negotiable Architectural & Security Invariants

1. **One-Way Dependency Boundaries & Domain Purity:**
   - `src/domain/*` MUST stay 100% pure TypeScript — zero imports from `react`, `next/*`, `@supabase/*`, DOM globals, or Node-only APIs — so Web (Next.js), Desktop (Tauri), and Android (Capacitor) share one deterministic source of truth.
   - `src/client/*` MUST NEVER import `src/server/*`.
   - Business formulas (prayer windows, 5-state availability, parent `Period` `active_from`/`archived_at` bounds, sync conflict precedence, scoring, Qadaa rules, Hijri White Days) MUST live once in `src/domain/*` — never duplicated in client/server/native wrappers.
2. **Server-Only Database & Default-Deny RLS:**
   - The browser and future native clients NEVER talk directly to Supabase; zero `NEXT_PUBLIC_SUPABASE_*` keys.
   - All 18 PostgreSQL tables keep default-deny RLS (`anon` & `authenticated` get `401/403` / `42501`).
   - All 21 atomic PostgreSQL RPCs MUST use `SECURITY INVOKER` + `SET search_path = ''` + `REVOKE ALL FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE TO service_role`.
   - Every user-owned row is tenant-isolated via `user_id` and composite `(user_id, ...)` foreign keys; Owner Panel endpoints MUST structurally exclude friends' deeds, logs, notes, and `ntfy` plaintext.
3. **Auth, Session, CSRF & SSRF Integrity:**
   - Session cookies (`mohasba_session`) are HMAC-SHA256 `v2` (`HttpOnly; Secure; SameSite=Lax`) validated against live `users.session_version` and `users.is_active`; password changes, recovery resets, and `signout-all` MUST atomically increment `session_version` and prune older `push_subscriptions`.
   - Web Cookie Mode MUST enforce same-origin CSRF (`verifyCsrf`); any future native Bearer token mode (`v2.2+`) MUST isolate CORS explicitly without `Access-Control-Allow-Credentials` and ignore cookies on cross-origin requests.
   - Sensitive operations for Google-only accounts require fresh 10-minute Google re-auth; password-bearing accounts require `current_password` (never Google re-auth bypass).
   - Outbound notification fetches (`Web Push`, `ntfy`) MUST pass through the non-blocking `c-ares` DNS-pinned SSRF guard (`src/server/security/ssrf.ts`).
   - Startup `src/instrumentation.ts` MUST fail fast in production if `SESSION_SECRET` (`>= 32` chars) is missing.
4. **Offline-First Sync & `workspace_epoch` Safety:**
   - Client outbox mutations use frozen-on-send `mutation_id`, causal `parent_mutation_id`, integer `row_version`, Web Locks cross-tab drain serialization, UTF-8 payload caps (`<= 180 KiB` sync, `<= 340 KiB` import), and server-side deterministic `(action_id, log_date)` lock ordering.
   - `commit_sync_batch` holds `FOR SHARE` on `app_settings` and rejects stale `workspace_epoch` writes so offline devices cannot overwrite a reset or restored workspace.
   - Delta bootstrap watermark (`last_bootstrap_at`) MUST remain separate from UI display timestamp (`last_synced_at`), and delta pulls MUST reject epoch upgrades (`epoch_requires_full_bootstrap`).
   - Schema-critical mutations (`delete*`, `batchUpdateActions`, `updateTargetVersion`, `updatePeriod` with `active_from`/`archived_at`) MUST drain outbox (`drainBeforeCrud()`) and await real HTTP responses (`optimistic: false`).
5. **Single Official Server Runtime & Dual-Environment Deploy Hygiene:**
   - Official server target is **Oracle / Linux VPS Docker (`node:22-alpine`, `output: 'standalone'`)** — NO Vercel, NO Cloudflare Workers (`workerd`) server target, NO external Auth SaaS (Clerk/Supabase Auth), NO Redis/Kafka/MCP bloat.
   - Every code or migration change MUST deploy sequentially to BOTH Staging (`test.medolingo.me` / `mohasba-test`) and Production (`mohasba.medolingo.me` / `Mohasba`); NEVER run destructive resets (`resetTestDb()`) against shared live staging/production databases without explicit user approval.
   - Public OSS repo MUST NEVER track `_archive_v1_sheets/`, `.env*` secrets, `public/sw.js`, `public/sw-manifest.json`, personal IPs, or backup dumps.
6. **UI, Accessibility, Religious Audio & Anti-Monolith Guardrails:**
   - Dual Desktop (`1440px` / `125% DPI`) and Mobile (`360px @ 130%` font scale, `>= 44px` tap targets, `0px` horizontal overflow) parity + WCAG AA contrast in Light & Dark modes.
   - **Zero music or melodic audio** in any notification, celebration, or future native alarm (natural non-musical sounds only).
   - Cohesive modules target `200–450` LOC (`600` LOC soft cap, `900` LOC hard cap for new/refactored `.ts`/`.tsx` files; extract before appending to files `> 600` LOC).

---

## 2. Additional Protected Globs (Additive to Built-In SFS Tripwires)

Built-in SFS tripwires already protect `supabase/migrations/**`, `**/auth/**`, `src/app/api/**/route.{ts,js}`, `next.config.*`, `vite.config.*`, `src-tauri/**`, `android/**`, `ios/**`, and `capacitor.config.*`. The project-specific globs below protect Mohasba's remaining security, sync, tenant-isolation, PWA, and container boundaries:

```sfs-globs
# Auth, session cookies, PBKDF2, CSRF, rate limits & SSRF boundaries
src/server/access/**
src/server/security/**
src/server/db/supabase.ts
src/server/services/auth-service.ts
src/server/services/oauth/**
src/server/services/google-oauth.ts
src/server/services/recovery-codes.ts
src/server/services/owner/**
src/server/services/owner-service.ts

# Live sync orchestration & offline-first outbox / IndexedDB schema
src/server/services/sync-service.ts
src/client/sync/**
src/client/db/idb.ts

# Deterministic conflict-resolution & prayer/rollover domain core
src/domain/conflict.ts
src/domain/prayer-engine.ts

# Service Worker caching/push lifecycle & production container topology
scripts/sw.template.js
Dockerfile
docker-compose.yml
src/instrumentation.ts
```
