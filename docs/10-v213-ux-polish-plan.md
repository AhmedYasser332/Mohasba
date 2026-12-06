# Mohasba Tracker `v2.1.3` — New-User Magic, Daily Ergonomics, UI Craft & SaaS Trust Plan

- **Target Release:** `v2.1.3` (Milestone 2 of the Public SaaS Stabilization Campaign)
- **Baseline:** `v2.1.2` (`ed380c3`, live on Staging & Production)
- **Authoritative Input:** `MASTER-STABILIZATION-MATRIX` (`M-06`, `M-07`, `M-08` Trust/Recovery, `M-12`, `M-13`, `M-14`) + all 6 locked product decisions.
- **Review Mandate:** After **every batch (`D`, `E`, `F`)**, run `typecheck`, `lint`, `test:unit`, `build` (plus Playwright Visual QA in Batch F), and **2 strictly sequential `gemini-4-neon-high` review-and-fix passes** before moving on.

---

## Batch D — Core Daily Ergonomics, Calm Day-1 Onboarding & Compassionate Recovery (`M-06`, `M-12`, `M-13`)

### D1. Critical Daily Workflow Fixes (`M-06`)
1. **Non-Destructive `Escape` on `WeekView` (`UX-02`):** `Escape` closes menus → cancels drag/copy outline → clears selection/blur focus. NEVER erases logged cells (`Delete`/`Backspace`/`0` remain the explicit clear keys). Update `ShortcutsHelpDialog` copy to match.
2. **Re-enable Global Undo Toast & Non-Error Feedback (`UX-01`):**
   - Pass `showUndoToast: true` (with `DEFAULT_UNDO_HOLD_MS` hold window) on bulk planners (`logBulkMosqueDone`, `logBulkPeriodDone`, `logBulkNormalDay`, `logBulkDeferToQadaa`), list-removing `QadaaView` actions, and mobile `WeekView` overwrites of `PERCENT` cells.
   - Surface non-error `handleActionFeedback` strings in a compact non-blocking status toast (fix false `/تجاوز/` error regex in `app-shell.tsx`).
   - Convert `WeekView`'s `"تراجع"` / `"إعادة"` hint labels into real clickable buttons and push `handleApplyNormalDay` / `handleDeferToQadaa` onto `undoStackRef`.
3. **Fix `CellEditorDialog` Auto-Close & Granularity (`UX-03`):**
   - Single-clicking state/percentage chips **selects** them (never auto-closes before `"تجاوز القضاء"` or notes can be set); `"حفظ التغييرات"` or `Enter` commits (with subtle micro-copy distinguishing `معذور` vs `مسح` and `فات`).
   - Add `5%` slider step + `25%` / `75%` quick support (or numeric `1–99%` input) so `25%`/`75%` work seamlessly.
4. **Fix Web Push `0/8` Onboarding Trap & Non-Destructive Push Pause (`NEW-P2-01`, `UX-P3-01`):**
   - Keep time-bound periods' `ntfy_enabled = true` by default during onboarding (they stay silent until a channel is subscribed/configured).
   - Inside `NtfySection`, if a user enables Web Push while `0` periods have `ntfy_enabled`, show an inline 1-click `"تفعيل تنبيهات جميع الفترات"` banner (or auto-enable).
   - Stop deleting the browser/DB push subscription inside `handleToggleWebPushMaster` — let `web_push_enabled` act as a true non-destructive pause/resume, keeping explicit device removal only on the device list.
5. **Fix Multi-Bound Overlap Deadlock (`UX-P2-01`), `TemplateMergeDialog` `userId` Scoping (`UX-P2-04`) & Nighttime Wrap-Up Visibility:**
   - Align `resolveActionEffectiveBoundPeriodId` on simultaneous overlapping open bound periods to prefer the latest-ending open bound period (matching `planPeriodDone` and `ntfy-dispatcher.ts`), plus subtle `مرتبط بـ N فترات` badge.
   - Pass `userId: currentUser?.id` into `TemplateMergeDialog`'s `planTemplateMerge` calls, reset filter/exclusion state on open, and flag previously archived template matches.
   - Fix `NowView` End-of-Day wrap-up banner visibility when unlogged daily-group deeds remain.

