# AGENTS.md — Mohasba Tracker v2 (`جدول المحاسبة`)

Engineering, governance, and Git workflow rules for AI coding agents working in this repository.

---

## 1. Project Identity & Authoritative Specs

Mohasba Tracker v2 is an **Open-Source, Self-Hostable, Offline-First PWA** (personal or invite-only small friend group sharing one DB instance) built with **Next.js (App Router, TypeScript)** + **Supabase PostgreSQL (Server-Only HTTP)**, designed for `<3s` street logging after prayer and a high-density desktop weekly accountability ledger.

Always read the authoritative specifications in `docs/` before making architectural, schema, or UI decisions:
1. `docs/project-state.md` — Current stage, approved gates, and active constraints.
2. `docs/00-discovery-qa.md` — Product scope, 3D Classification, and rejections (`Gate 1 Approved`).
3. `docs/01-requirements.md` — Islamic day rollover, 5-state lifecycle, Qadaa, Target Evolution, Analytics, and `ntfy` rules (`Gate 2 Approved`).
4. `docs/02-ux-design-system.md` & `docs/02b-anti-ai-slop-guide.md` — *Al-Mizan Al-Ma'dani* design tokens, Section 6 UI polish conditions, and strict Anti-AI-Slop rules (`Gate 3 Approved`).
5. `docs/03-architecture.md` — Modular Monolith boundaries, Offline PWA Sync, Right-Sized Access, and Hosting ADRs (`Gate 4 Approved`).
6. `docs/04-data-and-security.md` & `docs/04b-sql-vs-app-best-practices.md` — Supabase PostgreSQL 9-table DDL, 2 logic-free persistence RPCs, API contracts, Hybrid Observability, and strict SQL-vs-App boundaries (`Gate 5 Approved`).
7. `docs/05-implementation-plan.md` — 7 vertical testable slices (`Slice 0`–`Slice 6`), dual Supabase isolation (`mohasba-test` vs untouched `Mohasba`), Oracle VPS Docker + `cloudflared` Tunnel prep (`Gate 6 Approved`).

---

## 2. Strict Phase-Gate Governance (`/start-from-scratch`)

- Never cross a phase Gate or write premature artifacts (e.g., SQL DDL before Gate 4, production code before Gate 6) without explicit user authorization.
- Keep architecture **moderate and right-sized** for a self-hosted personal / invite-only friend-group open-source app:
  - **Lightweight Multi-User Accounts (`0006_multi_user_accounts.sql` + `v2.1`):** Simple `users` table (`username + PBKDF2-SHA256 password_hash + session_version`), optional **Sign in with Google** (OAuth 2.0 gated by invite code for new signups, zero external Auth SaaS), DB-backed dynamic invite codes + Owner Panel (`OWNER_USERNAME`), `user_id` composite-FK tenant isolation, and server-only `SESSION_SECRET` `v2` cookies. **NO** Supabase Auth, Clerk, RBAC, or billing/SaaS bloat.
  - **NO** Redis, Kafka, microservices, or third-party sync SaaS.
  - **NO** Vercel or Cloudflare Workers (`workerd`) server targets — Single Official Self-Hosting Target is **Oracle / Linux VPS Docker (`output: 'standalone'`, Node 20/22) + Caddy / Cloudflare Tunnel**.

---

## 3. Architectural Non-Negotiables

- **One-Way Dependency Boundaries:**
  - `src/domain/*` MUST stay 100% pure TypeScript (zero imports from `react`, `next/*`, `@supabase/*`, DOM, or Node-only APIs).
  - `src/client/*` MUST NEVER import `src/server/*`.
- **Server-Only Database Access:** Browser never talks directly to Supabase; zero `NEXT_PUBLIC_SUPABASE_*` keys; Postgres RLS stays default-deny; `commit_sync_batch` RPC explicitly revokes `EXECUTE` from `PUBLIC`, `anon`, and `authenticated`.
- **Server Runtime Standard (Docker / Node.js):** `src/server/*` targets standard **Node.js 20/22 Docker** (so battle-tested Node packages such as `web-push` are allowed), while `src/domain/*` stays 100% pure TypeScript with zero Node/DOM dependencies so Web, Desktop (`Tauri`), and Android (`Capacitor`) share it cleanly.
- **UI & Accessibility:** Enforce `docs/02b-anti-ai-slop-guide.md`, `docs/02-ux-design-system.md` §6, Dual Desktop (`1440px`) + Mobile (`360px`) parity, and **zero music / melodic audio**.
- **Anti-Monolith & Modularity Guardrail:**
  - Keep cohesive source modules around **200–450 LOC** (**soft cap: `600` LOC**, **hard cap: `900` LOC** for new/refactored `.ts`/`.tsx` files, excluding static i18n/template dictionaries and immutable SQL migrations).
  - Never append a new section, modal, workflow, or state domain into an existing file already over `600` LOC — extract a focused sub-component, hook, or service module instead.
  - Keep all business formulas, score weights, eligibility predicates, and adaptation rules **single-source-of-truth in `src/domain/*`** — never duplicate domain math in `src/client/*` or `src/server/*`.

---

## 4. Git Workflow, SSH Push Convention & Public Repo Hygiene

### Remote & SSH Push Setup
- **Repository:** Public Open-Source GitHub repo (`AhmedYasser332/Mohasba`).
- **SSH Remote Alias:** Always push via the configured SSH host alias:
  ```bash
  git remote set-url origin git@github-ahmedyasser332:AhmedYasser332/Mohasba.git
  git push -u origin main
  ```
  *(Uses the local `~/.ssh/config` `Host github-ahmedyasser332` entry — never store tokens, private keys, or personal server IPs in repo files.)*

### Mandatory Gate Commit & Push Rule
- **Every time a `/start-from-scratch` Gate is explicitly approved and closed by the user:**
  1. Update `docs/project-state.md` and the stage spec status.
  2. Run `git status` and verify **ZERO** private/ignored files or secrets are staged.
  3. Create a clear, scoped commit (e.g., `docs: close Gate 4 system architecture`) and push to `origin main`.

### Dual-Environment Deployment & Staging Data Protection
- Every code or database migration change deployed to the primary production instance **MUST** also be applied and deployed to the companion staging/test instance (both Docker services + both Supabase projects) so the two environments stay in sync.
- Once the staging/test instance is handed over for shared live testing, **NEVER** run destructive resets, wipes, or E2E suites that call `resetTestDb()` against that database without explicit user confirmation.

### Public Open-Source Hygiene (Strict Pre-Commit Check)
- **NEVER** commit or push:
  - `_archive_v1_sheets/` (contains personal v1 spreadsheets/seeds),
  - `*.rar`, `*.zip`, `*.xlsx`, or personal backup files,
  - `.env` or `.env.local` (only `.env.example` with placeholder values may be tracked),
  - Real `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SECRET`, `CRON_SECRET`, `INVITE_CODE`, user passwords, `NTFY_TOPIC_URL`, personal server IPs, or SSH keys.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
