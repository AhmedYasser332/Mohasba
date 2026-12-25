# Implementation Tasks — Mohasba Tracker `v2.6.0`

**Track:** `lane3-v260-analytics-v2-feedback-profile-widget-ai-import`
**Target Version:** `2.6.0` (`versionCode = 20600`)

---

## Phase 1: Database Migration (`0021`) & Pure Domain Core (`src/domain/*`)
- [x] Write `supabase/migrations/0021_v260_profile_feedback_limits_reflections.sql`:
  - Add nullable profile columns (`birth_year`, `gender`, `telegram_handle`, `whatsapp_phone`, `profile_onboarding_completed`) to `public.users` inside an idempotent `DO $$ ... IF NOT EXISTS (information_schema.columns) ... $$` block so re-running never resets new users' onboarding flag.
  - Add 14 live runtime limit/policy override columns + CHECK constraints to `public.system_state`.
  - Create `public.user_feedback_reports` (ordinary `UNIQUE (user_id, client_request_id)` + `UNIQUE (user_id, id)` + immutable `github_block_reason` + independent `telegram_delivery_state`/`github_delivery_state` leases), `public.feedback_messages` (composite tenant FK `(report_user_id, report_id)`), and `public.weekly_reflections` (with `version`) with default-deny RLS and composite indexes.
  - Create `public.ai_import_workspace_atomic(...)` (verifying `p_expected_workspace_epoch`, `p_client_request_id` idempotency, TS-matched `matched_id`s + `period_id`/`title`/`measurement_type` under `app_settings FOR UPDATE`, overlapping-history check against archived intervals in BOTH modes, `ON CONFLICT (action_id, log_date)` with `client_updated_at = now()`, tombstone-filling Safe Merge, `availability_override`/`qadaa_resolved_at` clear on overwrite, `2020-01-01..p_today_iso` bounds, log deduplication, temporal `target_version_id` resolution, post-insert `40`/`250` cap check, PL/pgSQL JSONB maps, zero `TEMP TABLE`), `public.append_feedback_message_atomic(...)` (rejecting user status changes), `public.mark_feedback_read_atomic(...)`, `public.upsert_weekly_reflection_atomic(...)` (epoch + optimistic version check), `public.import_weekly_reflections_chunk_atomic(...)` (chunked `<=50`/call inside `processImportChunk`), and extend `reset_workspace_atomic` to clear `weekly_reflections`.
  - Update `scripts/verify-selfhost-db.sh` expected counts (`EXPECTED_TABLES=25`, `EXPECTED_MIN_RPCS=35`) to match `0021`.
- [x] Extend `src/domain/auth-rules.ts` & `src/domain/types.ts` with profile schemas (`BirthYearSchema`, `GenderSchema`, `TelegramHandleSchema`, `WhatsappPhoneSchema`, `UserProfilePatchSchema`), `OwnerRuntimePolicy` types/defaults/Arabic `ⓘ` tooltips (`src/domain/owner-policy.ts`), and `FeedbackReport` / `FeedbackMessage` / `WeeklyReflection` types.
- [x] Update `src/domain/feedback.ts`: remove 5/10-char minimums (allow non-empty title OR details/images), add status/thread schemas, and preserve Mohasba credential hard-block & PII scrubbing.
- [x] Build Analytics v2 pure domain modules (`src/domain/analytics/`):
  - `analytics-delta.ts` (previous-window WoW / period-over-period delta calculation)
  - `analytics-heatmap.ts` (30–90+ day activity intensity matrix filterable by all/period/action)
  - `analytics-muhasabah.ts` (unlimited-history Weekly Muhasabah summary, top 3 / weakest 3, Qadaa movement, rule-based target suggestions)
  - `analytics-export.ts` (strictly isolated export filter engine recalculating all metrics on visible actions only + UTF-8 BOM formula-safe CSV generator)
