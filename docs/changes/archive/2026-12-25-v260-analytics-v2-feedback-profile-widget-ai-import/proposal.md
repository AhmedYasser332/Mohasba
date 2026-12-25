# Proposal — Mohasba Tracker `v2.6.0`: Analytics v2, Weekly Muhasabah, AI Smart Import, Two-Way Feedback, Profile, Live Owner Controls & Android Widget Hardening

- **Track ID:** `lane3-v260-analytics-v2-feedback-profile-widget-ai-import`
- **Target Version:** `v2.6.0` (5-way parity: `package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` + `Cargo.lock`, `android/app/build.gradle` `versionCode = 20600`)
- **Baseline:** `v2.5.2` (`994e3be`)
- **Governance:** SFS Lane 3 (Architectural Evolution — triggers `data_schema_rls`, `api_contracts`, `auth_security`, `concurrency_sync`, `platform_native`, and `cross_cutting_blast`)

---

## 1. Problem Statement & Real-World Motivation

Following the `v2.5.2` self-hosted PostgreSQL 17 + PostgREST + Turnstile + GFS backup launch, **10 real daily users** in the owner's circle immediately began testing Mohasba across Web, Tauri Desktop, and Android. Real-world daily usage surfaced both concrete operational gaps and the next high-value product leap (`v2.6` on `docs/07-roadmap.md`):

1. **Android Widget Reliability Bugs (Real-Time, Fetch Errors, Stuck `…` Reload):**
   - Tapping the widget reload button (`↻`) transitions it to `…` and freezes indefinitely; subsequent taps fail to recover.
   - Real-time cross-device updates frequently fail to appear on home-screen widgets without waiting ~45s+ or reopening the app.
   - Confirmed root causes from codebase inspection:
     - `QuickLogGlanceWidget.kt:48-81` & `CompactStatusGlanceWidget.kt:42-73` capture frozen local `val`s (`isRefreshing`, `horizon`, `resolved`, `pending`) *outside* Jetpack Glance `1.1.1`'s `provideContent { ... }`, causing `updateAll()` within an active ~45s `AppWidgetSession` to re-render stale state.
     - `ForceWidgetSyncAction.onAction()` (`WidgetActionCallbacks.kt:120-145`) clears `isRefreshing` in `finally` without `withContext(NonCancellable)`, and `WidgetRefreshCoordinator.refreshAllWidgets()` lacks `Mutex` serialization.
     - `MohasbaApiClient.kt:232-233` calls `rowObj.optString("status", "")` and `rowObj.optString("availability_override", "")` without `isNull()`, coercing JSON `null` into the literal string `"null"`, causing subsequent taps to be rejected by Zod (`AvailabilityOverrideSchema`) or misread as completed (`WidgetStateResolver.kt:132`).
     - `directHttpClient` (`MohasbaApiClient.kt:59-65`) uses an overly tight `5s` total `callTimeout` covering DNS + TLS + 6–7 DB queries + 14-day horizon build, and `syncAndroidFcmTokenToServer()` (`use-bootstrap-sync.ts:705`) runs only once on bootstrap with no resume retry while `fcm-sender.ts:15-16` silently caps hourly FCM wakes at `15` high / `30` hard.
2. **Missing Pull-to-Refresh & Broken External Links in Native Shells:**
   - Mobile users expect natural pull-to-refresh at `scrollTop === 0` to trigger a full sync + widget snapshot refresh (and desktop users benefit from an explicit quick-refresh trigger + `Ctrl+R`/`F5` clean sync without reloading the entire WebView).
   - `<a target="_blank">` in `FeedbackModal` (`feedback-modal.tsx:277-285`) and support links fails silently inside Tauri Desktop and Capacitor Android WebViews due to missing unified `openExternalUrl()` bridging.
