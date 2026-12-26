# AGENTS.md — Mohasba Tracker v2 (`جدول المحاسبة`)

Engineering, governance, release pipeline, and Git workflow rules for AI coding agents working in this repository.

---

## 1. Project Identity & Authoritative Specs

Mohasba Tracker v2 (`جدول المحاسبة`) is an **Open-Source, Self-Hostable, Offline-First Arabic RTL PWA, Native Desktop App (`Tauri v2` + Linux Nix packaging), and Native Android App (`Capacitor 8` + `Jetpack Glance` Widgets + Optional Silent FCM)** — sharing one Vite 7 static native bundle — built with **Next.js 16 (App Router, React 19, TypeScript)** + **Self-Hosted PostgreSQL 17 + PostgREST v12.2.3 (or Supabase Cloud PostgreSQL 17, Server-Only HTTP)**, designed for `<3s` street logging after prayer and a high-density desktop weekly accountability ledger.

Always read the **live Post-MVP baseline docs** first before making architectural, schema, native, or UI decisions:
1. `docs/baseline/system-map.md` — Verified current runtime topology, layered modules, and persistence inventory (`v2.6.1` baseline: 25 tables, 37 `SECURITY INVOKER` functions / 35 atomic RPCs, self-hosted PG17 + PostgREST v12.2.3 via `POSTGREST_DIRECT_MODE`, SSE `2500` cap + optional FCM realtime, Web-only Turnstile, Two-Way In-App Feedback + Owner Inbox + Live Runtime Controls, Analytics v2 + Weekly Muhasabah + One-Glance Multi-Week Export Studio + 2-Step AI Smart Import, GFS `rclone`+`age` backups, Tauri v2 Desktop + Nix, Capacitor 8 Android + reactive `WidgetUiStateHub`, automated structured GitHub release notes in `docs/releases/v*.md`).
2. `docs/baseline/invariants.md` — Non-negotiable security, sync, realtime, Maghrib rollover, self-host DB, Turnstile, feedback, analytics/export privacy, AI import, live owner policy, native, desktop, Android, and UI invariants + SFS protected path globs.
3. `docs/baseline/adrs/` — Immutable architectural decision records (`ADR-000` through `ADR-012` v2.6.1 Unified Portal Modals, Narrow-Mobile Ergonomics, One-Glance Multi-Week Export Studio, Onboarding Profile Step, User-Facing Changelogs & Automated GitHub Release Notes).
4. `docs/project-state.md` & `docs/07-roadmap.md` — Active `/start-from-scratch` Post-MVP state and upcoming roadmap (`v2.7` Scoped Accountability Sharing & Quiet Friend Challenges).

Foundational product & design specs (original MVP reference):
- `docs/00-discovery-qa.md` & `docs/01-requirements.md` — Product scope, Islamic day rollover, 5-state lifecycle, Qadaa, Target Evolution, and Analytics.
- `docs/02-ux-design-system.md` & `docs/02b-anti-ai-slop-guide.md` — *Al-Mizan Al-Ma'dani* design tokens, Section 6 UI polish rules, and strict Anti-AI-Slop constraints.
- `docs/03-architecture.md`, `docs/04-data-and-security.md`, & `docs/04b-sql-vs-app-best-practices.md` — Modular Monolith principles, Offline Sync, and SQL-vs-App boundaries.

---

## 2. Post-MVP Governance (`/start-from-scratch`) & Right-Sized Architecture

