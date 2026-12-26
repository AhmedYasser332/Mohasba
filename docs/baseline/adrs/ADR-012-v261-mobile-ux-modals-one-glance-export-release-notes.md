# ADR-012: `v2.6.1` Unified Portal Modals, Narrow-Mobile Ergonomics, One-Glance Multi-Week Export Studio, Standalone Onboarding Profile Step, User-Facing Changelogs & Automated GitHub Release Notes

- **Date:** `2026-12-26`
- **Status:** Accepted & Shipped (`v2.6.1`, `versionCode = 20601`)
- **Track:** `lane3-v261-mobile-ux-modals-one-glance-export-release-notes`

## Context
Real-world testing of `v2.6.0` on narrow Samsung devices (`360px` with larger system font scales) and desktop analytics exports surfaced critical UX issues:
1. All four `v2.6.0` modals (`ExportPreviewModal`, `FeedbackModal`, `ProfileOnboardingModal`, `AiSheetImportModal`) referenced `.modal-backdrop`/`.modal-card` classes absent from `globals.css`, causing them to render inline at the bottom/side of the layout instead of true centered overlays.
2. `.settings-search-option` inside `.settings-search-popover` lacked `flex-shrink: 0`, causing Chromium to crush results and overlap Arabic titles and descriptions.
3. `.day-strip` forced 7 weekday tiles plus 2 arrow buttons into one grid row on `360px` mobile screens, causing adjacent Arabic weekday labels to collide under larger Samsung system font scales.
4. Weekly/multi-week PDF exports lacked the familiar **One-Glance (`نظرة واحدة`)** grid layout and used dated native browser checkboxes instead of direct in-preview privacy toggles and collapsible advanced options.
5. New users missed the post-onboarding profile overlay, mobile users lacked an obvious Feedback entry point and unread badge, in-app `changelog.ts` included technical/admin jargon, and GitHub Releases published generic 1-line boilerplate descriptions.

## Decisions
1. **Unified Portal Modal System (`use-modal-body-lock.ts` + `globals.css`):** Render all four modals via `createPortal(..., document.body)` with fixed `.modal-backdrop`/`.modal-card` styling, a module-level LIFO `modalStack` (`onEscape` in a `useRef` to prevent background re-renders from reordering the stack), saved/restored `document.body.style.overflow`, and `body.mohasba-print-active` print scoping so printing non-modal views never blanks the page.
2. **Settings Search & Mobile `NowView` Ergonomics:** Enforce `flex-shrink: 0` + hairline dividers on `.settings-search-option`; move `‹ ›` week navigation arrows into `.now-date-nav-bar`; upgrade `.day-strip` on `<= 520px` to a smooth horizontal snap strip (`flex: 1 0 auto; min-width: 46px; white-space: nowrap`) with RTL-invariant `getBoundingClientRect()` centering.
3. **One-Glance Multi-Week Export Studio (`analytics-export.ts` + modular UI):** Add `computeWeeklyOneGlancePages()` slicing any range into week-aligned One-Glance matrices (capped at the most recent `12` weeks with dual-span truncation notice and per-week empty-period omission for zero indirect trace). Default to Current Week in `one_glance_plus_summary` mode (landscape A4 `@media print` with portrait fallback and non-trailing `break-after: page`), direct `.no-print` eye-toggle buttons inside the live preview, and collapsible «خيارات متقدمة» using ARIA `role="switch"` controls and backwards-compatible local presets.
4. **Standalone Onboarding Step 3, Account Shortcut & Mobile Feedback:** Extend `OnboardingWizard` to 3 steps (`1 -> 2 -> 3`, tracking `step3ReturnTo` and `profileSavedRef` reset on field edits, emitting warnings only after confirmed `initOnboarding` success); gate `ProfileOnboardingModal` on `!showOnboarding && !isEpochModalActive && isOnline` with offline-safe session dismiss; make username badges clickable to `Settings -> Account`; expose Feedback in Mobile Settings Home, Sync Popover, and Bottom Nav unread badge.
5. **User-Facing Changelogs & Automated GitHub Release Notes:** Keep `src/domain/changelog.ts` strictly end-user Arabic; store structured release notes in `docs/releases/vX.Y.Z.md`, read safely via `scripts/get-release-notes.mjs` (`execFileSync`) in both `prepare-release` and `publish-release` (with `actions/checkout@v4` and `github.paginate`), and backfill all prior GitHub Releases (`v2.3.0`–`v2.6.0`) via body-only `PATCH`.

## Consequences
- Zero database migrations or backend API contract changes (`v2.6.0` -> `v2.6.1`).
- Every future release CI run fails fast in preflight if `docs/releases/vX.Y.Z.md` is missing or empty, guaranteeing rich GitHub Release notes permanently.
