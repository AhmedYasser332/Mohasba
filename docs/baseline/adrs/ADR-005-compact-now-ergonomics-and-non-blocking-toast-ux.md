# ADR-005: CompactNow Quick-Entry Ergonomics & Non-Blocking Feedback Toasts (v2.3.3)

- **Status:** Accepted
- **Date:** 2026-12-15
- **Track:** `lane3-v233-compact-now-and-toast-ux`
- **Amends:** `ADR-004` (`Desktop Ergonomics & Stateful Compact Quick-Now Overlay`), `docs/baseline/system-map.md`

---

## 1. Context

Daily usage of `v2.3.2` Desktop `CompactNow` (`Ctrl+Alt+N` / System Tray) and quick logging in `NowView` surfaced two usability friction points (`[QF-011]` and `[QF-012]`):
1. Opening `CompactNow` rendered the full date card, weekly day strip, catch-up banner, toolbar toggles, and horizontal period strip above the action list, forcing the user to scroll manually past header chrome on every quick log. In addition, cold boot could exit `compact_now` prematurely before IndexedDB hydrated `settings`, and switching into `Now` from an unmounted view (`Week`/`Analytics`/`Settings`) did not persist the live reset trigger cleanly.
2. Every routine single-cell log or clear in `NowView` pushed a `FloatingStatusToast` (`تم تسجيل ...` / `تم تسجيل فوات ...`), while period completion emitted a fixed `CelebrationLayer` toast over the bottom action rows, blocking sequential clicks inside narrow `CompactNow` viewports.

---

## 2. Decisions

1. **Collapsed CompactNow Subbar & Tracked Filter Drawer (`[QF-011]`):**
   - Extract `src/client/components/views/now-view/compact-now-subbar.tsx` rendered inside `NowViewHeader` when `isCompactNow === true`, keeping `.stale-date-banner` unconditionally visible at top.
   - Surface a wrapping `.compact-now-subbar` (`min-height: 44px` interactive controls) showing the selected date + White Day badge, a direct return-to-live CTA strictly when `!isStaleDate && showReturnToLiveBtn`, and toggle button `data-testid="compact-now-filters-toggle"` (`aria-expanded`, `aria-controls="compact-now-filters-drawer"`) with a catch-up count badge gated on `catchUpCount > 0 && settings.show_catchup_banner !== false`.
   - Collapse `#compact-now-filters-drawer` automatically via derived scope-key state (`isCompactNow:compactResetToken`) on compact entry, live reset, period pill selection, `الآن (N)`, `أعمال اليوم`, or return-to-live CTA, deferring `onScrollToFullDayPeriod` by one tracked `requestAnimationFrame` when `isCompactNow && fullDayMode`.

2. **Cold-Boot Guard & Deterministic Two-Phase Focus/Scroll Settlement (`[QF-011]`):**
   - Extend `useDesktopWindowControls` with `settingsLoaded: settings !== null` so cold-boot auth hydration never triggers `exitCompactNow(false)` while IDB settings are still resolving.
   - Extract `src/client/components/views/now-view/now-focus-settle.ts` (`requestNowLiveReset`/`consumeNowLiveReset`, `createNowFocusSettleController`) and `src/client/components/views/now-view/now-key-intents.ts`, trimming `use-now-keyboard.ts` below `600` LOC.
   - Pair `mohasba:now-reset-live` with `requestNowLiveReset()` in `desktop-runtime-bridge.tsx` and synchronize monotonic `requestedResetSeqRef` / `liveResetSeq` in `NowView` so focus settlement waits until full-day reset commits. Execute Phase 1 scroll reset (`scrollTop = 0`, `scrollIntoView({ block: 'center' })` only if clipped below `.compact-now-header`) once rows have non-zero layout bounds, plus one `140ms` visibility-only verification that cancels on user interaction or unmount.

3. **Silent Single-Cell Toggles, Compact Celebration Suppression & Static Footer Toast Stack (`[QF-012]`):**
   - Remove routine `onActionFeedback` calls from single-cell `NowView` handlers (`handleToggleDone`, `handleToggleMissed`, `handleToggleQadaa`, `handleToggleDisabled`) to match `WeekView` parity while keeping bulk actions, entity CRUD, shortcut guards, errors, and `Ctrl+Z` (`lastUndoTargetRef`) intact.
   - Suppress `CelebrationLayer` cleanly while `isCompactNow === true` (`useLayoutEffect` ref sync, `dismissTimerRef` cleanup in `useEffect`, and `if (!active) return null`), and convert `.app-shell.desktop-compact-now` into a viewport-locked `100dvh` flex column where `.floating-toast-stack` sits as a static flex footer (`0px` overlap over rows, `0px` scroll shake).

---

## 3. Consequences

- **Positive:** Immediate keyboard-ready landing directly on active period actions in `CompactNow`, zero cold-boot exit races, silent rapid single-row logging without visual obstruction, non-overlapping static footer bulk/undo feedback, and `100%` Mobile (`360px`) `>= 44px` tap-target compliance (`.now-mode-btn` updated to `min-height: 44px`).
- **Zero Server / DB / Rust Logic Blast Radius:** Zero database migrations, zero API changes, zero `src-tauri/src/**` changes, and zero `ntfy-section.tsx` edits (only 4-way SemVer `2.3.3` packaging).
