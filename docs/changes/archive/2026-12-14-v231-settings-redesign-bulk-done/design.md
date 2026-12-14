# Architectural Mini-RFC & Design: v2.3.1 Settings UX Redesign & Bulk-Done Percentage Fix

- **Track ID:** `lane3-v231-settings-redesign-bulk-done`
- **Triggered Tripwires:** `data_schema_rls`, `api_contracts`, `cross_cutting_blast`
- **Baseline Reference:** `docs/baseline/system-map.md` (`v2.3.0`), `docs/baseline/invariants.md`

## Architecture Options & Trade-Offs

### Decision 1: Settings Information Architecture & Progressive Disclosure Topology

| Dimension | Option A: Global "Advanced" Tab (Junk Drawer) | Option B: Contextual Per-Section Drawers + 2-Group Sidebar + Setting-Level Search (Chosen) | Option C: Full Modal/Command-Palette Only |
| :--- | :--- | :--- | :--- |
| **Mental Model** | Splits related controls across distant tabs (e.g., Prayer Offsets separated from Prayer Location) | Keeps every advanced control anchored in its parent domain while hiding clutter by default | Breaks casual browsing and mobile discoverability |
| **Cognitive Load** | High inside the Advanced tab; low discoverability | Low on every pane (3–5 core controls visible); instant retrieval via setting-level search | Very low visually, high learning curve on mobile |
| **Deep-Link & E2E Stability** | Breaks existing section expectations | Preserves all existing `SettingsSectionKey` values & `settings-nav-*` contracts | Breaks all existing section navigation |
| **Mobile `360px` Parity** | Still requires scrolling long lists | Pairs seamlessly with native iOS/Android-style Home List → Detail drill-down | Poor touch ergonomics |

**Decision:** Adopt **Option B**.
- Keep `actions` (`الأعمال والأهداف`) and `periods` (`الفترات والمجموعات`) as distinct adjacent entries inside the **`الأساسية` (`core`)** group rather than nesting them under an extra sub-tab layer: both are high-frequency schema editors, keeping them 1 click away preserves every existing deep link (`onNavigateToPeriods`, `settings-nav-actions`, `settings-nav-periods`), and reducing the sidebar from 3 cluttered groups to **2 crisp groups (`الأساسية` + `النظام والمتقدم`)** plus contextual Advanced drawers eliminates the root source of visual overwhelm.
- Keep `<SettingsAdvancedDrawer>` state strictly contextual per drawer (YAGNI: no global "expand all advanced" toggle that would create state-precedence conflicts). Drawers start collapsed except `rollover-advanced`, which auto-opens on initial visit when at least one prayer minute offset is non-zero.

### Decision 2: Setting-Level Search Indexing, Lazy-Mount Jump & Accessibility

