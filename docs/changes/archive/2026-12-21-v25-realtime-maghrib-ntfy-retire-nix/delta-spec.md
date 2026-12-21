# Delta Spec: v2.5.0 Real-Time Sync, Widget UI, Maghrib Rollover, ntfy Retirement, Nix & UX Fixes

## ADDED Behavior

1. **Instant Real-Time Sync Stream (`GET /api/realtime/stream`):**
   - Authenticated endpoint (`dynamic = 'force-dynamic'`, `runtime = 'nodejs'`) supporting both Web Cookie and Native Bearer (`Authorization: Bearer`) sessions over `text/event-stream`, backed by `globalThis`-anchored singleton `event-bus.ts` and `widget-cache.ts` (including zero-DB-hit cached `announcementRev`).
   - Emits `ready` (`{ rev, announcementRev, bootId }`) on connect so reconnecting clients immediately catch up whenever `lastBootId !== null && (ready.bootId !== lastBootId || ready.rev !== lastSeenRev || ready.announcementRev !== lastAnnouncementRev)` (covering server restarts, edits, and deactivations), `25s` keep-alive heartbeats, and instant events:
     - `sync` (`{ kind: 'sync', rev, sourceId, ts }`) on any authenticated `2xx` workspace mutation.
     - `announcement` (`{ kind: 'announcement', announcementRev, announcementId, ts }`) broadcast to all connected clients when an Owner creates/updates/deactivates an announcement.
     - `alarm_ack` (`{ kind: 'alarm_ack', alarmKey, action, sourceDeviceId, ts }`) on cross-device alarm acknowledgment.
   - Clients consume SSE via `apiFetch` `ReadableStream` (composing caller `AbortSignal` and detaching connect timeout once headers arrive) with per-tab `X-Mohasba-Client-Id` self-echo suppression, exponential reconnect backoff + jitter (including on `503`), and immediate teardown on `401`/`403`/`426` or visibility sleep/resume sync.
2. **Optional Zero-PII Android FCM Silent Data Push:**
   - New authenticated Native Bearer endpoint `POST /api/auth/native/devices/push-token` and `DELETE /api/auth/native/devices/push-token` backed by atomic `register_device_push_token_atomic` RPC persisting `fcm_token` (unique across active `device_tokens` rows — atomically reclaiming the token from any prior account/row on the same device without `23505` races) + `fcm_announcements_enabled` on the caller's `device_tokens` row.
   - Pure Node.js FCM HTTP v1 sender (`fcm-sender.ts`, `globalThis`-anchored state, single-flight OAuth2 token cache with 1-shot retry on FCM `401`, `\\n` PEM unescaping) activated only when Firebase service-account env vars are configured; coalesces `sync` pings per user with 2-second trailing debounce + `message.android.collapse_key = "mohasba_sync"` + intersection `excludeDeviceTokenId` semantics, sends immediate `alarm_ack` pings (`collapse_key = "mohasba_alarm_ack"`, `ttl = "120s"`, excluding `user.deviceTokenId`), and dispatches detached paginated (`.range()`) bounded-concurrency (`10` concurrent, `5s` timeout) Zero-PII announcement signals to active non-suspended users with `fcm_announcements_enabled = true` ONLY on first active-now publish (`fcm_broadcasted_at IS NULL` AND `(starts_at IS NULL OR starts_at <= now())` AND `(ends_at IS NULL OR ends_at > now())`).
   - Android conditional Gradle sourceSets (`fcmEnabled` with its own `src/fcmEnabled/AndroidManifest.xml` when `google-services.json` exists; `fcmDisabled` no-op stub otherwise) with `MohasbaFirebaseMessagingService` persisting `onNewToken` natively (syncing on both `onNewToken` and JS boot without overwriting `fcm_announcements_enabled` when omitted), triggering `WidgetSyncRunner.syncNow()` / immediate alarm dismissal / quiet Zero-Music (`IMPORTANCE_LOW`, `setSound(null, null)`) announcement notification (guarded by `areNotificationsEnabled()` / `SecurityException`, `FLAG_IMMUTABLE` launch `PendingIntent`, local unlocked Bearer + mirrored `!pendingLogout` in `RuntimeMetaRepository`, and never initializing `FirebaseApp` in Direct-Boot before `UserManager.isUserUnlocked`).
