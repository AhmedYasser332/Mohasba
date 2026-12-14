# Change Proposal: v2.3.1 Settings UX Redesign & Bulk-Done Percentage Fix

- **Track ID:** `lane3-v231-settings-redesign-bulk-done`
- **Lane:** `lane3`
- **Capabilities:** `settings-ux`, `bulk-logging`, `database-schema`
- **Target Version:** `v2.3.1` (post-`v2.3.0` baseline)

## Problem & Goal

Two closely related friction points surfaced immediately during live daily use of Mohasba Tracker `v2.3.0`:

1. **Contradictory Bulk-Done Behavior on Percentage Actions (`تم الفترة بالكامل`):**
   - `docs/01-requirements.md:80` specifies that `تم الفترة بالكامل` marks all remaining `EMPTY` enabled Right-side items in the active period as `DONE`, including `supports_percentage = true` items (canonicalized to `100%` / `DONE`).
   - However, `src/domain/lifecycle/lifecycle-planners.ts` unconditionally skips `supports_percentage` actions at **all three skip sites** (`L151` for `DAILY_GROUP`, `L153` for `TIME_BOUND`, and `L165` for bound `DAILY_GROUP` actions inside `includeBoundActions`), introduced during `UX-06` (`tests/domain/batch-d-ux-domain.test.ts:267`).
   - In daily use (e.g., Morning period with 2 binary items + 2 percentage items such as `استغفار وصلاة على النبي` and `مراجعة`), the button claims `تم الفترة بالكامل (2)` and silently leaves half the period unlogged with zero explanation, violating `<3s` street-logging expectations.
   - Because `planPeriodDone` never overwrites already-logged cells, a user who performed partial progress logs `%` first and then clicks `تم الفترة بالكامل`; users who genuinely want percentage actions excluded can opt into a dedicated boolean preference (`exclude_percentage_from_bulk_done`, default `false`) with an explicit button/tooltip qualifier whenever active (including when all remaining empty items in the period are excluded percentage items).

2. **Settings Cognitive Overload & Fragmented Navigation (`SettingsView`):**
   - An exhaustive audit of all 54 files in `src/client/components/settings/` (`settings-view.tsx` at 665 LOC, `ux-settings.css` at 2,415 LOC, 11 sidebar sections, ~240 controls) exposed six structural UX failures:
     - **Zero progressive disclosure:** Everyday controls sit directly beside niche/power controls (`general-section.tsx` mixes Default Home View with a 6-control Crosshair studio, multi-bound flags, and support debug copy; `rollover-location-section.tsx` permanently expands raw lat/lon/IANA and 6 per-prayer offset cards even when all offsets are `0`; `alarms-section.tsx` expands all 5 per-prayer quiet rows and a 14-day preview permanently; `account-security-section.tsx` stacks 7 full cards with Legal links inside `DeleteAccountCard`).
     - **Coarse section-only search (`settings-view.tsx:240-249, 534-544`):** Search matches only static section keyword strings, cannot jump to or highlight an individual setting, and abruptly switches panes mid-keystroke when 1 section matches.
     - **Cross-section duplication:** `ntfy_multi_bound_last_only` is duplicated verbatim in `general-section.tsx:493-539` and `ntfy-section.tsx:1377-1422`; Support Debug Report copy is duplicated in `general` and `backup`; desktop-only controls (`Crosshair`, Week Mode, Enter Mode, Shortcuts) render on `360px` mobile screens.
     - **Mobile (`360px`) horizontal pill-strip overflow (`ux-settings.css:575-665`):** Hides 8+ of 11 sections off-screen with `scrollbar-width: none` and zero affordance.
     - **Inconsistent toggle & save grammar:** Raw `<input type="checkbox">` in `desktop-section.tsx` and `alarms/*` clashes with `.settings-switch` in `general`/`ntfy`; `rollover-location-section.tsx` lacks a dirty-state indicator on Save.
     - **Monolith bloat:** `settings-view.tsx` (665 LOC), `rollover-location-section.tsx` (770 LOC), `desktop-section.tsx` (674 LOC), and `ux-settings.css` (2,415 LOC) exceed `AGENTS.md` modularity guardrails (`600` LOC soft cap).

**Goal:** Restore intuitive default bulk-done behavior with an opt-in percentage exclusion toggle backed by additive migration `0016`, and redesign `SettingsView` around industry-proven 3-layer progressive disclosure (clean 2-group mental-model navigation + contextual per-section Advanced drawers + real setting-level search with auto-expand and highlight pulse + mobile `< 900px` native drill-down list) while decomposing monolith modules under `600` LOC.

## Scope & Non-Goals

### In Scope
- **Database & API (`0016_v231_bulk_done_percentage_setting.sql`):**
  - Strictly additive column `exclude_percentage_from_bulk_done BOOLEAN NOT NULL DEFAULT false` on `public.app_settings` (default-deny RLS preserved; zero RPC overload changes).
  - Full plumbing across `AppSettingsSchema` (`src/domain/types.ts`), `normalizeAppSettingsRow` (`src/server/db/normalizers.ts`), `SettingsPatchSchema` (`src/server/services/crud/settings-crud.ts`), JSON export/import (`src/server/services/export-import/*`), Workspace Reset (`reset_workspace_atomic` / reset service if settings are reset), and IndexedDB/default client fixtures.
