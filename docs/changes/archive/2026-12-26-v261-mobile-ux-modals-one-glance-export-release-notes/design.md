# Design — Mohasba Tracker `v2.6.1`

## 1. Modal Architecture & Portal Safety
- Create `src/client/hooks/use-modal-body-lock.ts` maintaining a module-level **LIFO `modalStack`** (`{ id: symbol; getOnEscape: () => (() => void) | undefined }[]`):
  - Store `onEscape` in a `useRef` updated on each render and depend the stack push/pop `useEffect` strictly on `[active]` so background SSE/timer re-renders NEVER pop/re-push a lower modal or flicker `document.body.style.overflow`.
  - Saves `prevBodyOverflow` on `0 -> 1` and restores it cleanly on `1 -> 0`.
  - Registers a single global `keydown` handler while `modalStack.length > 0` that invokes `getOnEscape()` ONLY on `modalStack.at(-1)`.
  - Remove redundant per-modal `keydown` Escape listeners from `ExportPreviewModal`, `FeedbackModal`, `ProfileOnboardingModal`, and `AiSheetImportModal`.
- Define `.modal-backdrop`, `.modal-card`, `.modal-card-wide`, `.modal-header`, `.modal-body`, and `.modal-footer` in `src/app/globals.css` using *Al-Mizan Al-Ma'dani* tokens (`--bg-surface`, `--border-strong`, `--ink-primary`, `--r-panel`), zero AI-slop gradients, proper focus rings, and responsive mobile sheet framing (`max-height: 92dvh`, `padding-bottom: max(14px, var(--safe-area-bottom))`).
- Wrap `ExportPreviewModal`, `FeedbackModal`, `ProfileOnboardingModal`, and `AiSheetImportModal` in `createPortal(..., document.body)` (guarded by `typeof document !== 'undefined'`).
- Toggle `body.mohasba-print-active` ONLY while `ExportPreviewModal` is open and scope `@media print` to `body.mohasba-print-active > *:not(.mohasba-print-portal) { display: none !important; }` plus `.modal-backdrop { display: none !important; }` so printing non-modal views never blanks `#__next`/`#root`.

## 2. Settings Search & Mobile NowView Layout
- **`src/app/ux-settings-redesign.css`:**
  - `.settings-search-option`: add `flex-shrink: 0; border-bottom: 1px solid var(--border-hairline); padding-block: 10px; gap: 4px;` and `:last-child { border-bottom: none; }`.
  - `.settings-search-empty`: add `flex-shrink: 0;`.
- **`src/client/components/views/now-view/now-view-header.tsx` & `src/app/globals.css`:**
  - Render `.now-date-nav-bar` containing `[Previous Week IconChevronRight › (start/right edge, 44x44)]` — `[Gregorian Date (— Hijri Date) + White Day badge]` — `[Next Week IconChevronLeft ‹ (end/left edge, 44x44)]`.
  - `.day-strip` sits cleanly below without competing with side arrows:
    - Desktop/tablet (`> 520px`): `display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px;`.
    - Narrow mobile (`<= 520px`): `display: flex; overflow-x: auto; scroll-snap-type: x proximity; gap: 5px; -webkit-overflow-scrolling: touch;` with `.day-tile { flex: 1 0 auto; min-width: 46px; padding-inline: 6px; scroll-snap-align: center; }` and `.day-tile-name { white-space: nowrap; }`.
  - Auto-center the selected `.day-tile` horizontally using `getBoundingClientRect()` delta (`strip.scrollLeft + (tileRect.left + tileRect.width / 2) - (stripRect.left + stripRect.width / 2)`) — invariant to RTL `scrollLeft` sign conventions — ONLY when `selectedDate` changes and `strip.scrollWidth > strip.clientWidth` (`behavior: 'auto'` if `prefers-reduced-motion: reduce`).
  - Tighten `.now-toolbar-row` and `.period-strip` spacing on `<= 480px` so total header chrome height drops noticeably on 360px screens.

