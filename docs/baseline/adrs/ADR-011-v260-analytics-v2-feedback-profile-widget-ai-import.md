# ADR-011: v2.6.0 — Analytics v2, Unlimited Weekly Muhasabah, Interactive Export Preview, AI Smart Import, Two-Way Feedback, Optional Profile, Live Owner Controls & Android Glance Reactive Widgets

- **Status:** Accepted (`v2.6.0`, `2026-12-25`)
- **Track:** `lane3-v260-analytics-v2-feedback-profile-widget-ai-import`
- **Supersedes / Extends:** [ADR-010](ADR-010-v252-scale-selfhost-db-turnstile-feedback.md) (`v2.5.2`), [ADR-008](ADR-008-v24-android-capacitor-app.md) (`v2.4.0`), [ADR-009](ADR-009-v25-realtime-maghrib-ntfy-retire-nix.md) (`v2.5.0`)

---

## 1. Context

Following the `v2.5.2` self-hosted PG17 + PostgREST migration and initial live friend-group testing (~10 users), six high-leverage product gaps and concrete bugs surfaced:
1. Android Jetpack Glance `1.1.1` widgets froze on `…` during active ~45s `AppWidgetSession` lifecycles, coerced JSON `null` fields to literal `"null"` in `MohasbaApiClient`, and lacked a real-time in-process `StateFlow` hub.
2. External GitHub/support links failed inside Tauri Desktop and Capacitor Android WebViews, and mobile users lacked native-feel Pull-to-Refresh.
3. Users needed an optional private profile (display name, birth year, gender, Telegram, WhatsApp) shown once after signup, plus a two-way in-app Feedback system (`بلاغاتي` + Owner Inbox) with `Ctrl+V` private screenshot attachments, zero artificial character minimums, and no intimidating checkboxes.
4. Server operators needed live, zero-restart Owner Panel controls over Signup velocity, Feedback caps/toggles, and Android FCM hourly caps — with accessible `ⓘ` tooltips (`InfoHint`) explaining every technical setting in plain Arabic.
5. Analytics needed `v2` depth: 7/30/90-day period-over-period deltas, 30–90d filterable Activity Heatmap, searchable Notes Journal, unlimited historical Weekly Muhasabah with persisted reflections, and an Interactive Live-Preview Export Modal (PDF + CSV) that hides private deeds with zero indirect leakage.
6. Users migrating from Excel / Google Sheets needed a zero-server-AI-cost, bulletproof 2-step AI Smart Import with defensive pre-parsing, repair-prompt copy, pre-import backup safety, and atomic workspace import.

---

## 2. Decisions

1. **Migration `0021` (`supabase/migrations/0021_v260_profile_feedback_limits_reflections.sql`):**
   - Extends `public.users` with 5 optional profile columns + idempotent one-time `profile_onboarding_completed = TRUE` backfill for existing accounts.
   - Extends `public.system_state` (`id = 1`) with 14 live runtime-limit override columns (`NULL` = env/default fallback) backed by `src/server/services/runtime-policy-cache.ts` (15s TTL, monotonic `generation` guard against stale re-poisoning, fail-closed `feedback_github_auto_publish: false` on cold-start DB error).
   - Adds 3 default-deny RLS tables (`user_feedback_reports` with ordinary `UNIQUE (user_id, client_request_id)` & `UNIQUE (user_id, id)` + immutable `github_block_reason`, `feedback_messages` with composite tenant FK `(report_user_id, report_id)`, and `weekly_reflections` with optimistic `version`).
   - Adds 5 `SECURITY INVOKER` `SET search_path = ''` `service_role`-only RPCs (`append_feedback_message_atomic`, `mark_feedback_read_atomic`, `upsert_weekly_reflection_atomic`, `import_weekly_reflections_chunk_atomic`, `ai_import_workspace_atomic` using real `daily_logs` PK `(action_id, log_date)` and zero `CREATE TEMP TABLE`) and updates `reset_workspace_atomic` to clear `weekly_reflections`.
