# Delta Spec — Mohasba Tracker `v2.6.1`

## 1. Unified Pop-up Modals (`.modal-backdrop` / `.modal-card`)
- **MUST** render `ExportPreviewModal`, `FeedbackModal`, `ProfileOnboardingModal`, and `AiSheetImportModal` via `createPortal(..., document.body)` inside a fixed viewport overlay (`position: fixed; inset: 0; z-index: 80;`).
- **MUST** use a LIFO `modalStack` inside `useModalBodyLock` (`{ id, onEscape }`) that saves/restores the pre-existing `document.body.style.overflow` on `0 -> 1` / `1 -> 0` transitions, invokes `onEscape` ONLY for `modalStack.at(-1)?.id === id`, and replaces any duplicate per-modal `keydown` listeners.
- **MUST** toggle `body.mohasba-print-active` ONLY while `ExportPreviewModal` is open and scope `@media print` to `body.mohasba-print-active > *:not(.mohasba-print-portal) { display: none !important; }` plus `.modal-backdrop { display: none !important; }` so portal modals never print over `.mohasba-print-portal` and printing other views never blanks the page.
- **Mobile (`<= 640px`):** Modals adapt cleanly to full-width bottom-sheet / near-fullscreen cards with `env(safe-area-inset-bottom)` padding and zero horizontal overflow (`360px` width @ `130%` font scale).

## 2. Settings Search Dropdown (`ux-settings-redesign.css`)
- **MUST** set `flex-shrink: 0` on `.settings-search-option` and `.settings-search-empty` so `.settings-search-popover` scrolls cleanly (`overflow-y: auto`) without compressing option heights.
- **MUST** separate options with subtle hairline borders and readable Arabic line-height (`>= 1.45`) with zero letter-spacing (`letter-spacing: 0`).

## 3. Mobile NowView Ergonomics (`now-view-header.tsx` + `globals.css`)
- **Date Row & Week Navigation:** Render the date bar (`.now-date-nav-bar`) consistently with outward-pointing RTL chevrons (`IconChevronRight` `›` on the right/start edge for Previous Week, `IconChevronLeft` `‹` on the left/end edge for Next Week, `44×44px` tap targets) flanking the Gregorian + optional Hijri date, freeing horizontal width for the 7-day strip.
- **7-Day Strip (`.day-strip`):**
  - On desktop/tablet (`> 520px`): 7 equal columns (`grid-template-columns: repeat(7, minmax(0, 1fr))`).
  - On narrow mobile (`<= 520px`): flex row with `overflow-x: auto; scroll-snap-type: x proximity;` and `flex: 1 0 auto; min-width: 46px; padding-inline: 6px;` per `.day-tile` + `white-space: nowrap` on `.day-tile-name`. Zero text collision or wrapping between `الأربعاء`/`الخميس`/`الثلاثاء`/`الجمعة` at `360px` and `125%–130%` font scale.
  - Center the active day via horizontal-only `strip.scrollTo({ left })` when `selectedDate` changes and `.day-strip` overflows horizontally (zero vertical scroll jumps).
- **Mobile Filter Density:** Compact spacing on `now-toolbar-row` and `period-strip` so the active period card and first deed appear immediately above the fold on mobile.

## 4. Export Studio & One-Glance Multi-Week PDF
- **Pure Domain (`src/domain/analytics/analytics-export.ts`):**
  - `ExportLayoutMode = 'one_glance_plus_summary' | 'one_glance_only' | 'summary_only'` (default: `'one_glance_plus_summary'`).
  - `computeWeeklyOneGlancePages({ periods, actions, logs, targetVersions, fromIso, toIso, weekStartDay, filter })`:
    - Strictly filters out `hiddenPeriodIds` and `hiddenActionIds` FIRST and drops any period whose visible active action count becomes `0` (zero indirect trace).
    - Slices `[fromIso..toIso]` into week-aligned chunks; if the range exceeds `MAX_ONE_GLANCE_WEEKS = 12`, retains the **most recent 12 weeks** (`toIso` backwards) and returns `truncatedWeeksCount` so both the interactive preview AND the printed PDF display a clear notice.
    - Preserves `TIME_BOUND` vs `DAILY_GROUP` separation (matching `WeekViewOneGlanceTable`), resolves historical cell availability/status via `targetVersions` + `resolveCellAvailability`, and computes each visible action's weekly rate.