### D2. Calm Day-1 Progressive Entry (`M-12`)
1. **New Calm Starter Pack (`level_0` — `"البداية الهادئة"`):** ~11 essential deeds (5 daily prayers, morning/evening adhkar, daily Quran wird, parents/character/sleep adhkar) as the default recommended onboarding card, with Levels 1–3 cleanly available/expandable.
2. **Above-the-Fold Sticky Onboarding CTAs & Step 2 Overhaul (`NEW-01`, `NEW-05`, `NEW-P2-04`):**
   - Collapse template preview behind an opt-in `"معاينة وتخصيص الأعمال (اختياري)"` accordion + pin `.onboarding-footer` sticky at bottom so CTAs are immediately reachable on `360px` & `1440px`.
   - Fix Step 1 quick-start back-step blank-mode bug (`blank: isBlankMode`).
   - Replace Step 2 `ntfy` card with a clean optional v2.1 Web Push prompt + 1-line Fajr rollover explanation + expanded Arab/global city presets (`16+` cities) + browser timezone auto-detect.
3. **Calm 3-Step `NowView` Auto-Tour & Day-1 `AnnouncementModal` Suppression (`NEW-03`):**
   - Trim auto-open tour to **3 concise, factually accurate steps on `NowView`** (fixing Step 4 `✓`/`✕`/`⋯` copy); keep full 9-step tour available via manual replay in Settings.
   - Suppress modal announcements whose `created_at` predates the user's account creation (and never auto-open tour when `periods.length === 0`).
4. **Blank-Slate CTAs, `AuthGate` Polish & Day-1 `TargetEvolutionDialog` / `AnalyticsView` (`NEW-04`, `NEW-08`, `NEW-12`, `NEW-P2-02`, `NEW-P2-03`):**
   - Hide sync error badge `[● !]` on `AuthGate` when unauthenticated and `outboxCount === 0`; place Google button first on Register when `google_enabled`; preserve `/?invite=CODE` across reload via `sessionStorage`; add Arabic invite helper.
   - Render actionable Blank-Slate empty states (`"إضافة أول فترة"` + `"استيراد قالب جاهز"`) across `NowView`, `WeekView`, `AnalyticsView`, and `ActionsSection`.
   - In `TargetEvolutionDialog`, auto-enter in-place edit when an unreferenced Day-1 target already exists for `effectiveToday` (and localize `TARGET_VERSION_REFERENCED` + add unsaved-drafts close guard + fix RTL prev/next arrow direction).
   - Add warm low-data Day-1 empty state in `AnalyticsView` (`loggedCount < 5`) + plain conversational Arabic copy + fix `"بوزن 85%"` tooltip + align `7d`/`30d` toggle scope.

### D3. Compassionate Day-1 Grace, Slump/Travel Recovery & History-Safe Archive (`M-13`)
1. **Zero Day-1 Pre-Signup Guilt (`NEW-02`):** Pass account/onboarding Day-1 grace cutoff (`created_at` / `settings.created_at`) into `get48hCatchUpItems`, `planDeferToQadaa`, `NowView` expired-unlogged highlight, `WeekView`, and `AnalyticsView` so windows that closed before the user created their account are NEVER flagged as expired/overdue.
2. **1-Tap `"إعذار اليوم"` (Sick / Travel Day Recovery) & 3-Choice Catch-Up Triage (`UX-04`):**
   - Add 1-tap `"إعذار اليوم"` action (sets `availability_override = 'DISABLED'` on active cells for that day with Undo support) in `QadaaView` Catch-Up & `WeekView`.
   - Replace unconfirmed `"ترحيل الكل للقضاء"` with a calm 3-choice confirmation `<AppDialog>` (`قضاء القابلة للقضاء فقط` / `إعذار اليوم` / `ترحيل الكل` with exact item counts) + add per-day/per-period `"تم الكل"` in Catch-Up.
   - Group `عليّ قضاؤه` by date with a compact filter & bulk recovery bar (`تم القضاء للمحدد` / `تجاوز للمحدد` / `إعذار`), plus calm encouragement helper when `openQadaaQueue.length >= 20`.