- The project is in **Post-MVP Governed Evolution** (`docs/baseline/`). Route new work through the appropriate `/start-from-scratch` lane (`sfs_start_track` -> `sfs_log_evidence` -> `sfs_archive_track` -> `sfs_promote_baseline` when baseline changes), and sync meaningful architecture/invariant changes back into `docs/baseline/` in the same commit.
- Keep architecture **moderate and right-sized** for a self-hosted personal / invite-only friend-group open-source app:
  - **Lightweight Multi-User & Native Auth (`v2.1` + `v2.2`):** Simple `users` table (`username + PBKDF2-SHA256 + session_version`), optional invite-gated Google OAuth 2.0 (Web Cookie + Server-Mediated Native PKCE via `oauth_native_flows`), per-device Bearer tokens (`device_tokens`, OS Keyring storage on Desktop), `426 CLIENT_UPDATE_REQUIRED` native version floor, and Owner Panel (`OWNER_USERNAME`). **NO** Supabase Auth, Clerk, RBAC, or billing/SaaS bloat.
  - **NO** Redis, Kafka, microservices, or third-party sync SaaS.
  - **NO** Vercel or Cloudflare Workers (`workerd`) server targets — Single Official Self-Hosting Server Target is **Oracle / Linux VPS Docker (`output: 'standalone'`, `node:22-alpine`) + Caddy / optional `cloudflared` tunnel**.

---

## 3. Architectural Non-Negotiables

- **One-Way Dependency Boundaries:**
  - `src/domain/*` MUST stay 100% pure TypeScript (zero imports from `react`, `next/*`, `@supabase/*`, DOM, or Node-only APIs) so Web, Desktop (`Tauri`), and Android (`Capacitor`) share one source of truth.
  - `src/client/*` MUST NEVER import `src/server/*` or `next/*` (ESLint-enforced for Vite static native builds).
- **Unified Transport & Auth Isolation:**
  - All client HTTP requests MUST go through `apiFetch` / `apiFetchJson` (`src/client/api/api-client.ts`) — never raw `fetchWithTimeout`.
  - Native Bearer tokens MUST NEVER be stored in `localStorage` or `IndexedDB` (OS Keyring on Desktop; hardware `AndroidKeyStore` AES-256-GCM on Android; fail-closed in-memory fallback only).
  - Browser & native clients NEVER talk directly to PostgreSQL/PostgREST/Supabase; zero `NEXT_PUBLIC_SUPABASE_*` keys; all 25 Postgres tables keep default-deny RLS and all 37 `public` functions (35 atomic RPCs) stay `service_role`-only (`SECURITY INVOKER` + `SET search_path = ''`, verified by `scripts/verify-selfhost-db.sh`).
- **Tauri v2 Desktop Security & Offline Scheduler (`src-tauri/` + `nix/`):**
  - Keep least-privilege split capabilities (`main` vs `alarm-popup`), per-origin OS Keyring isolation, Rust-authoritative offline alarm daemon + `rodio` natural audio, Ed25519 signed updater overlay strictly in `src-tauri/tauri.release.conf.json`, and pure-source Linux Nix packaging in `flake.nix` / `nix/package.nix`.
- **`ntfy` Permanently Retired (`v2.5.0+`):**
  - Do NOT reintroduce `ntfy` endpoints, columns, or UI. Server-side reminders use Web Push (`VAPID`), real-time cross-device updates use SSE (`/api/realtime/stream`) + optional zero-PII FCM (`fcm-sender.ts`), and legacy `ntfy_*` keys in old backups/PATCH payloads remain silently stripped.
- **UI, Accessibility & Audio:**
  - Enforce `docs/02b-anti-ai-slop-guide.md`, `docs/02-ux-design-system.md` §6, Dual Desktop (`1440px @ 125% DPI`) + Mobile (`360px @ 130%` font scale, `>= 44px` tap targets, `0px` horizontal overflow) parity, and **zero music / melodic audio**.
- **Anti-Monolith & Modularity Guardrail:**
  - Keep cohesive source modules around **200–450 LOC** (**soft cap: `600` LOC**, **hard cap: `900` LOC** for new/refactored `.ts`/`.tsx` files, excluding static i18n/template dictionaries and immutable SQL migrations).
  - Never append a new section, modal, workflow, or state domain into an existing file already over `600` LOC — extract a focused sub-component, hook, or service module instead.
  - Keep all business formulas, score weights, eligibility predicates, and adaptation rules **single-source-of-truth in `src/domain/*`** — never duplicate domain math in `src/client/*`, `src/server/*`, or Rust wrappers.