- **Domain Bulk-Done Planner (`src/domain/lifecycle/lifecycle-planners.ts`):**
  - Update `planPeriodDone` to accept `excludePercentageFromBulkDone?: boolean` (default `false`), gating all three skip sites (`L151`, `L153`, `L165`) consistently.
  - Provide pure domain helper `countExcludedPercentageInPeriod` computing exact net exclusions without misattributing multi-bound exclusions.
  - Preserve `planMosqueDone` unchanged (`is_mosque_action === true && supports_percentage === false` remains strictly binary per `docs/01-requirements.md:79`).
  - Surface explicit UI copy on `تم الفترة بالكامل` / group done button and tooltip whenever `exclude_percentage_from_bulk_done === true` and `excludedPctCount > 0`, including the `eligibleCount === 0 && excludedPctCount > 0` state (`المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات`).
- **Settings UX & Information Architecture Redesign (`src/client/components/views/settings-view.tsx` & `src/client/components/settings/*`):**
  - Reorganize sidebar navigation into **2 clear groups**: `الأساسية` (`core`) and `النظام والمتقدم` (`system`), preserving existing section keys (`general`, `actions`, `periods`, `rollover`, `alarms`, `account`, `desktop`, `shortcuts`, `backup`, `ntfy`, `owner`) and `settings-nav-<key>` contracts.
  - Build a reusable `<SettingsAdvancedDrawer>` component (`id`, `label`, `modifiedCount`, `defaultOpen`, `variant`) with deterministic non-default `"مُخصّص (N)"` counts and standardized `data-testid="settings-drawer-<id>-trigger"`.
  - Build a typed **Setting-Level Search Index** (`settings-search-index.ts`) and ARIA-compliant combobox/listbox search bar: typing searches individual settings without abruptly switching panes mid-keystroke; selecting a result switches section, auto-expands any enclosing `<SettingsAdvancedDrawer>`, waits cleanly for lazy-loaded section mount via a single `MutationObserver` in `SettingsView`, scrolls to `[data-setting-id]` or optional `targetSelector`, pulses a 2-second highlight (respecting `prefers-reduced-motion`), and immediately consumes `pendingJump`.
  - Implement **Mobile (`< 900px`) Native Drill-Down Navigation** using conditional rendering (never dual-mounting desktop and mobile navs) driven by one unified `matchMedia('(max-width: 899px)')` predicate (`isCompactViewport`).
  - Eliminate cross-section duplications: remove duplicate `ntfy_multi_bound_last_only` from `general-section.tsx` (searchable via `targetSelector` pointing directly to its existing `data-testid` in untouched `ntfy-section.tsx`); deduplicate Support Debug Report copy to `backup` Diagnostics; relocate `LegalDocumentLinks` out of `DeleteAccountCard` into the single-mount About/Version footer; hide desktop-only controls (`Crosshair`, Week Mode, Enter Mode, `shortcuts`) under `hideDesktopOnlyControls = isCompactViewport && !isDesktopSurface` (preserving them in half-screen Tauri Desktop windows while keeping mobile `360px` uncluttered).
  - Unify toggle grammar (`.settings-switch`) across `desktop-section.tsx` and `alarms/*` cards; add dirty-state detection and unsaved badge to `rollover-location-section.tsx`.
  - Refactor oversized touched modules (`settings-view.tsx`, `rollover-location-section.tsx`, `desktop-section.tsx`) below the `600` LOC soft cap, clean obsolete `< 900px` pill-strip rules in `ux-settings.css`, and add modular `src/app/ux-settings-redesign.css`.
  - Bump application version consistently across all 4 release manifests (`package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`) to `2.3.1` with a concise Arabic changelog entry.

### Explicit Non-Goals
- **No `ntfy` retirement or functional changes:** `src/client/components/settings/ntfy-section.tsx` and `/api/cron/tick` `ntfy` paths remain 100% untouched until `v2.5` (only removing the duplicate switch from `general-section.tsx`).
- **No Windows Taskbar Mini-Pill / DeskBand widget:** Deferred to a dedicated subsequent track so Win32 native UI work does not conflate with the Settings IA redesign.
- **No Android / Capacitor (`v2.4`) scaffolding.**
- **No database schema changes to `daily_logs`, `actions`, `periods`, or `alarm_rules`.**
- **No destructive changes to `periods-section.tsx` or `actions-section.tsx` CRUD workflows.**

## Risks & Edge Cases

1. **Lazy-Loaded Section Mount Race & Stale `pendingJump` Re-Opening:**
   - *Failure scenario:* Clicking a search result pointing into a lazy-loaded section (`rollover`, `alarms`, `backup`, `desktop`, `account`) could miss the target element before `React.lazy` resolves, OR a retained `pendingJump` nonce could spuriously re-open a manually collapsed drawer on a later normal visit.
   - *Mitigation:* Host a single `MutationObserver` + `requestAnimationFrame` watcher (1.5s cap) inside `SettingsView` observing `.settings-pane-body`. Consume/clear `pendingJump` immediately upon triggering the highlight, on 1.5s timeout, or whenever the user manually navigates sections.