## 3. One-Glance Multi-Week Export Studio
- **Domain (`src/domain/analytics/analytics-export.ts`):**
  - Export `ExportLayoutMode`, `ExportOneGlanceCell`, `ExportOneGlanceRow`, `ExportOneGlancePeriodBlock`, `ExportOneGlanceWeekPage`, `ExportOneGlanceResult`, and `computeWeeklyOneGlancePages()`.
  - Week slicing logic:
    - Strictly excludes `hiddenPeriodIds` and `hiddenActionIds` FIRST and drops any period whose visible active actions become `0` **per week page** (zero indirect trace even across archived-date boundaries).
    - If `diffDaysIso(fromIso, toIso) + 1 <= 7`: produce a single page with exact `[fromIso..toIso]` dates.
    - If `> 7` days: walk week boundaries aligned to `weekStartDay` intersecting `[fromIso..toIso]`; if total weeks > `MAX_ONE_GLANCE_WEEKS = 12`, keep the **most recent 12 weeks** (`slice(-12)`), set `truncatedWeeksCount = allWeeks.length - 12`, and expose `displayedFromIso` / `displayedToIso` so the printed truncation notice explicitly distinguishes the 12-week One-Glance span from the full Summary span.
  - Cell resolution reuses `isPeriodActiveOnDate`, `isActionActiveOnDate`, `resolveCellAvailability` (receiving `targetVersions`), and `scoreLoggedCell` — zero duplicated domain math!
  - Preserves `TIME_BOUND` and `DAILY_GROUP` grouping: `@page { size: A4 landscape; margin: 10mm; }` with `grid-template-columns: 1fr 1fr` strictly inside `@media print and (orientation: landscape)`, falling back to `1fr` in Portrait print and narrow screen preview.
- **Modular UI (`src/client/components/views/analytics/`):**
  - `export-preview-modal.tsx` (~290 LOC): Portal modal shell; defaults initial range on open to `الأسبوع الحالي` (`getWeekStartIso(todayIslamicDate, weekStartDay)` -> `todayIslamicDate`), aligns `آخر 4 أسابيع` to `addDaysIso(getWeekStartIso(todayIslamicDate, weekStartDay), -21)` -> `todayIslamicDate` (4 clean weeks); receives `targetVersions` from `AnalyticsView`; fetches ranged `weeklyReflections` via `GET /api/reflections?from=${getWeekStartIso(fromIso, weekStartDay)}&to=${effectiveToIso}` guarded by sequence counter and degrading non-fatally on offline/error (never disabling Print/CSV); maintains backwards-compatible `SavedExportPreset` load (`layoutMode ?? 'one_glance_plus_summary'`, `includeWeeklyReflection ?? true`).
  - `export-controls-panel.tsx` (~260 LOC): Date presets (`الأسبوع الحالي`, `آخر 4 أسابيع`, `آخر 30 يوماً`), Print/CSV action buttons, hidden-items counter + "إظهار الكل", and collapsible **«خيارات متقدمة»** with layout mode selector, custom `role="switch"` toggle rows (`export-switch-track`/`export-switch-thumb`), saved presets, and period/action chips (using distinct `data-testid="export-advanced-toggle-action-${id}"` so visible in-preview `export-toggle-action-${id}` remains unique).
  - `export-one-glance-sheet.tsx` (~300 LOC): Renders A4-styled weekly One-Glance pages (each showing period tables with compact symbols `✓`, `🕌`, `%`, `ق`, `×`, `—`, interactive `.no-print` eye-toggle buttons with unique bare `data-testid="export-toggle-action-${a.id}"` ONLY on the first rendered occurrence and `export-toggle-action-${week.weekStartIso}-${a.id}` on subsequent weeks/sections, and a visible truncation notice inside the sheet showing both One-Glance and Summary spans when `truncatedWeeksCount > 0`), followed by the Summary KPIs, Period Breakdown, Daily Table, Notes, and ranged Weekly Reflections. Applies `break-after: page` ONLY on pages that have a subsequent week page or summary section (never trailing blank page).
  - Print portal (`document.body` `.mohasba-print-portal`) renders `<ExportOneGlanceSheet interactive={false} ... />`.

