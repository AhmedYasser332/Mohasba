# Delta Spec: v2.2 Shared Native Foundation (Vite SPA + Dual-Mode Auth + Offline Scheduler)

- **Track ID:** `lane3-v22-shared-native-foundation`
- **Target Version:** `v2.2.0` (`MIN_CLIENT_VERSION = '2.2.0'`)

---

## 1. ADDED Behavior

### A. CORS & Client Version Handshake (`src/proxy.ts` + API Headers)
1. **Next.js 16 CORS Proxy (`src/proxy.ts`, `matcher: ['/api/:path*']`):**
   - Dynamically echoes `Access-Control-Allow-Origin` ONLY when request `Origin` matches the exact native allowlist (`tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`, `https://localhost`, `capacitor://localhost`, plus dev-only `http://localhost:5173`/`http://127.0.0.1:5173` when `NODE_ENV !== 'production'`, plus optional validated `NATIVE_EXTRA_CORS_ORIGINS`).
   - Always attaches `Vary: Origin` on CORS-evaluated `/api/*` responses, **including error responses (`401`, `403`, `426`, `429`, `500`)** so WebViews can inspect structured JSON error codes instead of receiving opaque CORS `TypeError`s.
   - Short-circuits `OPTIONS` preflight for allowlisted origins with `204 No Content`, `Access-Control-Allow-Methods: GET, POST, PATCH, DELETE, OPTIONS`, `Access-Control-Allow-Headers: Authorization, Content-Type, X-Requested-With, X-Mohasba-Client-Version, X-Mohasba-Platform`, `Access-Control-Expose-Headers: X-Mohasba-Min-Client-Version, X-Mohasba-App-Version, X-Request-Id, Retry-After`, and `Access-Control-Max-Age: 86400`.
   - **NEVER** emits `Access-Control-Allow-Credentials`.
2. **Centralized Version Handshake (`min_client_version` + `426`):**
   - `GET /api/health`, `GET /api/auth/config`, and `GET /api/bootstrap` include `min_client_version` (`'2.2.0'` default, overrideable via validated semver `MIN_CLIENT_VERSION` env) alongside `app_version`.
   - Every `/api/*` response via `route-handler.ts` includes `X-Mohasba-Min-Client-Version` and `X-Mohasba-App-Version`.
   - `src/server/http/route-handler.ts` enforces version compatibility **centrally on ALL mutating routes (`POST`, `PATCH`, `DELETE`) — covering both public native auth routes AND authenticated routes —** whenever `X-Mohasba-Client-Version` is present and valid semver `< min_client_version`, returning `426 Upgrade Required` (`code: 'CLIENT_UPDATE_REQUIRED'`, `details: { min_client_version, app_version }`). Only explicitly marked routes (`allowOutdatedClient: true`: `/api/logout`, `/api/auth/native/logout`, `DELETE /api/auth/native/devices/[id]`) bypass `426` so outdated devices can still cleanly sign out or revoke themselves.

### B. Per-Device Bearer Auth & Native Auth Endpoints (`/api/auth/native/*`)
1. **Database Table `public.device_tokens` (RLS default-deny):**
   - Stores hashed opaque device tokens (`mhs_dt_<uuid>.<43-char-base64url-256bit-secret>`, `SHA-256(secret)` in `token_hash`), `user_id`, `session_version`, `device_label` (`1..80` chars), `platform` (`desktop_win` | `desktop_linux` | `desktop_mac` | `android` | `ios` | `web_native_dev`), `client_version`, `last_used_at`, `expires_at` (`180d` sliding), `reauth_verified_until` (nullable `TIMESTAMPTZ` for 10m Google-only fresh re-auth), `revoked_at`, `created_at`.
   - Cap: `20` active non-revoked, non-expired tokens per user. On issuance at cap `20`, `issue_device_token_atomic` first prunes expired/revoked rows and then **LRU-evicts (revokes) the oldest `last_used_at` active device** (writing an audit entry) so users switching/reinstalling devices never hit an unrecoverable native lockout.