3. **In-App Feedback Friction & Missing Two-Way Loop:**
   - Users cannot paste screenshots (`Ctrl+V`) or attach mobile images, are blocked by arbitrary 5/10-character minimums, see confusing checkboxes, and have no **"My Reports" (`بلاغاتي`)** screen to track issue status or receive replies from the maintainer (e.g., fix confirmation or follow-up contact request).
4. **Missing Optional User Profile & Live Owner Controls:**
   - The owner cannot see optional user context (display name, birth year/age, gender, Telegram/WhatsApp) to follow up on bug reports or understand the community, nor adjust signup rate limits (`15/300` Web, `5/30` Native), feedback limits, or FCM hourly caps live without SSH/env edits—and technical Owner Panel settings need accessible `ⓘ` info tooltips explaining what each setting does in plain Arabic.
5. **Product Leap — `v2.6` Analytics v2, Weekly Muhasabah & Privacy-Filtered Export:**
   - Daily logging is mature, but users need **Week-over-Week / Period-over-Period deltas (`▲ / ▼`)**, a **30–90+ day Activity Heatmap** with on-demand historical fetching, a searchable **Notes Journal**, an unlimited-history **Weekly Muhasabah (`المراجعة الأسبوعية`)** with rule-based target suggestions & weekly reflections, and an **Interactive Live-Preview Monthly Summary Export (`PDF / Print / CSV`)** where a user can hide private deeds (e.g. before sharing with a mentor/sheikh) with recalculated percentages and zero visual trace of hidden items—including native Android `PrintManager` PDF export.
6. **Zero-Friction Migration — Bulletproof AI Smart Import from Excel / Google Sheets:**
   - Prospective users with legacy Excel/Google Sheets accountability trackers face high onboarding friction. A **2-step guided AI prompt** (zero server AI cost) + defensive pre-parser + interactive Dry-Run preview + one-click **"Copy Fix Prompt for AI"** + auto-backup + atomic server RPC enables safe migration of structure and optional historical logs.

---

## 2. Decisions & User Input (Confirmed Across 3 `/grilling` Rounds)

