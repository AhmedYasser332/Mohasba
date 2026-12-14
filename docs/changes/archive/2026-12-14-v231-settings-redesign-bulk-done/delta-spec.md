# Delta Spec: v2.3.1 Settings UX Redesign & Bulk-Done Percentage Fix

- **Track ID:** `lane3-v231-settings-redesign-bulk-done`
- **Target Version:** `v2.3.1`

## ADDED Behavior

1. **Database & Settings Schema (`exclude_percentage_from_bulk_done`):**
   - `public.app_settings` gains `exclude_percentage_from_bulk_done BOOLEAN NOT NULL DEFAULT false` via `supabase/migrations/0016_v231_bulk_done_percentage_setting.sql`.
   - `GET /api/bootstrap`, `PATCH /api/settings`, IndexedDB cache, JSON Export/Import, and Workspace Reset serialize, validate, and restore `exclude_percentage_from_bulk_done` (defaulting to `false` when absent in legacy backups).
2. **Bulk-Done Opt-In Exclusion & Explicit Button Clarity (Including `N === 0` State):**
   - `general` → `<SettingsAdvancedDrawer id="general-advanced">` exposes toggle `استبعاد الأعمال ذات النسبة (%) من زر «تم الفترة بالكامل»` (`data-testid="pref-exclude-percentage-from-bulk-done"`), persisted to `app_settings.exclude_percentage_from_bulk_done` (default `false`).
   - `src/domain/lifecycle/lifecycle-planners.ts` exports pure `countExcludedPercentageInPeriod(params)` defined as `planPeriodDone(excludePercentage: false).length - planPeriodDone(excludePercentage: true).length` under the identical `excludeMultiBoundFromBulkDone` flag.
   - In `NowPeriodPanel` (both `TIME_BOUND` and `DAILY_GROUP` branches), `NowGroupBulkDoneButton`, and `NowDailyWrapUpPanel` when `exclude_percentage_from_bulk_done === true` and `excludedPctCount > 0`:
     - If `eligibleCount > 0`: `TIME_BOUND` full-width button renders `تم الفترة بالكامل (N — عدا النسب)` and compact header `NowGroupBulkDoneButton` renders `تم المجموعة (N — عدا النسب)` with tooltip explaining percentage actions are excluded per settings.
     - If `eligibleCount === 0`: `TIME_BOUND` full-width button stays disabled and renders `المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات`; compact header `NowGroupBulkDoneButton` stays disabled and renders header-safe `عدا النسب (M)` (zero `360px` overflow) with full explanation in `<Tooltip>` + `aria-label`; and `handleBulkPeriod` / `Shift+D` emits status message `المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات` instead of a silent no-op.
   - Updates `NowGroupBulkDoneButton`'s default tooltip description from `"تحديد الأعمال المتبقية غير النسبية في هذه المجموعة بحالة «تم»"` to `"تحديد جميع الأعمال المتبقية في هذه المجموعة بحالة «تم»"` when `exclude_percentage_from_bulk_done === false`.
3. **Contextual Progressive Disclosure (`<SettingsAdvancedDrawer>`):**
   - Reusable `<SettingsAdvancedDrawer>` renders a collapsible panel (`data-testid="settings-drawer-<id>-trigger"`, `aria-expanded`) with chevron affordance, Arabic heading, deterministic `"مُخصّص (N)"` pill per `design.md` Decision 4, and `variant="danger"` styling for destructive zones (`Workspace Reset`, `Delete Account`).
   - Deployed across `general` (`general-advanced`), `rollover` (`rollover-advanced`, auto-opened only if any prayer offset != `0`), `alarms` (`alarms-prayer-quiet-details`, `alarms-preview`), `desktop` (`desktop-advanced`), `backup` (`backup-diagnostics`, `backup-danger`), and `account` (`account-danger`).