2. **Bearer-Only Auth Routes (NEVER read or set `Cookie`, bypass Cookie CSRF, enforce `Content-Type: application/json` + full DB rate-limit parity with `guard.ts`):**
   - `POST /api/auth/native/login` — `{ username, password, device_label, platform, client_version? }` (`RATE_LIMIT_POLICIES.loginIp` + `loginIpUser` + `loginUser`) → issues `device_token` + `device_id` + `user`.
   - `POST /api/auth/native/register` — `{ invite_code, username, password, display_name?, device_label, platform, client_version? }` (`registerIp` + `signupVelocityIp` + `signupVelocityGlobalOpen`) → creates user via `create_user_with_settings_atomic_v2` + issues `device_token`.
   - `POST /api/auth/native/reset-password` — supports recovery codes and owner-issued reset tokens (`resetIp` + `resetIpUser` + `resetUser`) → atomically resets password, increments `session_version`, revokes all prior `device_tokens` & stale `push_subscriptions`, and issues a new `device_token`.
   - `POST /api/auth/native/logout` (Bearer, `allowOutdatedClient: true`) — revokes caller's `device_tokens` row (`revoked_at = now()`).
   - `GET /api/auth/native/devices` (Cookie OR Bearer) — lists user's active devices (`id`, `device_label`, `platform`, `client_version`, `last_used_at`, `created_at`, `is_current`). Never exposes `token_hash`.
   - `DELETE /api/auth/native/devices/[id]` (Cookie OR Bearer, `requireJsonContentType: false`, `allowOutdatedClient: true`) — revokes one specific device owned by `user.id` (`404` if not found / cross-tenant).
3. **Server-Mediated Native Google OAuth (`public.oauth_native_flows`, RLS default-deny):**
   - `POST /api/auth/native/google/start` — `{ mode: 'login' | 'register' | 'link' | 'reauth', native_redirect_uri, code_challenge, device_label, platform, current_password? }` (`googleAuthIp`):
     - Validates `native_redirect_uri` strictly against `^http://127\.0\.0\.1:([1-9]\d{3,4})/oauth/callback$` (port `1024..65535`) OR exact `mohasba://oauth/callback`.
     - Validates `code_challenge` (base64url `43..128` chars, `S256`).
     - For `link` & `reauth`, requires live Bearer auth (`caller.deviceTokenId`); for `link` on a password-bearing account, enforces `RATE_LIMIT_POLICIES.pwChangeUser` + valid `current_password` (exact parity with Web).
     - Inserts `oauth_native_flows` row (`10m` TTL) with AES-256-GCM encrypted server PKCE verifier (HKDF key derived from `SESSION_SECRET`) and returns `{ authorize_url }`.
   - `POST /api/auth/native/google/exchange` — `{ ticket, code_verifier, client_version? }` (`googleAuthIp`):
     - **Normative Mutation Boundary:** `GET /api/auth/google/callback` NEVER performs user/device mutations — it stores ONLY verified Google identity `{ sub, email, name }` in `result_payload` and tightens `expires_at = LEAST(expires_at, now() + interval '2 minutes')`. **Every** mutation (`device_token` issuance, `google_sub` link, `reauth_verified_until` stamp) executes exclusively here AFTER PKCE-verified consume and live Bearer re-check.
     - When `mode IN ('link', 'reauth')`, **requires live Bearer auth**, asserts `caller.deviceTokenId === flow.device_token_id`, and re-verifies active `device_token` + `session_version` + `users.is_active = true`.
     - Calls atomic `consume_oauth_native_ticket_atomic(p_ticket_hash, p_computed_challenge, p_pending_token_hash)` which returns structured status JSONB (never `RAISE EXCEPTION` on domain rejections, so burns commit!): verifies `S256(code_verifier) === native_code_challenge` inside the RPC, **burns the ticket on PKCE mismatch without returning payload**, and for valid `needs_invite` atomically sets `status = 'awaiting_invite'`, stores `pending_token_hash`, and **extends `expires_at = now() + interval '10 minutes'`**.
     - Strictly matches existing users by `google_sub` ONLY (NEVER auto-links by email) and rejects `users.is_active = false`. Parity with Web: on both `login` and `register`, an existing active `google_sub` authenticates directly and an unknown `google_sub` transitions cleanly to `needs_invite`.
     - Outcomes: `authenticated` (issues `device_token`), `needs_invite` (returns `{ pending_token, google_email, google_name }`), `linked` (links `google_sub`/`google_email`, returning `409` on cross-user `google_sub` collision), `reauthenticated` (strictly verifies `returnedGoogleSub === callerUser.google_sub && !callerUser.hasPassword` per `invariants.md:21`, then stamps `device_tokens.reauth_verified_until = now() + interval '10 minutes'`).
   - `POST /api/auth/native/google/complete` — `{ pending_token, code_verifier, invite_code, username, display_name?, client_version? }` (`registerIp` + `signupVelocityIp` + `signupVelocityGlobalOpen`):
     - Calls atomic `complete_oauth_native_register_atomic` (returning structured status JSONB, explicitly mapping `create_user_with_settings_atomic_v2` structured outcomes): `invite_invalid`, `invite_exhausted`, and `username_taken` remain retryable up to **`complete_attempts <= 5`** (with `complete_attempts + 1` committed); PKCE mismatch, `complete_attempts > 5`, `google_sub_conflict`, and `user_limit_reached` burn the flow immediately; only a success outcome marks `'consumed'` + issues `device_token`.