- **UI (`ExportPreviewModal` Split Studio):**
  - Wire `targetVersions` into `ExportPreviewModalProps` and fetch ranged `weeklyReflections` (`GET /api/reflections?from=...&to=...`) when `includeWeeklyReflection` is enabled.
  - Maintain full backwards compatibility with `v2.6.0` `SavedExportPreset` objects in `localStorage` (`layoutMode ?? 'one_glance_plus_summary'`, `includeWeeklyReflection ?? true`).
  - Default view stays calm and focused: Date range presets (`الأسبوع الحالي` | `آخر 4 أسابيع` | `آخر 30 يوماً` | `مخصص`), **Print / Save PDF** + **Export CSV** primary buttons, and direct **👁️ eye buttons** on every period and action inside the live A4 preview to hide/show private deeds instantaneously (plus a restore pill showing count of hidden deeds when > 0).
  - Collapsible **«خيارات متقدمة»** disclosure contains: Layout mode segmented selector (`نظرة واحدة + الملخص` | `نظرة واحدة فقط` | `ملخص وأرقام فقط`), modern ARIA `role="switch"` toggles (no raw browser checkboxes!) for Name, Qadaa, Daily Table, Notes, and Weekly Reflection, Saved Local Presets, and Period/Action bulk hide/show chips.
  - **Print CSS (`@media print`):** `@page { size: A4 landscape; margin: 10mm; }` for crisp side-by-side One-Glance grids; `.no-print` hides all interactive eye icons and studio chrome; `break-after: page` applies ONLY when another weekly page or summary section follows (never emitting a trailing blank page).

## 5. Standalone Onboarding Step 3 & Clickable Username
- **`OnboardingWizard`:** Expands to 3 steps (`1. اختيار المستوى -> 2. الإعدادات والمواقيت -> 3. بياناتك الشخصية`).
  - Track `step3ReturnTo: 1 | 2` so clicking Back on Step 3 returns to Step 1 when entered via Step 1 «بدء مباشر بالإعدادات الافتراضية», and to Step 2 otherwise.
  - Validate Step 3 locally via `UserProfilePatchSchema` before submitting; guard with `savingProfile || busy` to prevent double-submit; fail-open ONLY on transport/5xx errors (never swallowing 400 validation errors); set `AppShell` `profileOnboardingCompleted = true` ONLY on confirmed 2xx (and set a session-only dismiss flag + non-blocking warning toast on 5xx/transport fail-open so profile edits are never silently lost). Track `profileSavedRef` and reset it whenever any Step 3 field changes.
- **Existing Users:** `ProfileOnboardingModal` renders as a true centered popup modal (via Portal + `.modal-backdrop`) once until saved or skipped.
- **Username Click -> Account:** Clicking `@username` / display name in `DesktopSidebarRail`, `CompactNowHeader`, or `TopBarHeader` sync popover navigates directly to `Settings -> Account` (`view=settings`, `section=account`).

## 6. User-Facing Changelogs & Automated GitHub Release Notes
- **`src/domain/changelog.ts`:**
  - Bump `APP_VERSION` to `'2.6.1'` (5-way version parity `2.6.1` / `versionCode = 20601`).
  - Add `2.6.1` user-facing entry and rewrite `2.6.0`, `2.5.2`, `2.5.1`, `2.5.0` entries to remove all internal technical terms and Owner/Admin-only notes while keeping existing `v2.1.0`/`v2.0.0` test expectations green.
- **GitHub Release Notes (`docs/releases/v*.md` + `scripts/get-release-notes.mjs` + `.github/workflows/desktop-release.yml`):**
  - Author structured release notes for `v2.3.0` through `v2.6.1` (New / Improved / Fixed + Desktop/Android/Self-Host notes).
  - Add `actions/checkout@v4` to `publish-release` in `.github/workflows/desktop-release.yml`, validate `docs/releases/${TAG}.md` in `prepare-release` preflight (fail fast before builds), and read Markdown safely inside `github-script` via `execFileSync('node', ['scripts/get-release-notes.mjs', tag], { encoding: 'utf8' })` (zero YAML/shell interpolation) passing `body` on create, draft reuse, and final `updateRelease`.
  - Backfill all 10 published GitHub Releases (`v2.3.0`–`v2.6.0`) strictly via `PATCH /repos/{owner}/{repo}/releases/{id}` with `{ body }` ONLY (never modifying `draft`, `make_latest`, `tag_name`, or assets).