4. **ARIA Setting-Level Search with Auto-Expand, `targetSelector` & Highlight Pulse:**
   - `SettingsSearchBar` (`data-testid="settings-search-input"`, `role="combobox"`, `aria-expanded`, `aria-activedescendant`) queries `settings-search-index.ts` (Arabic orthographic normalization for `أ/إ/آ`, `ة/ه`, `ى/ي`, plus English synonyms) and renders a `role="listbox"` popover of matching settings (`title`, `description`, `breadcrumb`) dismissed cleanly via outside `pointerdown` (no `onBlur` click race) while suppressing global keyboard shortcuts when focused.
   - Selecting a result calls `navigateToSection(sectionKey, { jump })` atomically (entering mobile detail view if `isCompactViewport` and setting `pendingJump` without self-cancellation), opens any enclosing `<SettingsAdvancedDrawer>`, runs an immediate synchronous `querySelector` + single `requestAnimationFrame` check BEFORE attaching the bounded (1.5s) `MutationObserver` in `SettingsView` (so already-mounted targets in the active section highlight immediately), matches `[data-setting-id="<id>"]` or optional `targetSelector` (targeting always-mounted elements inside untouched `ntfy-section.tsx`), resolves `highlightEl = matchedEl.closest('.settings-row, .settings-group, .panel') ?? matchedEl`, scrolls `highlightEl` into view, pulses `.is-search-highlight` for 2s (static outline fallback under `prefers-reduced-motion: reduce`), and immediately consumes/clears `pendingJump`.
5. **SSR-Safe Mobile (`< 900px`) Native Drill-Down Navigation (Conditional Mount):**
   - Controlled by `useCompactViewport()` implemented with `useSyncExternalStore(subscribe, getSnapshot, () => false)` with shell side effects (`localStorage` writes, lazy chunk mounting) lifted into `SettingsView` and gated safely across SSR hydration (zero Next.js SSR hydration mismatch or wasted desktop-shell side effects on mobile first paint). Below `900px`, Settings renders ONLY the mobile shell (`<SettingsMobileHome>` with `SettingsVersionFooter` at bottom OR the single-column Detail view with sticky `data-testid="settings-mobile-back"` `← الإعدادات`), guaranteeing zero duplicate DOM IDs or `data-testid` collisions with the desktop rail.
   - `mobileView` initializes lazily to `initialSection || requestedSection ? 'detail' : 'home'` (never clobbered by hydration) and all deep-links (`initialSection`, `requestedSection`, `mohasba:open-settings-section`, `ActionsSection.onNavigateToPeriods`, search jumps) route through `resolveAccessibleSection()` and enter `'detail'`.
6. **Unsaved Dirty-State Feedback & Leave Guard on `rollover-location-section`:**
   - Computes `isDirty` across ALL rollover fields (including hidden `rollover-advanced` drawer fields), renders a persistent unsaved-changes badge (`تغييرات غير محفوظة`) + Save bar outside `<SettingsAdvancedDrawer>`, and registers a lightweight unsaved-navigation guard in `SettingsNavigationContext` so leaving `rollover` via sidebar, mobile `← الإعدادات` back button, or search jump prompts confirmation (`تغييرات غير محفوظة في المواقيت — تجاهلها والمغادرة؟`) instead of silently dropping edits. `rollover-advanced` evaluates `defaultOpen={initialNonZeroOffsetsCount > 0}` once on mount so editing offsets never collapses the drawer mid-edit.

## MODIFIED Behavior

1. **`planPeriodDone` Default Inclusion of Percentage Actions (`src/domain/lifecycle/lifecycle-planners.ts`):**
   - Gates all three `supports_percentage` checks (`L151` `DAILY_GROUP`, `L153` `TIME_BOUND` direct, `L165` `TIME_BOUND` bound) on `excludePercentageFromBulkDone` (default `false`).
   - When `false`, includes `EMPTY` enabled `supports_percentage === true` actions across both `TIME_BOUND` and `DAILY_GROUP`, emitting `status: 'DONE', percent_value: null`.
   - When `true`, skips `supports_percentage === true` actions consistently across all three paths.
   - `planMosqueDone` and non-overwrite invariants remain strictly unchanged.
2. **2-Group Settings Sidebar IA (`settings-nav-config.tsx`):**
   - Replaces the 3 fragmented nav groups (`app`, `timing`, `system`) with 2 clear groups:
     - `core` (`الأساسية`, `data-testid="settings-nav-group-core"`): `general`, `actions`, `periods`, `rollover`, `alarms`, `account`.
     - `system` (`النظام والمتقدم`, `data-testid="settings-nav-group-system"`): `desktop` (`desktopRuntimeOnly`), `shortcuts` (hidden when `hideDesktopOnlyControls = isCompactViewport && !isDesktopSurface`), `backup`, `ntfy` (`webOnly`), `owner` (`ownerOnly`).
   - Retains all existing `SettingsSectionKey` keys and `data-testid="settings-nav-<key>"` attributes, routed uniformly through `resolveAccessibleSection()`.