3. **Maghrib-to-Maghrib Day Rollover (`rollover_mode = 'MAGHRIB'`):**
   - True Islamic night-first day boundary `Maghrib(D-1) → Maghrib(D)` in `src/domain/prayer-engine.ts`, `src/domain/reminders.ts`, DB CHECK constraint, onboarding, and settings (`من المغرب إلى المغرب`).
   - Anchors `MAGHRIB` (strictly when `start_offset_min >= 0`; negative pre-Maghrib offsets anchor on `D`), `ISHA` on `D-1`, `FAJR..ASR` on `D`, and strictly partitions `FIXED_TIME` inside `[Maghrib(D-1), Maghrib(D))` (skipping the window on the rare 1-day DST fall-back gap where neither `D-1 >= Maghrib(D-1)` nor `D < Maghrib(D)` holds so zero 24-hour zombie windows or collisions ever occur).
   - `resolveNightlyDigestWindow` under `MAGHRIB` always summarizes `civilDate` (pre-Maghrib = day ending soon; post-Maghrib = daytime just completed, never empty `civilDate+1`). All server/client future-date & `active_from` guards honor `islamicDate = civilDate + 1` post-Maghrib; native `<2.5.0` clients accessing a `MAGHRIB` workspace receive targeted `426 CLIENT_UPDATE_REQUIRED` centrally in `handleAuthedAppRoute` across both `GET` and mutating routes (respecting `allowOutdatedClient`, 0 extra DB queries for Web & `>=2.5.0`).
4. **Linux Nix Packaging (`nix/package.nix`, `flake.nix`, `default.nix`, `shell.nix`, `flake.lock`):**
   - Declarative pure-source Nix package for Mohasba Desktop (`Tauri v2`) sharing `nix/package.nix` across `flake.nix` and `default.nix`: `buildNpmPackage` (`dist-native`) + `rustPlatform.buildRustPackage` (staging `dist-native` before `buildPhase`, enabling `tauri/custom-protocol`, skipping `beforeBuildCommand` & omitting `tauri.release.conf.json` updater) + `wrapGAppsHook3` (GTK 3), `glib-networking`, `webkitgtk_4_1`, `--prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ libayatana-appindicator ]}`, `alsa-lib`, `libsecret`, `dbus`, `openssl`, `.desktop`/icons, plus `devShells.default` & `shell.nix`, verified in Linux CI.
5. **Google OAuth `open`-Mode Single-Step Auto-Signup:**
   - When `registration_mode === 'open'` and a new Google account authenticates on Web or Native (strictly matched by `google_sub`, never auto-linking password accounts by email), the server reuses the shared atomic user+workspace provisioning RPC/service with a sanitized unique derived ASCII username (CSPRNG `user_<rand>` fallback when empty/short/reserved; on `23505` re-queries `google_sub` first for concurrent double-tap idempotency before retrying username suffix) and immediately issues the session cookie or `device_token`, entering the app directly without a secondary form.

## MODIFIED Behavior

1. **Android Glance Widgets (`4×2` Quick-Log & `2×2` Compact Status) & Reliable `↻` Refresh:**
   - `ForceWidgetSyncAction` launches or joins an app-scoped `CoroutineScope(SupervisorJob() + Dispatchers.IO)` single-flight `WidgetSyncRunner.syncNow` `Deferred` and strictly awaits `withTimeoutOrNull(5_500) { deferred.await() }` inside `goAsync()`, flushing pending widget taps BEFORE fetching snapshot with `forceBypassEtag = true` (while `WidgetStateResolver` preserves any remaining unsent pending taps on top of the fetched snapshot, working regardless of `isWebViewActive()`), with `refreshingStartedAtMs` (`12s` render TTL + `try/finally` clear) and unconditional Glance redraw (even on `304`), falling back to expedited `WorkManager` (`ExistingWorkPolicy.REPLACE`) on transient error/timeout.
   - `WidgetSyncWorker.enqueueTapFlush` uses `setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)`.
   - `4×2` Quick-Log UI upgraded with `X / Y` progress count + thin progress bar in header, `48×48dp` `↻` button, cleaner Al-Mizan surfaces and deed rows (remaining-only), and regenerated PNG + XML previews.
   - `2×2` Compact Status UI upgraded with progress pill, live `<Chronometer>`, and discrete `↻` refresh button + regenerated PNG + XML previews.
