# ADR-000: Confirmed Post-MVP Baseline (`v2.1.9`)

- **Status:** Accepted (confirmed via `sfs_promote_baseline` v`2.1.9`)
- **Date:** 2026-12-13
- **Baseline Commit:** `796169f` (`v2.1.9`, pushed to `origin/main` and live-verified on Staging & Production)
- **Supersedes:** Greenfield Stages 1–9 (`docs/project-state.legacy.md`) as the active Post-MVP governance starting point

---

## Context

Mohasba Tracker v2 (`جدول المحاسبة`) completed its full Greenfield lifecycle (Stages 1–9, live production launch `2026-11-28`) followed by Stage 10 hardening, UX polish, multi-user accounts + Google OAuth + Web Push (`v2.1.0`–`v2.1.9`), and full-repo monolith decomposition (`Waves 1–3`). Both live environments (**Staging** `test.medolingo.me` and **Production** `mohasba.medolingo.me`) are running `v2.1.9` cleanly on `796169f` with migrations `0001`–`0013` applied.

Before opening the upcoming **Lane 3 Architectural Evolution** tracks (`v2.2` Shared Native Foundation → `v2.3` Tauri Desktop → `v2.4` Capacitor Android → `v2.5` `ntfy` Retirement), we formally adopt and confirm `v2.1.9` as the governed Post-MVP baseline inside `docs/baseline/`.

---

## Core Architectural Decisions Locked in This Baseline

1. **Modular Monolith with Pure Domain Core (`src/domain/*`):**
   - 100% pure TypeScript domain layer (26 modules, zero framework/DOM/Node dependencies) shared across client, server, and upcoming native Desktop/Android shells.
   - All qualifying `.ts`/`.tsx` modules decomposed strictly below the `900` LOC hard cap (Waves 1–3; `ntfy-section.tsx` intentionally left intact until `v2.5` retirement; `templates.ts` excluded as static data).
2. **Server-Only PostgreSQL (`17.12`) + Default-Deny RLS + 21 Atomic RPCs:**
   - 18 default-deny RLS tables (`migrations 0001–0013`) accessed exclusively through `SUPABASE_SERVICE_ROLE_KEY` on the Node.js server.
   - Multi-user tenant isolation via composite `(user_id, ...)` FKs, dynamic DB invite codes, and privacy-preserving Owner Panel (zero access to friends' deeds, logs, notes, or `ntfy` plaintext).
   - Zero external Auth SaaS (direct PBKDF2-600k + HMAC `v2` session cookies bound to `session_version` + optional Google OAuth 2.0 PKCE + 8 SHA-256 recovery codes).
3. **Offline-First PWA & Deterministic Conflict Resolution:**
   - IndexedDB (`mohasba-db` v1) + `OutboxEngine` with Web Locks cross-tab drain, frozen-on-send `mutation_id`, causal `parent_mutation_id`, integer `row_version`, UTF-8 chunking, and `workspace_epoch` `FOR SHARE` guard.
   - Template-stamped Service Worker (`26` precached shell assets, `1.5s` nav timeout, runtime lazy chunk cache).
4. **Single Official Server Target (`Docker / Node.js 22`):**
   - Oracle / Linux VPS Docker (`node:22-alpine`, `output: 'standalone'`) behind Caddy / optional Cloudflare Tunnel; Cloudflare Workers (`workerd`) and Vercel explicitly rejected.
   - Node `web-push` (VAPID) + DNS-pinned `c-ares` SSRF guard + 10-minute lease-guarded `/api/cron/tick` + weekly `age`-encrypted `pg_dump` backups; `ntfy` retained as active channel until native Desktop/Android offline alarms ship in `v2.3`–`v2.4` and retire it in `v2.5`.
5. **UX Craft, Religious Audio & `v2.1.9` Polish:**
   - *Al-Mizan Al-Ma'dani* Light/Dark WCAG AA design system, Dual Desktop (`1440px`/`125% DPI`) & Mobile (`360px @ 130%`) parity, zero music/melodic audio.
   - `v2.1.9` closed `[QF-009]` (zero vertical layout shift on bulk actions via fixed `.floating-toast-stack` + `undoOwnedShellSeq` + `.m-cell` `scroll-margin-block`) and `[QF-010]` (Umm al-Qura Hijri White Days `13–15` with Islamic calendar guard & Ramadan/`13` Dhul-Hijjah exclusions across all WeekView & NowView surfaces).

---

## Verified Baseline Evidence (`v2.1.9` — `796169f`)

- `npx tsc --noEmit`: `0` errors
- `npx eslint --max-warnings 0`: `0` errors, `0` warnings
- `npm run test:unit`: `46/46` test files, `277/277` tests passing
- `npm run build`: `PASS` (`next build` + `generate-sw-manifest.mjs`, `sw_assets=26`)
- Air-gapped Playwright standalone verification (`QF-009` `0px` layout shift + `QF-010` Desktop/One-Glance/Mobile `360px@130%`/Dark `0px` overflow): `PASS` (`0` console/page errors)
- Isolated `/anti-inbitah` review (`mazen-v219-1` + `mazen-v219-2` on `gemini-4-neon-high`): all findings resolved and re-verified
- Live dual-environment health (`2026-12-12`): Staging (`test.medolingo.me`) and Production (`mohasba.medolingo.me`) both healthy on `796169f` (`{"ok":true,"app_version":"2.1.9","db":"ok"}`)

---

## Consequences & Next Governed Evolution Track

- All future changes follow the **SFS 4-Lane Post-MVP Protocol** (`sfs_start_track`), protected by built-in tripwires plus the project-specific `sfs-globs` in `docs/baseline/invariants.md`.
- Next planned track per [docs/07-roadmap.md](../../07-roadmap.md): **Lane 3 (`v2.2` — Shared Native Foundation)**: Vite static build (`5` `next/*` imports to decouple), Dual-Mode Bearer Auth (`per-device token` + OS Keychain/Keystore + isolated CORS), `API_BASE_URL` + `min_client_version`, and offline 14-day prayer/reminder scheduler in `src/domain/*`.
