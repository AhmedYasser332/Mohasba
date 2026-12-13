# Change Proposal: v2.2 Shared Native Foundation (Vite SPA + Dual-Mode Auth + Offline Scheduler)

- **Track ID:** `lane3-v22-shared-native-foundation`
- **Lane:** `lane3` (Architectural Evolution)
- **Target Version:** `v2.2.0` (Base: Confirmed Post-MVP Baseline `v2.1.9` / `590a5bf`)
- **Branch:** `sfs/lane3/v22-shared-native-foundation`
- **Capabilities:** `auth-and-sessions`, `api-and-cors`, `client-build-and-fonts`, `offline-sync-and-api-client`, `offline-prayer-scheduler-and-audio`

---

## 1. Problem & Goal

Mohasba Tracker v2 (`جدول المحاسبة`) currently ships as a single-origin Next.js `16.4.6` PWA (`output: 'standalone'`) relying on same-origin `HttpOnly` cookies, `next/font/google`, 5 `next/*` client imports, hardcoded relative `/api/*` `fetch` calls, and server-side cron reminders (`Web Push` + `ntfy`).

To ship **Desktop (`Tauri v2` — Windows & Linux in `v2.3`)** and **Android (`Capacitor 8` + `Jetpack Glance` Widgets in `v2.4`)** with **Zero UI Rebuild** (`~92–95%` UI reuse, `100%` `src/domain/*` and Backend reuse) — and eventually retire `ntfy` cleanly in `v2.5` — we must build the **Shared Native Foundation (`v2.2`)** once without breaking Web/Next.js or touching live `ntfy` delivery.

### Strategic Outcomes
1. **Static Vite Frontend Bundle (`dist-native/`)** alongside untouched Next.js `output: 'standalone'`, zero `next/*` imports in `src/client/*`, offline-bundled Arabic `Readex Pro` WOFF2 font shared by Web and Native, and safe WebView runtime guards (SW/Push/`keepalive`).
2. **Dual-Mode Auth + Strict CORS Isolation + Server-Mediated Native Google OAuth:**
   - Web stays Cookie Mode (`SameSite=Lax`, same-origin CSRF).
   - Native clients use revocable per-device hashed Bearer tokens (`public.device_tokens`) bound to `users.session_version`, with a strict dynamic CORS allowlist in Next.js 16 `src/proxy.ts` (`Vary: Origin`, zero `Access-Control-Allow-Credentials`, fail-closed `Authorization`/Cookie separation) and Server-Mediated Google OAuth (single self-hosted `GOOGLE_CLIENT_ID` + DB-backed `oauth_native_flows` + Native PKCE one-time ticket).
3. **Unified `apiClient` + Configurable `API_BASE_URL` + `min_client_version` Handshake:**
   - Consolidate all 52 client API call sites into one `apiClient` supporting default official server (`https://mohasba.medolingo.me`) + expandable Self-Host server picker (origin-only normalization + `/api/health` payload validation, HTTPS enforced for external servers, HTTP allowed only for `localhost`/`127.0.0.1`), clean IDB wipe on server/account switch, and non-destructive `426 CLIENT_UPDATE_REQUIRED` sync pause with offline read-only + emergency JSON export.
4. **Pure-TS Offline Scheduler + Customizable Alarms & Prayer-Time Quiet Windows + Non-Musical CC0 Audio Pack:**
   - Deterministic `src/domain/scheduler/*` engine producing a forward-compatible `NativeSchedulerSnapshot` (`alarms[]` + `widgetSnapshot`) for `v2.3` (Tauri Rust wall-clock UTC) and `v2.4` (Android `AlarmManager` + `Jetpack Glance`).
   - User-customizable **Prayer-Time Quiet Windows** (ON by default: Fajr `40m`, Dhuhr `30m`, Asr `30m`, Maghrib `25m`, Isha `30m`, default `defer` after prayer), multiple typed **Custom Quiet Windows** (`kind: 'sleep' | 'custom'`, default `skip`, backfilling legacy sleep quiet cleanly), and synced **Custom Alarm Rules (`public.alarm_rules`)** supporting prayer/period/fixed-time anchors, `'gentle'` (~3s single chime-free natural sound) vs `'alarm'` (continuous ring + snooze), and 5 bundled CC0 16-bit mono `.wav` natural non-musical sounds + validated device-local custom audio.

---

## 2. Scope & Non-Goals