3. **History-Safe Archiving (`archived_at`):** When archiving an action/period on `todayIslamicDate`, use `archived_at = yesterday` if `active_from < today` (preserving past days while hiding today), and `archived_at = today` when `active_from === today` (always honoring SQL `CHECK (archived_at IS NULL OR archived_at >= active_from)`).

---

## Batch E — UI Craft, Arabic RTL, `360px` / `125% DPI` / `130–160%` Font-Scale & Dark Mode AA (`M-07`, `M-14` UI)

1. **Fix `360px` @ `130%` Card/Dialog Clipping (`UI-01`, `UI-05`, `UI-P2-01`, `UI-P2-07`):**
   - `.settings-group-actions { max-width: 100%; min-width: 0; flex-shrink: 1; }` + ellipsis on `[data-testid="ntfy-topic-hint"]`.
   - Allow `.btn` wrapping on `<= 640px` inside `.settings-row-control`, `.qadaa-actions`, `.panel .seg-tab`, and `dialog.app-dialog`; stack `.dialog-foot` cleanly (`flex-wrap: wrap`; `column-reverse` on `<= 640px`) so Cancel is never clipped off-screen in `WorkspaceResetDialog`.
   - Make `dialog.app-dialog` a bounded flex column (`max-height: calc(100dvh - 24px); overflow: hidden;`) so `.dialog-body-scroll` is the sole scroll container (fixing double-scroll on `QuickActionEditDialog` & `ShortcutsHelpDialog`).
2. **Fix `125% DPI` One-Glance, Compact Grid, Sticky `thead`, Bulk Bar & Analytics Tables (`UI-02`, `UI-06`, `UI-11`, `UI-12`, `UI-P3-01`, `UI-P3-02`):**
   - `.overview-split` → `minmax(0, 1.28fr) minmax(0, 1fr)` + bounded font scaling for fixed day headers/percent cells + `overflow-x: auto` below `1280px`; `.m-cell-note-dot` clearance from percent numerals; `.normal-day-badge` parity in Mobile Compact Grid.
   - Desktop Standard `WeekView` sticky `thead` pinned cleanly below `--top-bar-h` (`overflow-x: clip` on desktop or bounded table scrollport).
   - Offset `.week-bulk-bar-wrap` by `--sidebar-w` (`228px` / `64px` collapsed) on `>= 1024px`.
   - `.analytics-split` → `minmax(0, 1.35fr) minmax(0, 1fr)` + stack to `1fr` below `1200px`.
   - Scale `--sidebar-w: clamp(228px, 14.5rem, 268px)` so usernames don't truncate at `130%`.
3. **Fix Dark Mode WCAG AA Contrast (`UI-03`):**
   - `.bell-tab-count`: `background: var(--live-btn-bg); color: var(--live-btn-ink);` (`>= 4.5:1`).
   - `[data-theme="dark"] .mobile-badge`: `background: #A8383B; color: #FFFFFF;` (`>= 5.5:1`).
   - `[data-theme="dark"]`: raise `--ink-muted` to `#8C8C8C` (`>= 4.5:1` on `#202020` and `#262626`).
