import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearPendingNowFocusRequest,
  consumeNowLiveReset,
  createNowFocusSettleController,
  ensureActionRowVisible,
  hasPendingNowFocusRequest,
  hasPendingNowLiveReset,
  POST_RESIZE_SETTLE_DELAY_MS,
  requestNowFocusFirstUnlogged,
  requestNowLiveReset,
} from '@/client/components/views/now-view/now-focus-settle';

function createRect(top: number, bottom: number) {
  return {
    top,
    bottom,
    left: 0,
    right: 400,
    width: 400,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('v2.3.3 CompactNow Live Reset & Two-Phase Focus Settle', () => {
  afterEach(() => {
    clearPendingNowFocusRequest();
    consumeNowLiveReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sets, expires, and single-consumes requestNowLiveReset tokens', () => {
    expect(hasPendingNowLiveReset()).toBe(false);
    expect(consumeNowLiveReset()).toBe(false);

    requestNowLiveReset();
    expect(hasPendingNowLiveReset()).toBe(true);
    expect(hasPendingNowLiveReset(Date.now() + 2000)).toBe(false);
    expect(consumeNowLiveReset()).toBe(true);
    expect(consumeNowLiveReset()).toBe(false);
  });

  it('ensureActionRowVisible scrolls only when clipped outside header/container bounds', () => {
    const headerRect = createRect(0, 56);
    vi.stubGlobal('document', {
      querySelector: vi.fn((selector: string) =>
        selector.includes('.compact-now-header')
          ? { getBoundingClientRect: () => headerRect }
          : null,
      ),
    });
    vi.stubGlobal('window', { innerHeight: 500 });

    const scrollIntoView = vi.fn();
    const container = {
      getBoundingClientRect: () => createRect(0, 480),
    } as unknown as HTMLElement;

    const coveredRow = {
      getBoundingClientRect: () => createRect(40, 100),
      scrollIntoView,
    } as unknown as HTMLElement;
    expect(ensureActionRowVisible(coveredRow, container)).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });

    scrollIntoView.mockClear();
    const visibleRow = {
      getBoundingClientRect: () => createRect(70, 130),
      scrollIntoView,
    } as unknown as HTMLElement;
    expect(ensureActionRowVisible(visibleRow, container)).toBe(false);
    expect(scrollIntoView).not.toHaveBeenCalled();

    const zeroHeightContainer = {
      getBoundingClientRect: () => createRect(0, 50),
    } as unknown as HTMLElement;
    expect(ensureActionRowVisible(coveredRow, zeroHeightContainer)).toBe(false);
  });

  it('defers token consumption until laid out, resets scroll once, and runs visibility-only 140ms check', () => {
    vi.useFakeTimers();

    const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
    const scrollTo = vi.fn();
    vi.stubGlobal('window', {
      innerHeight: 600,
      scrollTo,
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn((evt: string, fn: EventListenerOrEventListenerObject) => {
        if (!listeners.has(evt)) listeners.set(evt, new Set());
        listeners.get(evt)?.add(fn);
      }),
      removeEventListener: vi.fn((evt: string, fn: EventListenerOrEventListenerObject) => {
        listeners.get(evt)?.delete(fn);
      }),
    });

    const scrollContainer = {
      scrollTop: 240,
      getBoundingClientRect: () => createRect(0, 420),
    } as unknown as HTMLElement;

    vi.stubGlobal('document', {
      querySelector: vi.fn((selector: string) => {
        if (selector.includes('.main-col')) return scrollContainer;
        if (selector.includes('.compact-now-header')) {
          return { getBoundingClientRect: () => createRect(0, 52) };
        }
        return null;
      }),
    });

    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    let rowRect = createRect(0, 0);
    const scrollIntoView = vi.fn();
    const rowEl = {
      isConnected: true,
      getAttribute: (name: string) =>
        name === 'data-action-id'
          ? 'act-1'
          : name === 'data-unlogged'
            ? 'true'
            : null,
      getBoundingClientRect: () => rowRect,
      scrollIntoView,
    } as unknown as HTMLElement;

    const focusSpy = vi.fn();
    const controller = createNowFocusSettleController();
    requestNowFocusFirstUnlogged();

    controller.start({
      queryVisibleRowElements: () => [rowEl],
      focusRowElementWithoutScroll: focusSpy,
    });

    // Frame 1: row still unlaid out (height === 0) -> do NOT consume token
    const frame1 = rafQueue.shift();
    frame1?.(16);
    expect(hasPendingNowFocusRequest()).toBe(true);
    expect(focusSpy).not.toHaveBeenCalled();

    // Frame 2: row laid out inside viewport -> consume token, focus, reset scrollTop = 0
    rowRect = createRect(80, 140);
    const frame2 = rafQueue.shift();
    frame2?.(32);
    expect(hasPendingNowFocusRequest()).toBe(false);
    expect(focusSpy).toHaveBeenCalledWith(rowEl);
    expect((scrollContainer as unknown as { scrollTop: number }).scrollTop).toBe(0);
    expect(scrollIntoView).not.toHaveBeenCalled();

    // Simulate resize shrinking container before 140ms so row is now clipped at bottom
    (scrollContainer as unknown as { scrollTop: number }).scrollTop = 12;
    rowRect = createRect(400, 460);
    vi.advanceTimersByTime(POST_RESIZE_SETTLE_DELAY_MS);

    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect((scrollContainer as unknown as { scrollTop: number }).scrollTop).toBe(12);
    expect(controller.isActive()).toBe(false);
  });

  it('cancels phase-2 settle immediately when user presses a non-modifier key', () => {
    vi.useFakeTimers();

    const listeners = new Map<string, Set<(e: unknown) => void>>();
    vi.stubGlobal('window', {
      innerHeight: 600,
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn((evt: string, fn: (e: unknown) => void) => {
        if (!listeners.has(evt)) listeners.set(evt, new Set());
        listeners.get(evt)?.add(fn);
      }),
      removeEventListener: vi.fn((evt: string, fn: (e: unknown) => void) => {
        listeners.get(evt)?.delete(fn);
      }),
    });
    const scrollContainer = {
      scrollTop: 50,
      getBoundingClientRect: () => createRect(0, 400),
    } as unknown as HTMLElement;
    vi.stubGlobal('document', {
      querySelector: vi.fn((selector: string) =>
        selector.includes('.main-col') ? scrollContainer : null,
      ),
    });

    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    let rowRect = createRect(40, 100);
    const scrollIntoView = vi.fn();
    const rowEl = {
      isConnected: true,
      getAttribute: () => 'act-1',
      getBoundingClientRect: () => rowRect,
      scrollIntoView,
    } as unknown as HTMLElement;

    const controller = createNowFocusSettleController();
    requestNowFocusFirstUnlogged();
    controller.start({
      queryVisibleRowElements: () => [rowEl],
      focusRowElementWithoutScroll: vi.fn(),
    });

    rafQueue.shift()?.(16);
    expect(controller.isActive()).toBe(true);

    // Simulate user ArrowDown before 140ms timer fires
    rowRect = createRect(450, 510);
    for (const fn of listeners.get('keydown') ?? []) {
      fn({ key: 'ArrowDown' });
    }
    expect(controller.isActive()).toBe(false);

    vi.advanceTimersByTime(POST_RESIZE_SETTLE_DELAY_MS + 50);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });
});
