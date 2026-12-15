'use client';

export const FOCUS_REQUEST_TTL_MS = 1500;
export const POST_RESIZE_SETTLE_DELAY_MS = 140;

let pendingFocusFirstUnloggedUntilMs = 0;
let pendingLiveResetUntilMs = 0;

/**
 * Requests `NowView` to focus its first unlogged action row (or first row).
 * Survives view mount transitions and async OS window focus wakeups via a
 * `1500ms` module-level request token consumed once when rows are mounted.
 */
export function requestNowFocusFirstUnlogged(): void {
  pendingFocusFirstUnloggedUntilMs = Date.now() + FOCUS_REQUEST_TTL_MS;
  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function'
  ) {
    window.dispatchEvent(new CustomEvent('mohasba:now-focus-first-unlogged'));
  }
}

export function hasPendingNowFocusRequest(nowMs = Date.now()): boolean {
  return pendingFocusFirstUnloggedUntilMs > nowMs;
}

export function clearPendingNowFocusRequest(): void {
  pendingFocusFirstUnloggedUntilMs = 0;
}

/**
 * Records a pending live reset for `NowView` so even an unmounted `NowView`
 * clears `fullDayMode` and returns to today/live period upon mounting.
 */
export function requestNowLiveReset(): void {
  pendingLiveResetUntilMs = Date.now() + FOCUS_REQUEST_TTL_MS;
}

export function hasPendingNowLiveReset(nowMs = Date.now()): boolean {
  return pendingLiveResetUntilMs > nowMs;
}

export function consumeNowLiveReset(nowMs = Date.now()): boolean {
  const active = pendingLiveResetUntilMs > nowMs;
  pendingLiveResetUntilMs = 0;
  return active;
}

export function getNowScrollContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLElement>(
    '.app-shell.desktop-compact-now > .main-col',
  );
}

export function resetNowScrollPosition(
  scrollContainer: HTMLElement | null = getNowScrollContainer(),
): void {
  if (scrollContainer) {
    scrollContainer.scrollTop = 0;
    return;
  }
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0);
  }
}

export function isRowLaidOut(row: HTMLElement): boolean {
  if (typeof row.getBoundingClientRect !== 'function') return true;
  return row.getBoundingClientRect().height > 0;
}

export function ensureActionRowVisible(
  row: HTMLElement,
  scrollContainer: HTMLElement | null = getNowScrollContainer(),
): boolean {
  if (typeof row.getBoundingClientRect !== 'function') return false;
  const rowRect = row.getBoundingClientRect();
  if (rowRect.height <= 0) return false;

  let containerTop = 0;
  let containerBottom =
    typeof window !== 'undefined' ? window.innerHeight : 0;

  if (
    scrollContainer &&
    typeof scrollContainer.getBoundingClientRect === 'function'
  ) {
    const cRect = scrollContainer.getBoundingClientRect();
    containerTop = cRect.top;
    containerBottom = cRect.bottom;
  }

  const stickyHeader =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLElement>(
          '.app-shell.desktop-compact-now .compact-now-header',
        )
      : null;
  const headerBottom =
    stickyHeader && typeof stickyHeader.getBoundingClientRect === 'function'
      ? stickyHeader.getBoundingClientRect().bottom + 4
      : 0;

  const visibleTop = Math.max(containerTop, headerBottom);
  const visibleBottom = containerBottom;
  if (visibleBottom <= visibleTop) return false;

  if (rowRect.top < visibleTop || rowRect.bottom > visibleBottom) {
    if (typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'center' });
    }
    return true;
  }
  return false;
}

export interface StartNowFocusSettleOptions {
  queryVisibleRowElements: () => HTMLElement[];
  focusRowElementWithoutScroll: (el: HTMLElement) => void;
  postResizeDelayMs?: number;
  maxWaitMs?: number;
}

export interface NowFocusSettleController {
  start: (options: StartNowFocusSettleOptions) => void;
  cancel: () => void;
  isActive: () => boolean;
}

const INTERACTION_EVENTS = ['pointerdown', 'wheel', 'touchstart'] as const;
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