4. **Popover Offsets, Mobile Focus Trap, Tutorial Sheet Measurement & `44px` Touch Parity (`UI-04`, `UI-07`, `UI-13`, `UI-P2-02`, `UI-P2-03`, `UI-P2-04`, `UI-P2-05`, `UI-P2-06`):**
   - Move `.bell-popover` & `.sync-popover` `inset-block-start` to `calc(100% + 14px)`.
   - Add `role="dialog" aria-modal="true"` + initial focus + `Tab`/`Shift+Tab` focus trap on mobile `BellInbox` bottom sheet.
   - Measure live `cardRef.current?.offsetHeight` in `OnboardingTutorial` mobile sheet positioning so it never overlaps targets at `130%`.
   - Move `ux-v21.css` mobile `@media` block to bottom of file (fixing `.announcement-cta-btn` cascade override) and enforce `44px` touch targets on `.top-bar .btn-icon`, `.top-bar .sync-btn`, modal close/action buttons, toolbar/pill/chevron controls.
   - Sync `--top-bar-h` in `useLayoutEffect`; gate `scrollIntoView` & `--t-fast: 0ms` under `prefers-reduced-motion: reduce`; floor micro-labels at `max(0.625rem, 10.5px)` at `90%` font scale.
5. **Arabic RTL Bidi, Consistent Western Numerals, Mobile Arabic Weekdays & Anti-AI-Slop Cleanup (`UI-08`, `UI-09`, `UI-10`, `NEW-07`):**
   - Fix `renderBidiText` in `bell-inbox.tsx` (full emails, `@username`, versions, percentage ranges); wrap signed deltas (`+12`/`-3`), ISO dates, `< 85%`, `(Web Push)`, and `+N جديد` with `<bdi dir="ltr">`.
   - Standardize `'ar-EG-u-nu-latn'` / `numberingSystem: 'latn'` across all 5 date/time formatters.
   - Replace `Sat..Fri` English labels with Arabic short weekday labels (`سبت، أحد، إثن، ثلا، أرب، خمي، جمع`) in Mobile Week Cards & Compact/One-Glance.
   - Remove raw emojis (`✨`/`⚡`/`🛠️`) in `BellInbox`, replace `·` middle-dot separators with CSS spacing/Arabic comma, and remove trailing `<IconArrowLeft />` arrows on CTA buttons.

---

## Batch F — Public SaaS Trust, Self-Service Recovery & World-Class Polish (`M-08`, `M-14`, Migration `0010`, Visual QA)

### F1. Additive Migration `supabase/migrations/0010_v213_recovery_codes_and_hijri.sql`
1. `public.user_recovery_codes` table (`id`, `user_id` FK `ON DELETE CASCADE`, `code_hash TEXT NOT NULL`, `used_at TIMESTAMPTZ NULL`, `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`) with default-deny RLS + `service_role`-only grants + atomic `consume_recovery_code_and_reset_password_atomic` RPC.
2. `ALTER TABLE public.app_settings ADD COLUMN IF NOT EXISTS show_hijri_date BOOLEAN NOT NULL DEFAULT true;`

### F2. Public SaaS Trust & Self-Service Auth (`M-08` — Locked Decisions Q1, Q2, Q3)
1. **Static Bilingual `/privacy` & `/terms` Routes + Public Intro on `AuthGate` (Q3):** Clean zero-bloat Arabic+English Privacy Policy & Terms pages linked from `AuthGate` footer and Settings, plus a 2-sentence public description & privacy pledge on `AuthGate` (unblocking Google OAuth verification past 100 users).
2. **Option A Self-Service Password Recovery (Q1):**
   - **Recovery Codes:** Generate 8 readable one-time codes (`XXXX-XXXX`), store SHA-256 hashes in `user_recovery_codes`, show once at registration (for password signups) and allow generating/regenerating in `Settings → الحساب والأمان` (`POST /api/auth/recovery-codes/regenerate`), and allow self-service password reset via `POST /api/auth/reset-password` (accepting either Owner token OR `username + recovery_code` with strict rate-limiting).
   - **Google Re-Auth Password Reset:** Allow Google-linked users who signed in via a fresh Google OAuth session to set/reset a password without `current_password` (via a short-lived signed `google_reauth_at` proof cookie issued on Google OAuth callback).
   - Add `"نسيت كلمة المرور؟"` flow on `AuthGate` supporting Recovery Code reset + Google Sign-In guidance + optional `SUPPORT_URL`.
