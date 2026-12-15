# Design & Mini-RFC: v2.3.3 CompactNow Quick-Entry & Non-Blocking Feedback

- **Track:** `lane3-v233-compact-now-and-toast-ux`

## Architectural Boundary Check
- Zero Rust (`src-tauri/src/**`), Tauri capability (`src-tauri/capabilities/**`), DB schema, or API changes.
- Only `"version": "2.3.3"` parity touches `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml` (+ `src-tauri/Cargo.lock`).
- `src/client/*` stays strictly decoupled from `src/server/*` and `next/*`. `use-now-keyboard.ts` shrinks under the `600` LOC soft cap by extracting `now-focus-settle.ts`.

## Design Decisions (Post-Pass-1/2/3 Refinements)

### 1. Eliminating Manual Scrolling When Opening `CompactNow` (`[QF-011]`)
- **Collapsed `NowViewHeader` subbar (`isCompactNow === true`):**
  - Renders `.stale-date-banner` unconditionally if `isStaleDate`, followed by wrapping `.compact-now-subbar` (`min-height: 44px` buttons, ellipsized date/Hijri summary, direct return-to-live CTA ONLY when `!isStaleDate && showReturnToLiveBtn`, toggle button `data-testid="compact-now-filters-toggle"` with `aria-expanded` & `aria-controls="compact-now-filters-drawer"`, catchup badge gated on `catchUpCount > 0 && settings.show_catchup_banner !== false`).
  - Auto-collapses (`compactFiltersOpen = false`) on `isCompactNow` `false -> true`, live reset, and when selecting a period pill / multi-live / daily wrap-up / return-to-live CTA inside the drawer (defers `onScrollToFullDayPeriod` via a tracked, cleanup-safe `rAF` ref when `isCompactNow && fullDayMode`; verified `use-now-navigation.ts:99` uses `el.scrollIntoView`, which works cleanly inside locked `.main-col`).
- **Deterministic Live Reset & Commit-Ordered Focus Settlement (`desktop-runtime-bridge.tsx` + `now-view.tsx` + `now-focus-settle.ts`):**
  - **Mounted & unmounted safety:** Add `requestNowLiveReset()` / `consumeNowLiveReset()` (`1500ms` TTL, matching `requestNowFocusFirstUnlogged()`) called alongside `mohasba:now-reset-live` in `desktop-runtime-bridge.tsx`. Both initial `NowView` mount (initializing `fullDayMode` / calling `onResetToToday()`) and the `mohasba:now-reset-live` listener increment `requestedResetSeqRef.current` + `setLiveResetSeq(requestedResetSeqRef.current)`, set `fullDayMode(false)`, collapse `compactFiltersOpen(false)`, and invoke `onResetToToday()` cleanly without `nav.handleReturnToLiveNow()`'s stale `fullDayMode` closure.
  - **Component-lifetime settle controller:** `useNowKeyboard` guards `liveResetSeq >= requestedResetSeqRef.current && hasPendingNowFocusRequest()`, delegating to a controller created in `now-focus-settle.ts` stored in a ref rather than naive effect cleanup on dep churn (`actions.length`, clock ticks, StrictMode). Only unmount, a new settle invocation, or real user interaction (`pointerdown`, `wheel`, `touchstart`, non-modifier `keydown`) cancels an active settle session.
  - **Two-phase settle:**
    1. `rAF` resolves rows; once `rows.length > 0` and target row has non-zero height, consumes `clearPendingNowFocusRequest()`, focuses target (`preventScroll: true`), resets scroll container (`.app-shell.desktop-compact-now > .main-col` `.scrollTop = 0`, else `window.scrollTo(0, 0)`), measures bounds explicitly (`containerEl.getBoundingClientRect()` vs `{ top: 0, bottom: window.innerHeight }` for `window`, clamped below sticky `.compact-now-header?.getBoundingClientRect().bottom + 4`), guards `visibleBottom <= visibleTop`, and calls `scrollIntoView({ block: 'center' })` strictly if clipped/outside.
    2. After `140ms`, checks local `!cancelled` (NOT module token) and runs a visibility-only check (`scrollIntoView({ block: 'center' })` only if Tauri resize clipped the focused row) without resetting `scrollTop = 0` again.
  - Both `.app-shell.desktop-compact-now .action-row` and `.app-shell.desktop-compact-now [data-panel-period-id]` declare `scroll-margin-block-start: 68px`.

### 2. Non-Blocking Feedback Toasts & Celebrations (`[QF-012]`)
- **Silent single-cell toggles in `NowView`:** Remove routine `onActionFeedback` from `handleToggleDone`, `handleToggleMissed` (`now-view.tsx`) and `handleToggleQadaa`, `handleToggleDisabled` (`use-now-keyboard.ts`), matching `WeekView`. Keep bulk, entity CRUD, guards, and errors. `Ctrl+Z` (`lastUndoTargetRef`) remains intact.
- **React-19-safe `isCompactNow` suppression in `CelebrationLayer`:** Pass `isCompactNow={desktopWin.isCompactNow}`. Sync `isCompactNowRef.current = Boolean(isCompactNow)` inside `useLayoutEffect([isCompactNow])` (satisfies `react-hooks/refs`), store `dismissTimer` in a ref cleared alongside `setActiveState(null)` in `useEffect([isCompactNow])`, ignore `onCelebrate` dispatches while `isCompactNowRef.current === true`, and guard JSX with `if (isCompactNow || !active) return null`. `!isCompactNow` durations stay unchanged.
- **Viewport-locked flex scrollport + static footer toast stack (`src/app/ux-compact-now.css`):**
  - `.app-shell.desktop-compact-now`: `display: flex; flex-direction: column; height: 100dvh; overflow: hidden;`
  - `.app-shell.desktop-compact-now .main-col`: `flex: 1 1 auto; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; padding-block-end: 12px;`
  - `.app-shell.desktop-compact-now .floating-toast-stack`: `position: static; flex: 0 0 auto; inset: auto; transform: none; width: calc(100% - 20px); max-width: none; margin: 4px 10px 8px;`

## Verification & Rollback Plan
- Unit specs for `now-focus-settle.ts`, `requestNowLiveReset`/`consumeNowLiveReset`, `compactFiltersOpen` auto-collapse, single-cell silent toggle, `CelebrationLayer` `isCompactNow` clearing/suppression, and `2.3.3` changelog parity.
- Full verification: `npx tsc --noEmit`, `npm run typecheck:native`, `npx eslint src`, `npm run test:unit`, `npm run build`, `npm run build:native`, Rust `cargo test` + `cargo clippy --all-targets -- -D warnings`, plus visual Playwright QA on Desktop (`1440px`), Mobile (`360px`), and CompactNow (`420x680`).
- Rollback: `git revert` restores `v2.3.2` cleanly.