3. **Search Input Behavior (`settings-view.tsx`):**
   - Removes abrupt mid-keystroke pane switching (`settings-view.tsx:541-543`). Navigation occurs only on explicit option selection or `Enter`.
4. **Unified Toggle Grammar (`desktop-section.tsx`, `alarms/*`):**
   - Replaces raw `<input type="checkbox">` preference toggles in `desktop-section.tsx` and `alarms/*` with `.settings-switch`.
5. **Split Layout vs Desktop-Only Pruning (`hideDesktopOnlyControls = isCompactViewport && !isDesktopSurface`):**
   - Hides desktop-only controls (`Default Week Mode`, `Enter Key Mode`, `CrosshairPrefsCard`, `shortcuts` section, and `desktopOnly` search entries) consistently when `hideDesktopOnlyControls === true` — preserving keyboard/mouse controls in half-screen Tauri Desktop windows while keeping mobile `360px` uncluttered.
6. **Legal Links Relocation (`delete-account-card.tsx` → single-mount `SettingsVersionFooter`):**
   - Moves `LegalDocumentLinks` (Privacy Policy & Terms) out of `DeleteAccountCard` into `SettingsVersionFooter` (mounted once per active shell: desktop `.settings-rail` OR bottom of `<SettingsMobileHome>`).

## REMOVED Behavior

1. **Duplicate `ntfy_multi_bound_last_only` Switch in `general-section.tsx`:** Removed from `general-section.tsx:493-539`; the single canonical toggle remains untouched inside `ntfy-section.tsx` (and is directly reachable via setting-level search using `targetSelector`).
2. **Duplicate Support Debug Report Button in `general/help-install-support-card.tsx`:** Consolidated to the single Diagnostics panel inside `backup-audit-section.tsx`.
3. **Mobile Horizontal Pill-Strip Navigation (`ux-settings.css:575-665`):** Removed and replaced at `< 900px` by vertical Home List → Detail drill-down navigation.

## Acceptance Criteria

1. **Bulk-Done Correctness:**
   - With `exclude_percentage_from_bulk_done = false` (default), a period with 2 binary + 2 percentage empty actions shows `تم الفترة بالكامل (4)` and marks all 4 `DONE` (including bound `DAILY_GROUP` percentage items when applicable), never overwriting already-logged `PERCENT(50)` cells.
   - With `exclude_percentage_from_bulk_done = true`, the same period shows `تم الفترة بالكامل (2 — عدا النسب)` and marks only the 2 binary items; once those 2 are logged (`eligible === 0 && excluded === 2`), the button shows the disabled cue `المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات`.
   - `planMosqueDone` continues to exclude `supports_percentage = true` actions regardless of the new setting.
2. **Progressive Disclosure & Accurate `modifiedCount`:**
   - Opening `general`, `rollover`, `alarms`, `desktop`, `backup`, or `account` displays only everyday essentials upfront; power/niche/destructive controls live inside `<SettingsAdvancedDrawer>` panels with accurate non-default `"مُخصّص (N)"` counts (and zero false positives on regional prayer defaults).
3. **Setting-Level Search, Auto-Expand & Zero Stale Re-Open:**
   - Searching `"نسبة"`, `"إزاحة"`, `"تظليل"`, `"متعددة الفترات"`, or `"حذف الحساب"` lists ranked settings with breadcrumbs without switching panes mid-keystroke; selecting one switches section, auto-expands any enclosing drawer, scrolls + pulses `.is-search-highlight` (including inside untouched `ntfy-section.tsx`), and clears `pendingJump` so subsequent normal section visits stay collapsed.
4. **Dual Desktop (`1440px @ 125%`) & Mobile (`360px @ 130%`) Parity:**
   - Mobile `360px` opens to vertical Settings Home List with `0px` horizontal overflow, `>= 44px` tap targets, single mounted nav/search DOM (zero duplicate test IDs), and clean `← الإعدادات` back navigation.
   - Desktop `1440px` renders the 2-group Master-Detail layout cleanly in Light & Dark modes with WCAG AA contrast.
5. **Modularity & Quality Gates:**
   - All newly created and refactored `.ts`/`.tsx` files respect the `<= 600` LOC soft cap; `src/domain/*` stays 100% pure TypeScript; `ntfy-section.tsx` has 0 diff.
   - `tsc --noEmit`, `typecheck:native`, `eslint`, full `vitest` unit suite, `npm run build`, `npm run build:native`, `cargo test`, `cargo clippy -- -D warnings`, and real Playwright Visual QA screenshots pass with zero defects.
