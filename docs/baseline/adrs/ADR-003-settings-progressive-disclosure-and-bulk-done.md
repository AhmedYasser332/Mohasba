# ADR-003: Settings Progressive Disclosure, Setting-Level Search & Opt-In Bulk-Done Percentage Exclusion (`v2.3.1`)

- **Status:** Accepted (`2026-12-14`)
- **Track:** `lane3-v231-settings-redesign-bulk-done`
- **Target Version:** `v2.3.1`

## Context

Two concrete usability issues surfaced in daily use of `v2.3.0`:

1. **Silent Percentage Skip in Bulk-Done (`تم الفترة بالكامل`):** A previous patch (`UX-06`) added unconditional `if (action.supports_percentage) continue;` checks across all three paths in `planPeriodDone` (`DAILY_GROUP`, `TIME_BOUND` direct, and `TIME_BOUND` bound). Users clicking `تم الفترة بالكامل` in a period with 2 binary and 2 percentage actions saw `(2)` and assumed bulk-done was broken, even though `docs/01-requirements.md:80` intended `تم الفترة بالكامل` to fill all remaining empty actions as `DONE` (100%) without overwriting already-logged partial `%` cells.
2. **Settings Cognitive Overload & Mobile Friction:** Across `v2.0`–`v2.3`, `SettingsView` grew to 54 files, 11 sections across 3 nav groups, and ~240 controls rendered flat upfront. On mobile (`< 900px`), navigation relied on a cramped sticky horizontal pill-strip (`ux-settings.css:575-665`), search filtered only section titles while abruptly switching panes mid-keystroke, and niche controls (`ntfy_multi_bound_last_only`, Support Debug Report) were duplicated across sections.

## Decisions

1. **Additive Opt-In Percentage Exclusion (`0016_v231_bulk_done_percentage_setting.sql`):**
   - Added `exclude_percentage_from_bulk_done BOOLEAN NOT NULL DEFAULT false` to `public.app_settings` (strictly additive, zero-downtime rollback, default-deny RLS unchanged, full parity across normalizers, `PATCH /api/settings`, JSON Export/Import including `replaceExisting` resets, and client fixtures).
   - Restored default inclusion of empty `supports_percentage` actions in `planPeriodDone` (hoisted single check gated on `excludePercentageFromBulkDone`, default `false`) while preserving `planMosqueDone` and non-overwrite invariants.
   - Exported pure `countExcludedPercentageInPeriod(params)` as the exact diff `planPeriodDone(excludePercentage: false).length - planPeriodDone(excludePercentage: true).length` under identical `excludeMultiBoundFromBulkDone` filters, powering explicit button labels (`تم الفترة بالكامل (N — عدا النسب)`, disabled `المتبقي أعمال بنسبة (%) — مستبعدة بالإعدادات`, compact header `عدا النسب (M)`) and `handleBulkPeriod` / `Shift+D` status cues.
2. **2-Group Settings IA + Contextual `<SettingsAdvancedDrawer>` (No "Advanced Junk Drawer"):**
   - Consolidated sidebar navigation into 2 clear groups (`core` `الأساسية` and `system` `النظام والمتقدم`) while preserving all 11 `SettingsSectionKey` values and `settings-nav-*` contracts via a single `resolveAccessibleSection()` guard.
   - Tucked power/niche/destructive controls contextually inside each parent section via `<SettingsAdvancedDrawer>` with deterministic non-default `"مُخصّص (N)"` badges (comparing against real domain/desktop defaults and never falsely flagging regional prayer calculation methods) and `variant="danger"` styling using theme-aware `--missed-*` tokens.
   - Decomposed `settings-view.tsx`, `rollover-location-section.tsx`, and `desktop-section.tsx` (`< 600` LOC soft cap), unified toggles onto `.settings-switch`, deduplicated `ntfy_multi_bound_last_only` and Support Debug Report, relocated `LegalDocumentLinks` into a single-mount `SettingsVersionFooter`, added all-field `isDirty` + persistent Save bars + unsaved leave guards on `RolloverLocationSection` and `PrayerQuietCard`, and kept `ntfy-section.tsx` strictly untouched (`0` diff until `v2.5`).
3. **Arabic-Normalized ARIA Combobox Setting-Level Search & Single Bounded Highlight Runner:**
   - Added pure declarative `settings-search-index.ts` (with Arabic orthographic normalization for `أ/إ/آ`, `ة/ه`, `ى/ي`, diacritics, and `targetSelector` entries targeting verified always-mounted controls inside untouched `ntfy-section.tsx`) paired with an accessible `SettingsSearchBar` (`role="combobox"`, conditional `role="listbox"`, `pointerdown` outside dismissal + iOS-safe `onBlur`).
   - Added atomic `navigateToSection(key, { jump? })` and `use-settings-jump.ts` (immediate synchronous `querySelector` -> `rAF` -> bounded `4s` `MutationObserver`, waiting on `[aria-busy="true"]` and drawer bodies before settling, resolving `.closest('.settings-row, .settings-group, .panel')`, and honoring `prefers-reduced-motion`).
4. **SSR-Safe Mobile (`< 900px`) Native Drill-Down & Split Desktop Pruning:**
   - Implemented `useCompactViewport()` via `useSyncExternalStore` (`() => false` server snapshot) and kept the active pane in one stable React tree slot across breakpoint resizes (`desktop -> compact` pins `'detail'`, preventing unsaved state loss in half-screen windows).
   - Separated layout mode (`isCompactViewport`) from desktop-only pruning (`hideDesktopOnlyControls = isCompactViewport && !isDesktopSurface`) so half-screen Tauri Desktop retains keyboard/week-grid settings while mobile `360px` stays focused and uncluttered.

## Consequences

- Default `تم الفترة بالكامل` matches user expectations and `docs/01-requirements.md:80`, while power users who want manual percentage logging retain a single synced opt-in toggle with zero ambiguity in `N > 0` and `N === 0` states.
- Settings cognitive load drops sharply on both Desktop (`1440px`) and Mobile (`360px @ 130%`) with instant retrieval of any hidden control via Arabic setting-level search.
- `ntfy-section.tsx` and `/api/cron/tick` remain 100% untouched for safe retirement in `v2.5`.
