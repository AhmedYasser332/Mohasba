'use client';

import { useEffect, useRef, useState } from 'react';

export interface PullToRefreshState {
  pullDistance: number;
  isPulling: boolean;
  isRefreshing: boolean;
  thresholdReached: boolean;
}

const MAX_PULL_PX = 88;
const TRIGGER_THRESHOLD_PX = 64;

function hasOpenModalDialog(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    document.querySelector('[aria-modal="true"], dialog[open]'),
  );
}

function isInsideIgnoredHorizontalScroller(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('.matrix-scroll, [data-ptr-ignore="true"], textarea, input, select')) {
    return true;
  }
  let el: Element | null = target;
  while (el && el !== document.body && el !== document.documentElement) {
    const style = window.getComputedStyle(el);
    if (
      (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
      el.scrollTop > 0
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * Native-feel touch Pull-to-Refresh hook for Mobile Web, PWA, and Capacitor Android.
 * Strictly guarded so it never fires when scrolled down, inside an open modal,
 * or during horizontal weekly-matrix swipes (`dy > 1.5 * |dx|`).
 */
export function usePullToRefresh(params: {
  enabled: boolean;
  onRefresh: () => Promise<void> | void;
}): PullToRefreshState {
  const { enabled, onRefresh } = params;
  const [pullDistance, setPullDistance] = useState(0);
  const [isPulling, setIsPulling] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const onRefreshRef = useRef(onRefresh);
  const isRefreshingRef = useRef(false);
  const activeTouchRef = useRef<{
    startX: number;
    startY: number;
    tracking: boolean;
    distance: number;
  } | null>(null);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    const onTouchStart = (e: TouchEvent) => {
      if (isRefreshingRef.current) return;
      if (e.touches.length !== 1) return;
      if (window.scrollY > 0 || document.documentElement.scrollTop > 0) return;
      if (hasOpenModalDialog()) return;
      if (isInsideIgnoredHorizontalScroller(e.target)) return;

      const t = e.touches[0]!;
      activeTouchRef.current = {
        startX: t.clientX,
        startY: t.clientY,
        tracking: true,
        distance: 0,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      const state = activeTouchRef.current;
      if (!state || !state.tracking || e.touches.length !== 1) return;
      if (window.scrollY > 0) {
        state.tracking = false;
        setIsPulling(false);
        setPullDistance(0);
        return;
      }

      const t = e.touches[0]!;
      const dx = t.clientX - state.startX;
      const dy = t.clientY - state.startY;

      // Cancel or unwind cleanly if user drags back up or swipes horizontally
      if (dy <= 12 || (Math.abs(dx) > 8 && dy < 1.5 * Math.abs(dx))) {
        if (state.distance > 0) {
          state.distance = 0;
          setPullDistance(0);
          setIsPulling(false);
        }
        if (dy <= 0 || (Math.abs(dx) > 8 && dy < 1.5 * Math.abs(dx))) {
          state.tracking = false;
        }
        return;
      }

      const damped = Math.min(MAX_PULL_PX, Math.round(dy * 0.52));
      state.distance = damped;
      setIsPulling(true);
      setPullDistance(damped);
    };

    const finishGesture = () => {
      const state = activeTouchRef.current;
      activeTouchRef.current = null;
      if (!state) return;

      const shouldTrigger = state.distance >= TRIGGER_THRESHOLD_PX;
      setIsPulling(false);

      if (!shouldTrigger || isRefreshingRef.current) {
        setPullDistance(0);
        return;
      }

      isRefreshingRef.current = true;
      setIsRefreshing(true);
      setPullDistance(44);
      Promise.resolve(onRefreshRef.current())
        .catch(() => {})
        .finally(() => {
          isRefreshingRef.current = false;
          setIsRefreshing(false);
          setPullDistance(0);
        });
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', finishGesture, { passive: true });
    window.addEventListener('touchcancel', finishGesture, { passive: true });

    return () => {
      activeTouchRef.current = null;
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', finishGesture);
      window.removeEventListener('touchcancel', finishGesture);
    };
  }, [enabled]);

  const effectivePullDistance = enabled ? pullDistance : 0;
  return {
    pullDistance: effectivePullDistance,
    isPulling: enabled && isPulling,
    isRefreshing,
    thresholdReached: effectivePullDistance >= TRIGGER_THRESHOLD_PX,
  };
}