- **Option A (DOM scraping across mounted panels):** Impossible because 10 of 11 sections are lazy-loaded (`lazyView`) and unmounted until visited.
- **Option B (Typed static declarative registry `settings-search-index.ts` — Chosen):** A lightweight pure metadata module (~60 entries) listing every user-facing setting across all sections with:
  ```ts
  export interface SettingSearchEntry {
    id: string;                  // matches data-setting-id on the rendered control row/card
    targetSelector?: string;     // optional CSS selector override (e.g. for untouched ntfy-section.tsx)
    sectionKey: SettingsSectionKey;
    drawerId?: string;           // enclosing <SettingsAdvancedDrawer id="..."> if nested
    title: string;               // Arabic primary label
    description: string;         // concise 1-line helper
    breadcrumb: string;          // e.g. "العرض والتجربة › إعدادات متقدمة"
    keywords: string;            // Arabic + English synonyms (normalized for hamza/ta-marbuta)
    desktopOnly?: boolean;       // hidden when hideDesktopOnlyControls is true
    desktopRuntimeOnly?: boolean;// hidden unless runtime is 'tauri' | 'vite_native_dev'
    webOnly?: boolean;           // hidden inside native runtime
    ownerOnly?: boolean;         // hidden for non-owners
  }
  ```
  - **Arabic Normalization:** Normalize Arabic orthographic variants (`أ/إ/آ -> ا`, `ة -> ه`, `ى -> ي`, strip diacritics) in a pure helper inside `settings-search-index.ts` so searching `"اذان"` matches `"أذان"` and `"نسبه"` matches `"نسبة"`.
  - **Untouched `ntfy-section.tsx` Search Support:** `ntfy` entries (including `ntfy_multi_bound_last_only`) use `targetSelector: '[data-testid="pref-ntfy-multi-bound-last-only"]'` (and other always-mounted Group 2 controls like `#ntfy-quiet-input`, `#ntfy-digest-input`, `#ntfy-backup-nudge-input`, plus the outer `<details>` summary for server/topic setup — never targeting inputs inside the collapsed native `<details>`) so search jumps cleanly into `ntfy-section.tsx` with **zero edits** to `ntfy-section.tsx`.
  - **Combobox ARIA & Interaction Hygiene:** `SettingsSearchBar` implements `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`, and `role="listbox"` / `role="option"` results; dismisses via document `pointerdown` outside-container listener (never `onBlur`, preventing premature unmount before option `onClick`); suppresses global workspace shortcuts while focused (`e.stopPropagation()` on `Escape` / nav keys); and never jumps panes mid-keystroke.
  - **Single `MutationObserver` & One-Shot `pendingJump` Consumption:** `SettingsView` hosts the highlight runner over `.settings-pane-body`. When a search jump executes:
    1. `navigateToSection(sectionKey, { jump })` performs a single atomic transition: switches section, enters mobile `'detail'` view if `isCompactViewport`, and sets `pendingJump = jump ?? null` (so manual section changes clear `pendingJump`, while search jumps never self-cancel).
    2. Matching `<SettingsAdvancedDrawer>` reads `pendingJump.drawerId === id` on mount/update and opens deterministically.
    3. As soon as `pendingJump` changes, `SettingsView` performs an immediate `querySelector` check (and a single `requestAnimationFrame` check after drawer state commits) BEFORE attaching the bounded (1.5s) `MutationObserver` — guaranteeing jumps to already-mounted targets in the active section or an already-open drawer succeed immediately instead of timing out.
    4. Once `[data-setting-id="..."]` (or `targetSelector`) resolves, `SettingsView` computes `const highlightEl = matchedEl.closest('.settings-row, .settings-group, .panel') ?? matchedEl` (preventing distortion on custom `.settings-switch` inputs), scrolls `highlightEl` into view (`behavior: prefersReducedMotion ? 'auto' : 'smooth'`), applies `.is-search-highlight` (2s pulse, static outline fallback under `@media (prefers-reduced-motion: reduce)`), and **immediately clears `pendingJump`**.
    5. Manual section changes (`navigateToSection(key)` without `jump`), `ActionsSection.onNavigateToPeriods`, and the 1.5s timeout also clear `pendingJump` so stale jumps never re-open collapsed drawers on future visits.
  - **Unsaved Rollover Navigation Guard:** `SettingsNavigationContext` exposes a lightweight `setUnsavedGuard(isDirty, message)` hook used by `rollover-location-section`; attempting to leave a dirty form via sidebar click, mobile `← الإعدادات` back button, or search jump prompts a lightweight confirmation (`تغييرات غير محفوظة في المواقيت — تجاهلها والمغادرة؟`) before unmounting.

### Decision 3: SSR-Safe Responsive Breakpoint, Split Desktop Pruning & Single-Mount Shells

- **SSR-Safe `useCompactViewport()` (`matchMedia('(max-width: 899px)')`) & Side-Effect Hygiene:**
  - Implemented via `useSyncExternalStore(subscribe, getSnapshot, () => false)` so Next.js 16 SSR never triggers hydration mismatches on `< 900px` viewports.
  - Side effects (`localStorage` section persistence, focus, and lazy section chunk mounting) are kept inside `SettingsView` and gated behind a client-mounted guard (`isHydrated`) when SSR-rendering, so mobile web never triggers desktop-shell side effects or wasted lazy prefetches on initial SSR paint before swapping to `<SettingsMobileHome>`. (Vite Native SPA starts client-side with zero SSR swap.)
  - `mobileView` (`'home' | 'detail'`) initializes lazily to `initialSection || requestedSection ? 'detail' : 'home'` and is NEVER reset from `'detail'` back to `'home'` when `isCompactViewport` hydrates from `false -> true` (preserving consumed `initialSection`).
