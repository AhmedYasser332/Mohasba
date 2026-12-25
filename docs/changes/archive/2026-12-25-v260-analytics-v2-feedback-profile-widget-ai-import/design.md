# Architectural Design (Mini-RFC) — Mohasba Tracker `v2.6.0`

- **Track:** `lane3-v260-analytics-v2-feedback-profile-widget-ai-import`
- **Target ADR:** `docs/baseline/adrs/ADR-011-v260-analytics-v2-feedback-profile-widget-ai-import.md`
- **Baseline References:** [system-map.md](../../baseline/system-map.md), [invariants.md](../../baseline/invariants.md), [ADR-010](../../baseline/adrs/ADR-010-v252-scale-selfhost-db-turnstile-feedback.md)

---

## 1. Architecture Overview & Module Boundaries

`v2.6.0` preserves Mohasba's **Modular Monolith** and **Anti-Monolith (`<= 600` LOC soft / `900` LOC hard)** constraints across all four layers:

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Pure Domain Layer (`src/domain/*` — 100% pure TS, zero React/Next/DOM/IO)  │
│  ├─ analytics/ (delta, heatmap, muhasabah, export-filter & CSV)            │
│  ├─ ai-import/ (schema, defensive pre-parser, prompt, repair-prompt)       │
│  ├─ feedback.ts (updated schemas, thread types, status labels, scrub)      │
│  ├─ auth-rules.ts (profile field schemas + birth_year/handle/E.164 rules)  │
│  └─ owner-policy.ts (runtime limit bounds, defaults, Arabic `ⓘ` copy)      │
└───────────────────────────────┬──────────────────────┬─────────────────────┘
                                │                      │
          ┌─────────────────────▼───────┐      ┌───────▼─────────────────────┐
          │ Server Layer (`src/server`) │      │ Client + Native (`src/client│
          │  ├─ runtime-policy-cache.ts │      │   + src-tauri + android`)   │
          │  ├─ feedback-service.ts     │      │  ├─ runtime/external-url.ts │
          │  ├─ feedback-inbox-service  │      │  ├─ hooks/usePullToRefresh  │
          │  ├─ reflections-service.ts  │      │  ├─ components/onboarding/  │
          │  ├─ ai-import-service.ts    │      │  ├─ components/feedback/    │
          │  ├─ owner/owner-feedback    │      │  ├─ components/settings/    │
          │  ├─ realtime/event-bus.ts   │      │  │   owner-panel/* + InfoHint
          │  └─ realtime/fcm-sender.ts  │      │  ├─ components/views/       │
          │                             │      │  │   analytics/* + export   │
          │ PostgreSQL 17 (`0021` SQL)  │      │  ├─ components/import/      │
          │  ├─ users (+5 profile cols) │      │  ├─ src-tauri/window_ctrl   │
          │  ├─ system_state (+14 cols) │      │  └─ android/ (Glance Flow,  │
          │  ├─ user_feedback_reports   │      │     PrintManager, FCM retry)│
          │  ├─ feedback_messages       │      └─────────────────────────────┘
          │  ├─ weekly_reflections      │
          │  └─ ai_import_workspace_atomic RPC
          └─────────────────────────────┘
```

---

## 2. Database Schema & Migration `0021` (`supabase/migrations/0021_v260_profile_feedback_limits_reflections.sql`)

Every new table enforces **default-deny RLS** (`ENABLE ROW LEVEL SECURITY`, zero `anon`/`authenticated` policies). Every new function enforces **`SECURITY INVOKER` + `SET search_path = ''` + `REVOKE ALL FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE TO service_role`** (validated by `scripts/verify-selfhost-db.sh`).

### 2.1 `public.users` Profile Columns (100% Idempotent Backfill)
```sql
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'profile_onboarding_completed'
  ) THEN
    ALTER TABLE public.users
      ADD COLUMN IF NOT EXISTS birth_year SMALLINT
        CHECK (birth_year IS NULL OR (birth_year >= 1920 AND birth_year <= 2100)),
      ADD COLUMN IF NOT EXISTS gender TEXT
        CHECK (gender IS NULL OR gender IN ('male', 'female')),
      ADD COLUMN IF NOT EXISTS telegram_handle TEXT
        CHECK (telegram_handle IS NULL OR char_length(telegram_handle) BETWEEN 3 AND 33),
      ADD COLUMN IF NOT EXISTS whatsapp_phone TEXT
        CHECK (whatsapp_phone IS NULL OR char_length(whatsapp_phone) BETWEEN 7 AND 20),
      ADD COLUMN profile_onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;

    -- Backfill ONLY once when column is first added; re-running migration never resets new users
    UPDATE public.users SET profile_onboarding_completed = TRUE;
  END IF;
END $$;
```

### 2.2 `public.system_state` Live Runtime Policy Columns (`id = 1`)
Nullable override columns (`NULL` = use env/built-in default) with strict bounds:
- `signup_web_ip_max INTEGER CHECK (signup_web_ip_max IS NULL OR signup_web_ip_max BETWEEN 1 AND 500)`
- `signup_web_global_max INTEGER CHECK (signup_web_global_max IS NULL OR signup_web_global_max BETWEEN 1 AND 10000)`
- `signup_native_ip_max INTEGER CHECK (signup_native_ip_max IS NULL OR signup_native_ip_max BETWEEN 1 AND 500)`
- `signup_native_global_max INTEGER CHECK (signup_native_global_max IS NULL OR signup_native_global_max BETWEEN 1 AND 10000)`
- `feedback_enabled BOOLEAN NOT NULL DEFAULT TRUE`
- `feedback_github_auto_publish BOOLEAN NOT NULL DEFAULT TRUE`
- `feedback_user_hourly_max INTEGER CHECK (feedback_user_hourly_max IS NULL OR feedback_user_hourly_max BETWEEN 1 AND 50)`
- `feedback_user_daily_max INTEGER CHECK (feedback_user_daily_max IS NULL OR feedback_user_daily_max BETWEEN 1 AND 200)`
- `feedback_global_hourly_max INTEGER CHECK (feedback_global_hourly_max IS NULL OR feedback_global_hourly_max BETWEEN 1 AND 1000)`
- `feedback_github_daily_max INTEGER CHECK (feedback_github_daily_max IS NULL OR feedback_github_daily_max BETWEEN 0 AND 200)`
- `feedback_max_images INTEGER CHECK (feedback_max_images IS NULL OR feedback_max_images BETWEEN 0 AND 5)`
- `feedback_github_maturity_hours INTEGER CHECK (feedback_github_maturity_hours IS NULL OR feedback_github_maturity_hours BETWEEN 0 AND 720)`
- `fcm_hourly_soft_high_cap INTEGER CHECK (fcm_hourly_soft_high_cap IS NULL OR fcm_hourly_soft_high_cap BETWEEN 1 AND 500)`
- `fcm_hourly_hard_cap INTEGER CHECK (fcm_hourly_hard_cap IS NULL OR fcm_hourly_hard_cap BETWEEN 1 AND 1000)`
- Table constraint: `CHECK (fcm_hourly_soft_high_cap IS NULL OR fcm_hourly_hard_cap IS NULL OR fcm_hourly_hard_cap >= fcm_hourly_soft_high_cap)`

### 2.3 `public.user_feedback_reports` & `public.feedback_messages`
- `user_feedback_reports`:
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`
  - `client_request_id UUID` (ordinary `UNIQUE (user_id, client_request_id)` constraint — PostgreSQL allows multiple `NULL`s and satisfies `ON CONFLICT (user_id, client_request_id)` cleanly without `42P10`!)
  - `UNIQUE (user_id, id)` (backs composite tenant FK from `feedback_messages` per `invariants.md` §1.2)
  - `category TEXT NOT NULL CHECK (category IN ('bug', 'enhancement', 'feedback'))`
  - `title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 140)`
  - `message TEXT NOT NULL DEFAULT '' CHECK (char_length(message) <= 2000)`
  - `tech_info JSONB`
  - `status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'awaiting_user', 'resolved', 'closed'))`
  - `github_block_reason TEXT CHECK (github_block_reason IS NULL OR github_block_reason IN ('user_opt_out', 'credential_detected'))` (immutable privacy guard enforced on BOTH auto & manual GitHub publish!)
  - `github_delivery_state TEXT NOT NULL DEFAULT 'none' CHECK (github_delivery_state IN ('none', 'delivering', 'published', 'blocked', 'failed'))`
  - `github_delivery_claimed_at TIMESTAMPTZ` (30s atomic claim lease)
  - `github_issue_number INTEGER`
  - `github_issue_url TEXT`
  - `github_issue_state TEXT CHECK (github_issue_state IS NULL OR github_issue_state IN ('open', 'closed'))`
  - `github_synced_at TIMESTAMPTZ`
  - `image_count SMALLINT NOT NULL DEFAULT 0 CHECK (image_count BETWEEN 0 AND 5)`
  - `telegram_delivery_state TEXT NOT NULL DEFAULT 'pending' CHECK (telegram_delivery_state IN ('pending', 'delivering', 'delivered', 'failed'))`
  - `telegram_delivery_claimed_at TIMESTAMPTZ` (30s atomic claim lease)
  - `user_unread_count INTEGER NOT NULL DEFAULT 0 CHECK (user_unread_count >= 0)`
  - `owner_unread_count INTEGER NOT NULL DEFAULT 1 CHECK (owner_unread_count >= 0)`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - Indexes: `(user_id, created_at DESC)`, `(status, updated_at DESC)`, partial index on `(user_id) WHERE user_unread_count > 0`.
- `feedback_messages`:
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `report_user_id UUID NOT NULL`
  - `report_id UUID NOT NULL`
  - `FOREIGN KEY (report_user_id, report_id) REFERENCES public.user_feedback_reports(user_id, id) ON DELETE CASCADE` (strict composite tenant FK matching `invariants.md` §1.2)
  - `sender_role TEXT NOT NULL CHECK (sender_role IN ('user', 'owner'))`
  - `sender_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL`
  - `body TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1500)`
  - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
  - Index: `(report_id, created_at ASC)`.

### 2.4 `public.weekly_reflections`
- `user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`
- `week_start_date DATE NOT NULL`
- `reflection_text TEXT NOT NULL DEFAULT '' CHECK (char_length(reflection_text) <= 2000)`
- `next_week_intention TEXT NOT NULL DEFAULT '' CHECK (char_length(next_week_intention) <= 500)`
- `version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)`
- `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- `PRIMARY KEY (user_id, week_start_date)`

### 2.5 Atomic RPCs (`ai_import_workspace_atomic`, `append_feedback_message_atomic`, `mark_feedback_read_atomic`, `upsert_weekly_reflection_atomic`, `import_weekly_reflections_chunk_atomic`)
All functions use `SECURITY INVOKER`, `SET search_path = ''`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, and `GRANT EXECUTE TO service_role`.

- **`public.ai_import_workspace_atomic(p_user_id UUID, p_expected_workspace_epoch INTEGER, p_client_request_id UUID, p_mode TEXT, p_overwrite_conflicts BOOLEAN, p_today_iso DATE, p_periods JSONB, p_actions JSONB, p_logs JSONB) RETURNS JSONB`**
  1. Locks `public.app_settings` (`WHERE user_id = p_user_id FOR UPDATE`); raises exception if `NOT FOUND`. If `p_client_request_id` was already recorded in `applied_mutations` for `p_user_id`, returns idempotent cached result without re-running! Otherwise verifies `workspace_epoch = p_expected_workspace_epoch` (`USING ERRCODE = 'P0409'` on mismatch).
  2. **Single Normalizer & Locked Relation Verification:** `ai-import-service.ts` performs Arabic title matching in TypeScript and passes optional `matched_id` (plus `expected_title` / `expected_period_id`) on each period/action item; the RPC stores `client_key -> uuid` mappings strictly in local PL/pgSQL `JSONB` variables (NEVER `CREATE TEMP TABLE`) and re-verifies every `matched_id` under the `app_settings` lock (`user_id = p_user_id AND archived_at IS NULL`, resolved `period_id` match, `title` unchanged, and `measurement_type` equality on actions; raising `USING ERRCODE = 'P0409'` on conflict).
  3. **Overlapping-History Guard (BOTH Modes):** In `replace_archive`, rejects non-empty `p_logs` when active periods exist (`P0409`) and sets `archived_at = GREATEST(active_from, p_today_iso)` on active rows. In `merge`, rejects any proposed backdating (`v_action_start`) that overlaps an archived action's `[active_from..archived_at]` interval (`P0409`) so two sequential imports can never duplicate historical dates!
  4. Validates every log date in `p_logs` is strictly within `DATE '2020-01-01' .. p_today_iso` and validates `percent_value` (`1..99` strictly when `status = 'PERCENT'` and `supports_percentage = true`; `NULL` otherwise).
  5. For each period in `p_periods`: computes `v_period_start := LEAST(p_today_iso, earliest_log_date_for_period)`; when valid `matched_id` is present in `'merge'` mode, backdates `active_from = LEAST(active_from, v_period_start)` if needed, else inserts with `active_from = v_period_start`.
  6. For each action in `p_actions`: resolves `period_id` from local `JSONB` map, computes `v_action_start := LEAST(p_today_iso, earliest_log_date_for_action)`; when valid `matched_id` is present in `'merge'` mode, enforces `measurement_type` & `period_id` equality (`P0409` on mismatch) and backdates `active_from` and earliest `target_versions.effective_from` if historical logs predate them; else inserts action + initial `target_versions` row (`effective_from = v_action_start`).
  7. **Post-Insert Cap Enforcement:** Runs `SELECT count(*)` on active (`archived_at IS NULL`) periods (`<= 40`) and active actions (`<= 250`) AFTER step 5–6; raises `USING ERRCODE = 'P0422'` to roll back cleanly if exceeded.
  8. Deduplicates `p_logs` by `(action_id, log_date)` (keeping last occurrence cleanly before upsert so PostgreSQL never raises `21000`), resolves each log's temporal `target_version_id` via `SELECT id FROM public.target_versions WHERE user_id = p_user_id AND action_id = v_action_id AND effective_from <= v_log_date ORDER BY effective_from DESC LIMIT 1`, sets `client_updated_at = now()`, and upserts strictly on **`ON CONFLICT (action_id, log_date)`** (matching `daily_logs` real PK from `0001_init.sql:141`!):
     - When `p_overwrite_conflicts = false` (Safe Merge): `DO UPDATE SET status = EXCLUDED.status, percent_value = EXCLUDED.percent_value, target_version_id = EXCLUDED.target_version_id, availability_override = NULL, qadaa_resolved_at = NULL, note = COALESCE(EXCLUDED.note, daily_logs.note), client_updated_at = now(), row_version = daily_logs.row_version + 1, updated_at = now() WHERE daily_logs.status IS NULL AND daily_logs.availability_override IS NULL AND daily_logs.note IS NULL`.
     - When `p_overwrite_conflicts = true`: `DO UPDATE SET status = EXCLUDED.status, percent_value = EXCLUDED.percent_value, target_version_id = EXCLUDED.target_version_id, availability_override = NULL, qadaa_resolved_at = NULL, note = COALESCE(EXCLUDED.note, daily_logs.note), client_updated_at = now(), row_version = daily_logs.row_version + 1, updated_at = now()`.
  9. Increments `app_settings.workspace_epoch = workspace_epoch + 1`, records `p_client_request_id` in `applied_mutations`, and returns `{ workspace_epoch, created_periods, matched_periods, created_actions, matched_actions, inserted_logs, updated_logs, skipped_logs }`.
  10. Also extends `reset_workspace_atomic` to clear `public.weekly_reflections` for `p_user_id`, adds `public.upsert_weekly_reflection_atomic(p_user_id, p_expected_workspace_epoch, p_week_start_date, p_expected_version, p_reflection_text, p_next_week_intention)` (locking `app_settings FOR SHARE`, rejecting stale epoch/version with `P0409`), and adds `public.import_weekly_reflections_chunk_atomic(p_user_id, p_replace_existing, p_reflections)` called in `<= 50`-row chunks inside `processImportChunk` (staying strictly within the `340 KiB` import transport cap!).

- **`public.append_feedback_message_atomic(p_report_id UUID, p_sender_role TEXT, p_sender_user_id UUID, p_body TEXT, p_new_status TEXT DEFAULT NULL, p_max_messages INTEGER DEFAULT 20) RETURNS JSONB`**
  - Locks `user_feedback_reports` `WHERE id = p_report_id FOR UPDATE`, verifies ownership (`user_id = p_sender_user_id`) & non-closed status for `'user'`, **rejects any non-null `p_new_status` when `p_sender_role = 'user'`** (`P0403`), enforces `count(*) < p_max_messages` atomically, inserts into `feedback_messages` with `report_user_id = v_report.user_id` (satisfying composite tenant FK), atomically increments `user_unread_count` or `owner_unread_count`, optionally updates `status` (owner only), and returns `{ message_id, status, user_unread_count, owner_unread_count, report_owner_id }`.

- **`public.mark_feedback_read_atomic(p_report_id UUID, p_reader_role TEXT, p_user_id UUID) RETURNS INTEGER`**
  - Locks `user_feedback_reports` `FOR UPDATE`, verifies ownership for `'user'`, resets `user_unread_count = 0` (or `owner_unread_count = 0` for `'owner'`), and returns remaining total unread count for that user.

---

## 3. Deep Technical Design for Key Subsystems

### 3.1 Android Glance Reactive State Architecture
- **`WidgetUiStateHub.kt` (new object in `widgets/`):**
  - Holds a single immutable `StateFlow<WidgetRenderSnapshot?>` (carrying monotonic `renderGen: Long`, `evaluatedAtMs: Long`, `meta`, `horizon`, `pending`, `attentionCount`, `refreshingStartedAtMs`, and `lastError`), plus `@Volatile var refreshingStartedAtMs: Long = 0L` and `@Volatile var lastError: String? = null` (so cross-thread reads inside `ForceWidgetSyncAction` and `provideGlance` are always coherent, and `StateFlow` NEVER suppresses equal-data recomposition across prayer boundaries!).
  - `hydrateFromDiskAndPublish(appCtx)` runs on `Dispatchers.IO` inside `refreshMutex.withLock { ... }`, reads `SnapshotStore` + `PendingMutationQueue`, and publishes a fresh `WidgetRenderSnapshot` to `stateFlow`.
- Inside `QuickLogGlanceWidget.provideGlance` & `CompactStatusGlanceWidget.provideGlance`:
  - Unconditionally calls `WidgetUiStateHub.hydrateFromDiskAndPublish(context.applicationContext)` BEFORE `provideContent { ... }` (never "only if null", because Android keeps app processes cached for hours across prayer boundaries, resizes, and dark-mode switches).
  - Inside `provideContent { ... }`: collects `val snapshot by WidgetUiStateHub.stateFlow.collectAsState()` so any active ~45s `AppWidgetSession` recomposes immediately without stale frozen `val`s. Keep `scheduleNextBoundaryRedraw()` strictly outside `@Composable`.
- Inside `WidgetRefreshCoordinator.refreshAllWidgets(context)`:
  1. Calls `WidgetUiStateHub.hydrateFromDiskAndPublish(appCtx)` (acquires and **immediately releases** `refreshMutex`).
  2. **Strictly OUTSIDE `refreshMutex`**, calls `QuickLogGlanceWidget().updateAll(appCtx)` and `CompactStatusGlanceWidget().updateAll(appCtx)` — guaranteeing ZERO non-reentrant Kotlin `Mutex` self-deadlock when `updateAll()` wakes `provideGlance()`!
- **Non-Deadlocking Refresh Watchdog:** `ForceWidgetSyncAction` stays clickable even if `…` is shown and checks `(nowMs - WidgetUiStateHub.refreshingStartedAtMs) >= 15_000L` to treat expired state as recoverable. `finally` clears `refreshingStartedAtMs = 0L` and calls `WidgetRefreshCoordinator.refreshAllWidgets(appCtx)` inside `withContext(NonCancellable)`.

### 3.2 Feedback Multipart Image Pipeline (Zero Permanent Storage, Zero Public Leak)
- Client (`feedback-image-utils.ts`):
  - Listens for `paste` event on `FeedbackModal` (`clipboardData.items` filtering `image/*`) + `<input type="file" accept="image/png,image/jpeg,image/webp" multiple>`.
  - Uses offscreen `<canvas>` to resize longest edge to `<= 1600px` and re-encode as `image/jpeg` (quality `0.82`) or `image/webp` so EXIF GPS metadata is **automatically stripped** and size stays `<= 1.2 MiB`! Updates `next.config.ts:36` CSP `img-src 'self' data: blob:;` so `URL.createObjectURL(blob)` previews render cleanly in Web production (with `URL.revokeObjectURL` cleanup on remove/unmount).
  - Submits `FormData` (`payload` JSON field including `client_request_id` UUID + `image_0`, `image_1`, `image_2` blobs) via `apiFetchJson` (updated in `src/client/api/api-client.ts:208` with `!(init.body instanceof FormData)` so `Content-Type: application/json` never overwrites the multipart boundary!) with a `35s` client timeout.
- Server (`POST /api/feedback` + `feedback-service.ts`):
  - Enforces `verifyCsrf` strictly on Web cookie mode BEFORE reading any body, checks `Content-Type` is strictly `application/json` or `multipart/form-data` (rejecting others with `415`), reads `req.body` into a dynamically bounded `Uint8Array` (`Math.min(7 MiB, liveMaxImages * 1.25 MiB + 64 KiB)`), and parses via `new Response(buf, { headers: { 'content-type': ct } }).formData()` (zero `Body is unusable` stream lock!).
  - Magic-byte checks every uploaded image (`89 50 4E 47` PNG, `FF D8 FF` JPEG, `52 49 46 46 ... 57 45 50 42` WebP) and enforces per-file `<= 1.25 MiB`.
  - Scrubs Mohasba credentials (`v2.*`, `mhs_dt_*`, recovery codes) BEFORE persisting to `user_feedback_reports` AND uses that same credential-scrubbed text for private Telegram delivery (never echoing raw tokens to Telegram or DB). Inserts via `INSERT ... ON CONFLICT (user_id, client_request_id) DO NOTHING RETURNING id` so concurrent duplicates never double-deliver; on an idempotent retry hit where `telegram_delivered = false`, claims & retries Telegram delivery with the retry's attached images. Honors explicit `publish_public_issue === false` from legacy `v2.5.2` native clients! Runs GitHub Issue creation (`5s` timeout, strictly scrubbed text when `>= 15` chars and zero detected credentials, zero images/PII) and Telegram delivery (`15s` timeout: `sendMessage` with user profile + `sendPhoto`/`sendMediaGroup` with `reply_to_message_id`) **in parallel (`Promise.allSettled`)** and updates `github_issue_*` / `telegram_delivered` cleanly!
  - `runtime-policy-cache.ts` validates/clamps effective cross-field limit pairs (`soft <= hard`, `hourly <= daily`, `ip <= global`) and gracefully falls back to env/built-in defaults if DB read transiently fails.

### 3.3 Runtime Policy Live Cache (`runtime-policy-cache.ts`)
- Single-row query on `system_state` (`id = 1`) cached in `globalThis[Symbol.for('mohasba.runtimePolicy.v1')]` for `15s` with single-flight promise deduplication.
- **Fail-Closed Transient DB Behavior:** Retains the last-known-good loaded policy across transient DB errors; on cold-start DB failure, fails closed for security-sensitive external publication (`feedbackGithubAutoPublish = false`) while keeping conservative rate caps active (clearly distinguishing a valid DB `NULL` override from a failed query!).
- Immediately invalidated on `PATCH /api/owner/settings` and resettable in unit tests.
- Consumers:
  - `buildSignupQuotaBuckets()` (`src/server/access/rate-limit.ts`)
  - `submitUserFeedback()` (`src/server/services/feedback-service.ts`)
  - `fcm-sender.ts` (`HOURLY_SOFT_HIGH_CAP` / `HOURLY_HARD_CAP`)
  - `GET /api/auth/config` & `GET /api/bootstrap` (`feedback_channels.enabled`, `feedback_channels.max_images`, `feedback_unread_count`).

### 3.4 Tauri Desktop External URL Opener, Linux WebKitGTK Print Fallback & Safe Refresh
- `src-tauri/src/window_controls.rs`:
  - Add `#[tauri::command] pub fn open_external_url(app: AppHandle, window: WebviewWindow, url: String) -> Result<(), String>`:
    - Calls `ensure_main_window(&window)?;`
    - Parses with `tauri::Url::parse(&url)` (zero new Cargo dependencies) — strictly allows ONLY `https` and `mailto` schemes, rejects control chars and lengths `> 2048`.
    - Calls `app.opener().open_url(parsed.as_str(), None::<&str>)`.
  - Add `#[tauri::command] pub fn print_current_window(window: WebviewWindow) -> Result<(), String>` (`ensure_main_window(&window)?; window.print().map_err(|e| e.to_string())`) so Linux WebKitGTK (AppImage/Nix) prints reliably whenever JS `window.print()` is unsupported.
  - Register both in `src-tauri/src/lib.rs` `generate_handler![]` and allowlist in `src-tauri/permissions/main-commands.toml` (NEVER granted to `alarm-popup`).

### 3.5 Interactive Export Preview & Cross-Platform PDF Printing + Dedicated Android `FileProvider`
- **Pure `@media print` Portal (Web, Tauri Desktop, AND Async Android `PrintManager`):**
  - Mount `<div className="mohasba-print-portal">` via `createPortal(..., document.body)` whenever `ExportPreviewModal` is open.
  - Pure CSS rules (ZERO `body.mohasba-printing` class juggling and ZERO reliance on `afterprint` events/timers, which Android `WebView` never fires while async `PrintManager` is open!):
    ```css
    @media screen { .mohasba-print-portal { display: none; } }
    @media print {
      body > *:not(.mohasba-print-portal) { display: none !important; }
      .mohasba-print-portal {
        display: block !important;
        background: #ffffff !important;
        color: #111827 !important;
        --bg-page: #ffffff;
        --bg-card: #ffffff;
        --text-main: #111827;
        --text-muted: #4b5563;
        --border-hairline: #d1d5db;
      }
      html, body { background: #ffffff !important; color: #111827 !important; height: auto !important; overflow: visible !important; color-scheme: light !important; }
    }
    ```
  - Clicking "طباعة / حفظ PDF" triggers `window.print()` on Web, `print_current_window` (with `window.print()` fallback) on Tauri Desktop (ensuring Linux WebKitGTK reliability), and `MohasbaPrintPlugin.printCurrentWebView({ jobName })` (guarded by `activity?.takeUnless { it.isFinishing || it.isDestroyed }`) on Capacitor Android.
- **Dedicated Subclassed Main-Manifest `ExportFileProvider` for CSV & Pre-Import JSON Backup on Android (`github` + `play` flavors):**
  - Add `class ExportFileProvider : androidx.core.content.FileProvider()` in `android/app/src/main/java/me/medolingo/mohasba/android/ExportFileProvider.kt` and declare `<provider android:name=".ExportFileProvider" android:authorities="${applicationId}.exports.fileprovider" android:exported="false" android:grantUriPermissions="true">` in `android/app/src/main/AndroidManifest.xml`, backed by `android/app/src/main/res/xml/export_file_paths.xml` (`<cache-path name="exports" path="exports/" />`) — zero Manifest Merger collision with `github`-only `androidx.core.content.FileProvider` (`apkupdate.fileprovider`) and zero extra permissions in `aapt2` matrix.
  - `MohasbaPrintPlugin.shareTextFile({ filename, mimeType, content })` validates strict MIME allowlist (`text/csv`, `application/json`) and basename (rejecting `/`, `\`, `..`), purges ONLY subdirectories older than `1 hour` in `cacheDir/exports/` (also purged on `MainActivity.onCreate`), writes UTF-8 content into a unique immutable directory `cacheDir/exports/<uuid>/<sanitizedName>` (preventing attachment substitution across sequential shares!), grants `Intent.FLAG_GRANT_READ_URI_PERMISSION`, sets `ClipData.newRawUri(...)` (Android 10+ Chooser requirement), and launches `Intent.createChooser(...)`.
  - UTF-8 BOM (`\uFEFF`) + formula-injection neutralization (`=+-@\t\r` prefixed with `'` on **text cells ONLY**, never numeric/delta columns like `-4%`) applies across all platforms.

---

## 4. Risks & Edge Cases (Concrete Failure Scenarios & Mitigations)

| # | Concrete Failure Scenario | Impact | Proportionate Mitigation |
|---|---|---|---|
| R1 | **Glance `provideContent` tries calling `suspend` DataStore read on UI thread, deadlocks non-reentrant `refreshMutex`, or shows stale cached process data** | Widget freezes, crashes Launcher, or shows expired prayer window | Unconditionally hydrate `WidgetUiStateHub` on `Dispatchers.IO` inside `provideGlance` via `hydrateFromDiskAndPublish(appCtx)` (which acquires & releases `refreshMutex`); call `updateAll()` strictly OUTSIDE `refreshMutex`. |
| R2 | **Large multipart feedback upload exhausts Node container RAM, fails on `apiFetchJson` header override, or creates duplicate reports on 3G retry** | OOM / broken uploads / duplicate spam | Fix `apiFetchJson` to skip JSON header for `FormData`, enforce `verifyCsrf` BEFORE body read, bound `Uint8Array` to `5 MiB` + `new Response(buf).formData()`, validate magic bytes (`PNG`/`JPEG`/`WebP`), add `(user_id, client_request_id)` unique index, and run GitHub + Telegram in parallel (`Promise.allSettled`). |
| R3 | **Malicious or malformed AI-generated JSON imports duplicate actions, Excel `1900-01-01` dates, duplicate-key `21000` errors, or corrupt existing daily logs** | Data corruption / broken workspace | Defensive Pre-Parser + Zod schema (`2020-01-01 <= log_date <= today`, deduped `(period, action, log_date)`) + Dry-Run Preview + automatic pre-import JSON backup (`shareTextFile` on Android) + `drainBeforeCrud()` + default non-destructive `merge` (`ON CONFLICT DO NOTHING`) + single `ai_import_workspace_atomic` RPC locking `app_settings FOR UPDATE`, temporal `target_version_id` lookup, `P0409` on type mismatch, and strict caps (`<=20` periods, `<=150` actions, `<=3,000` logs within `512 KiB`; `<=40`/`<=250` active totals). |
| R4 | **CSV Formula Injection via user notes/action titles exported to Excel (`=CMD|...`)** | Security risk when mentor opens exported CSV in Excel | Neutralize any CSV cell starting with `=`, `+`, `-`, `@`, `\t`, or `\r` by prefixing `'` inside `analytics-export.ts`, verified by unit tests. |
| R5 | **Hidden private deed leaks indirectly into Export Preview via overall percentage denominator or Qadaa count** | Privacy violation when sharing report with mentor | Filter `periods` and `actions` FIRST inside `computeFilteredExportReport()`, recompute every metric, overall rate, daily score, and Qadaa count exclusively from the visible subset, and assert invariance in unit tests (`report(full - hidden) === report(without_hidden)`). |
| R6 | **Pull-to-Refresh hijacks weekly matrix horizontal scroll or fires while a modal/bottom-sheet is open** | Frustrating mobile UX | Activate only when `scrollTop <= 0`, no open modal/dialog (`aria-modal="true"` absent), vertical touch gesture ratio `dy > 1.5 * |dx|`, and ignore touches starting inside horizontal scroll containers (`.matrix-scroll`). |
| R7 | **GitHub Issue state sync inside `GET /api/feedback` slows down modal open or hits GitHub rate limit** | Slow UI / 403 from GitHub API | Cache `github_synced_at` per report with `5-minute` TTL, sync at most `5` open issues per request with `2.5s` timeout, and degrade silently to last stored DB state on any GitHub error. |
| R8 | **Owner Panel `ⓘ` tooltips clip off-screen on `360px` mobile RTL or fail to open without a mouse** | Unusable mobile Admin Panel | Build reusable `InfoHint` button (`min-w-[36px]` visual / `44px` hit target) supporting desktop hover/focus AND mobile click/tap toggle with viewport-clamped popover positioning and Escape/outside-tap dismiss. |
| R9 | **Existing 10 live users get ambushed by forced onboarding modal after `v2.6.0` deploy** | Annoying UX regression | Migration `0021` sets `profile_onboarding_completed = TRUE` for all existing rows in `public.users`; only newly created accounts start with `FALSE`. |
| R10 | **Historical Weekly Muhasabah / Heatmap fetches trigger redundant `/api/logs` requests or stall offline** | Excess DB load / broken offline view | Maintain an in-memory fetched date-span cache (`loadedRanges`) in the Analytics view, coalesce overlapping requests, bound single fetches to `<= 366` days (matching `/api/logs` server guard), and fall back gracefully to local IndexedDB logs with an offline notice when offline. |

---

## 5. Verification & Review Plan

1. **Plan Gate Reviews (Before Phase 1 Code):**
   - Adaptive Saturation `gemini-4-neon-high` passes (Pass 1 Neutral -> fix -> Pass 2+ `anti-inbitah` Mazen until saturated).
   - 1 × `claude-opus-5-5-high` final plan review.
   - 1 × `gpt-6.3-astra` high review via `codex-delegate`.
2. **Implementation Reviews:**
   - Mid-implementation Adaptive `gemini-4-neon-high` pass after Phase 3 (covering DB, Backend, Android Widget/PrintManager, Pull-to-Refresh, Profile, Two-Way Feedback, Owner Controls).
   - Final Adaptive `gemini-4-neon-high` pass after Phase 4/5 (covering Analytics v2, Weekly Muhasabah, Interactive Export Preview, AI Smart Import, Visual QA).
3. **Automated & Live Verification:**
   - `npx tsc --noEmit`, `npm run typecheck:native`, `npx eslint src`, `npm run test:unit`, `npm run build`, `npm run build:native`.
   - Rust (`src-tauri/`): `cargo test` + `cargo clippy --all-targets -- -D warnings`.
   - Android (`android/`): `./gradlew testGithubDebugUnitTest assembleGithubDebug` (verifying `MohasbaApiClientTest`, `WidgetStateResolverTest`, `MohasbaPrintPlugin`, Glance compilation).
   - Visual QA (via subagent returning text-only findings) across Desktop `1440px` (`125% DPI`) & Mobile `360px` (`130%` font scale) in Light & Dark modes.
   - Sequential deploy to BOTH Staging (`mohasba-stg`) and Production (`mohasba-prod`) using `scripts/apply-migration.sh` + `scripts/verify-selfhost-db.sh`.
   - Full `.md` sync (`docs/baseline/{system-map,invariants}.md`, `ADR-011`, `docs/07-roadmap.md`, `README.md`, `AGENTS.md`, `docs/project-state.md`) + 5-way version bump to `2.6.0` + Git tag `v2.6.0` auto-release CI!
