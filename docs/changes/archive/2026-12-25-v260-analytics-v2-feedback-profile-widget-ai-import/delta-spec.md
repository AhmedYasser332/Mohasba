# Delta Specification — Mohasba Tracker `v2.6.0`

This delta spec defines the exact behavioral changes, user flows, contracts, and acceptance criteria layered onto baseline `v2.5.2` (`docs/baseline/system-map.md`, `docs/baseline/invariants.md`).

---

## 1. Android Widget Real-Time, Fetch Reliability, `PrintManager` & External URLs

### 1.1 Reactive Jetpack Glance State (`android/app/src/main/java/me/medolingo/mohasba/android/widgets/`)
- Introduce a reactive `WidgetUiStateHub` holding `StateFlow<WidgetRenderSnapshot?>` (carrying immutable `renderGen: Long`, `evaluatedAtMs: Long`, `meta`, `horizon`, `pending`, `attentionCount`, `refreshingStartedAtMs`, and transient `lastError`) with `@Volatile` `refreshingStartedAtMs`, collected inside `provideContent { ... }` of both `QuickLogGlanceWidget` and `CompactStatusGlanceWidget`. Including monotonic `renderGen` + `evaluatedAtMs` guarantees `StateFlow` NEVER suppresses recomposition across prayer boundaries even when persisted disk bytes are unchanged.
- `WidgetRefreshCoordinator.refreshAllWidgets(context)` MUST:
  1. Serialize disk hydration + `WidgetUiStateHub.stateFlow` publishing via `refreshMutex` (`hydrateFromDiskAndPublish(appCtx)` on `Dispatchers.IO`).
  2. Release `refreshMutex` **BEFORE** calling `QuickLogGlanceWidget().updateAll(appCtx)` and `CompactStatusGlanceWidget().updateAll(appCtx)` (preventing non-reentrant Kotlin `Mutex` self-deadlock when `updateAll()` invokes `provideGlance()`).
- `ForceWidgetSyncAction.onAction()`:
  - Tracks `@Volatile refreshingStartedAtMs` in `WidgetUiStateHub`; ignores duplicate taps only while `refreshingStartedAtMs > 0L && (nowMs - refreshingStartedAtMs) < 15_000L` (if `>= 15_000L`, treats stale state as expired and recovers cleanly so `…` can NEVER deadlock).
  - Wraps `finally` state clearing (`clearWidgetRefreshing()` + `refreshAllWidgets(appCtx)`) inside `withContext(NonCancellable)` so Glance broadcast cancellation (`~10s`) NEVER strands `…`.
  - Runs `WidgetSyncRunner.launchSingleFlightSync(...)` with bounded `7.5s` foreground wait before handing off seamlessly to `WidgetSyncWorker.enqueueExpeditedSyncReplace(appCtx)`.

### 1.2 Widget Sync & FCM Hardening (`MohasbaApiClient.kt`, `WidgetSyncRunner.kt`, `capacitor-push.ts`, `fcm-sender.ts`)
- **Null-Coercion Fix (`MohasbaApiClient.kt:232-233`):** Guard both `status` and `availability_override` with `if (rowObj.isNull(...)) null else rowObj.optString(...).ifEmpty { null }`. Add unit tests in `MohasbaApiClientTest.kt` asserting JSON `null` decodes to Kotlin `null`, never `"null"`.
- **Realistic Timeouts:** Increase `directHttpClient` in `MohasbaApiClient.kt` from `5s` total to `connectTimeout(5s)`, `readTimeout(8s)`, `callTimeout(10s)` (and worker client `20s`), and split Step A (`POST /api/sync`) vs Step B (`GET /api/widget/snapshot`) timeouts cleanly.
- **No Silent Failure Masking:**
  - `SnapshotStore.commitFromBackgroundWorker()` returning `false` on decode error MUST return `WidgetSyncOutcome.TRANSIENT_ERROR` (not `SUCCESS`) and surface a short Arabic status chip on the widget (`تعذّر التحديث — اضغط ↻`).
  - `WidgetSyncRunner` MUST route `WidgetSyncWorker.doWork()` through `launchSingleFlightSync()`, mark poisoned `PermanentClientError` head items `attentionNeeded = true` so the queue never deadlocks, and set `authRequired = true` if `SecureTokenRepository` returns `null` for an active non-logged-out scope.
  - `MohasbaWidgetBridgePlugin.forceRefreshWidgets()` MUST await outcome (with fallback enqueue) and return `{ ok, outcome }` truthfully to UI.