- **Separate Layout Mode from Desktop-Only Feature Pruning:**
  - `isCompactViewport` (`< 900px`) governs ONLY layout mode: conditional rendering of either the Desktop 2-column Master-Detail shell OR the Mobile Home→Detail shell (never mounting both simultaneously, guaranteeing zero duplicate `data-testid` or `id` collisions).
  - `hideDesktopOnlyControls = isCompactViewport && !isDesktopSurface` governs pruning of desktop-only controls (`shortcuts` nav item, `Default Week Mode`, `Enter Key Mode`, `CrosshairPrefsCard`, and `desktopOnly` search entries) — so a Tauri Desktop user snapping their window to half-screen (`~576px`) retains full access to desktop keyboard/mouse preferences while mobile phone/web users see zero desktop clutter.
- **Single Accessible-Section Resolver & Single `SettingsVersionFooter` Mount:**
  - All section transitions (`initialSection`, `requestedSection`, `mohasba:open-settings-section`, `ActionsSection.onNavigateToPeriods`, `localStorage` snapshot) route through one `resolveAccessibleSection(rawKey, { isOwner, isDesktopSurface, isNative, hideDesktopOnlyControls })` guard (covering `owner`, `desktop`, `ntfy`, and `shortcuts`) so `activeDef` and `renderActiveSectionContent()` can never desync.
  - `SettingsVersionFooter` (hosting version metadata, Changelog, Check Updates, and relocated `LegalDocumentLinks`) is mounted **once per active shell**: inside `.settings-rail` on Desktop, and at the bottom of `<SettingsMobileHome>` on Mobile (removing the duplicate unconditional render at `settings-view.tsx:662`).

### Decision 4: Deterministic Per-Drawer `modifiedCount` Baselines (No False Positives)

To ensure `"مُخصّص (N)"` badges never fire falsely on regional defaults (e.g., Cairo/Riyadh `calc_method` or `asr_madhhab`), every `<SettingsAdvancedDrawer>` uses an explicit, deterministic predicate list:
- `general-advanced`: counts non-default deviations across: `exclude_percentage_from_bulk_done === true`, `exclude_multi_bound_from_bulk_done === true`, `show_normal_day_badge === false`, `app_badge_mode !== 'current_period'`, and (when `!hideDesktopOnlyControls`) `enter_key_mode !== 'editor'`, `fontScalePrefs.weekScale !== null`, and `crosshair` differing from `DEFAULT_CROSSHAIR_PREFS`.
- `rollover-advanced`: counts ONLY non-zero prayer minute offsets (`Object.values(prayer_offsets).filter((v) => v !== 0).length`) — never flags regional `calc_method` or `asr_madhhab` as "modified". Auto-opens on initial visit if `modifiedCount > 0`.
- `alarms-prayer-quiet-details`: counts prayers whose enabled state, duration, start offset, or behavior differs from `DEFAULT_PRAYER_QUIET_WINDOWS`.
- `desktop-advanced`: counts deviations from desktop defaults (`autostartHidden !== false`, `escHidesToTray !== false`, `idleThresholdMin !== 5`, `downgradeAlarmToGentle !== false`, `fadeInSec !== 0`, custom audio file set, `autoDownloadUpdates !== true`, `autoInstallOnQuit !== true`).
- `alarms-preview`, `backup-diagnostics`, `backup-danger`, `account-danger`: omit `modifiedCount` (informational or destructive drawers, not override containers).

### Decision 5: Persistence & Schema for `exclude_percentage_from_bulk_done`

- **Chosen:** Additive PostgreSQL column on `public.app_settings`, mirroring `exclude_multi_bound_from_bulk_done` (`supabase/migrations/0007_stage10_power_ux.sql:18`). Syncs cleanly across Web, Desktop, and future Android clients via existing `/api/bootstrap`, `/api/settings`, IndexedDB `app_settings`, and JSON Export/Import with zero new endpoints or RPCs.

## Chosen Design & Migration / Rollback Plan

### 1. Database Migration (`supabase/migrations/0016_v231_bulk_done_percentage_setting.sql`)

```sql
BEGIN;

ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS exclude_percentage_from_bulk_done BOOLEAN NOT NULL DEFAULT false;

COMMIT;
```