2. **Mobile Google OAuth Stability (Web PWA + Capacitor Android):**
   - Clear `pending_logout` in IDB on ALL verified `200` login/OAuth-exchange/signup completions (Web, Capacitor, password); Web `/?google_login=1` bypasses pre-probe offline logout ONLY for the initial bootstrap probe and clears `pending_logout` strictly AFTER confirming an authenticated `200` server session.
   - Capacitor persists PKCE `{ codeVerifier, startedOrigin, purpose, createdAtMs }` strictly in native Android prefs (`RuntimeMetaRepository`/plugin, 10-min TTL, immediately wiped on settle/error/cancel/origin-change — never `sessionStorage`), buffers `mohasba://oauth/callback` in `MainActivity.onCreate`/`onNewIntent`, drains and completes any pending callback during cold boot in `use-provider-lifecycle.ts` (strictly after `hydrateServerOriginFromIdb()`, routing `authenticated` / `needs_invite` with `codeVerifier` / `linked` / `reauthenticated`), extends Custom Tabs close grace window to `6_000ms`, mirrors `pendingLogout` into `RuntimeMetaRepository`, and clears Capacitor widget state on native OAuth login.
3. **Settings Notifications, `PATCH /api/settings` & Import Compatibility (Post-`ntfy`):**
   - Settings Notifications section displays clean **Web Push** controls + quiet hours / digest / pre-expiry reminder settings with zero `ntfy` references.
   - Both `/api/import` and `PATCH /api/settings` silently strip/ignore legacy `ntfy_*` keys from older `v2.1`–`v2.4` backups and un-updated clients.
4. **CompactNow (`Ctrl+Alt+N`) Countdown Timer Stability:**
   - `.window-countdown .nums` uses fixed-width tabular/monospace numeric stack + `min-width` (`ch`) and clean flex header wrapping in `ux-compact-now.css` so digits never jitter or bounce lines on second ticks.
5. **Weekly Grid `Enter → Note → Enter` Focus Preservation:**
   - `week-view-desktop-cell.tsx` preserves a stable `<button>` DOM identity across `hasNote` toggles (`false ↔ true`), plus `WeekView` restores focus by `(row, col)` coordinate when `CellEditorDialog` closes.
6. **Keyboard Shortcuts Keycap Display:**
   - `src/domain/shortcuts.ts` renders clean Latin keycaps (`S`, `I`, `O`, `,`) without dual Arabic legends (`S / س`), while keeping physical `e.code` matching so Arabic keyboard layouts continue working seamlessly.
7. **Backlog UX Fixes (`[QF-019]`, `[QF-020]`, `[QF-021]`):**
   - `[QF-019]`: `NowView` (`NowPeriodPanel` & `NowDailyWrapUpPanel`) hides actions whose resolved state is `DISABLED` on the selected date (still visible & editable in Weekly Grid).
   - `[QF-020]`: `isEditableTarget` in `actions-form-utils.ts` (and `target-evolution-dialog.tsx`) excludes `<input type="checkbox">` and `<input type="radio">` so `ArrowLeft`/`ArrowRight` work smoothly.
   - `[QF-021]`: Save modals run synchronous client validation first, then close immediately while locking overlapping edits on that entity and executing asynchronously with toast notifications (offering a "إعادة الفتح مع التعديلات" action button on error toast instead of jarring auto-reopen), while in-page action buttons (`حفظ الكل`, etc.) show explicit `btn-spinner`, `aria-busy`, and `disabled` state while busy.