### C. Customizable Offline Alarms, Prayer-Time Quiet Windows & Non-Musical Audio Pack
1. **Domain Schemas & Pure-TS Scheduler (`src/domain/scheduler/*`):**
   - `PrayerQuietWindowsSchema`: per-prayer (`fajr`, `dhuhr`, `asr`, `maghrib`, `isha`) `{ enabled: boolean, start_offset_min: -30..60, duration_min: 5..120, behavior: 'defer' | 'skip' }`. Defaults: `prayer_quiet_enabled: true`, `start_offset_min: 0`, `behavior: 'defer'`, durations: **`fajr: 40`, `dhuhr: 30`, `asr: 30`, `maghrib: 25`, `isha: 30`**.
   - `QuietWindowSchema[]` (`quiet_windows`, max `20`): `{ id: uuid, label: 1..60 chars, kind: 'sleep' | 'custom' (default 'custom'), enabled: boolean, start_hhmm: HH:MM, end_hhmm: HH:MM, days_of_week: (0..6)[], behavior: 'skip' | 'defer' }` — Zod strictly rejects `start_hhmm === end_hhmm`.
   - `AlarmRuleSchema` (`public.alarm_rules`, max `60` per user, composite FK `(user_id, period_id)` → `periods(user_id, id) ON DELETE CASCADE`):
     - `id: uuid`, `title: 1..80 chars`, `enabled: boolean`
     - `anchor_type: 'prayer' | 'period' | 'fixed_time'`
     - `prayer_anchor: 'FAJR' | 'SUNRISE' | 'DHUHR' | 'ASR' | 'MAGHRIB' | 'ISHA' | null`
     - `period_id: uuid | null` + `period_edge: 'start' | 'end' | null`
     - `offset_min: -360..360` (`0` for `fixed_time`)
     - `fixed_hhmm: HH:MM | null`
     - `days_of_week: (0..6)[]` (non-empty unique ints, interpreted as **local civil weekday** at anchor date; `islamicDate` is bound to target `periodIslamicDate` for `period` rules, `resolveIslamicDate(anchorPrayerInstantMs, settings)` for `prayer` rules, and `resolveIslamicDate(triggerInstantMs, settings)` for `fixed_time` rules so pre-Fajr alarms with negative offsets never mis-resolve to yesterday `D-1`!)
     - `alert_style: 'gentle' | 'alarm'` (`'gentle'` = ~3s single natural non-musical alert; `'alarm'` = continuous alarm ring requiring user dismiss + snooze)
     - `snooze_min: 1..30` (default `5`)
     - `sound_id`: strict Zod enum & Postgres `CHECK` (`12` bundled CC0 natural non-musical `.wav` sounds + `'silent'` + `'custom_local'`); domain helper `resolvePlayableSoundId(soundId, hasLocalCustomFile)` falls back to `'water_drop'` whenever `custom_local` has no file on the receiving device (NEVER silently muting an alarm unless the user explicitly selected `'silent'`)!
     - `only_if_unlogged: boolean` — allowed ONLY when `anchor_type === 'period'` (Zod rejects `only_if_unlogged: true` on `prayer` / `fixed_time` where `period_id === null`)
     - `bypass_sleep_quiet: boolean` (default `false`; bypasses ONLY `QuietWindow.kind === 'sleep'`, never `'custom'` lecture/work windows)
     - `respect_prayer_quiet: boolean` (`NOT NULL` with NO DB default — populated via one shared domain `normalizeAlarmRuleDefaults()` helper across CRUD, import, and client: **`false`** for `anchor_type === 'prayer'` so Fajr/prayer wake-up alarms don't self-defer past Jama'ah, and **`true`** for `period` & `fixed_time`!)
   - `buildNativeSchedulerSnapshot({ nowMs, horizonDays = 14, maxAlarms = 400, includeLegacyPeriodReminders = true, settings, periods, actions, targetVersions, dailyLogs, alarmRules })`:
     - Pure TS, zero Node/DOM/React imports. Reuses `prayer-engine.ts`, `lifecycle/*`, `qadaa.ts`, and `hijri.ts`.
     - **Zero Double-Ringing:** Auto-suppresses `period_legacy` reminder for any `periodId` that already has `>= 1` enabled custom `period`-anchored `alarm_rules`.
     - Iterates candidate alarm anchors over `[startDate - 1 .. endDate + 1]` and filters resolved triggers to `[nowMs, horizonEndMs]` (capturing post-midnight Isha `+offset` alarms and `FAJR`-rollover periods started yesterday evening).
     - Guards DST spring-forward collapsed quiet windows (`endMs <= startMs` skipped), resolves chained quiet collisions deterministically (max `8` iterations), drops period-bound alarms on `>= windowEndInstantMs` ONLY when `deferredByQuiet && originalTriggerInstantMs < windowEndInstantMs` (so intentional `period_edge: 'end'` with positive offset is not killed), flags `deferredByQuiet: boolean` for UI preview badges, and exposes `sliceRollingAlarmWindow(snapshot, rollingDays = 3, maxCount = 150)` for Android's 500-alarm cap.
   - `audio-catalog.ts`: 12 bundled CC0 16-bit mono PCM `.wav` natural non-musical sounds under `public/sounds/natural/` (`water_drop`, `cave_drops`, `soft_wood`, `pebble_tap`, `rain_pulse`, `rain_window`, `rain_leaves`, `ocean_wave`, `mountain_stream`, `gentle_breeze`, `desert_breeze`, `paper_rustle`) loaded strictly from **local WebView origin** (never remote `API_BASE_URL`), plus pure-TS `validateCustomAudioBytes` + CSP-safe `AudioContext.decodeAudioData` preview probe (`<= 15s`, `<= 2 MB`, zero `blob:` `<audio>` needed).