| # | Topic | Settled Decision |
|---|---|---|
| Q1 | Release Strategy | **Single unified `v2.6.0` release** executed in 5 disciplined phases with mid-implementation and pre-release quality reviews. |
| Q2 & Q9 | User Profile & Onboarding | 5 **100% optional** fields: `display_name`, `birth_year` (computes age dynamically in Owner Panel), `gender` (`male` / `female` / unspecified), `telegram_handle`, `whatsapp_phone` (fixed LTR country-code-left + number-right row). Shown in a single skippable onboarding step immediately after signup (Password or Google), editable anytime in Settings -> Profile, visible ONLY to user + Owner Panel + auto-attached to private Telegram feedback (never public GitHub). |
| Q3 | Feedback Form UX & Images | Hide both checkboxes (tech info & sanitized GitHub Issue always active automatically with a calm 1-line privacy note + automatic credential-scrubbing fallback to Telegram-only). Support `Ctrl+V` paste + file picker up to **3 client-compressed images** sent **privately to Telegram only** (`sendPhoto`/`sendMediaGroup`, never uploaded to GitHub or stored permanently in DB). Remove 5/10-char minimums (allow any non-empty title OR details/image). |
| Q4 & Q10 | Two-Way Feedback Tracking | Add **«بلاغاتي» (`My Reports`)** tab inside Feedback modal + Settings link, backed by `user_feedback_reports` & `feedback_messages`. Two-way thread between user and owner, live SSE `unread` badge on feedback button, quick-reply presets in Owner Panel inbox, and cached GitHub Issue state sync. |
| Q5 & Q11 | Live Owner Panel Controls & `ⓘ` Tooltips | Live DB-backed runtime limits in Owner Panel (zero VPS restart, Reset-to-Default per group): Signup caps (Web/Google IP & global, Native IP & global), Feedback caps (user/hr, user/day, global/hr, GitHub/day, max images, maturity hours, enable/auto-GitHub toggles), FCM hourly caps (raise defaults to `40` high / `100` hard), plus live health badges. **Every technical setting/metric carries an accessible `ⓘ` tooltip** (hover on Desktop, tap on Mobile) in plain Arabic. |
| Q6 | Pull-to-Refresh & External Links | Native touch Pull-to-Refresh on Mobile (Android + Mobile Web at `scrollTop === 0`, modal/horizontal-scroll safe) + explicit quick-refresh button & `Ctrl+R`/`F5` clean sync on Desktop/Web. Unified `openExternalUrl()` helper using allowlisted Tauri Rust command (`tauri-plugin-opener`), Capacitor `@capacitor/browser` (`https:`), and `window.open` (Web). |
| Q7 & Q13 | Interactive Live-Preview Export | Keep main Settings/Action forms clean (no extra clutter). Clicking **"معاينة وتصدير ملخص"** opens an **Interactive Live Preview** with timeframe selector (unlimited historical lookback via `/api/logs`), period/action hide/show toggles, notes/Qadaa/daily-table/name toggles, **live recalculated metrics on visible items only with zero trace of hidden items**, saved local presets (e.g., *"ملخص للشيخ"*), printable Arabic RTL PDF (**including native Android `PrintManager` bridge**), and UTF-8 BOM CSV. |
| Q8 & Q14 & Q17 | AI Smart Import (Excel / Sheets) | 2-step guided AI prompt (AI presents readable Arabic table first -> after user confirmation emits clean `mohasba-ai-import-v1` JSON) supporting structure + optional historical logs. Defensive Pre-Parser (strips prose/fences, detects truncation), interactive Dry-Run Preview with red/yellow diagnostics, **"Copy Fix Prompt for AI"** button, default **Safe Merge** mode (non-destructive, skip existing logged cells unless opted-in), automatic JSON backup download before non-empty imports, and single **Atomic PostgreSQL RPC** (`ai_import_workspace_atomic`). Surfaced on empty-workspace welcome AND Settings -> Backup/Import. |
| Q12 & Q16 | Analytics v2 & Weekly Muhasabah | 3 clean tabs inside Analytics (`نظرة عامة والخريطة` | `المراجعة الأسبوعية` | `سجل الملاحظات`) + header button `معاينة وتصدير ملخص`. WoW/period deltas (`▲ / ▼`), 30–90d Activity Heatmap filterable by all/period/action with lazy historical fetch, searchable Notes Journal, and **unlimited historical navigation** in Weekly Muhasabah (aligned to user's `week_start_day`, NO 12-week cap!) with rule-based target evolution suggestions + persisted `weekly_reflections`. |
| Q15 | New-Account Feedback & Manual GitHub | Every authenticated user can submit feedback immediately (saved to `بلاغاتي` + private Telegram). Automatic public GitHub publishing respects owner-configurable maturity hours (`0..720`, default `24h` or `>=1` log), plus a manual **"نشر على GitHub الآن"** button in Owner Inbox for unpublished reports. |
| Q18 | Quality Gates & Docs Sync | Pre-implementation plan review: Adaptive `gemini-4-neon-high` passes -> 1 `claude-opus-5-5-high` pass -> 1 `gpt-6.3-astra` high pass (`codex-delegate`). Implementation reviews: Adaptive Neon pass after Phase 3 + final Adaptive Neon pass before deploy/release. Sync ALL `.md` files (`docs/baseline/*`, `docs/07-roadmap.md`, `README.md`, `AGENTS.md`, `ADR-011`) and GitHub About/Release notes. |

---

## 3. Non-Goals (Explicitly Out of Scope for `v2.6.0`)

- Scoped friend-to-friend live sharing or challenges (`v2.7`).
- Travel/illness date-range exception modes, seasonal profiles, or `/api/v1/*` AI Analyst API (`v2.8`).
- Permanent cloud image/object storage (S3/R2/DB bytea) for feedback screenshots — images stream transiently to the owner's private Telegram bot only.
- Server-side LLM calls or API keys for Excel import — AI conversion stays 100% user-driven at zero server cost.