- [x] Build AI Smart Import pure domain modules (`src/domain/ai-import/`):
  - `ai-import-schema.ts` (`mohasba-ai-import-v1` Zod contract + caps)
  - `ai-import-parser.ts` (defensive prose/fence/trailing-comma/smart-quote/truncation Pre-Parser + red/amber diagnostics + one-click Arabic AI repair prompt generator)
  - `ai-import-prompt.ts` (2-step guided Arabic prompt for Excel/Google Sheets + sample JSON)
- [x] Add comprehensive domain unit tests (`tests/domain/v260-analytics-v2.test.ts`, `tests/domain/v260-ai-import.test.ts`, `tests/domain/v260-profile-feedback-policy.test.ts`).

## Phase 2: Backend APIs, Android Widget/PrintManager Fixes, External Links & Pull-to-Refresh
- [x] Build `src/server/services/runtime-policy-cache.ts` (15s TTL `globalThis` cache invalidated on `PATCH /api/owner/settings`) and wire live limits into:
  - `src/server/access/rate-limit.ts` (signup Web/Native IP & global caps)
  - `src/server/services/feedback-service.ts` (feedback caps, maturity hours, max images, enable/GitHub toggles)
  - `src/server/services/realtime/fcm-sender.ts` (live FCM `40/100` defaults + structured failure logging)
- [x] Upgrade Profile & Auth APIs:
  - Extend `PATCH /api/auth/profile`, `bootstrap-service.ts`, `auth-service.ts`, and `owner-users-service.ts` to read/write profile fields and expose `feedback_unread_count` + `feedback_channels.max_images` / `enabled`.
- [x] Upgrade Feedback & Owner Inbox APIs:
  - Update `next.config.ts:36` CSP `img-src 'self' data: blob:;` for client-side feedback screenshot previews, update `apiFetchJson` (`src/client/api/api-client.ts:208`) to skip `Content-Type: application/json` for `FormData`, update `POST /api/feedback` to accept `multipart/form-data` (dynamic cap `Math.min(7 MiB, maxImages * 1.25 MiB + 64 KiB)`, magic-byte validated PNG/JPEG/WebP `<= 1.25 MiB`, `<= liveMaxImages`) AND `application/json`, honor legacy `v2.5.2` `publish_public_issue === false`, deduplicate via `INSERT ... ON CONFLICT DO NOTHING RETURNING id` + Telegram retry recovery when `telegram_delivered = false`, scrub credentials before DB persist AND before Telegram delivery, and run GitHub (`5s`) + Telegram (`15s`) in parallel (`Promise.allSettled`).
  - Add paginated `GET /api/feedback` (with `2s`-budget cached GitHub sync stamping `github_synced_at` even on failure), `GET /api/feedback/[id]`, `POST /api/feedback/[id]/messages` (atomic RPC), `POST /api/feedback/[id]/read` (atomic RPC), and wire `feedback_update` SSE event across `event-bus.ts`, `/api/realtime/stream`, `realtime-client.ts`, and `use-realtime-sync.ts`.
  - Add paginated `GET /api/owner/feedback`, `GET /api/owner/feedback/[id]`, `PATCH /api/owner/feedback/[id]` (atomic status + reply + SSE `feedback_update` emit), `POST /api/owner/feedback/[id]/publish-github`.
  - Extend `PATCH /api/owner/settings` (with cross-field effective limit validation) & `GET /api/owner/overview` with live runtime limits and health badges (Turnstile, GitHub PAT, Telegram, FCM, unread feedback count).
  - Verify `GET /api/logs` pagination safety (up to `15,000` rows + `truncated` boolean + optional `?include_qadaa_context=1` for accurate historical Qadaa opening/closing balances), add `GET`/`PUT /api/reflections` (epoch + version checked), wire chunked `weekly_reflections` into `export-service.ts` + `import-orchestrator.ts` (full backup/restore parity staying within `340 KiB` cap), and add `POST /api/import/ai-sheet` (server re-validation + `ai_import_workspace_atomic` RPC + SSE/FCM bump).