## REMOVED Behavior

1. **Complete `ntfy` Channel Retirement:**
   - Deleted UI: `src/client/components/settings/ntfy-section.tsx` (`1,860` LOC) and all `ntfy` nav/search/onboarding/owner-panel references.
   - Deleted API routes: `/api/settings/test-ntfy` and `/api/settings/ntfy-reveal`.
   - Deleted server modules & tests: `src/server/security/ntfy-url.ts`, `src/server/services/ntfy-dispatcher.ts`, `src/server/services/cron/ntfy-test-service.ts`, `viaNtfy` dispatch branch in `cron-delivery.ts`, `ntfy_configured`/`ntfy_source`/`ntfy_topic_hint`/`ntfy_has_token` bootstrap payload fields, and dedicated `ntfy` unit tests.
   - Dropped DB schema objects: `public.app_settings_ntfy_active_idx`, `public.app_settings.ntfy_topic_url`, `public.app_settings.ntfy_access_token`.

## Acceptance Criteria

1. **Real-Time Sync (SSE + FCM):**
   - Logging a deed on Desktop updates an open Web/Android client in `<500ms` without manual refresh and without self-echo loop.
   - Publishing an Owner Announcement displays the announcement banner & bell unread badge on open clients in `<500ms` without refresh.
   - Disconnecting/revoking a session closes its SSE stream immediately; server caps per-user (`8`) and global (`1,000`) streams cleanly.
   - With FCM configured, logging on Desktop sends 1 coalesced Zero-PII FCM push after ~2s (excluding source device) that wakes Android and updates the Glance widget; without FCM config / `google-services.json`, both server and Android build & operate cleanly with zero errors.
2. **Android Widget UI & `↻` Reliability:**
   - Tapping `↻` on either `4×2` or `2×2` executes a direct network sync immediately, shows updating state, and redraws the widget even on `304` or while WebView is active.
   - `4×2` displays `X / Y` progress + progress bar + `48dp` `↻` + remaining-only deeds; `2×2` preserves Anti-Riyaa privacy + discrete `↻`; updated PNG/XML previews pass Visual QA.
3. **Maghrib Rollover (`MAGHRIB`):**
   - Unit tests verify `resolveIslamicDate`, `resolveIslamicDayEndInstant`, `resolvePeriodWindowsForDay`, `resolveActiveWindow`, and `resolveNightlyDigestWindow` across Thursday Maghrib → Friday Maghrib (including `Isha`, `01:00` Qiyam, `22:00` fixed evening, DST transitions, and Hijri White Days).
   - Switching `FAJR ↔ MAGHRIB ↔ MIDNIGHT` leaves existing historical `daily_logs` untouched.
4. **`ntfy` Retirement:**
   - Zero `ntfy` UI controls, routes (`/api/settings/test-ntfy`, `/api/settings/ntfy-reveal` return 404), secrets, or cron dispatches remain; Web Push and `isPreExpiry` amber countdown continue passing all tests; legacy JSON backup containing `ntfy_*` keys imports cleanly.
5. **Google OAuth Mobile & Auto-Signup:**
   - Mobile Web with stale `pending_logout` does not destroy a fresh Google login.
   - Capacitor Android recovers OAuth callback even if `MainActivity` recreates, and `open` mode auto-creates & logs in new Google accounts directly.
6. **UX, Keyboard & Nix:**
   - `CompactNow` countdown digits maintain zero horizontal width shift across 10 consecutive ticks (`1` vs `8`).
   - Pressing `Enter` on a Weekly Grid cell → typing a note → `Enter` restores focus immediately so `ArrowDown`/`ArrowUp` moves to the next cell without mouse clicks.
   - Shortcuts display `S`, `I`, `O` (zero `S / س`), while Arabic layout presses still fire the shortcut.
   - `[QF-019]`, `[QF-020]`, `[QF-021]` pass unit + browser/Visual QA checks.
   - `flake.nix`, `default.nix`, `shell.nix`, and `flake.lock` pass Linux CI Nix evaluation/build verification.