2. **CRUD API for Alarm Rules:**
   - `GET /api/alarm-rules`, `POST /api/alarm-rules`, `PATCH /api/alarm-rules/[id]`, `DELETE /api/alarm-rules/[id]` (tenant-scoped, validates `period_id` ownership AND `period.side === 'TIME_BOUND'` so users cannot attach dead period alarms to `DAILY_GROUP` periods, enforces `MAX_ALARM_RULES_PER_USER = 60` atomically inside `create_alarm_rule_atomic` under a `users` row `FOR UPDATE` lock so concurrent writes cannot bypass the cap, returning `409`).
3. **Vite Static Native Build & Client Architecture:**
   - `vite.config.ts` + `tsconfig.vite.json` + `src/native-app/{index.html,main.tsx}` producing `dist-native/` via `npm run build:native`.
   - `src/client/runtime/{platform.ts,token-storage.ts,server-config.ts,lazy-view.tsx,audio-preview.ts}` + unified `src/client/api/api-client.ts`.
   - Shared offline Legal modals (`src/client/components/legal/legal-content.tsx` + `legal-modal.tsx`) reused by Next.js `/privacy` & `/terms` pages and SPA links.
   - UI surfaces (`200–400` LOC modules): `ServerSelectorCard` (origin-only normalization + `/api/health` payload check `{ ok, min_client_version }`), `ClientUpdateModal`, `ConnectedDevicesCard`, and dedicated Settings section `alarms` (`src/client/components/settings/alarms/*` including quiet-collision inline warning badges).

