# Change Proposal: v2.3.3 CompactNow Quick-Entry Ergonomics & Non-Blocking Feedback Toasts

- **Track ID:** `lane3-v233-compact-now-and-toast-ux`
- **Lane:** `lane3` (triggered strictly by 4-way release SemVer bump in `src-tauri/tauri.conf.json` & `src-tauri/Cargo.toml`)
- **Capabilities:** `desktop-compact-now`, `now-quick-logging`
- **Target Version:** `v2.3.3` (patch over `v2.3.2`)

## Problem & Goal

Daily live use of `v2.3.2` Desktop `CompactNow` (`Ctrl+Alt+N`) surfaced two high-friction UI defects documented in `docs/superpowers/quick-fixes-backlog.md`:

1. **`[QF-011]` `CompactNow` opens scrolled above header chrome instead of directly at actions:**
   - Inside `.app-shell.desktop-compact-now` (~420×680), `NowViewHeader` renders ~210–290px of date companion, 7-day strip, catchup bar, mode toggle, and period tabs above `.now-swipe-surface`.
   - When `Ctrl+Alt+N` fires (`open_now` -> `mohasba:now-reset-live` + `requestNowFocusFirstUnlogged()`), `use-now-keyboard.ts` runs a single `rAF` with `scrollIntoView({ block: 'nearest' })` while Tauri's `open_now_stateful` resizes asynchronously and `onResetToToday()` updates React state (or `NowView` is unmounted), leaving persisted `fullDayMode` active or landing scrolled above header chrome.

2. **`[QF-012]` Bottom floating status toasts and period celebration banners overlap and block lower action rows:**
   - `NowView` (`handleToggleDone`, `handleToggleMissed`) and `useNowKeyboard` (`handleToggleQadaa`, `handleToggleDisabled`) emit `onActionFeedback('تم تسجيل ...')` on routine single-cell toggles even though `logCellTap` disables `UndoToast` (`showUndoToast = false`). With `activeUndoToast === null`, `isShellSuppressedByUndo` in `app-shell.tsx` evaluates `false` and pops up a 5-second fixed `FloatingStatusToast` over bottom action rows.
   - Completing a period triggers `CelebrationLayer` («أتممت فترة ...») at `inset-block-end: 24px` over lower bound-habit or concurrent-period rows in `CompactNow`, and any remaining bulk `UndoToast` or error `FloatingStatusToast` floats directly on top of bottom rows.

**Goal:**
- Make `CompactNow` open/reset with date, day-strip, catchup, and toolbar/period chrome collapsed behind a responsive slim subbar (`الأيام والفترات`) so active period actions begin immediately at the top of the scrollport, paired with deterministic live reset (`requestNowLiveReset`/`consumeNowLiveReset`) + commit-ordered focus/scroll settlement extracted into `now-focus-settle.ts` (`AGENTS.md` `< 600` LOC cap).
- Eliminate redundant single-cell `FloatingStatusToast` alerts in `NowView` (matching `WeekView` while keeping `Ctrl+Z` undo), suppress the `CelebrationLayer` visual overlay inside `CompactNow` cleanly (clearing `dismissTimerRef`/active state and ignoring triggers while compact), and turn `.app-shell.desktop-compact-now` into a viewport-locked flex column (`height: 100dvh`) with `.main-col` scrolling (`overflow-y: auto; scrollbar-gutter: stable`) and `.floating-toast-stack` as a static flex footer (`position: static`) so bulk `UndoToast` / errors never cover any row at any scroll position.
- Ship `v2.3.3` with exact 4-way SemVer parity (`package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` + `Cargo.lock`).

## Scope & Non-Goals

### In Scope
- Thread `isCompactNow` (`AppShell` -> `WorkspaceViewRouter` -> `NowView` -> `NowViewHeader` and `CelebrationLayer`).
- Collapsible `.compact-now-subbar` inside `NowViewHeader` when `isCompactNow === true` (`flex-wrap: wrap`, `min-height: 44px` buttons, ellipsis date summary, `aria-controls` + `aria-expanded`, `.stale-date-banner` always visible outside toggle, direct `العودة للآن` gated by `!isStaleDate && showReturnToLiveBtn`).
- Add one-shot `requestNowLiveReset()` / `consumeNowLiveReset()` token paired with `mohasba:now-reset-live`, extract focus/scroll settlement into `src/client/components/views/now-view/now-focus-settle.ts`, keeping `use-now-keyboard.ts` under `600` LOC and cancelling timers/listeners cleanly on unmount or any non-modifier user input.
- Remove routine single-cell `onActionFeedback` calls from `NowView` / `useNowKeyboard`; keep bulk, entity CRUD, guard notices, and error feedback.
- Suppress `CelebrationLayer` during `isCompactNow` cleanly via `useLayoutEffect` ref sync + `dismissTimerRef` cleanup without altering `!isCompactNow` timing (`2500ms`/`3100ms`/`3800ms`).
- Viewport-locked scrollport + static footer toast stack in `src/app/ux-compact-now.css` + `scroll-margin-block-start: 68px` on `.action-row` and `[data-panel-period-id]`.
- Unit tests + exact 4-way `2.3.3` version parity.

### Explicit Non-Goals
- **Zero Rust code (`src-tauri/src/**`), Tauri capability (`src-tauri/capabilities/**`), or window-size policy changes** (`tauri.conf.json` & `Cargo.toml` receive `version = "2.3.3"` parity only).
- **No database migrations, API changes, or `ntfy` changes.**
- **No changes to `!isCompactNow` `CelebrationLayer` banner duration or `QadaaView` undo behavior.**

## Risks & Rollback
- **User input fighting & stale mount reset:** Live reset persists via `requestNowLiveReset()` for unmounted `NowView`; settle session binds cleanup to unmount + `pointerdown`, `wheel`, `touchstart`, or any non-modifier `keydown`.
- **Hidden stale-date alert:** `.stale-date-banner` stays outside the drawer and `.compact-now-subbar` renders direct return-to-live whenever `!isStaleDate && showReturnToLiveBtn`.
- **Rollback:** Standard single-commit revert restores `v2.3.2` cleanly.