2. **Two-Way Feedback & Private Image Pipeline:**
   - Client compresses pasted/uploaded images via offscreen `<canvas>` (`<= 1600px` JPEG, stripping EXIF GPS) and sends `multipart/form-data` via `apiFetchJson` (`FormData`-aware).
   - Server enforces `verifyCsrf` and `!limits.feedback_enabled || !isFeedbackConfigured(config)` BEFORE buffering multipart bytes, validates strict magic bytes (`PNG`/`JPEG`/`WebP`, `<= 1.25 MiB`), scrubs credentials before DB & Telegram, executes 5s-bounded GitHub Issue creation before 15s-bounded private Telegram photo/media-group delivery (never uploading images or PII to GitHub), locks retry drafts in UI with persisted DB content on server retry, and broadcasts `feedback_update` SSE events for live unread badges.
3. **Android Glance Reactive `WidgetUiStateHub` + `ExportFileProvider` + `MohasbaPrintPlugin`:**
   - `WidgetUiStateHub` holds a `StateFlow<WidgetRenderSnapshot?>` with monotonic `renderGen`, `SystemClock.elapsedRealtime()` + `AtomicLong` CAS refresh watchdog (`tryStartRefresh` / `clearRefreshing` returning `Boolean` + `lastSuccessfulCommitElapsedMs`), hydrating on `Dispatchers.IO` inside `refreshMutex` and releasing ALL mutexes (`refreshMutex` AND `PendingMutationQueue.syncInFlightMutex`) strictly BEFORE calling `GlanceAppWidget.updateAll()`.
   - `WidgetSyncRunner` reads `SnapshotStore.getMeta()` + `SecureTokenRepository.getTokenEntry()` INSIDE `syncInFlightMutex` and guards `setAuthRequired` / `cancelPeriodicSync` on `sessionEpoch == startEpoch`.
   - Adds dedicated `ExportFileProvider : androidx.core.content.FileProvider()` in `src/main` (`${applicationId}.exports.fileprovider`) avoiding Manifest Merger collision with `github`-only `apkupdate.fileprovider` and adding zero extra `aapt2` permissions, paired with `MohasbaPrintPlugin` (`PrintManager` + `cacheDir/exports/<uuid>/<safeName>` share purged on logout and after 1h).
4. **Unified Cross-Platform External Links, Print Portal & Pull-to-Refresh:**
   - `src/client/runtime/external-url.ts` routes external URLs via Tauri `open_external_url` (`https:`/`mailto:`), Capacitor `@capacitor/browser` (`https:`) / `window.location.href` (`mailto:`), or Web `window.open`; routes PDF printing via pure `@media print` `.mohasba-print-portal` (forced light tokens, `tr`/`thead` page-break rules) + Tauri `print_current_window` (Linux WebKitGTK support) + Android `MohasbaPrintPlugin`.
   - `usePullToRefresh` provides touch Pull-to-Refresh (`overscroll-behavior-y: contain`, modal/matrix-safe, unwind-safe) alongside Desktop quick-refresh button and `Ctrl+R`/`F5` clean sync.
5. **Analytics v2, Unlimited Weekly Muhasabah & Bulletproof 2-Step AI Smart Import:**
   - Pure domain modules (`src/domain/analytics/*` and `src/domain/ai-import/*`) remain the single source of truth for period deltas, 30–90d heatmaps, unlimited-history Weekly Muhasabah, zero-leak filtered Export Preview + UTF-8 BOM formula-safe CSV, and defensive AI JSON pre-parsing + repair prompt generation.

---

## 3. Consequences

- **Positive:** Zero new infrastructure dependencies (no Redis, no S3, no paid AI APIs), 25 default-deny RLS tables & 37 `SECURITY INVOKER` functions verified automatically by `scripts/verify-selfhost-db.sh`, instant live operator tuning via Owner Panel, real-time Android Glance widgets, and safe spreadsheet migration.
- **Trade-offs:** Image attachments in feedback are intentionally ephemeral (delivered privately to operator's Telegram and never persisted on VPS disk/DB), keeping VPS storage footprint near zero and eliminating media-hosting compliance surface.