/**
 * Component-lifetime controller coordinating `open_now` initial focus & scroll
 * settlement plus a single visibility-only post-resize verification (`140ms`).
 * Survives React effect dep churn and cancels cleanly on user input or unmount.
 */
export function createNowFocusSettleController(): NowFocusSettleController {
  let activeCancel: (() => void) | null = null;

  const cancel = () => {
    const fn = activeCancel;
    activeCancel = null;
    if (fn) fn();
  };

  const start = ({
    queryVisibleRowElements,
    focusRowElementWithoutScroll,
    postResizeDelayMs = POST_RESIZE_SETTLE_DELAY_MS,
    maxWaitMs = FOCUS_REQUEST_TTL_MS,
  }: StartNowFocusSettleOptions) => {
    cancel();

    let cancelled = false;
    let settledPhase1 = false;
    let rafId: number | null = null;
    let postResizeTimer: ReturnType<typeof setTimeout> | null = null;
    let listenersAttached = false;
    const deadlineMs = Date.now() + maxWaitMs;

    const detachInteractionListeners = () => {
      if (!listenersAttached || typeof window === 'undefined') return;
      listenersAttached = false;
      for (const evt of INTERACTION_EVENTS) {
        window.removeEventListener(evt, handleUserInteraction, true);
      }
      window.removeEventListener('keydown', handleUserKeyDown, true);
    };

    const cleanup = () => {
      if (cancelled) return;
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (postResizeTimer !== null) {
        clearTimeout(postResizeTimer);
        postResizeTimer = null;
      }
      detachInteractionListeners();
      if (activeCancel === cleanup) {
        activeCancel = null;
      }
    };

    const handleUserInteraction = () => {
      cleanup();
    };

    const handleUserKeyDown = (event: KeyboardEvent) => {
      if (!MODIFIER_KEYS.has(event.key)) {
        cleanup();
      }
    };

    if (typeof window !== 'undefined') {
      listenersAttached = true;
      for (const evt of INTERACTION_EVENTS) {
        window.addEventListener(evt, handleUserInteraction, {
          capture: true,
          passive: true,
        });
      }
      window.addEventListener('keydown', handleUserKeyDown, {
        capture: true,
        passive: true,
      });
    }

    activeCancel = cleanup;

    const scheduleFrame = (fn: () => void) => {
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          fn();
        });
        return;
      }
      postResizeTimer = setTimeout(() => {
        postResizeTimer = null;
        fn();
      }, 0);
    };

    const pickTargetRow = (rows: HTMLElement[]): HTMLElement | undefined =>
      rows.find((row) => row.getAttribute('data-unlogged') === 'true') ??
      rows[0];

    const attemptPhase1 = () => {
      if (cancelled || settledPhase1) return;
      if (!hasPendingNowFocusRequest() || Date.now() > deadlineMs) {
        cleanup();
        return;
      }

      const rows = queryVisibleRowElements();
      const targetRow = pickTargetRow(rows);
      if (!targetRow || !isRowLaidOut(targetRow)) {
        scheduleFrame(attemptPhase1);
        return;
      }

      settledPhase1 = true;
      const settledActionId = targetRow.getAttribute('data-action-id');
      clearPendingNowFocusRequest();

      focusRowElementWithoutScroll(targetRow);
      const scrollContainer = getNowScrollContainer();
      resetNowScrollPosition(scrollContainer);
      ensureActionRowVisible(targetRow, scrollContainer);

      postResizeTimer = setTimeout(() => {
        postResizeTimer = null;
        if (cancelled) return;
        const freshRows = queryVisibleRowElements();
        const candidate =
          (targetRow.isConnected ? targetRow : null) ??
          (settledActionId
            ? freshRows.find(
                (row) => row.getAttribute('data-action-id') === settledActionId,
              )
            : undefined) ??
          pickTargetRow(freshRows);

        if (candidate && isRowLaidOut(candidate)) {
          ensureActionRowVisible(candidate, getNowScrollContainer());
        }
        cleanup();
      }, postResizeDelayMs);
    };

    scheduleFrame(attemptPhase1);
  };

  return {
    start,
    cancel,
    isActive: () => activeCancel !== null,
  };
}