- **Safe Verification Commands (Never Wipe Live Staging DB):**
  - Typecheck & Lint: `npx tsc --noEmit`, `npm run typecheck:native`, `npx eslint src` (do not run unscoped `eslint .` over `src-tauri/target/`).
  - Unit & Build: `npm run test:unit` (safe; runs `tests/domain`, `tests/client`, `tests/server` without touching Supabase), `npm run build`, `npm run build:native`.
  - Rust Desktop (run sequentially in `src-tauri/` to avoid build-dir lock contention): `cargo test` then `cargo clippy --all-targets -- -D warnings`.

---

## 4. Git Workflow, Automatic Release Tagging & Dual-Environment Deploy

### Remote & SSH Push Setup
- **Repository:** Public Open-Source GitHub repo (`AhmedYasser332/Mohasba`).
- **SSH Remote Alias:** Always push via the configured SSH host alias:
  ```bash
  git remote set-url origin git@github-ahmedyasser332:AhmedYasser332/Mohasba.git
  git push -u origin main
  ```
  *(Uses the local `~/.ssh/config` `Host github-ahmedyasser332` entry — never store tokens, private keys, or personal server IPs in repo files.)*

### Standard Release Commit, Push & Automatic Unified Release Tagging
Whenever a versioned release (`vX.Y.Z`) is finalized and merged to `main`, execute the full release handoff automatically — **do NOT pause to ask permission before tagging and triggering GitHub Actions**:
1. **5-Way Version Parity:** Verify exact identical `X.Y.Z` across `package.json`, `src/domain/changelog.ts` (`APP_VERSION`), `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (+ `Cargo.lock`), and `android/app/build.gradle` (`versionName` + `versionCode = major*10000 + minor*100 + patch`).
2. **Baseline & Repo Hygiene:** Sync `docs/baseline/*` (and `README.md` if user-facing) and verify `git status` has **ZERO** private/ignored files or secrets staged.
3. **Commit & Push `main`:** Create a clear, scoped commit and push to `origin main`.
4. **Auto-Tag & Trigger Unified Release CI:** Immediately create and push the matching SemVer tag (`git tag vX.Y.Z` -> `git push origin vX.Y.Z`) to trigger `.github/workflows/desktop-release.yml` (builds signed Windows NSIS, Linux AppImage/deb, and dual-flavor Android APKs into a Draft GitHub Release, then automatically verifies required signed assets, `latest.json`, `android-latest.json`, and the `aapt2` permission matrix before publishing as `latest`).
   - Never force-move or overwrite an already published release tag — always bump the patch version (`vX.Y.(Z+1)`) for subsequent fixes.

### Dual-Environment Deployment & Staging Data Protection
- Every code or database migration change MUST be applied and deployed sequentially to **BOTH** the companion staging/test instance (`COMPOSE_PROJECT_NAME=mohasba-stg` at `/srv/mohasba-test`) AND the primary production instance (`COMPOSE_PROJECT_NAME=mohasba-prod` at `/srv/mohasba`) using `scripts/apply-migration.sh` + `scripts/verify-selfhost-db.sh` so both self-hosted PG17 + PostgREST + Next.js stacks stay strictly in sync.
- Once the staging/test instance is handed over for shared live testing, **NEVER** run destructive resets, wipes, or DB-backed test/E2E suites (`tests/api`, `tests/db`, `resetTestDb()`) against that database without explicit user confirmation.

### Public Open-Source Hygiene (Strict Pre-Commit Check)
- **NEVER** commit or push:
  - `_archive_v1_sheets/` (contains personal v1 spreadsheets/seeds),
  - `*.rar`, `*.zip`, `*.xlsx`, or personal backup files,
  - `.env` or `.env.local` (only `.env.example` with placeholder values may be tracked),
  - Generated Service Worker outputs (`public/sw.js`, `public/sw-manifest.json`),
  - Real `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SECRET`, `CRON_SECRET`, `INVITE_CODE`, `FCM_PRIVATE_KEY`, `google-services.json`, `firebase-adminsdk.json`, `*.jks`, user passwords, signing private keys, personal server IPs, or SSH keys.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