- **RLS & Security Impact:** None; `public.app_settings` retains default-deny RLS (`service_role`-only server access) and single-row per-`user_id` ownership. Zero RPC signatures or overloads modified.
- **Server / Domain / Import / Reset Plumbing (Full Parity with `exclude_multi_bound_from_bulk_done`):**
  - `src/domain/types.ts`: add `exclude_percentage_from_bulk_done: z.boolean().default(false)` to `AppSettingsSchema`.
  - `src/server/db/normalizers.ts`: map `exclude_percentage_from_bulk_done: Boolean(row.exclude_percentage_from_bulk_done)`.
  - `src/server/services/crud/settings-crud.ts`: add `exclude_percentage_from_bulk_done: z.boolean().optional()` to `SettingsPatchSchema`.
  - `src/server/services/export-import/import-schemas.ts`: add `exclude_percentage_from_bulk_done: z.boolean().optional()` to `ImportChunkSchema.settings`.
  - `src/server/services/export-import/import-alarm-rules.ts`: on `replaceExisting === true` when `incoming.exclude_percentage_from_bulk_done === undefined`, explicitly reset `updatePayload.exclude_percentage_from_bulk_done = false`.
  - Audit all occurrences of `exclude_multi_bound_from_bulk_done` across export, workspace reset, IndexedDB, and test fixtures to guarantee 100% parity.
- **Exact Rollback Plan:**
  - Because migration `0016` is strictly additive with `NOT NULL DEFAULT false`, rolling back the application Docker image to `v2.3.0` requires **zero schema downgrade** (PostgreSQL ignores the unused column on `v2.3.0` writes and populates `false` via default).
  - If a full schema revert is ever required: `ALTER TABLE public.app_settings DROP COLUMN IF EXISTS exclude_percentage_from_bulk_done;`.

### 2. Domain Bulk-Done Planner (`src/domain/lifecycle/lifecycle-planners.ts`)

- Extend `planPeriodDone` parameters with `excludePercentageFromBulkDone?: boolean` (default `false`):
  - Gate **all three** `supports_percentage` checks (`L151` `DAILY_GROUP`, `L153` `TIME_BOUND` direct, `L165` `TIME_BOUND` bound) on `excludePercentageFromBulkDone`.
  - When `false` (default): `EMPTY` enabled `supports_percentage === true` actions emit `{ status: 'DONE', percent_value: null, qadaa_resolved_at: null }`.
  - When `true`: `supports_percentage === true` actions are skipped consistently across both `TIME_BOUND` and `DAILY_GROUP`.
- Export pure domain helper `countExcludedPercentageInPeriod(params)` in `src/domain/lifecycle/lifecycle-planners.ts`:
  - Computes `planPeriodDone({ ...params, excludePercentageFromBulkDone: false }).length - planPeriodDone({ ...params, excludePercentageFromBulkDone: true }).length` (inheriting identical `excludeMultiBoundFromBulkDone`, `includeBoundActions`, and availability filters so multi-bound exclusions are never misattributed to percentage exclusion).
- `planMosqueDone` remains strictly unchanged (`is_mosque_action === true && supports_percentage === false`).

### 3. Modular Settings Decomposition (Enforcing `< 600` LOC Soft Cap)

- **Shell & Navigation:**
  - `src/client/components/views/settings-view.tsx` (~320 LOC): Orchestrates active section, `useCompactViewport()` (`< 900px`), mobile `'home' | 'detail'` state, `SettingsNavigationProvider`, and single `MutationObserver` highlight runner.
  - `src/client/components/settings/settings-nav-config.tsx` (~240 LOC): 2 groups (`core`, `system`), clean section definitions, and live summary helpers.
  - `src/client/components/settings/settings-search-index.ts` (~340 LOC): Arabic orthographic normalizer + declarative registry (with optional `targetSelector`) + `searchSettingsIndex()`.
  - `src/client/components/settings/settings-search-bar.tsx` (~200 LOC): ARIA combobox/listbox search input + ranked results popover + `pointerdown` outside dismissal + keyboard navigation.
  - `src/client/components/settings/settings-advanced-drawer.tsx` (~130 LOC): Reusable contextual `<SettingsAdvancedDrawer>` (`data-testid="settings-drawer-<id>-trigger"`) + `SettingsNavigationContext`.
  - `src/client/components/settings/settings-mobile-home.tsx` (~160 LOC): `< 900px` Settings Home List with live per-section value summaries and `>= 44px` rows.
