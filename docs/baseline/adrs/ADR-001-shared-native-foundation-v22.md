# ADR-001: Shared Native Foundation, Offline Alarm Scheduler & Dual-Mode Auth (`v2.2.0`)

- **Status:** Accepted (`2026-12-13`, Track `lane3-v22-shared-native-foundation`)
- **Version:** `v2.2.0`
- **Builds Upon:** [ADR-000: Confirmed Post-MVP Baseline (`v2.1.9`)](ADR-000-mvp-baseline.md)
- **Design & Spec:** [design.md](../../changes/archive/2026-12-13-v22-shared-native-foundation/design.md), [delta-spec.md](../../changes/archive/2026-12-13-v22-shared-native-foundation/delta-spec.md), [tasks.md](../../changes/archive/2026-12-13-v22-shared-native-foundation/tasks.md)

---

## Context

Mohasba Tracker v2 aims to ship native **Desktop (`Tauri v2` in `v2.3`)** and **Android (`Capacitor 8 + Jetpack Glance` in `v2.4`)** apps with reliable **offline prayer-anchored alarms**, **custom quiet windows**, and **zero dependency on `ntfy`** (slated for retirement in `v2.5`). Before wrapping native shells, the shared web/server/domain codebase needed:
1. A pure-TS deterministic 14-day alarm & quiet-window scheduler shared across Web preview, Rust Desktop, and Android.
2. Strictly non-musical bundled natural sounds (`0` melodies/chimes).
3. Secure cross-origin Dual-Mode Auth (Web Cookies vs Native per-device Bearer tokens) + Server-Mediated Native PKCE Google OAuth + centralized `MIN_CLIENT_VERSION` (`426`) enforcement.
4. Complete decoupling of `src/client/**` from `next/*` so the identical React UI compiles into BOTH Next.js standalone (Web PWA) and static Vite `dist-native/` (Desktop & Android shells), while keeping live `ntfy` 100% untouched.

---

## Decisions Made

1. **Pure-TS Offline Scheduler & Bundled Natural Audio (`src/domain/scheduler/*` + `public/sounds/natural/`):**
   - Built deterministic `buildNativeSchedulerSnapshot` (14-day horizon, `FAJR`/`MIDNIGHT` rollover, DST-safe wall-clock resolution, bounded 8-step chained quiet defer/skip, `kind: 'sleep'` vs `'custom'` bypass isolation, `period_legacy` auto-suppression, and `WidgetSnapshot`).
   - Enabled **Prayer-Time Quiet Windows ON by default** (`Fajr 40m`, `Dhuhr 30m`, `Asr 30m`, `Maghrib 25m`, `Isha 30m`, `defer` default), while prayer-anchored alarms default `respect_prayer_quiet = false` via `normalizeAlarmRuleDefaults()` so wake-up alarms never self-defer.
   - Bundled **12 CC0 strictly non-musical 16-bit mono PCM `.wav` sounds** (~1.24 MB total) served strictly from local origin and played via CSP-safe `AudioContext.decodeAudioData` with `previewSeq` cancellation.
2. **Database Migration `0014_v22_shared_native_foundation.sql` & Server Security:**
   - Added 3 default-deny RLS tables (`device_tokens`, `oauth_native_flows`, `alarm_rules`) and additive `app_settings` quiet columns with one-time legacy sleep-quiet backfill.
   - Added `SECURITY INVOKER` + `SET search_path = ''` + `service_role`-only atomic RPCs (`issue_device_token_atomic` with cap `20` & stale-session cleanup, `advance_session_and_prune_devices_atomic`, `create_alarm_rule_atomic` with cap `60`, `consume_oauth_native_ticket_atomic`, `complete_oauth_native_register_atomic`, single-overload 6-arg `upsert_import_entities_atomic` with atomic `p_replace_alarm_rules` wipe).
   - Added Next.js 16 `src/proxy.ts` isolated Native CORS (zero `Access-Control-Allow-Credentials`, preserved on error responses) and fail-closed `guardAppRequest` (split `guard.ts` into `session-cookie.ts`, `rate-limit.ts`, and `guard.ts` well below `600` LOC).
   - Centralized HTTP `426 CLIENT_UPDATE_REQUIRED` in `route-handler.ts` (mutating routes only; `GET` & logout/device-revoke opted out; `X-Mohasba-Client-Version` sent strictly by Native clients so Web PWA tabs are never blocked).
