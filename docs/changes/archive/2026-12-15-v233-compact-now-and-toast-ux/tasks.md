# Implementation Checklist: v2.3.3 CompactNow Ergonomics & Non-Blocking Feedback Toasts

## Phase 1 — Design & Multi-Model Gate
- [x] Create `proposal.md`, `delta-spec.md`, `design.md`, and `tasks.md`
- [x] Complete 3-pass Adaptive Neon saturation loop (`neon1` -> `neon2` -> `neon3` saturated; fixed unmounted `NowView` reset via `requestNowLiveReset()`, monotonic `requestedResetSeqRef` + component-lifetime settle controller ref, `useLayoutEffect` in `CelebrationLayer`, clean `window` vs `HTMLElement` bounds, and synced `proposal.md`)
- [x] Run Pass 1 `claude-opus-5-5-medium` Final-Review Gate (waived by user in Sidecar Dashboard after `RESOURCE_EXHAUSTED` third-party 429)
- [x] Obtain `design_review` gate approval

## Phase 2 — Implementation (`[QF-011]` & `[QF-012]`)
- [x] Pass `isCompactNow` from `AppShell` -> `WorkspaceViewRouter` -> `NowView` -> `NowViewHeader` and `CelebrationLayer`
- [x] Implement `CompactNowSubbar` & `#compact-now-filters-drawer` in `NowViewHeader` with auto-collapse and tracked-rAF deferred `fullDayMode` period jump
- [x] Add `requestNowLiveReset`/`consumeNowLiveReset` + `requestedResetSeqRef`/`liveResetSeq` in `desktop-runtime-bridge.tsx` & `now-view.tsx`, guard cold-boot `settingsLoaded` in `use-desktop-window-controls.ts`, extract `now-focus-settle.ts` & `now-key-intents.ts`, and refactor `use-now-keyboard.ts` (<600 LOC)
- [x] Remove noisy single-cell `onActionFeedback` calls from `NowView` (`handleToggleDone`, `handleToggleMissed`, `handleToggleQadaa`, `handleToggleDisabled`) while preserving bulk, entity, guard, error feedback & `Ctrl+Z`
- [x] Update `CelebrationLayer` (`useLayoutEffect` ref sync + `dismissTimerRef` + compact suppression), `ux-compact-now.css` (viewport-locked `.main-col`, static `.floating-toast-stack`, `scroll-margin-block-start: 68px`), and `.now-mode-btn` (`min-height: 44px` mobile touch target)

## Phase 3 — Verification, Release Packaging & Dual Deploy
- [x] Add/update unit tests (`tests/client/v233-compact-now-and-toast-ux.test.ts`, `tests/domain/changelog.test.ts`)
- [x] Bump 4-way SemVer `2.3.3` (`package.json`, `src/domain/changelog.ts`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`)
- [x] Run `npx tsc --noEmit`, `npm run typecheck:native`, `eslint`, `npm run test:unit`, `npm run build`, `npm run build:native`
- [x] Run sequentially in `src-tauri/`: `cargo test` (35/35) and `cargo clippy --all-targets -- -D warnings`
- [x] Run Playwright visual QA on Desktop (`1440px`), Mobile (`360px`), and `CompactNow` (`420x680`, dark & light, cold boot + drawer + away-from-live + bulk toast) via subagent
- [x] Sync `docs/baseline/*`, `docs/project-state.md`, archive `[QF-011]`/`[QF-012]` in `docs/superpowers/quick-fixes-backlog.md`, and add `ADR-005`
- [x] Log verification + review evidence, archive track (`sfs_archive_track`), promote baseline (`2.3.3`)