---

## 2. MODIFIED Behavior

1. **`guardAppRequest` (`src/server/access/guard.ts`):**
   - Adds `authMode: 'cookie' | 'bearer'` and `deviceTokenId: string | null` to `AuthenticatedUser`.
   - Strict fail-closed Dual-Mode isolation (**scoped strictly inside `guardAppRequest` — NEVER in `src/proxy.ts` or `route-handler.ts`, so `POST /api/cron/tick` and `GET /api/health?deep=1` using `Authorization: Bearer <CRON_SECRET>` keep working untouched!**):
     - If **ANY** `Authorization` header is present → MUST parse as valid `Bearer mhs_dt_<uuid>.<secret>` against `device_tokens JOIN users` (fails closed `401` on malformed/revoked/expired tokens; NEVER falls back to Cookie; ignores `Cookie`; bypasses Cookie CSRF; suppresses `Set-Cookie` on all responses).
     - If NO `Authorization` header → rejects Cookie auth if a cross-origin `Origin` header is present; otherwise runs existing Web Cookie + CSRF flow unchanged.
   - `verifyGoogleReauthFromRequest` accepts Web `mohasba_google_reauth` cookie (Cookie Mode) OR live `device_tokens.reauth_verified_until > now()` (Bearer Mode).
2. **Existing Session-Rotation & Workspace Lifecycle Flows:**
   - `POST /api/auth/change-password` and `POST /api/auth/signout-all`: call `advance_session_and_prune_devices_atomic(p_user_id, p_expected_version, p_keep_device_token_id, p_keep_push_endpoint, p_new_password_hash DEFAULT NULL)` so `password_hash` update (when non-null), `users.session_version` bump, `device_tokens` revocation (preserving caller device token and clearing its `reauth_verified_until = NULL`), and `push_subscriptions` pruning happen atomically in ONE transaction, suppressing `Set-Cookie` in Bearer Mode.
   - `ownerSignoutAllUser`, `consume_recovery_code_and_reset_password_atomic`, and `consume_reset_token_and_reset_password_atomic`: increment `users.session_version` and stamp `revoked_at = now()` on active `device_tokens` + prune stale `push_subscriptions`.
   - `reset_workspace_atomic` (`0014`): deletes `period`-anchored `alarm_rules` automatically via `fk_alarm_rules_period ON DELETE CASCADE` while **preserving user-level `prayer`/`fixed_time` alarm rules and quiet-window settings (`prayer_quiet_*`, `quiet_windows`)** so a workspace reset never wipes personal prayer quiet preferences or creates drift with legacy `quiet_start_hhmm`/`quiet_end_hhmm`.
   - `delete_user_account_atomic` (`0014`): explicitly deletes `alarm_rules`, `device_tokens`, and `oauth_native_flows`.
3. **`GET /api/auth/google/callback`:**
   - Handles both Web Cookie OAuth (unchanged) and `oauth_native_flows`:
     - For `http://127.0.0.1:<port>/oauth/callback` (Tauri loopback): returns `302` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`) with `?ticket=...` (or `?error=<safe_code>` on cancel/failure, consuming the flow so the loopback listener never hangs).
     - For `mohasba://oauth/callback` (Capacitor Android): returns **zero-JS HTML** (`<meta http-equiv="refresh" content="0;url=...">` + explicit Arabic gesture button `<a href="...">العودة إلى تطبيق المحاسبة</a>`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, per-response CSP `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'`) for both success (`?ticket=...`) and cancel/error (`?error=<safe_code>`, consuming the flow).
