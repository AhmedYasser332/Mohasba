# Proposal — Mohasba Tracker `v2.6.1`

**Track:** `lane3-v261-mobile-ux-modals-one-glance-export-release-notes`  
**Target Version:** `2.6.1` (`versionCode = 20601`)  
**DB Migration Required:** None (0 schema/RPC changes; pure Domain, UI/CSS, and Release CI upgrade)

---

## 1. Problem Statement & Verified Root Causes

Real-world testing on `v2.6.0` (including narrow Samsung mobile devices and desktop exports) revealed five concrete UX/UI defects and a release-notes gap:

1. **Missing Modal Overlay CSS (All `v2.6.0` Modals Broken):** `ExportPreviewModal`, `FeedbackModal`, `ProfileOnboardingModal`, and `AiSheetImportModal` used `.modal-backdrop` and `.modal-card` classes that did not exist in `src/app/globals.css`. As a result, clicking «معاينة وتصدير ملخص» rendered the panel silently at the bottom of the page without scrolling, while Feedback and Profile Onboarding rendered inline/sideways instead of true centered pop-up dialogs.
2. **Settings Search Popover Text Collision:** `.settings-search-option` in `src/app/ux-settings-redesign.css` lacked `flex-shrink: 0` inside its `flex-direction: column; max-height: 360px` popover, causing Chromium to crush items down to `44px` and overlap Arabic titles and descriptions into unreadable text.
3. **Cramped Mobile Layout on Samsung / Large System Font Scales:** In `NowViewHeader` (`src/app/globals.css`), `.day-strip` forced 7 day tiles plus 2 arrow buttons into one fixed grid (`~37px`/tile at `360px`), causing Arabic weekday names (`الأربعاء`, `الخميس`, `الثلاثاء`) to collide horizontally, while stacked filter rows pushed the first worship deed far down the screen.
4. **Export Preview UX & Weekly One-Glance PDF Expectation:** Users expect weekly (and multi-week monthly) PDF exports to default to the familiar **One-Glance Weekly Matrix (`نظرة واحدة`)** — 1 week per printed page — followed by summary metrics/KPIs, with modern switches, direct in-preview eye toggles (`👁️`) to hide private deeds, and collapsible **Advanced Options** (`خيارات متقدمة`) rather than dated native checkboxes.
5. **Onboarding Profile Flow, Account Shortcut & Release Notes Hygiene:**
   - New users ignored the post-onboarding side/overlay profile prompt; Profile should be a dedicated standalone **Step 3** inside `OnboardingWizard` right after choosing the plan/settings (and a proper centered pop-up once for existing users).
   - Clicking the username badge in the main shell should jump directly to `Settings -> Account`.
   - In-app `src/domain/changelog.ts` included technical/admin jargon instead of strictly end-user Arabic copy, and `.github/workflows/desktop-release.yml` published a static 1-line boilerplate body on every GitHub Release instead of real structured release notes.

---

## 2. Proposed Solution & Scope

1. **Unified Portal Modal System:** Add rock-solid `.modal-backdrop` and `.modal-card` styles to `src/app/globals.css` (with dark translucent backdrop, smooth blur, mobile bottom-sheet ergonomics, ref-counted body scroll lock, Escape close, and `createPortal(..., document.body)`) and apply to `ExportPreviewModal`, `FeedbackModal`, `ProfileOnboardingModal`, and `AiSheetImportModal`.
2. **Settings Search Dropdown Fix:** Add `flex-shrink: 0`, clean hairline row dividers, comfortable padding, and safe wrapping to `.settings-search-option` in `src/app/ux-settings-redesign.css`.
3. **Mobile Ergonomics Overhaul (`NowView` + Bottom Nav):** Move `‹ ›` week arrows into the date companion bar, switch `.day-strip` on narrow screens (`<= 520px`) to a zero-clip horizontal flex strip (`min-width: 46px`, `scroll-snap`, auto-center selected day) so 7 days fit cleanly at normal scale and scroll smoothly without collision at 125–140% Samsung font scales, and tighten vertical filter chrome above the deeds list.
4. **One-Glance Multi-Week Export Studio:**
   - Add pure-domain `computeWeeklyOneGlancePages()` in `src/domain/analytics/analytics-export.ts` slicing any range into week-aligned One-Glance matrices (strictly zero indirect trace of hidden deeds).
   - Rebuild `ExportPreviewModal` as a modular Split Studio (`export-preview-modal.tsx`, `export-controls-panel.tsx`, `export-one-glance-sheet.tsx`) with modern toggle switches, direct in-preview eye toggles (`👁️`, hidden in `@media print`), default **One-Glance per week + Summary** layout, and collapsible **«خيارات متقدمة»** (`جداول نظرة واحدة + الملخص` | `جداول نظرة واحدة فقط` | `ملخص تفصيلي وأرقام فقط` + section switches + saved presets).
5. **Standalone Onboarding Step 3 + Clickable Username Shortcut:**
   - Add Step 3 (`OnboardingStep3Profile`) to `OnboardingWizard` so every new user sees a clean standalone Profile step right before entering the app (with Save & Skip). Keep `ProfileOnboardingModal` as a true centered 1-time popup for existing users who haven't completed it.
   - Turn the username badge in `DesktopSidebarRail`, `CompactNowHeader`, and `TopBarHeader` into a button opening `Settings -> Account`.
6. **User-Facing In-App Changelogs + Automated GitHub Release Notes + Full Backfill:**
   - Rewrite `v2.6.0`–`v2.5.0` entries and add `v2.6.1` in `src/domain/changelog.ts` strictly for regular users (zero technical/admin jargon).
   - Create `docs/releases/v2.3.0.md` through `docs/releases/v2.6.1.md`, wire `scripts/get-release-notes.mjs` into `.github/workflows/desktop-release.yml`, and backfill all 10 existing GitHub Releases (`v2.3.0`–`v2.6.0`).

---

## 3. Risks & Non-Goals

- **Non-Goals:** No SQL migrations, no backend API contract changes, no changes to Android Kotlin or Tauri Rust commands (version bump only).
- **Key Risks & Mitigations:**
  - *Print pagination overflow on wide One-Glance sheets:* Mitigate with dedicated `@media print` `@page { size: A4 landscape; margin: 10mm; }` option or clean responsive column widths + `break-after: page` per week page and `break-inside: avoid` on period cards, verified via real browser print preview CSS check.
  - *Nested modal scroll-lock / Escape conflicts (e.g., `OnboardingWizard` opening `AiSheetImportModal`):* Mitigate with a ref-counted `useModalScrollLock` hook and top-most Escape handling.
  - *Large multi-month ranges in One-Glance mode (e.g., 365 days):* Cap One-Glance matrix rendering at 12 weeks (`84` days) with a clear notice recommending Summary mode or shorter range for longer spans so print DOM never freezes mobile WebViews.