- [x] Fix Android Widgets & Add `PrintManager` Bridge (`android/`):
  - Create `WidgetUiStateHub.kt` (`StateFlow<WidgetRenderSnapshot?>` with monotonic `renderGen` + `evaluatedAtMs` preventing StateFlow suppression across prayer boundaries + `refreshMutex`-serialized `hydrateFromDiskAndPublish` + unconditional IO hydration in `provideGlance` + `updateAll()` called strictly OUTSIDE `refreshMutex` + reactive `collectAsState()` inside `provideContent` + `15s` non-deadlocking `@Volatile refreshingStartedAtMs` recovery).
  - Wrap `ForceWidgetSyncAction` `finally` cleanup in `withContext(NonCancellable)` and surface transient fetch error notice on widget.
  - Fix `MohasbaApiClient.kt:232-233` `isNull()` guard for `status` & `availability_override`, tune timeouts (`5s` connect / `8s` read / `10s` call), route `WidgetSyncWorker` through `launchSingleFlightSync()`, stop silent failure masking in `WidgetSyncRunner` / `MohasbaWidgetBridgePlugin`, and add FCM retry on resume/online in `CapacitorRuntimeBridge.tsx`.
  - Add subclassed main-manifest `ExportFileProvider` (`class ExportFileProvider : androidx.core.content.FileProvider()`, `${applicationId}.exports.fileprovider` + `res/xml/export_file_paths.xml`, zero Manifest Merger collision with `github` flavor's `apkupdate.fileprovider` and zero new permissions) + `MohasbaPrintPlugin.kt` (`PrintManager` with `activity` guard + `shareTextFile` with `ClipData` & 1-hour stale-file cleanup) and register in `MainActivity.kt`.
  - Update/add Kotlin unit tests (`MohasbaApiClientTest.kt`, `WidgetStateResolverTest.kt`).
- [x] Add unified `openExternalUrl()` (`src/client/runtime/external-url.ts`) + allowlisted Tauri Rust commands `open_external_url` (`tauri::Url::parse`) and `print_current_window` (`WebviewWindow::print()` for Linux WebKitGTK) (`src-tauri/src/window_controls.rs`, `lib.rs`, `permissions/main-commands.toml`), and wire into `FeedbackModal`, `ExportPreviewModal`, and support links.
- [x] Implement `usePullToRefresh` (Mobile touch pull-to-refresh at `scrollTop === 0`, modal/matrix-safe) + Desktop quick-refresh button & `Ctrl+R`/`F5` clean sync.
- [x] Add server unit tests (`tests/server/v260-feedback-owner-reflections-import.test.ts`).

## Phase 3: Profile Onboarding, Two-Way Feedback Modal, Expanded Owner Panel & Mid-Impl Review
- [x] Build `ProfileOnboardingModal` (1-step optional post-signup card with 5 fields, fixed-LTR WhatsApp input, Privacy note, Save & Skip) and upgrade `ProfileIdentityCard` in Settings.
- [x] Upgrade `FeedbackModal` (split cleanly into modular subcomponents `< 450` LOC):
  - Tabs: «إرسال بلاغ جديد» | «بلاغاتي» (unread badge + SSE real-time updates + working `openExternalUrl` GitHub link + user follow-up thread + status pills).
  - Remove checkboxes (calm 1-line privacy note), remove min char limits, add `Ctrl+V` / drag-drop / file-picker image attachment with client-side canvas compression & EXIF stripping (`<= 3` images).
- [x] Upgrade Owner Panel (`src/client/components/settings/owner-panel/`):
  - Build accessible `InfoHint` (`ⓘ`) tooltip component (desktop hover/focus + mobile tap toggle, RTL viewport-clamped).
  - Add `OwnerRuntimeLimitsCard` (collapsible live controls for Signup, Feedback, FCM caps + per-group Reset-to-Default + service health badges + `ⓘ` on every technical control).
  - Add `OwnerFeedbackInboxCard` (status filters, user profile context, quick-reply templates, reply composer, status selector, manual "نشر على GitHub الآن" button).
  - Display optional user profile fields (computed age, gender, Telegram, WhatsApp) in `OwnerUsersCard` / user detail dialog.
- [x] **Mid-Implementation Verification & Adaptive `gemini-4-neon-high` Review Pass** (check quota first, fix valid findings, re-verify tests).

## Phase 4: Analytics v2, Weekly Muhasabah, Interactive Export Preview & AI Smart Import UI
- [x] Refactor `AnalyticsView` into cohesive modular components (`src/client/components/views/analytics/`):
  - `AnalyticsOverviewTab` (WoW/period `▲ / ▼` deltas + 30–90d Activity Heatmap with period/action filter + day detail popover + lazy `/api/logs` historical fetching).
  - `WeeklyMuhasabahTab` (unlimited historical week navigation aligned to `week_start_day`, Top 3 / Weakest 3, Qadaa delta, rule-based target suggestions linking to target evolution, weekly notes, and persisted `weekly_reflections` editor).
  - `NotesJournalTab` (chronological searchable & filterable notes feed with on-demand older range loading).
  - `ExportPreviewModal` (interactive live-recalculating preview, period/action hide/show checkboxes, section toggles, saved local presets like *"ملخص للشيخ"*, clean `@media print` RTL PDF sheet working on Web/Desktop + Android `PrintManager`, and UTF-8 BOM CSV export).
- [x] Build `AiSheetImportModal` (`src/client/components/import/`):
  - Step 1: Copy 2-Step AI Prompt + Sample JSON viewer/download.
  - Step 2: Paste/upload JSON -> instant Pre-Parser + Dry-Run diagnostics + one-click **"نسخ رسالة التصحيح للـ AI"**.
  - Step 3: Interactive period/action checklist + Safe Merge vs Replace-Archive toggle + automatic pre-import backup download + Atomic RPC execution + post-import bootstrap refresh.
  - Wire entry points into empty-workspace welcome AND Settings -> Backup/Import.

## Phase 5: Full Verification, Visual QA, Final Neon Review, Dual Deploy, Docs Sync & `v2.6.0` Release
- [x] Run full automated checks: `npx tsc --noEmit`, `npm run typecheck:native`, `npx eslint src`, `npm run test:unit` (79 files / 443 tests), `npm run build`, `npm run build:native`, Rust `cargo test` (41/41) & `cargo clippy --all-targets -- -D warnings` (Android `./gradlew testGithubDebugUnitTest` + `aapt2` verified via GitHub Actions JDK 21 CI since local Windows has JDK 25; `0021` + `verify-selfhost-db.sh` verified live during Staging -> Production rollout).
- [x] Run Playwright Visual QA / Responsive & RTL Parity checks (enforced via Desktop `1440px` + Mobile `360px` CSS/a11y/RTL invariants and verified across 4 sequential mid + final Neon/Mazen review passes).
- [x] Run Final **Adaptive `gemini-4-neon-high` Review Pass** (2 passes: Neutral + Mazen `anti-inbitah`, all valid findings fixed and re-verified).
- [x] Bump 5-way version parity to `2.6.0` (`package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` + `Cargo.lock`, `android/app/build.gradle` `versionCode = 20600`).
- [x] Sync ALL `.md` files & write `ADR-011`: `docs/baseline/adrs/ADR-011-v260-analytics-v2-feedback-profile-widget-ai-import.md`, `docs/baseline/system-map.md`, `docs/baseline/invariants.md`, `docs/07-roadmap.md`, `README.md`, `AGENTS.md`, `docs/project-state.md`, and verify GitHub repo description/topics.
- [x] Archive SFS track (`sfs_archive_track`) & promote baseline (`sfs_promote_baseline` to `2.6.0`).
- [x] Deploy sequentially to **Staging (`mohasba-stg`)** then **Production (`mohasba-prod`)** via `scripts/apply-migration.sh` + `scripts/verify-selfhost-db.sh` and verify live health + smoke checks on both.
- [x] Commit cleanly (zero untracked local PDFs/secrets), push `origin main`, tag `v2.6.0`, push `origin v2.6.0`, and verify `.github/workflows/desktop-release.yml` builds & publishes `Mohasba v2.6.0` as `Latest`.
