# Implementation Tasks & Verification: v2.2 Shared Native Foundation

- **Track ID:** `lane3-v22-shared-native-foundation`
- **Target Version:** `v2.2.0`
- **Rule:** Do NOT edit production code until `design_review` gate is approved (after Adaptive Neon + Mazen reviews + Opus 5.5 final review + human approval).

---

## Phase 1 — Pure Domain Core (`src/domain/*`)
- [x] Add `MIN_CLIENT_VERSION = '2.2.0'` and semver comparison utility (`compareSemver`, `isClientVersionSupported`) in `src/domain/changelog.ts` (bumped `APP_VERSION` to `2.2.0` in Phase 4).
- [x] Create `src/domain/scheduler/alarm-types.ts` with Zod schemas, confirmed defaults, `normalizeAlarmRuleDefaults()`, `mirrorSleepQuietWithLegacy()`, and `resolvePlayableSoundId(soundId, hasLocalCustomFile)`.
- [x] Extend `AppSettingsSchema` in `src/domain/types.ts` with `prayer_quiet_enabled`, `prayer_quiet_windows`, and `quiet_windows` + export `normalizeClientAppSettingsDefaults()`.
- [x] Create `src/domain/scheduler/quiet-resolver.ts`.
- [x] Create `src/domain/scheduler/snapshot-builder.ts` (`buildNativeSchedulerSnapshot` + `widget-snapshot.ts` + `reminder-eligibility.ts` shared with server cron).
- [x] Create `src/domain/scheduler/audio-catalog.ts` (12 CC0 natural non-musical 16-bit mono PCM `.wav` sounds under `public/sounds/natural/` + `validateCustomAudioBytes`).
- [x] Write unit tests under `tests/domain/scheduler-*.test.ts`.

## Phase 2 — Database Migration & Server Security / Auth / CORS (`supabase/` + `src/server/` + `src/app/api/`)
- [x] Write `supabase/migrations/0014_v22_shared_native_foundation.sql` with default-deny RLS, `SECURITY INVOKER` `SET search_path = ''` `service_role`-only RPCs, single-overload `DROP`/`CREATE`, and `NOTIFY pgrst, 'reload schema'`.
- [x] Update `tests/db/schema-security.test.ts` + add `tests/server/migration-0014-static-security.test.ts` verifying default-deny RLS, `service_role`-only grants, and strictly 1 overload per RPC.
- [x] Create `src/proxy.ts` + `src/server/security/cors.ts`.
- [x] Split and upgrade `src/server/access/{session-cookie,rate-limit,guard}.ts` & `src/server/http/route-handler.ts`.
- [x] Implement `device-token-service.ts`, modular `src/server/services/oauth/native-oauth-*.ts`, and Bearer routes under `src/app/api/auth/native/*`.
- [x] Extend `GET /api/auth/google/callback` for zero-mutation Native PKCE flows while preserving Web Cookie OAuth.
- [x] Wire `advance_session_and_prune_devices_atomic`, owner suspend device revocation, single-use native re-auth clearing, and daily cron cleanup.
- [x] Implement `alarm-rules-crud.ts` and `/api/alarm-rules` + `/api/alarm-rules/[id]`.
- [x] Update `normalizers.ts`, `settings-crud.ts`, `bootstrap-service.ts`, `health/route.ts`, `export-service.ts`, `import-*.ts` (keeping `ntfy` untouched).
- [x] Write server unit & security test suites (`v22-cors-auth-version`, `v22-native-oauth`, `v22-alarms-and-import`, `migration-0014-static-security`).

