# Delta Specification: v2.3.3 CompactNow Quick-Entry Ergonomics & Non-Blocking Feedback Toasts

## Capability 1: `desktop-compact-now`

### MODIFIED: CompactNow Initial View Framing & Auto-Collapse (`[QF-011]`)
- **WHEN** `AppShell` is in `CompactNow` (`isCompactNow === true`), **THEN** `NowViewHeader` renders:
  1. `.stale-date-banner` unconditionally at the top whenever `isStaleDate === true`.
  2. A responsive wrapping `.compact-now-subbar` (`flex-wrap: wrap`) containing:
     - Ellipsized selected-date summary (`min-width: 0`) + White Day indicator when applicable,
     - Direct `العودة للآن` / `الفترة الحالية` button (`min-height: 44px`) ONLY when `!isStaleDate && showReturnToLiveBtn` (eliminating duplicate buttons on stale dates while preserving direct live return on non-live periods and `fullDayMode`),
     - Toggle button `data-testid="compact-now-filters-toggle"` (`min-height: 44px`, `aria-expanded={compactFiltersOpen}`, `aria-controls="compact-now-filters-drawer"`) with a catchup count indicator ONLY when `catchUpCount > 0 && settings.show_catchup_banner !== false`.
  3. `#compact-now-filters-drawer` containing `.now-date-companion`, `.day-strip-bar`, `.catchup-bar`, and `.now-toolbar-row` **ONLY** when `compactFiltersOpen === true`.
- **WHEN** `isCompactNow` transitions `false -> true`, OR `NowView` consumes a live-reset trigger (`mohasba:now-reset-live` / `consumeNowLiveReset()`), OR the user selects a specific period pill, `الآن (N)` multi-live pill, `أعمال اليوم` wrap-up pill, or return-to-live CTA inside `#compact-now-filters-drawer`, **THEN** `compactFiltersOpen` resets to `false` (day-strip clicks keep the drawer open until a period is picked or the toggle is pressed).
- **WHEN** the user selects a period pill while `isCompactNow && fullDayMode`, **THEN** `NowViewHeader` defers `onScrollToFullDayPeriod(periodId)` by one `requestAnimationFrame` (canceled cleanly on re-click/unmount) after collapsing `#compact-now-filters-drawer` so `el.scrollIntoView` inside `.main-col` lands accurately after collapse.

### MODIFIED: `open_now` Focus & Scroll Settlement (`[QF-011]`)
- **WHEN** `desktop-runtime-bridge.tsx` handles `open_now` or an internal `open_deep_link` targeting `Now`, **THEN** it sets `requestNowLiveReset()` and `requestNowFocusFirstUnlogged()` before/alongside dispatching `mohasba:now-reset-live`, ensuring an initially unmounted `NowView` applies the reset deterministically upon mount.
- **WHEN** `NowView` applies a live reset (either on mount via `consumeNowLiveReset()` or via `mohasba:now-reset-live`), **THEN** it increments `requestedResetSeqRef.current` + `setLiveResetSeq(requestedResetSeqRef.current)`, sets `fullDayMode(false)`, collapses `compactFiltersOpen(false)`, and invokes `onResetToToday()` (no stale `handleReturnToLiveNow()` closure smooth scroll).
- **WHEN** the post-commit settle effect executes in `useNowKeyboard` / `now-focus-settle.ts` while `liveResetSeq >= requestedResetSeqRef.current` and `hasPendingNowFocusRequest()` is true:
  - A component-lifetime settle controller ref manages the active settle session so unrelated dependency churn (StrictMode double-invoke, clock tick, background sync) does NOT drop an in-flight post-resize visibility check; a settle session is aborted cleanly on unmount, superseded by a new settle start, or canceled immediately upon user `pointerdown`, `wheel`, `touchstart`, or any non-modifier `keydown`.
  - The first `rAF` consumes `clearPendingNowFocusRequest()` ONLY after locating a laid-out `.action-row` with non-zero bounding rect, focuses it (`preventScroll: true`), resets the active scroll container (`.app-shell.desktop-compact-now > .main-col` if present, else `window.scrollTo(0, 0)`) to `0`, and calls `scrollIntoView({ block: 'center' })` ONLY when `rowRect` falls outside the visible scrollport bounds (`visibleTop` below sticky `.compact-now-header?.getBoundingClientRect().bottom + 4` to `visibleBottom`, branching cleanly for `window` vs `HTMLElement` and guarding `visibleBottom <= visibleTop`).
  - The single `140ms` post-resize pass checks local `!cancelled` (not the consumed module token) and re-checks visibility ONLY (`scrollIntoView({ block: 'center' })` if newly clipped after Tauri shrinks height) without re-forcing `scrollTop = 0`.
- **WHEN** the user navigates rows with `ArrowDown` / `ArrowUp` interactively, **THEN** `focusRowElement` retains `scrollIntoView({ block: 'nearest' })` and `.app-shell.desktop-compact-now` applies `scroll-margin-block-start: 68px` to both `.action-row` and `[data-panel-period-id]`.

## Capability 2: `now-quick-logging`

### REMOVED: Redundant Single-Cell Status Toasts (`[QF-012]`)
- **WHEN** a user toggles a single action's state in `NowView` (`DONE`, `MISSED`, `QADAA_DONE`, `DISABLED`, or clear), **THEN** `NowView` MUST NOT invoke `onActionFeedback`, relying on immediate in-row visual state while keeping `Ctrl+Z` (`lastUndoTargetRef`) intact.
- **PRESERVED:** `onActionFeedback` / `UndoToast` remain active for bulk actions, entity CRUD, constraint notices, and errors.

### MODIFIED: Non-Blocking Celebration & Static Footer Toast Stack (`[QF-012]`)
- **WHEN** `isCompactNow === true`, **THEN** `CelebrationLayer` clears `dismissTimerRef` and `activeState` in `useEffect([isCompactNow])`, keeps `isCompactNowRef.current` synced in `useLayoutEffect([isCompactNow])` (zero render-phase ref writes), ignores `mohasba:celebration` events when compact, and short-circuits render (`if (isCompactNow || !active) return null`).
- **WHEN** `isCompactNow === false`, **THEN** `CelebrationLayer` behavior and existing durations (`2500ms`/`3100ms`/`3800ms`) remain unchanged.
- **WHEN** `.app-shell.desktop-compact-now` is active, **THEN** `.app-shell.desktop-compact-now` uses `display: flex; flex-direction: column; height: 100dvh; overflow: hidden;`, `.main-col` is the sole scroll container (`flex: 1 1 auto; min-height: 0; overflow-y: auto; scrollbar-gutter: stable;`), and `.floating-toast-stack` renders as a static flex footer (`position: static; flex: 0 0 auto; inset: auto; transform: none;`) below `.main-col`.

## Release Packaging: `v2.3.3`
- 4-way SemVer parity (`2.3.3`) across `package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (+ `Cargo.lock`).