4. **Bootstrap, IDB, OutboxEngine, Export & Import (Cross-Surface Parity):**
   - `GET /api/bootstrap` (BOTH full and `?since=...` delta pulls!) always returns `min_client_version`, full `alarm_rules` (`<= 60` rows, eliminating deleted-alarm zombies), and the 3 new `app_settings` fields.
   - `src/client/db/idb.ts` adds `'alarm_rules'` to `SnapshotKey`/`SnapshotValueMap` (no `DB_VERSION` bump needed) and `'server_origin'` to `MetaKey`; `MohasbaProvider` normalizes/defaults `AppSettings` on IDB hydration so cached `v2.1.9` snapshots never crash offline, prunes cascaded `alarm_rules` (`rule.period_id === deletedPeriodId`) from React state + IDB on `deletePeriod`, and clears `alarm_rules` on `resetWorkspace`.
   - New offline helper `exportLocalEmergencyBackupFromIdb()` (`src/client/db/emergency-export.ts`) emits the **restorable `/api/import` (`schema_version: 1`) JSON backup format** directly from IDB `snapshot` (`settings`, `periods`, `actions`, `target_versions`, `alarm_rules`) + `logs` **with pending/attention `outbox` mutations folded into `daily_logs`** (zero network calls) — wired into `ClientUpdateModal` (`426`) and the logout/server-switch warning dialog so unsynced logs can always be re-imported cleanly!
   - `OutboxEngine` classifies HTTP `426 CLIENT_UPDATE_REQUIRED` as a **non-destructive pause** (reverts `in_flight -> pending`, `0` attempt increment, never sets `attention_needed`, halts auto-flush timers, adds `'client_update_required'` to both `FlushResult` and `DrainBeforeCrudResult['reason']`, triggers `ClientUpdateModal`).
   - `PATCH /api/settings` validates and updates `prayer_quiet_enabled`, `prayer_quiet_windows`, and `quiet_windows`, using one shared domain mirroring helper so edits to the first enabled `kind: 'sleep'` entry in `quiet_windows` stay mirrored with legacy `quiet_start_hhmm`/`quiet_end_hhmm` (and vice versa when edited from the existing reminder UI), preventing silent drift between `ntfy`/Web Push and native sleep quiet hours!
   - `GET /api/export` includes `alarm_rules` and new quiet-window settings (never `device_tokens` or `oauth_native_flows`).
   - `POST /api/import` (`import-schema-entities.ts` + updated `upsert_import_entities_atomic(..., p_alarm_rules JSONB DEFAULT '[]'::jsonb)`):
     - Passes `incomingAlarmRules` into `detectImportRemapMode` (including `incomingAlarmRules.length > 0` in `hasSchemaEntities` and non-null `r.period_id` in `rawPeriodIds`) and validates ownership + cumulative cap `MAX_ALARM_RULES_PER_USER = 60` before invoking `upsert_import_entities_atomic`.
     - Wipes prior `alarm_rules` **ONLY on full replace (`replace_existing === true` via `reset_workspace_atomic` / replace prep)** — never on merge imports!
     - Atomically upserts `periods` → `actions` → `target_versions` → `alarm_rules` (with `WHERE alarm_rules.user_id = p_user_id` guard) in one transaction inside `upsert_import_entities_atomic`, remapping `alarm_rules.id` & `period_id` under `deterministic_user_scope`, and validating every `period`-anchored rule references an existing/imported `period_id`.
     - On full restore of a legacy `v2.1` backup (which omits `prayer_quiet_windows`/`quiet_windows`), resets `prayer_quiet_*` to defaults AND backfills `quiet_windows` with the `kind: 'sleep'` entry when `quiet_start_hhmm && quiet_end_hhmm && start !== end` so legacy sleep quiet hours are never silently lost.
5. **Typography & Client Portability (`src/app/layout.tsx`, `src/app/globals.css`, `src/client/**`):**
   - Replace `next/font/google` (`Readex_Pro`) with self-hosted `@fontsource-variable/readex-pro` loaded identically by Next.js and Vite (`0` external Google Fonts requests, `100%` offline parity).
   - Migrate all 52 client API calls onto unified `apiClient`; remove all 5 `next/*` imports from `src/client/**`; guard `registerServiceWorker()`, Web Push UI, and cross-origin `keepalive` behind `!isNativeRuntime()`.

---

## 3. REMOVED Behavior

- **Removed from `src/client/**`:** Direct `next/dynamic` and `next/link` imports (replaced by `lazy-view.tsx` and shared offline Legal modals).
- **Removed from `src/app/layout.tsx`:** Runtime Google Fonts fetch via `next/font/google` (replaced by self-hosted `@fontsource-variable/readex-pro`).
- **Explicitly NOT Removed:** `ntfy` (`ntfy-section.tsx`, server cron `ntfy` dispatch, `app_settings.ntfy_*`, `quiet_start_hhmm`/`quiet_end_hhmm`) remains 100% intact and operational until `v2.5`.