### In Scope (`v2.2`)
- **Database Migration (`0014_v22_shared_native_foundation.sql`):**
  - New default-deny RLS tables: `public.device_tokens`, `public.oauth_native_flows`, `public.alarm_rules`.
  - Additive columns on `public.app_settings`: `prayer_quiet_enabled`, `prayer_quiet_windows` (JSONB), `quiet_windows` (JSONB, backfilling existing `quiet_start_hhmm`/`quiet_end_hhmm` as explicit `kind: 'sleep'` entries while keeping legacy columns intact for `ntfy`).
  - Updated/new `SECURITY INVOKER` `service_role`-only RPCs (`pg_catalog.gen_random_uuid()`, `SET search_path = ''`): atomic `device_tokens` issuance with LRU eviction at cap `20`, atomic `session_version` rotation pruning BOTH `device_tokens` and `push_subscriptions` while preserving caller `device_token_id` / `push_endpoint`, single-use `oauth_native_flows` PKCE ticket/pending RPCs, and updated `reset_workspace_atomic`, `delete_user_account_atomic`, and password-reset RPCs.
- **Server Auth, CORS & Version Handshake:**
  - `src/proxy.ts` (Next.js 16) dynamic CORS handler for `/api/:path*` (`OPTIONS` 204 + allowlisted native origins, preserved on `401`/`403`/`426`/`429` error responses, zero `Access-Control-Allow-Credentials`).
  - Dual-Mode `guardAppRequest` (fail-closed whenever ANY `Authorization` header is present, rejecting cross-origin cookies, suppressing `Set-Cookie` on Bearer responses, central `426 CLIENT_UPDATE_REQUIRED` guard on all mutating routes with explicit opt-out for logout/device-revoke).
  - Separate Bearer-only auth routes under `/api/auth/native/*` (`login`, `register`, `reset-password`, `logout`, `devices`, `devices/[id]`, `google/start`, `google/exchange`, `google/complete`) + extended `GET /api/auth/google/callback` handling native flows with `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, and an explicit Arabic tap-button handoff page for Chrome Custom Tabs.
  - CRUD endpoints `/api/alarm-rules` and `/api/alarm-rules/[id]` + updated `PATCH /api/settings`, `GET /api/bootstrap` (returning full `alarm_rules` on both full & delta pulls), `GET /api/export`, `POST /api/import` (deleting old `alarm_rules` on full restore, validating period FKs, backward-compatible with legacy `v2.1` backups).
- **Client Portability, Vite Build & UI:**
  - `vite.config.ts` + `tsconfig.vite.json` + `src/native-app/` entrypoint producing static `dist-native/` using `@tailwindcss/vite` (`css.postcss.plugins = []`) + `@fontsource-variable/readex-pro` shared offline across Web & Native.
  - Decouple all 5 `next/*` imports in `src/client/*` (`lazy-view.tsx` + shared offline Legal modals for `/privacy` & `/terms`), unify all 52 `/api/*` call sites through `src/client/api/api-client.ts`, add `src/client/runtime/platform.ts`, guard SW/Push/`keepalive` in Native mode, persist `'alarm_rules'` in IndexedDB `snapshot` store with safe `AppSettings` hydration defaults, and handle `426` in `OutboxEngine` as a non-destructive pause (reverting `in_flight -> pending` without incrementing attempts or quarantining logs).
  - New modular UI surfaces (`200–400` LOC each, Dual Desktop `1440px` + Mobile `360px` parity): `ServerSelectorCard`, `ClientUpdateModal`, `ConnectedDevicesCard`, and dedicated **«المنبّهات الأوفلاين وأوقات الهدوء»** Settings section (`src/client/components/settings/alarms/*`).
  - ESLint boundary guardrails blocking `next/*` and raw `fetch('/api/` in `src/client/**`.
- **Pure-TS Scheduler & Audio Pack:**
  - `src/domain/scheduler/*` (`alarm-types.ts`, `quiet-resolver.ts`, `snapshot-builder.ts`, `audio-catalog.ts`) + 5 CC0 natural non-musical 16-bit mono `.wav` assets under `public/sounds/natural/` loaded from local WebView origin (never remote `API_BASE_URL`).

### Explicitly Out of Scope (Non-Goals)
- **DO NOT touch, break, or remove `ntfy`** (`ntfy-section.tsx`, `ntfy-url.ts`, cron `ntfy` dispatch stay 100% operational until `v2.5`).
- **No Tauri (`src-tauri/`) or Capacitor (`android/`) native wrappers yet** (`v2.3` and `v2.4`).
- **No cloud upload/sync of custom user audio files** (device-local storage only).
- **No iOS/macOS App Store signing, Passkeys, Redis, or external Auth SaaS.**
- **No musical or melodic audio** (strict religious constraint).

---

## 3. Risks & Concrete Mitigations

| Risk / Failure Mode | Concrete Impact | Mitigation in `v2.2` |
|---|---|---|
| **Auth Confusion / Cross-Origin Cookie / CSRF Bypass** | Attacker sends malformed `Authorization` header or cross-origin cookie expecting fallback | `guardAppRequest` fails closed on *any* `Authorization` header presence (never falls back to cookie), rejects cookies on any cross-origin `Origin`, suppresses `Set-Cookie` on Bearer responses, and `src/proxy.ts` NEVER emits `Access-Control-Allow-Credentials`. |
| **Native OAuth Hijacking, Stale `link`/`reauth`, or Flow Burn** | Custom-scheme interception, revoked device completing `link`/`reauth`, or single typo burning `pending_token` | Mandatory Native PKCE (`S256`) verified inside atomic RPC; live Bearer + `deviceTokenId` re-check on `exchange` for `link`/`reauth`; `expires_at` extended `+10m` when transitioning to `awaiting_invite`; retryable `complete` (`<= 5` attempts) consumed atomically with user creation; `google_sub`-only lookup; `Referrer-Policy: no-referrer` + gesture button handoff. |
| **Fajr Self-Collision & Missing Sleep/Lecture Distinction** | Fajr alarm defers itself `+41m` past Jama'ah, or `bypass_sleep_quiet` skips lectures too | `QuietWindowSchema` carries explicit `kind: 'sleep' | 'custom'`; `0014` backfills legacy sleep quiet cleanly (no vanishing `length === 0` fallback); `respect_prayer_quiet` defaults to `false` for `anchor_type === 'prayer'` (`true` for `period`/`fixed_time`) with inline collision badge in UI. |
| **Offline Cold-Start Crash & Delta-Sync / Import Drift** | Offline `v2.1.9` IDB throws on missing quiet fields, deleted alarms linger, or restore leaves ghost alarms | Store `'alarm_rules'` in IDB `snapshot` store; always return full `alarm_rules` (`<= 60`) on full & delta `/api/bootstrap`; normalize `AppSettings` on IDB hydration; `DELETE FROM alarm_rules` on chunk-0 full import & insert `periods` before `alarm_rules`. |
| **Outdated Client `426` Quarantining Offline Outbox** | Outdated native client marks valid offline logs as `attention_needed` | Central `426` guard in `guardAppRequest` (opt-out only for logout/device-revoke); `OutboxEngine` treats `426` as non-destructive pause (`in_flight -> pending`, `0` attempt increment, halt timers, keep local read + emergency JSON export). |
| **Tailwind v4 Double-Processing & WebView Runtime Traps** | Broken CSS in Vite, failed `keepalive` preflight, or silent Linux WebKitGTK audio | `vite.config.ts` sets `css.postcss.plugins = []`; `apiClient` omits `keepalive` cross-origin; bundled audio strictly 16-bit mono `.wav` from local origin; custom preview decoded via `AudioContext.decodeAudioData` (CSP-safe without `blob:`). |

---

## 4. Decisions & Confirmed User Input (`/grilling` Rounds 1 & 2)

All 8 design-tree decisions were confirmed directly by the user (`2026-12-13`):
1. **Q1 — Native Google OAuth (`v2.2`):** Build **Server-Mediated Single Web Client ID + DB-backed `oauth_native_flows` + Native PKCE one-time ticket** now so Google-only accounts sign in on Desktop/Android from Day 1 with zero extra Google Cloud Client IDs for self-hosters.
2. **Q2 — Server URL Picker (`API_BASE_URL`):** Default pre-filled to `https://mohasba.medolingo.me` (`VITE_DEFAULT_SERVER_URL`) with a clear «سيرفر خاص / Self-Host» button validating `/api/health`; enforce `https://` for external servers and allow `http://` only for `localhost`/`127.0.0.1`.
3. **Q3 — Server Switch & `min_client_version`:** Wipe `mohasba-db` cleanly on logout/server switch (with pending-outbox warning + emergency JSON export option); on `client_version < server.min_client_version`, pause network sync/writes with prominent update modal while keeping local data readable + emergency JSON export accessible.
4. **Q4 + Q6 + Q7 + Q8 — Customizable Alarms & Prayer-Time Quiet Windows:**
   - **Prayer-Time Quiet Windows** enabled by default with independent per-prayer controls (`enabled`, `start_offset_min` default `0`, `duration_min`, `behavior` default `'defer'`). Confirmed exact defaults: **Fajr `40`m · Dhuhr `30`m · Asr `30`m · Maghrib `25`m · Isha `30`m**.
   - **Quiet Window Behavior:** Smart **`defer`** (trigger 1 min after quiet window ends if period still open) default for Prayer-Time Quiet Windows; **`skip`** default for Custom Quiet Windows (sleep/lectures/work), both customizable per window.
   - **Custom Quiet Windows (`quiet_windows`) & Synced Custom Alarms (`alarm_rules`):** Full end-to-end support in `v2.2` (prayer/period/fixed-time anchors, multiple alarms per period, days of week, `'gentle'` ~3s natural sound vs `'alarm'` continuous ring + snooze, sound picker, sleep-quiet bypass, prayer-quiet respect).
5. **Q5 — `ntfy` & `Web Push` Coexistence:** Keep `ntfy` 100% untouched and independent until `v2.5`; auto-disable `Web Push` inside Native runtimes only; independent per-device local toggle for offline alarms.