- **FCM Registration & Server Limits:**
  - `CapacitorRuntimeBridge.tsx` retries `syncAndroidFcmTokenToServer()` on `appStateChange` resume and `online` transitions whenever token registration has not succeeded for the active `(serverOrigin, userId)` session (debounced/idempotent).
  - `fcm-sender.ts` logs structured warnings (with zero PII/tokens) on OAuth/FCM HTTP failures and reads live owner-configured hourly caps (`fcm_hourly_soft_high_cap` default `40`, `fcm_hourly_hard_cap` default `100`).

### 1.3 Native Android `PrintManager` & File-Share Bridge + Unified `openExternalUrl`
- Add `MohasbaPrintPlugin.kt` registered in `MainActivity.kt` exposing:
  1. `printCurrentWebView({ jobName })` via Android `PrintManager` + `webView.createPrintDocumentAdapter(jobName)` on UI thread guarded by `activity?.takeUnless { it.isFinishing || it.isDestroyed }` (`minSdk 24+`, zero extra permissions in `aapt2` matrix).
  2. `shareTextFile({ filename, mimeType, content })` validating strict MIME allowlist (`text/csv`, `application/json`) and basename (rejecting path separators/`..`), writing UTF-8 text into a **unique immutable per-invocation directory** `cacheDir/exports/<uuid>/<sanitizedName>` (purging ONLY directories older than `1 hour` so a newer export NEVER overwrites an earlier shared attachment URI!), and launching Android `Intent.ACTION_SEND` via a dedicated 2-line `FileProvider` subclass (`class ExportFileProvider : androidx.core.content.FileProvider()`, declared as `.ExportFileProvider` in `src/main/AndroidManifest.xml` with `${applicationId}.exports.fileprovider` and `@xml/export_file_paths` so it NEVER collides with `github` flavor's `androidx.core.content.FileProvider` during Android Manifest Merger; sets `FLAG_GRANT_READ_URI_PERMISSION` + `ClipData.newRawUri(...)`, zero extra permissions in `aapt2` matrix).
- Add `src/client/runtime/external-url.ts` exporting `openExternalUrl(url: string): Promise<boolean>`:
  - Validates strictly `https:` or `mailto:` (blocks `javascript:`, `file:`, `data:`, `http:` non-loopback).
  - **Tauri Desktop:** invokes new least-privilege Rust command `open_external_url(url)` (`ensure_main_window`, `main-commands.toml`, validated via `tauri::Url::parse` in Rust without adding a new crate, before `app.opener().open_url(...)`).
  - **Capacitor Android:** uses `@capacitor/browser` `Browser.open({ url })` for `https:` and `window.location.href = url` for `mailto:`.
  - **Web:** `window.open(url, '_blank', 'noopener,noreferrer')`.
  - Wire into `FeedbackModal` (GitHub issue links in success + My Reports), `HelpInstallSupportCard`, `AuthStandardView`, and `AuthResetPasswordView`.

---

## 2. Pull-to-Refresh & Quick Manual Refresh

- **Mobile (`Android` & Mobile Web `< 1024px`):** `usePullToRefresh` hook mounted on the main workspace scroll container (with CSS `overscroll-behavior-y: contain` so Chrome Mobile Web's native pull-to-reload does not fire concurrently):
  - Activates ONLY when vertical touch drag starts at `scrollTop <= 0`, no modal/dialog/drawer is open, and horizontal swipe delta is strictly smaller than vertical pull (`|dy| > |dx| * 1.5`) so weekly horizontal scroll is never hijacked.
  - Displays a calm Al-Mizan indicator bar (*«اسحب للتحديث»* -> *«اترك للتحديث الآن»* -> *«جاري المزامنة...»*); releasing past `68px` threshold triggers `refreshNow()` (drains outbox + fetches fresh bootstrap delta + pushes Android widget snapshot + shows subtle status toast).
- **Desktop & Web:** Explicit refresh icon button (`↻`, `min-h-[44px] min-w-[44px]`, `aria-label="تحديث ومزامنة الآن"`) in top header/rail + `Ctrl+R` / `F5` intercepted in native shells (Tauri/Capacitor) to run clean `refreshNow()` instead of cold-reloading the WebView (holding `Shift+Ctrl+R` still performs hard reload in dev).

---

## 3. Optional User Profile & Post-Signup Onboarding

### 3.1 Schema & Domain Validation (`src/domain/auth-rules.ts`)
- New nullable columns on `public.users`:
  - `birth_year SMALLINT` (`CHECK (birth_year IS NULL OR (birth_year >= 1920 AND birth_year <= 2100))` — validated dynamically against `1920..currentYear-5` in Zod)
  - `gender TEXT` (`CHECK (gender IS NULL OR gender IN ('male', 'female'))`)
  - `telegram_handle TEXT` (empty/whitespace/`"@"` normalized to `null` before DB write; validated `^[a-zA-Z0-9_]{3,32}$`)
  - `whatsapp_phone TEXT` (empty/whitespace normalized to `null` before DB write; normalized E.164-like `^\+[0-9]{7,15}$`, rendered in fixed LTR row: country code selector LEFT + local digits RIGHT per user rule)
  - `profile_onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE`
- `PATCH /api/auth/profile` accepts partial or full updates for `{ display_name?, birth_year?, gender?, telegram_handle?, whatsapp_phone?, mark_onboarding_completed? }`.
- `GET /api/bootstrap` and `GET /api/auth/me` (user payload in `currentUser`) return these fields for the authenticated user ONLY.

### 3.2 Onboarding & Privacy Flow
- Immediately after creating a new account (Password Web/Native or Google OAuth new account) when `profile_onboarding_completed === false`, render a single calm full-card step: **«أكمل ملفك الشخصي (اختياري)»** containing all 5 optional fields, a 1-line privacy note (*«بياناتك اختيارية تماماً، ولا يراها أي مستخدم آخر — تُستخدم فقط للتواصل معك عند إرسال بلاغ»*), **"حفظ والمتابعة"**, and **"تخطي الآن"** (both set `profile_onboarding_completed = true`).
- Existing users (`migration` backfills `profile_onboarding_completed = TRUE` for pre-existing users so they aren't ambushed on login) edit all 5 fields anytime in **Settings -> الهوية والملف الشخصي**, and see a gentle 1-line link inside `FeedbackModal` if both `telegram_handle` and `whatsapp_phone` are blank.
- Owner Panel user list & user detail dialog show these profile fields (with dynamically computed age from `birth_year`), strictly without ever exposing deeds/logs/notes.

---

## 4. Two-Way In-App Feedback, Private Telegram Images & Owner Inbox

### 4.1 Submission & Images (`POST /api/feedback`)
- **UI Changes (`FeedbackModal`):**
  - Split into 2 tabs: **«إرسال بلاغ جديد»** | **«بلاغاتي»** (with live unread count pill).
  - Remove both checkboxes (`include_tech_info` and `publish_public_issue`) from the `v2.6.0` UI — both default to `true` when omitted, accompanied by a calm 1-line privacy note. **Backward-Compatibility Privacy Guard:** on the server, STILL honor an explicit `publish_public_issue === false` sent by older `v2.5.2` Desktop/Android clients so their explicit private opt-out is never leaked to public GitHub!
  - Remove 5/10-char minimums: require only that `trimmedTitle.length >= 1` OR `trimmedMessage.length >= 1` OR `images.length >= 1` (if title is empty when details/image exist, server/client synthesizes a clean default title like `"بلاغ عطل"` / first 60 chars of message).
  - Add image attachment zone supporting **`Ctrl+V` clipboard paste**, drag-and-drop (desktop), and **"إرفاق صورة"** button (mobile/desktop) up to owner-configured `feedback_max_images` (default `3`, max `5`), client-resized/compressed (`<= 1600px` max edge, JPEG/WebP `<= 1.2 MiB` per image) with thumbnail preview & remove buttons.
- **Transport & Security (`POST /api/feedback`):**
  - Client sends a stable `client_request_id` (UUID generated per modal draft) via `apiFetchJson` (updated to skip forcing `Content-Type: application/json` when `init.body instanceof FormData`) with a `35s` client timeout.
  - Accepts BOTH `application/json` (backward-compatible) AND `multipart/form-data` (explicitly exempted from global JSON-only `415` while still rejecting `text/plain` / `application/x-www-form-urlencoded` with `415` and enforcing `verifyCsrf` BEFORE any body read on Web cookies). Dynamic body cap is `Math.min(7 MiB, liveMaxImages * 1.25 MiB + 64 KiB)` (reading `req.body` into a bounded `Uint8Array` and parsing multipart via `new Response(buf, { headers: { 'content-type': ct } }).formData()`), preventing both `Body is unusable` stream locks and false `413`s when the owner raises `feedback_max_images` to `5`.
  - Server validates each image's **magic bytes** (`PNG`, `JPEG`, `WebP` only — never trusts `Content-Type` or filename), re-enforces count `<= livePolicy.feedbackMaxImages` and per-file `<= 1.25 MiB`.
  - **Idempotency, Lease-Claimed Delivery, Permanent Privacy Block & Persistence:** Redacts Mohasba credentials (`v2.*`, `mhs_dt_*`, recovery codes) BEFORE persisting into `public.user_feedback_reports` (`UNIQUE (user_id, client_request_id)` ordinary constraint — no partial predicate so `ON CONFLICT (user_id, client_request_id)` works cleanly without `42P10`), persisting immutable `github_block_reason` (`'user_opt_out' | 'credential_detected' | NULL`) enforced on BOTH automatic AND manual GitHub publication paths (manual owner publish may only bypass maturity/daily-cap, NEVER opt-out or credential blocks!). Uses independent atomic delivery claim states (`telegram_delivery_state` + 30s lease `telegram_delivery_claimed_at`, and `github_delivery_state` + 30s lease `github_delivery_claimed_at`) so concurrent retries or manual/auto publish races NEVER double-deliver. When `image_count > 0` and Telegram delivery fails, returns `telegram_delivered: false` explicitly so the client **retains the modal draft & attached images** for 1-click idempotent retry instead of discarding them. Runs GitHub (`5s`) and Telegram (`15s`) in parallel (`Promise.allSettled`).
  - Attaches user's profile (`display_name`, `birth_year`/age, `gender`, `telegram_handle`, `whatsapp_phone`) strictly to the **private Telegram alert** (`sendMessage` + `sendPhoto` / `sendMediaGroup` with binary upload — NEVER uploaded to GitHub, NEVER stored in Postgres).
  - **Maturity & Content Gate:** Every authenticated user's report is ALWAYS accepted, saved in `user_feedback_reports`, and delivered to Telegram (subject to live rate limits). Automatic public GitHub Issue creation requires `scrubbedText.length >= 15` (so screenshot-only reports don't spam empty public issues), zero detected credentials, AND `isOwner || livePolicy.feedbackGithubMaturityHours === 0 || accountAge >= maturityHours || hasDailyLog`.

### 4.2 User Tracking (`GET /api/feedback`, `GET /api/feedback/[id]`, `POST /api/feedback/[id]/messages`, `POST /api/feedback/[id]/read`) & Owner Inbox (`/api/owner/feedback/*`)
- **Pagination & On-Demand Thread Loading:** `GET /api/feedback` and `GET /api/owner/feedback` paginate cleanly (`page`, `limit=25`, `max 50`, returning `total` and `has_more`) WITHOUT loading all `feedback_messages` inline; full message threads load on demand via `GET /api/feedback/[id]` / `GET /api/owner/feedback/[id]` (preventing N+1 payload bloat and PostgREST 1,000-row caps).
- **Statuses:** `'new'` (`تم الاستلام`), `'in_progress'` (`قيد المراجعة`), `'awaiting_user'` (`بانتظار ردك`), `'resolved'` (`تم الحل`), `'closed'` (`مغلق`).
- **Two-Way Thread (`public.feedback_messages`):**
  - Owner can update report status, post a reply (with quick-reply templates: *"تم الإصلاح في التحديث القادم ✅"*, *"نحتاج تفاصيل أكثر أو لقطة شاشة"*, *"يرجى إضافة تيليجرام أو واتساب في ملفك للتواصل"*), and click **"نشر على GitHub الآن"** on any unpublished report (re-running credential scrub + PII redaction before creating the issue).
  - Owner replies execute via atomic `SECURITY INVOKER` RPC `append_feedback_message_atomic` (locking report `FOR UPDATE`, incrementing `user_unread_count`, enforcing max `20` messages) and publish SSE event `{ kind: 'feedback_update', unreadCount, reportId, ts }` via `event-bus.ts` -> `/api/realtime/stream` -> `realtime-client.ts` (zero PII!). Reading marks via atomic `mark_feedback_read_atomic`.
  - When a report is NOT `'closed'`, the user can post follow-up messages (`<= 1500` chars, credential-scrubbed before DB write, rate-limited `5/hr` per user, max `20` messages per report via `append_feedback_message_atomic`), which increments `owner_unread_count` and forwards a private Telegram alert referencing the report ID.
  - **GitHub Issue State Sync:** When a user opens `«بلاغاتي»` or owner opens Inbox, up to 5 open reports with `github_issue_number` whose `github_synced_at` is older than `5 minutes` trigger a parallel (`Promise.allSettled`, `2s` total budget) GitHub `GET /repos/{owner}/{repo}/issues/{n}` sync. Always stamps `github_synced_at = now()` even on transient GitHub failure (preventing repeated latency stampedes if GitHub is slow or PAT expires) and promotes status to `'closed'` if closed on GitHub (never overwriting `'resolved'`).

---

## 5. Live DB-Backed Owner Controls & `ⓘ` Tooltips

- Add nullable live override columns on `public.system_state` (`id = 1`) with PostgreSQL `CHECK` constraints (and `0021` migration):
  - Signup: `signup_web_ip_max` (`1..500`, default `15`), `signup_web_global_max` (`1..10000`, default `300`), `signup_native_ip_max` (`1..500`, default `5`), `signup_native_global_max` (`1..10000`, default `30`).
  - Feedback: `feedback_enabled` (`bool`, default `true`), `feedback_github_auto_publish` (`bool`, default `true`), `feedback_user_hourly_max` (`1..50`, default `3`), `feedback_user_daily_max` (`1..200`, default `5`), `feedback_global_hourly_max` (`1..1000`, default `25`), `feedback_github_daily_max` (`0..200`, default `10`), `feedback_max_images` (`0..5`, default `3`), `feedback_github_maturity_hours` (`0..720`, default `24`).
  - Realtime/FCM: `fcm_hourly_soft_high_cap` (`1..500`, default `40`), `fcm_hourly_hard_cap` (`1..1000`, default `100`, `CHECK (fcm_hourly_hard_cap >= fcm_hourly_soft_high_cap)`).
- **Live Cache (`src/server/services/runtime-policy-cache.ts`):** `globalThis`-anchored 15-second TTL cache resolving `DB override ?? env config ?? built-in default`, immediately invalidated on `PATCH /api/owner/settings` (and cleared on test resets).
- **UI (`OwnerRuntimeLimitsCard` + `OwnerFeedbackInboxCard`):**
  - Collapsible sub-groups (حدود التسجيل | حدود وإعدادات البلاغات | حدود المزامنة الفورية FCM | حالة الخدمات) with per-group **"استعادة الافتراضي"** button.
  - **Accessible `ⓘ` Info Tooltip (`InfoHint` component):** Placed next to EVERY technical label/metric/health badge. Opens on mouse hover + keyboard focus on Desktop AND on tap/click toggle on Mobile (`>= 44px` hit target or accessible button trigger, viewport-clamped RTL popover so zero clipping on `360px`).

---

## 6. Analytics v2, Weekly Muhasabah, Notes Journal & Interactive Live-Preview Export

### 6.1 Pure Domain Extensions (`src/domain/analytics/`)
- Refactor/extend `src/domain/analytics.ts` by extracting cohesive sub-modules (keeping each file `< 450` LOC) while preserving all existing exports:
  - `analytics-delta.ts`: Computes exact previous-window comparison (`[today - 2*W + 1 .. today - W]` vs `[today - W + 1 .. today]`) returning `deltaRate` (percentage points, `null` when prior window has 0 logged cells) for overall weighted rate, time-bound summary, daily-group summary, and every period. Client fetches `[today - 2*W + 1 .. today]` via keyset-paginated `GET /api/logs` (server-side 1,000-row chunks via `fetchAllDailyLogsKeyset`, capped at `15,000` rows with `truncated: boolean` signal) so `W=30`/`90` deltas never silently degrade to `null` or truncate at PostgREST's 1,000-row limit.
  - `analytics-heatmap.ts`: Computes day-by-day activity intensity matrix (`0..4` scale + exact score, logged count, excused/disabled flag, Hijri date label) for `30` or `90` days, filterable by `scope: 'all' | { periodId } | { actionId }`. Strictly respects `availability_override`, `disabled_days`, `active_from`, and `archived_at` so empty/excused days never distort averages.
  - `analytics-muhasabah.ts`: Given ANY target week start ISO date (computed from user's `week_start_day`, supporting **unlimited historical navigation** back as far as the user wishes), computes:
    - Top 3 strongest actions (`loggedCount >= 2` or best available), Weakest 3 spots, Qadaa snapshot & week net delta, Notes logged that week, and **Rule-Based Target Evolution Suggestions** anchored to `weekEndIso` (NOT `todayIso`: `>= 90%` over >= 10 logged days in trailing 14d ending `weekEndIso` -> suggest step-up; `< 50%` over >= 7 logged days & not currently `adapting` -> suggest gentle step-down; 1-click "تطوير الهدف" CTA shown ONLY on the current active week).
  - `analytics-export.ts`: Pure report projection engine taking `(periods, actions, targetVersions, logs, fromIso, toIso, filter: ExportFilterConfig)` where `ExportFilterConfig` specifies `hiddenPeriodIds`, `hiddenActionIds`, `includeNotes`, `includeDailyTable`, `includeQadaa`, `includeUserName`. **Lists ALL periods/actions active during `[fromIso..toIso]` (including archived ones)** in the Export Preview sidebar so archived private deeds can always be excluded, and **strictly excludes** hidden periods/actions before computing EVERY percentage, count, overall total, and CSV row so zero trace or denominator artifact leaks into shared reports. Generates RFC-4180 CSV with UTF-8 BOM (`\uFEFF`) and CSV formula-injection neutralization (`'`, `=`, `+`, `-`, `@`, `\t`, `\r` prefixed safely on **text cells ONLY**, never numeric/delta columns like `-4%`).

### 6.2 Weekly Reflections Persistence, Epoch-Safe Writes & Chunked Export/Import/Reset Parity (`public.weekly_reflections`)
- New table `public.weekly_reflections` (`user_id`, `week_start_date DATE`, `reflection_text TEXT <= 2000`, `next_week_intention TEXT <= 500`, `version INTEGER NOT NULL DEFAULT 1`, `updated_at`, composite PK `(user_id, week_start_date)`, default-deny RLS).
- New API `GET /api/reflections?from=YYYY-MM-DD&to=YYYY-MM-DD` (or single `week_start_date`) and `PUT /api/reflections` (verifies `expected_workspace_epoch` + optimistic `expected_version` atomically under `app_settings FOR SHARE` via `upsert_weekly_reflection_atomic` RPC so stale tabs after a workspace reset/restore get `409` instead of resurrecting discarded notes; `affectsWidgetSnapshot: false`; online-only with explicit offline banner preserving unsaved draft text in `sessionStorage` scoped by `(serverOrigin, userId, workspaceEpoch, weekStartDate)` and cleared on logout/reset).
- **Historical Qadaa Context on `GET /api/logs`:** Optional `?include_qadaa_context=1` parameter returns prior unresolved `MISSED` obligations and any `QADAA_DONE` rows whose `qadaa_resolved_at` intersects `[from..to]` so Weekly Muhasabah and Export Qadaa opening/closing balances and net movement are 100% accurate even for debts opened before the window.
- **Chunked Backup/Restore & Reset Parity:** Include `weekly_reflections` as an optional array (defaulting `[]` on legacy `v2.5` backups) in `ExportSnapshot`, `buildFullExport`, `buildStreamingExportStream`, and `ImportSnapshotSchema`; import in bounded chunks (`<= 50` reflections/chunk inside `processImportChunk` so even large reflection histories stay well below the `340 KiB` import transport cap!), and clear `weekly_reflections` cleanly in `reset_workspace_atomic`.

### 6.3 Analytics v2 UI (`src/client/components/views/analytics/`)
- Header: `7 أيام` / `30 يوماً` / `90 يوماً` range switcher + prominent **"معاينة وتصدير ملخص"** button.
- 3 clean tabs:
  1. **نظرة عامة والخريطة:** Existing pulse + weak spots + adapting targets + period table enhanced with `▲ / ▼` delta chips + **30–90 Day Activity Heatmap** (Al-Mizan petrol/brass tonal ramp, period/action filter dropdown, tap/click day detail drawer/card, automatic lazy fetch via `/api/logs?from=...&to=...` when range exceeds locally loaded logs).
  2. **المراجعة الأسبوعية:** Unlimited previous/next week navigation (`< الأسبوع السابق` | `الأسبوع التالي >` + date jump, lazy-fetching `/api/logs` + `/api/reflections` on demand for any historical week; reflection lookup matches any saved reflection within `[weekStart..weekStart+6]` preferring exact `week_start_date` so changing `week_start_day` never orphans past reflections), Top 3 / Weakest 3 cards, Qadaa movement, rule-based target suggestions (1-click **"تطوير الهدف"** shown on current week only), week notes list, and editable **«خلاصة ونية الأسبوع»** persisted via `PUT /api/reflections`.
  3. **سجل الملاحظات (`Notes Journal`):** Chronological feed of all non-empty cell notes in the active range (with "تحميل 90 يوماً أقدم" infinite/paged lookback via `/api/logs`), live search box, period/action filter, and tap to inspect cell context.
- **Interactive Live-Preview Export Modal (`ExportPreviewModal`):**
  - Split layout on Desktop (filter sidebar + live printable paper preview); tabbed/drawer toggle on Mobile `360px`.
  - Range picker: This week / Last 30 days / Specific month / Custom range (up to 366 days per export, any historical dates via `/api/logs`). Displays a clear Arabic warning banner in BOTH `ExportPreviewModal` and `AnalyticsView` whenever `/api/logs` returns `truncated === true` (`> 15,000` rows) so a user never exports an incomplete summary unknowingly.
  - Saved local presets (`localStorage` key `mohasba_export_presets_v1`, e.g., *"ملخص للشيخ"*), instant period/action checkboxes, section toggles (notes, daily grid, Qadaa, user name).
  - Actions: **"طباعة / حفظ PDF"** (uses pure `@media print` CSS with `.mohasba-print-portal` mounted while the modal is open, working seamlessly across Web `window.print()`, Tauri Desktop including Linux WebKitGTK via fallback Rust command `print_current_window` calling `WebviewWindow::print()`, and async Android `MohasbaPrintPlugin.printCurrentWebView()` without `afterprint` timers!) and **"تصدير CSV"** (UTF-8 BOM download on Web/Desktop, `MohasbaPrintPlugin.shareTextFile()` via dedicated `ExportFileProvider` on Android).

---

## 7. Bulletproof 2-Step AI Smart Import from Excel / Google Sheets

### 7.1 Simplified AI Contract (`mohasba-ai-import-v1`, `src/domain/ai-import/`)
- **2-Step Guided Prompt (`ai-import-prompt.ts`):** Copyable Arabic prompt instructing ChatGPT/Gemini/Claude to:
  - Step 1: Parse the user's uploaded Excel/CSV/Google Sheet, present a clean Arabic review table (period, window type/anchor, action name, measurement type, target label, Qadaa eligibility, mosque flag, disabled days, and optional historical logs summary), and wait for user approval.
  - Step 2: Upon user confirmation, emit a single strict JSON block (`format: "mohasba-ai-import-v1"`) with ZERO UUIDs or internal metadata.
- **Defensive Pre-Parser (`ai-import-parser.ts`):**
  - Strips surrounding conversational prose, BOMs, Markdown code fences (`` ```json ... ``` ``), and trailing commas before `}`/`]`; normalizes smart curly quotes (`“”`) ONLY as a fallback when initial `JSON.parse` fails (preserving quoted Arabic notes), and converts Arabic-Indic digits (`٠-٩`) strictly on parsed numeric/date fields (never string titles/notes).
  - Detects truncated/incomplete JSON explicitly with clear Arabic guidance.
  - Validates against strict Zod schema with hard caps (`<= 20` periods, `<= 150` actions, `<= 3,000` logs within `512 KiB` body cap, calendar dates strictly bounded to `2020-01-01 <= log_date <= todayIso` to reject Excel `1900-01-01` serial bugs and future dates, deduplicated `(period, action, log_date)` tuples keeping the last occurrence cleanly, non-contradictory types/statuses: `percent = 100` mapped to `DONE`, `percent = 0` mapped to `MISSED`, `PERCENT` strictly `1..99` and allowed ONLY when `supports_percentage = true`, unique normalized names per period, clamped target lengths). Log entries support an optional `period` field; when duplicate action titles exist across different periods and `period` is omitted, the Pre-Parser flags a clear blocking error instead of guessing!
  - Classifies every issue into **Blocking Errors (red)** vs **Auto-Fixable / Skippable Warnings (amber)** (e.g., duplicate action name merged, unknown `action` ref in a log skipped, `percent` `0`/`100` normalized to `MISSED`/`DONE`, `binary` with `percent` normalized).
  - **One-Click "نسخ رسالة التصحيح للـ AI":** Generates a concise Arabic+technical repair prompt listing exact JSON path errors so the user pastes it back to the AI to regenerate valid JSON immediately.

### 7.2 Interactive Dry-Run Preview, Auto-Backup & Atomic Execution (`POST /api/import/ai-sheet`)
- **UI (`AiSheetImportModal`):** Accessible from both **Empty-Workspace Welcome** (alongside starter templates) and **Settings -> النسخ الاحتياطي والاستيراد**.
  - Step 1: Copy 2-Step AI Prompt + view/download sample JSON.
  - Step 2: Paste AI output or upload `.json` file -> instant client-side Pre-Parse & Validation.
  - Step 3: Interactive Dry-Run Preview showing every Period, Action, Target, and Log count with checkboxes to exclude any item, inline rename/tweak, and mode selector:
    - **الدمج الآمن (Default):** Matches existing active periods/actions by normalized Arabic title (creating only new ones), preserves all existing data, and skips existing logged cells unless the user explicitly enables *"تحديث السجلات المتعارضة"*.
    - **جدول جديد نظيف (أرشفة القديم):** Archives existing active periods/actions (non-destructive history retention) and activates the imported structure. **Overlapping-History Guard (BOTH Modes):** In `replace_archive`, blocks historical logs when active periods exist; AND in `merge` mode, checks proposed backdating against archived actions' `[active_from..archived_at]` intervals and surfaces/blocks overlapping historical intervals in Dry-Run + RPC so two sequential imports (`replace_archive` then `merge` with logs) can NEVER create duplicated history!
  - **Backup Safety Net & Confirmation:** When the user's workspace already has periods or logs, offers 1-click JSON backup download/share (`shareTextFile` on Android) AND requires explicit user acknowledgement checkbox before destructive modes (`replace_archive` or `overwrite_conflicts`).
- **Server Execution (`POST /api/import/ai-sheet` + `ai_import_workspace_atomic` RPC):**
  - Online-only (explicit disabled state + notice when offline). Client runs `drainBeforeCrud()` before submitting, passes `expected_workspace_epoch` + `client_request_id` (UUID for safe retry recovery), and forces a full bootstrap immediately after `200 OK`.
  - Re-validates payload server-side with identical `src/domain/ai-import` Zod schema + strict `<= 512 KiB` body cap + per-user rate limit (`5/hr`).
  - **Single Normalizer & Epoch/Relation Lock Check:** `ai-import-service.ts` resolves candidate `matched_period_id` / `matched_action_id` using the single TypeScript Arabic title normalizer and passes explicit `matched_id`s + `expected_workspace_epoch` + `client_request_id` into `ai_import_workspace_atomic` (`SECURITY INVOKER`, `SET search_path = ''`, `service_role`-only), which checks `app_settings.workspace_epoch = p_expected_workspace_epoch` under `FOR UPDATE` (`P0409` on mismatch), deduplicates retries via `applied_mutations`, and re-verifies every `matched_id` (ownership, `archived_at IS NULL`, resolved `period_id` match, and `measurement_type` equality -> `P0409` if mutated concurrently since preview!).
  - Enforces `daily_logs` `PRIMARY KEY (action_id, log_date)` (`ON CONFLICT (action_id, log_date)`), sets `client_updated_at = now()`, clears `availability_override = NULL, qadaa_resolved_at = NULL` on overwrite, overwrites empty tombstone rows (`status IS NULL AND availability_override IS NULL AND note IS NULL`) cleanly in Safe Merge, validates post-insert active caps (`<= 40` periods, `<= 250` actions) AFTER inserts, increments `workspace_epoch`, and returns exact counts + new `workspace_epoch` (triggering SSE/FCM sync across all devices).