---

## 4. Acceptance Criteria

1. **Zero Web Regressions:** `npm run build` (Next.js standalone), `npx tsc --noEmit`, `npx eslint --max-warnings 0`, and all existing + new Vitest unit/DB/security tests pass 100%, with Web Cookie auth, Google OAuth, `Web Push`, and `ntfy` working identically.
2. **Vite Native Build Passes & Boots Cleanly:** `npm run build:native` produces a self-contained `dist-native/` bundle with zero `next/*` references, bundled `Readex Pro` WOFF2 fonts, working Tailwind v4 styles (Light & Dark RTL), and Playwright verification against static Vite talking cross-origin to Next.js API via Bearer token.
3. **CORS & Dual-Mode Security Verified:**
   - Allowlisted native origin `OPTIONS` returns `204`, `Vary: Origin`, `Access-Control-Allow-Origin`, `X-Requested-With` & `X-Mohasba-Client-Version` allowed, and **absent** `Access-Control-Allow-Credentials`; error responses (`401`/`403`/`426`/`429`) preserve CORS headers.
   - Any malformed/revoked `Authorization` header fails closed (`401`) even with a valid `mohasba_session` cookie attached; cross-origin cookie-only request fails closed.
   - Bodyless `DELETE /api/auth/native/devices/[id]` works in both Web Cookie Mode and Native Bearer Mode; `signout-all` / `change-password` atomically rotates `session_version`, prunes both `device_tokens` and `push_subscriptions`, preserves caller device, and emits zero `Set-Cookie` in Bearer Mode.
   - Native Google OAuth rejects non-allowlisted `native_redirect_uri`, burns tickets on PKCE mismatch, requires live Bearer + `deviceTokenId` on `exchange` for `link`/`reauth`, enforces `pwChangeUser` rate limit + `current_password` on `link`, keeps `awaiting_invite` retryable (`<= 5` attempts) on typo/`409`, matches `google_sub` only, and serves `Referrer-Policy: no-referrer` handoff with gesture fallback button.
4. **Version Handshake (`426`) & Outbox Safety Verified:** `X-Mohasba-Client-Version: 2.1.0` on any mutating route (except logout/device-revoke) returns `426 CLIENT_UPDATE_REQUIRED`; `OutboxEngine` reverts `in_flight -> pending` with `0` attempts added, pauses sync timers, opens `ClientUpdateModal`, and allows offline read + emergency JSON export.
5. **Pure-TS Offline Scheduler, IDB & Import Verified:**
   - `src/domain/scheduler/*` has zero React/Next/Node/DOM imports.
   - Default Prayer-Time Quiet Windows (`40/30/30/25/30`m) defer overlapping reminders to `+1m` after prayer quiet ends (dropping expired period reminders); `bypass_sleep_quiet` bypasses ONLY `kind === 'sleep'`; `prayer` rules default `respect_prayer_quiet: false`; `period_legacy` auto-suppresses when custom period rules exist; DST spring-forward & chained quiet windows resolve deterministically.
   - Cached `v2.1.9` IDB snapshots hydrate cleanly offline; delta `/api/bootstrap?since=...` propagates deleted `alarm_rules`; full legacy `v2.1` JSON import wipes old `alarm_rules` cleanly with zero ghosts or FK errors.
   - Bundled CC0 `.wav` files are valid 16-bit mono PCM `.wav` loaded from local origin, and custom audio preview uses `AudioContext.decodeAudioData` (`<= 15s`, `<= 2 MB`).
6. **UI Parity & Anti-Monolith Verified:** Playwright Desktop (`1440px` / `125% DPI`) & Mobile (`360px @ 130%`, `0px` overflow, `>= 44px` tap targets, Light + Dark) checks pass for Alarms/Quiet-Windows Settings, Connected Devices, Server Picker, and Client Update Modal; zero qualifying `.ts`/`.tsx` files exceed `900` LOC (`app-shell.tsx` strictly `< 874` LOC).
