# Implementation Tasks — Mohasba Tracker `v2.6.1`

**Track:** `lane3-v261-mobile-ux-modals-one-glance-export-release-notes`  
**Target Version:** `2.6.1` (`versionCode = 20601`)

---

## Phase 1: Real Pop-up Modals, Settings Search Fix, Mobile Ergonomics & Account Shortcut
- [x] Add `src/client/hooks/use-modal-body-lock.ts` (ref-counted body scroll lock + Escape handler) and define `.modal-backdrop`, `.modal-card`, `.modal-card-wide`, `.export-switch-*`, and `@media print` multi-page One-Glance rules in `src/app/globals.css`.
- [x] Wrap `ExportPreviewModal`, `FeedbackModal`, `ProfileOnboardingModal`, and `AiSheetImportModal` in safe `createPortal(..., document.body)` + `useModalBodyLock`.
- [x] Fix Settings Search dropdown overlap in `src/app/ux-settings-redesign.css` (`flex-shrink: 0`, dividers, padding, wrap).
- [x] Overhaul `NowViewHeader` (`src/client/components/views/now-view/now-view-header.tsx` + `src/app/globals.css`) for Samsung / narrow `360px` screens & large font scales: move `‹ ›` week arrows into date bar, give `.day-strip` responsive `min-width: 46px` horizontal snap scroll on `<= 520px` with auto-scroll to active day, and reduce vertical header chrome.
- [x] Make username badges clickable (`Settings -> Account`) in `DesktopSidebarRail`, `TopBarHeader`, and `CompactNowHeader` wired through `AppShell`.

## Phase 2: One-Glance Multi-Week Export Studio & Onboarding Step 3
- [x] Extend `src/domain/analytics/analytics-export.ts` with `ExportLayoutMode` and `computeWeeklyOneGlancePages()` (strict zero-indirect-trace exclusion, week-aligned slicing up to 12 weeks, `TIME_BOUND` / `DAILY_GROUP` split, per-cell status & weekly rate) + unit tests in `tests/domain/v260-analytics-v2.test.ts`.
- [x] Build modular Split Studio components:
  - `src/client/components/views/analytics/export-one-glance-sheet.tsx` (printable A4 weekly One-Glance sheets + direct `.no-print` 👁️ hide/show toggles + Summary section)
  - `src/client/components/views/analytics/export-controls-panel.tsx` (modern `role="switch"` toggles, date presets including `آخر 4 أسابيع`, collapsible «خيارات متقدمة», saved presets, bulk period/action chips)
  - Refactor `src/client/components/views/analytics/export-preview-modal.tsx` (< 350 LOC) with Portal + Split Studio + print portal sync.
- [x] Add `src/client/components/onboarding/onboarding-step3-profile.tsx` and upgrade `OnboardingWizard` to 3 steps (`1 -> 2 -> 3`, including Step 1 «بدء مباشر» routing cleanly through Step 3) + wire `onSaveProfile` in `AppShell`.

## Phase 3: User-Facing Changelogs, GitHub Release Notes Pipeline & Version Bump (`2.6.1`)
- [x] Clean `src/domain/changelog.ts` (`2.6.1`, `2.6.0`, `2.5.2`, `2.5.1`, `2.5.0` strictly end-user Arabic; zero tech/admin jargon) and update `tests/domain/changelog.test.ts`.
- [x] Create structured GitHub Release notes in `docs/releases/v2.3.0.md` through `docs/releases/v2.6.1.md`, add `scripts/get-release-notes.mjs`, and wire `.github/workflows/desktop-release.yml` to publish real notes automatically.
- [x] Bump 5-way version parity to `2.6.1` (`package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` + `Cargo.lock`, `android/app/build.gradle` `versionCode = 20601`).

## Phase 4: Verification, Real Playwright Visual QA, Final Neon Review, Backfill & Dual Deploy
- [x] Run `npx tsc --noEmit`, `npm run typecheck:native`, `npx eslint src`, `npm run test:unit`, `npm run build`, `npm run build:native`, and Rust `cargo test` + `cargo clippy --all-targets -- -D warnings`.
- [x] Run real Playwright Visual QA across Desktop (`1440px`) and narrow Samsung-like Mobile (`360px` @ `125%` font scale) in Light & Dark modes (delegated to subagent returning text-only findings) covering: NowView day strip & header, Settings Search dropdown (`ش`), Feedback Pop-up Modal, Export Studio Pop-up + One-Glance preview + Advanced toggle, and Onboarding Step 3 / Profile Modal.
- [x] Run **1 final `gemini-4-neon-high` review pass** (`anti-inbitah` / Mazen) after all implementation phases, fix all valid findings, and re-verify.
- [x] Sync baseline docs (`docs/baseline/system-map.md`, `docs/baseline/invariants.md`, `docs/baseline/adrs/ADR-012-v261-mobile-ux-modals-one-glance-export-release-notes.md`, `README.md`, `AGENTS.md`), log SFS evidence, archive track, and promote baseline to `2.6.1`.
- [x] Backfill ALL 10 previous GitHub Releases (`v2.3.0`–`v2.6.0`) with their real release notes from `docs/releases/`.
- [x] Merge to `main`, push `origin main`, deploy sequentially to **Staging (`mohasba-stg`)** and **Production (`mohasba-prod`)**, and tag/push `v2.6.1` to trigger `.github/workflows/desktop-release.yml`.