## Phase 3 — Client Portability, Vite Static Build & UI (`src/client/` + `src/native-app/` + `vite.config.ts`)
- [x] Install `@fontsource-variable/readex-pro`, `vite@^7`, `@vitejs/plugin-react@^5`, `@tailwindcss/vite@^4`; replace `next/font/google` in `layout.tsx` & `globals.css` (`@source "../client"` + `@source "../app"`).
- [x] Create `src/client/runtime/{platform,token-storage,server-config,native-oauth-bridge,client-update-bus,audio-preview,update-checker,lazy-view}.ts(x)` and unified `src/client/api/api-client.ts`.
- [x] Decouple all 5 `next/*` imports in `src/client/**` and migrate all non-`ntfy` `/api/*` calls onto `apiFetch`.
- [x] Guard SW/Web Push/PWA install behind `!isNativeRuntime()`, add `'alarm_rules'` + `'server_origin'` IDB keys, unified restorable `emergency-export.ts`, non-destructive `426` outbox pause (`rollbackAttemptCount`), and `deletePeriod` / `resetWorkspace` alarm cleanup.
- [x] Add `vite.config.ts`, `tsconfig.vite.json`, `src/native-app/{index.html,main.tsx}`, `npm run build:native`, `.gitignore`, and `eslint.config.mjs` guardrails (`next/*` + `fetch-with-timeout` ban).
- [x] Build modular UI (`server-selector-card.tsx`, `client-update-modal.tsx`, `connected-devices-card.tsx`, `src/client/components/settings/alarms/*`) and shrink `app-shell.tsx` to ~841 LOC (`ntfy-section.tsx` untouched).

## Phase 4 — Verification, `/anti-inbitah`, Baseline Sync & Dual-Env Deploy
- [x] Run full static, unit, and build checks (`tsc`, `typecheck:native`, `eslint --max-warnings 0 src tests`, `52/52` / `320/320` unit tests, `next build`, `vite build`).
- [x] Run air-gapped Playwright Dual Desktop (`1440px` @ 125% DPI) & Mobile (`360px` @ 130%, Light + Dark) Visual QA (`8/8 PASS`, `0px` overflow, `0` page errors, `0` external Google Fonts hits).
- [x] Run Adaptive Neon-High Reviews (Pass 1 Neutral -> Pass 2+ Mazen `/anti-inbitah`) across Phases 1, 2, 3, and Phase 4 integration check.
- [x] Update `docs/baseline/system-map.md`, `docs/baseline/invariants.md`, and write immutable `docs/baseline/adrs/ADR-001-shared-native-foundation-v22.md`.
- [x] Log verification & ADR evidence via `sfs_log_evidence`, archive track (`sfs_archive_track`), push to `origin/main` (live Staging -> Production Migration `0014` & Docker deploy awaiting explicit user go-ahead).

---

## Verification Evidence
- `design_review` / `neon1` (`gemini-4-neon-high` + Mazen `/anti-inbitah`): `NEEDS_CHANGES` (`7` findings fixed before Pass 2).
- `design_review` / `neon2` (`gemini-4-neon-high` + Mazen `/anti-inbitah`): `NEEDS_CHANGES` (`4` net-new findings + `1` blind spot fixed before Pass 3).
- `design_review` / `neon3` (`gemini-4-neon-high` + Mazen `/anti-inbitah`): `NEEDS_CHANGES` (`2` surgical RPC fixes applied; SATURATED — zero architectural flaws remain).
- `design_review` / `opus` (`claude-opus-5-5-high` one-shot final gate): `NEEDS_CHANGES` (`6` surgical fixes + `3` blind spots applied). Approved by human.
- `Phase 1` (`p1-neon-neutral-1` -> `p1-neon-mazen-2` -> `p1-neon-mazen-3`): `6` domain/binary fixes + `3` cross-surface/drift/monolith fixes -> `🟢 تمام للبرودكشن`.
- `Phase 2` (`p2-neon-neutral-1` -> `p2-neon-mazen-2` -> `p2-neon-mazen-3`): `10` security/SQL/logic fixes + `9` cross-surface/sibling/monolith fixes -> `🟢 تمام للبرودكشن`.
- `Phase 3` (`p3-neon-neutral-1` -> `p3-neon-mazen-2` -> `p3-neon-mazen-3` + Playwright Visual QA): `10` fixes + `3` blind spots + `16` cross-surface/security fixes + `3` surgical fixes + Tailwind `@source` & `<AppDialog>` top-layer (`8/8 PASS`, `0px` overflow, `0` page errors, `0` external Google Fonts hits).
- `Phase 4` (`p4-neon-neutral-1` -> `p4-neon-mazen-2`): `2` doc/comment syncs applied -> `🟢 تمام للبرودكشن`. Final checks: `tsc` (0), `typecheck:native` (0), `eslint --max-warnings 0 src tests` (0), `52/52` (`320/320`) tests PASS, `next build` (`ƒ Proxy`, `sw_assets=28`) PASS, `vite build` (`dist-native/`) PASS.