3. **Client Portability, Vite 7 Static Bundle & UI:**
   - Replaced `next/font/google` with self-hosted `@fontsource-variable/readex-pro` (`0` external Google Fonts hits).
   - Removed all `5` `next/*` imports from `src/client/**` (enforced by `eslint.config.mjs` alongside a `fetch-with-timeout` ban directing all calls through `apiFetch`/`apiFetchJson`).
   - Added Vite 7 static build (`vite.config.ts`, `src/native-app/*`, `@source "../client"` in `globals.css`) + pluggable `token-storage.ts` (in-memory default + `vite_native_dev` `sessionStorage` only — NEVER `localStorage`/`IDB`) + pluggable `native-oauth-bridge.ts`.
   - Built modular Settings UI (`src/client/components/settings/alarms/*`), `ConnectedDevicesCard`, `ServerSelectorCard` (with outbox warning + IDB wipe on server switch), `ClientUpdateModal` (`<AppDialog>` top-layer + restorable offline emergency backup), and unified `outbox-recovery.ts` over `emergency-export.ts`.
   - Left `ntfy-section.tsx` and `/api/cron/tick` `ntfy` delivery 100% untouched (tab cleanly hidden in Native mode only).

---

## Verification Evidence (`v2.2.0`)

- **Static & Builds:** `npx tsc --noEmit` (0 errors), `npm run typecheck:native` (0 errors), `npx eslint --max-warnings 0 src tests` (0 errors/warnings), `npm run build` (Next.js standalone + SW manifest PASS), `npm run build:native` (Vite `dist-native/` PASS).
- **Unit & Security Tests:** `npm run test:unit` — `52/52` test files, `320/320` tests PASS (covering scheduler math, quiet windows, audio magic-bytes, Migration `0014` static security & single-overload RPCs, CORS & Dual-Mode Auth isolation, Native PKCE OAuth, `426` non-destructive outbox pause, restorable emergency backup, token storage hygiene, and import/export parity).
- **Air-Gapped Playwright Visual QA:** `8/8` screenshots PASS across Desktop (`1440×900` @ 125% DPI, Light & Dark) and Mobile (`360×800` @ 130% font scale, Light & Dark), `0px` horizontal overflow on all 8 screens, `0` page errors, `0` external Google Fonts hits.
- **Multi-Pass Reviews (Neutral + Mazen `/anti-inbitah` on `gemini-4-neon-high`):**
  - Phase 1: `p1-neon-neutral-1` (6 fixes) -> `p1-neon-mazen-2` (3 fixes) -> `p1-neon-mazen-3` (`🟢 تمام للبرودكشن`).
  - Phase 2: `p2-neon-neutral-1` (10 fixes) -> `p2-neon-mazen-2` (9 fixes) -> `p2-neon-mazen-3` (`🟢 تمام للبرودكشن`).
  - Phase 3: `p3-neon-neutral-1` (10 fixes + 3 blind spots) -> `p3-neon-mazen-2` (16 cross-surface/security/monolith fixes) -> `p3-neon-mazen-3` (3 surgical fixes -> saturated).

---

## Consequences & Next Tracks

- Ready for **Lane 3 (`v2.3` — Tauri v2 Desktop)** (register OS Keyring `TokenStorageAdapter`, loopback `NativeOAuthBridge`, and Rust wall-clock scheduler consuming `buildNativeSchedulerSnapshot`).
- Ready for **Lane 3 (`v2.4` — Capacitor 8 Android + Jetpack Glance)** (register Android Keystore `TokenStorageAdapter`, Chrome Custom Tabs `mohasba://` `NativeOAuthBridge`, `AlarmManager` + `WidgetSnapshot`).
- After `v2.3` & `v2.4` stabilize in daily use, `v2.5` retires `ntfy-section.tsx` and server `ntfy` dispatch.