- **Section Refactors:**
  - `general-section.tsx` (~320 LOC): Essentials upfront (with `FontScalePrefsCard mode="app"` performing a scoped `appScale`-only reset) + `<SettingsAdvancedDrawer id="general-advanced">` (including `FontScalePrefsCard mode="week"` with scoped `weekScale: null` reset when `!hideDesktopOnlyControls`) + clean Help/Install card (no duplicate `ntfy` toggle or Debug Report copy); desktop-only controls hidden when `hideDesktopOnlyControls`.
  - `rollover-location-section.tsx` (~360 LOC) + `rollover-advanced-offsets-card.tsx` (~240 LOC): Essentials + persistent dirty-state badge (`تغييرات غير محفوظة`) & Save bar OUTSIDE the drawer (`isDirty` compares ALL rollover fields including hidden drawer fields); `<SettingsAdvancedDrawer id="rollover-advanced">` uses one-time initial `defaultOpen={initialNonZeroOffsetsCount > 0}` evaluated on mount (never controlling live `open` state so zeroing the last offset never snaps the drawer shut mid-edit).
  - `alarms/alarms-section.tsx`, `prayer-quiet-card.tsx`, `schedule-preview-card.tsx`: 5-prayer rows and 7d/14d preview inside `<SettingsAdvancedDrawer>` panels; unified `.settings-switch`.
  - `desktop-section.tsx` (~340 LOC) + `desktop-advanced-card.tsx` (~240 LOC): Essentials upfront + `<SettingsAdvancedDrawer id="desktop-advanced">`; unified `.settings-switch`.
  - `backup-audit-section.tsx` (~380 LOC): Export/Import + conditional Sync Attention upfront + `<SettingsAdvancedDrawer id="backup-diagnostics">` + `<SettingsAdvancedDrawer id="backup-danger" variant="danger">`.
  - `account-security-section.tsx` + `delete-account-card.tsx`: Delete Account inside `<SettingsAdvancedDrawer id="account-danger" variant="danger">`; `LegalDocumentLinks` relocated to `SettingsVersionFooter`.
- **Stylesheets:**
  - Remove obsolete `< 900px` horizontal pill-strip rules from `src/app/ux-settings.css:575-665`.
  - Add `src/app/ux-settings-redesign.css` and import it directly beside `ux-settings.css` in `settings-view.tsx` (bundled cleanly by both Next.js and Vite Native SPA), including `@media (prefers-reduced-motion: reduce)` handling for `.is-search-highlight`.

## Research & Evidence

- **Nielsen Norman Group (NN/g) — Progressive Disclosure (`nngroup.com`):** Separate the 80% frequent path from edge-case parameters, keep disclosure depth to `<= 2` levels, provide explicit signposts, and avoid unorganized "Advanced junk drawers".
- **Apple Human Interface Guidelines (HIG) — Settings Architecture:** Master-detail on desktop and stacked Home List → Detail drill-down with explicit back header on mobile (`< 900px`); contextual per-section disclosure for niche/destructive controls.
- **Linear / VS Code / Chrome Settings Patterns:** Setting-level search with contextual breadcrumbs, auto-expanding collapsed containers on jump, and transient highlight pulse solves discoverability for collapsed advanced controls.
- **Internal Codebase Audit Evidence:**
  - `docs/01-requirements.md:80` vs `src/domain/lifecycle/lifecycle-planners.ts:151,153,165` & `tests/domain/batch-d-ux-domain.test.ts:267`.
  - `src/client/components/views/settings-view.tsx:122-129, 240-249, 534-544`.
  - `src/client/components/settings/general-section.tsx:493-539` vs `src/client/components/settings/ntfy-section.tsx:1377-1422`.
  - `src/client/components/settings/account-security/delete-account-card.tsx:254-264`.
  - `src/app/ux-settings.css:575-665`.

## Planned ADR

- **Target file:** `docs/baseline/adrs/ADR-003-settings-progressive-disclosure-and-bulk-done.md`