## 4. Onboarding Step 3 & Account Shortcut
- Extract `src/client/components/onboarding/onboarding-step3-profile.tsx` (~170 LOC) using `PhoneLtrInput`, `UserProfilePatchSchema` client-side validation, and clean Arabic RTL layout (`الاسم المعروض`, `سنة الميلاد`, `الجنس`, `تيليجرام`, `واتساب`).
- In `OnboardingWizard`:
  - `step: 1 | 2 | 3`, `quickDefaults: boolean`, `step3ReturnTo: 1 | 2`, `savingProfile: boolean` (`isSubmitting = busy || savingProfile`), and `profileSavedRef` (prevents duplicate profile PATCH if `submitOnboarding` fails and user retries; resets to `false` immediately whenever any Step 3 field changes).
  - Step 1 «بدء مباشر» sets `quickDefaults = true`, `step3ReturnTo = 1`, and advances to `step = 3`.
  - Step 2 «حفظ ومتابعة» / «تخطي» sets `step3ReturnTo = 2` and advances to `step = 3`.
  - Step 3 Back navigates to `step3ReturnTo`.
  - Step 3 Save validates with `UserProfilePatchSchema` first (showing inline validation errors and blocking on 400!), calls `onSaveProfile(patch)` failing open ONLY on transport/5xx errors; sets `AppShell` `profileOnboardingCompleted = true` ONLY on confirmed 2xx, and on 5xx/transport fail-open sets a session-only dismiss flag + non-blocking warning toast so profile isn't silently lost; then calls `submitOnboarding(...)`. Step 3 Skip marks `profile_onboarding_completed: true` (setting session-dismiss on transport failure) and calls `submitOnboarding(...)`.
- In `AppShell`:
  - Pass `onOpenAccountSettings` to `DesktopSidebarRail`, `TopBarHeader`, and `CompactNowHeader` which wraps `sessionStorage.setItem('mohasba.ui.settings-active-section', 'account')` in `try/catch`, switches `activeView` to `'settings'`, and dispatches `mohasba:open-settings-section` (`{ detail: { section: 'account' } }`) verified against `SettingsView`'s exact listener/section IDs.

## 5. Changelog Hygiene & GitHub Release Notes Pipeline
- `src/domain/changelog.ts`: Pure end-user Arabic copy for `2.6.1`, `2.6.0`, `2.5.2`, `2.5.1`, `2.5.0`. Keep `2.1.0` and `2.0.0` intact.
- `docs/releases/v2.3.0.md` .. `docs/releases/v2.6.1.md`: Concise, rich Markdown release notes (New / Improved / Fixed + platform install notes).
- `scripts/get-release-notes.mjs`: CLI script reading `docs/releases/${tag}.md` (validating non-empty content and printing cleanly to stdout).
- `.github/workflows/desktop-release.yml`:
  - Add `actions/checkout@v4` to `publish-release`.
  - In `prepare-release` preflight, verify `docs/releases/${TAG}.md` exists and is non-empty (fail fast before builds) and use `github.paginate(github.rest.repos.listReleases, ...)` instead of `per_page: 30`.
  - Read release body safely inside `github-script` via `const { execFileSync } = require('child_process'); execFileSync('node', ['scripts/get-release-notes.mjs', tag], { encoding: 'utf8' })` (zero YAML/shell interpolation) and pass `body` on draft creation, existing draft reuse (`updateRelease`), AND final publish (`updateRelease`).
- Backfill all 10 existing GitHub Releases (`v2.3.0`–`v2.6.0`) strictly via `PATCH /repos/{owner}/{repo}/releases/{id}` with `{ body }` ONLY (never touching `draft`, `make_latest`, `tag_name`, or assets).