3. **Self-Service Account Deletion (Q2):**
   - Add `DELETE /api/auth/account` (requires `current_password` for password accounts or exact `confirm_username` for Google-only accounts, blocks Owner self-deletion, runs `delete_user_account_atomic`, clears cookies & client IDB).
   - Surface `"حذف حسابي نهائياً"` inside `AccountSecuritySection` with an explicit `"تنزيل نسخة احتياطية JSON أولاً"` nudge button.

### F3. World-Class Product Finish (`M-14` — Locked Decision Q5 & Polish)
1. **Subtle Native Hijri Date Companion WITH Explicit Settings Toggle (Q5):**
   - Zero-KB pure helper `formatHijriDateAr(isoDate)` using `Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura-nu-latn', ...)`.
   - Persisted `settings.show_hijri_date` (`boolean`, default `true`) with an explicit ON/OFF toggle (`عرض التاريخ الهجري`) in `Settings → التفضيلات والعرض`.
   - Rendered subtly beside the Gregorian date in `NowView` & `WeekView` headers ONLY when `settings.show_hijri_date` is enabled.
2. **`"المتبقي فقط"` Filter in `NowView` & Linear-Calm Offline Status (`BENCH-04`, `BENCH-06`):**
   - Add a compact `"المتبقي فقط"` toggle pill in `NowView` (Single-Period & Full-Day modes) + keep newly tapped rows dimmed briefly in `أعمال اليوم` so rows never jump under the thumb (`UX-06`).
   - Show calm `"محفوظ محلياً (أوفلاين)"` instead of false `"متزامن"` when offline & idle, and translate all remaining raw English error strings in `mohasba-provider.tsx` into clear Arabic.
3. **Mode-Accurate Push Copy, Guided PWA Install, In-Context `+ إضافة عمل`, `?` Shortcuts & Settings Polish (`UX-05..15`, `UX-P2-02..07`, `UX-P3-02..04`):**
   - Branch `ntfy-dispatcher.ts` push copy by `w.period.ntfy_mode` (`post_start` → `"بدأت فترة {{period}}..."`).
   - Add guided `beforeinstallprompt` + 2-step iOS Safari install card and 2-action `"إبلاغ عن مشكلة"` card (Copy Report + `SUPPORT_URL`).
   - Add in-context `"+ إضافة عمل لهذه الفترة"` to period `⋯` menus on `NowView` & `WeekView` + `"أرشفة العمل"` on `NowView` action menu.
   - Fix `NowView` overlapping live period swipe chronology (`UX-05`) and `WeekView` `"طي / توسيع الكل"` (`UX-15`) + year display + date jump + `"اليوم"` reset (`UX-P2-02`).
   - Expand `?` Shortcuts modal with `MATRIX_GRID_SHORTCUTS`, add fixed grid/clipboard conflict checks in `shortcuts.ts` + `if (e.defaultPrevented) return;` in `AppShell` (`UX-P3-02`).
   - Fix Settings notification readiness badge for Web Push (`UX-09`), auto-select single Settings search match (`UX-11`), add GPS / device timezone + `"تصفير الإزاحات"` in `RolloverLocationSection` (`UX-P3-04`), confirm `"تسجيل الخروج من كل الأجهزة الأخرى"` & offline-guard `BellInbox` (`UX-P2-06`), and harden `usePointerDnd` touch hold delay + clamped ghost (`UX-P2-05`).
4. **Full Air-Gapped Playwright Visual QA + 2 Sequential `gemini-4-neon-high` Passes:**
   - Capture Desktop (`1440px`, `1152×720@1.25x`) & Mobile (`360px`) Light/Dark + `90%`/`100%`/`130%`/`160%` font scales and delegate screenshot inspection to a `research` subagent returning text-only findings.
   - Run 2 sequential `gemini-4-neon-high` review passes, bump to `v2.1.3`, commit & push, apply `0010` sequentially to Staging then Production, and dual-deploy both VPS Docker containers!