2. **Duplicate DOM IDs / Playwright Strict-Mode Collisions Between Desktop & Mobile Shells:**
   - *Failure scenario:* Mounting both `.settings-rail` and `<SettingsMobileHome>` and hiding one with CSS duplicates `data-testid="settings-search-input"`, `data-testid="settings-nav-*"`, and `id="settings-nav-group-label-*"`.
   - *Mitigation:* Conditionally render EITHER the desktop master-detail shell OR the mobile drill-down shell (Home vs Detail) from one `useCompactViewport()` (`matchMedia('(max-width: 899px)')`) hook so only one search input and one nav tree ever exist in the DOM.
3. **Contradictory Mobile Pruning & `activeSection === 'shortcuts'` Desync:**
   - *Failure scenario:* If `'shortcuts'` is persisted in `localStorage` or deep-linked when mobile hides `'shortcuts'` from `visibleNavSections`, `activeDef` falls back to `'general'` while the pane renders `<ShortcutsSection />`; conversely, hiding desktop controls on `< 900px` Tauri half-screen windows breaks desktop UX.
   - *Mitigation:* Separate layout mode (`isCompactViewport` via SSR-safe `useSyncExternalStore` on `max-width: 899px`) from mobile-only control pruning (`hideDesktopOnlyControls = isCompactViewport && !isDesktopSurface`), routing all section transitions through one `resolveAccessibleSection()` helper.
4. **Triple Skip-Site & `N === 0` Dead-End in `planPeriodDone`:**
   - *Failure scenario:* Updating only `L153` leaves bound `DAILY_GROUP` percentage actions (`L165`) and wrap-up groups (`L151`) excluded; when all remaining items are excluded percentage actions (`eligible === 0 && excluded > 0`), showing `"تم تسجيل الفترة بالكامل"` lies to the user.
   - *Mitigation:* Gate all 3 skip sites on `excludePercentageFromBulkDone`, define `countExcludedPercentageInPeriod` via exact `planPeriodDone(false).length - planPeriodDone(true).length` diff under identical `excludeMultiBoundFromBulkDone`, and render an explicit disabled cue (`المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات`) when `eligible === 0 && excluded > 0`.
5. **Offline / Backup Import / Workspace Reset Parity for `exclude_percentage_from_bulk_done`:**
   - *Failure scenario:* Restoring a `v2.2`/`v2.3.0` backup (omitting the new column) or running Workspace Reset could leave a stale `true` value or fail Zod validation.
   - *Mitigation:* Audit every reference to `exclude_multi_bound_from_bulk_done` across server, domain, import/export, reset, and client fixtures; make the field optional in `ImportChunkSchema`, reset to `false` on `replace_existing` when absent, and default missing DB/IDB values to `false`.
6. **Existing E2E Suite Blast Radius & Dual-Environment Deploy Ordering:**
   - *Failure scenario:* Moving controls into collapsed drawers and renaming `app`/`timing` nav groups to `core` can break existing E2E tests; deploying new code before applying `0016` on Staging or Production would break `PATCH /api/settings`.
   - *Mitigation:* Audit all specs under `tests/e2e/` for moved controls and renamed nav-group test IDs using standardized `data-testid="settings-drawer-<id>-trigger"`; apply additive migration `0016` to Staging (`mohasba-test`) first, verify live on `https://test.medolingo.me`, then apply and deploy to Production (`https://mohasba.medolingo.me`).

## Decisions & User Input

Recorded from interactive consultation on 2026-12-14:
1. **Bulk-Done Percentage Behavior (User-confirmed):** Include `supports_percentage = true` actions in `تم الفترة بالكامل` by default (restoring `docs/01-requirements.md:80`), and add an opt-in setting `استبعاد الأعمال ذات النسبة (%) من زر تم الفترة بالكامل` (`exclude_percentage_from_bulk_done`, default `false`) under the Display Advanced drawer, displaying an explicit label/tooltip cue on the button whenever active.
2. **Progressive Disclosure Strategy (User-confirmed):** Avoid a single generic "Advanced junk drawer" tab. Use contextual collapsed `<SettingsAdvancedDrawer>` sections inside each domain pane (with non-default customization counts) paired with a clean 2-group sidebar (`الأساسية` vs `النظام والمتقدم`) and setting-level search that auto-expands and highlights the exact matching control.
3. **Mobile Drill-Down & Control Consistency (User-confirmed):** Replace the `< 900px` horizontal pill strip with a native-style Settings Home List + `← الإعدادات` detail drill-down; unify raw checkboxes in `desktop` and `alarms` onto `.settings-switch`; add unsaved dirty-state indication on `rollover`.
4. **Scope Boundary (User-confirmed):** Keep `v2.3.1` strictly focused on the Bulk-Done fix and Settings UX redesign; defer the privacy-first Windows Taskbar widget to a separate subsequent track and keep `ntfy` functionally untouched until `v2.5`.
