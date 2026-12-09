'use client';

import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildGroupBuckets,
  buildReorderPayload,
  computeKeyboardReorder,
  computePointerHitTarget,
} from './pointer-dnd/pointer-dnd-geometry';
import {
  EDGE_SCROLL_MAX_STEP_PX,
  EDGE_SCROLL_ZONE_PX,
  INITIAL_DRAG_STATE,
  TOUCH_HOLD_DELAY_MS,
  TOUCH_SCROLL_SLOP_PX,
  type PendingSession,
  type PointerDndDirection,
  type PointerDndGroupDropProps,
  type PointerDndHandleProps,
  type PointerDndItemProps,
  type PointerDragState,
  type UsePointerDndOptions,
} from './pointer-dnd/pointer-dnd-types';

export { PointerDragGhost } from './pointer-dnd/pointer-drag-ghost';
export type {
  PointerDndDirection,
  PointerDndDropPosition,
  PointerDndGroupDropProps,
  PointerDndHandleProps,
  PointerDndItemProps,
  PointerDndReorderPayload,
  PointerDndReorderUpdate,
  PointerDragState,
  UsePointerDndOptions,
} from './pointer-dnd/pointer-dnd-types';

/**
 * Zero-dependency Pointer Events + Keyboard (WCAG 2.5.7) drag-and-drop hook
 * shared across the Weekly Matrix and Settings (Periods & Actions).
 */
export function usePointerDnd<TItem>(options: UsePointerDndOptions<TItem>) {
  const {
    items,
    getId,
    getGroupId,
    getLabel,
    groupOrder,
    getGroupLabel,
    isGroupCollapsed,
    allowCrossGroup = true,
    disabled = false,
    activationDistancePx = 6,
    autoExpandDelayMs = 400,
    onReorder,
    onHoverCollapsedGroup,
  } = options;

  const [dragState, setDragState] = useState<PointerDragState>(INITIAL_DRAG_STATE);
  const [liveAnnouncement, setLiveAnnouncement] = useState<string>('');

  const itemElementsRef = useRef<Map<string, HTMLElement>>(new Map());
  const groupElementsRef = useRef<Map<string, HTMLElement>>(new Map());
  const itemRefCallbacksRef = useRef<
    Map<string, (el: HTMLElement | null) => void>
  >(new Map());
  const groupRefCallbacksRef = useRef<
    Map<string, (el: HTMLElement | null) => void>
  >(new Map());

  const sessionRef = useRef<PendingSession | null>(null);
  const detachWindowListenersRef = useRef<(() => void) | null>(null);
  const dragStateRef = useRef<PointerDragState>(INITIAL_DRAG_STATE);
  const autoExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoExpandGroupIdRef = useRef<string | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const lastPointerYRef = useRef<number>(0);

  // Keep latest callbacks/data accessible to window event listeners without rebinding mid-drag
  const latestRef = useRef({
    items,
    getId,
    getGroupId,
    getLabel,
    groupOrder,
    getGroupLabel,
    isGroupCollapsed,
    allowCrossGroup,
    disabled,
    activationDistancePx,
    autoExpandDelayMs,
    onReorder,
    onHoverCollapsedGroup,
  });

  useEffect(() => {
    latestRef.current = {
      items,
      getId,
      getGroupId,
      getLabel,
      groupOrder,
      getGroupLabel,
      isGroupCollapsed,
      allowCrossGroup,
      disabled,
      activationDistancePx,
      autoExpandDelayMs,
      onReorder,
      onHoverCollapsedGroup,
    };
  });

  const itemById = useMemo(() => {
    const map = new Map<string, TItem>();
    for (const item of items) {
      map.set(getId(item), item);
    }
    return map;
  }, [getId, items]);

  const setSyncedDragState = useCallback((next: PointerDragState) => {
    dragStateRef.current = next;
    setDragState(next);
  }, []);

  const clearAutoExpandTimer = useCallback(() => {
    if (autoExpandTimerRef.current !== null) {
      clearTimeout(autoExpandTimerRef.current);
      autoExpandTimerRef.current = null;
    }
    autoExpandGroupIdRef.current = null;
  }, []);

  const stopEdgeAutoScroll = useCallback(() => {
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, []);

  const announceMove = useCallback(
    (itemId: string, toGroupId: string, toIndex: number) => {
      const cfg = latestRef.current;
      const item = cfg.items.find((x) => cfg.getId(x) === itemId);
      const label = item && cfg.getLabel ? cfg.getLabel(item) : '';
      const groupLabel = cfg.getGroupLabel ? cfg.getGroupLabel(toGroupId) : '';
      const pos = toIndex + 1;

      let message: string;
      if (label && groupLabel) {
        message = `تم نقل «${label}» إلى الموضع ${pos} داخل «${groupLabel}»`;
      } else if (label) {
        message = `تم نقل «${label}» إلى الموضع ${pos}`;
      } else if (groupLabel) {
        message = `تم نقل العنصر إلى الموضع ${pos} داخل «${groupLabel}»`;
      } else {
        message = `تم نقل العنصر إلى الموضع ${pos}`;
      }

      // Toggle briefly if identical so assistive tech re-announces consecutive moves
      setLiveAnnouncement((prev) => (prev === message ? `${message} ` : message));
    },
    [],
  );

  const scheduleAutoExpandIfNeeded = useCallback(
    (overGroupId: string | null) => {
      const cfg = latestRef.current;
      if (!overGroupId || !cfg.onHoverCollapsedGroup) {
        clearAutoExpandTimer();
        return;
      }

      const collapsed = cfg.isGroupCollapsed
        ? cfg.isGroupCollapsed(overGroupId)
        : false;
      if (!collapsed) {
        clearAutoExpandTimer();
        return;
      }

      if (autoExpandGroupIdRef.current === overGroupId) {
        return;
      }

      clearAutoExpandTimer();
      autoExpandGroupIdRef.current = overGroupId;
      autoExpandTimerRef.current = setTimeout(() => {
        autoExpandTimerRef.current = null;
        if (
          sessionRef.current?.isDragging &&
          autoExpandGroupIdRef.current === overGroupId
        ) {
          latestRef.current.onHoverCollapsedGroup?.(overGroupId);
        }
      }, cfg.autoExpandDelayMs);
    },
    [clearAutoExpandTimer],
  );

  const cleanupSession = useCallback(() => {
    const detach = detachWindowListenersRef.current;
    if (detach) {
      detachWindowListenersRef.current = null;
      detach();
    }
    const sess = sessionRef.current;
    if (sess?.touchHoldTimer !== null && sess?.touchHoldTimer !== undefined) {
      clearTimeout(sess.touchHoldTimer);
      sess.touchHoldTimer = null;
    }
    if (sess?.captureEl) {
      try {
        if (sess.captureEl.hasPointerCapture(sess.pointerId)) {
          sess.captureEl.releasePointerCapture(sess.pointerId);
        }
      } catch {
        // ignore release errors if element unmounted
      }
    }
    sessionRef.current = null;
    clearAutoExpandTimer();
    stopEdgeAutoScroll();
    setSyncedDragState(INITIAL_DRAG_STATE);
  }, [clearAutoExpandTimer, setSyncedDragState, stopEdgeAutoScroll]);

  const startEdgeAutoScrollLoop = useCallback(() => {
    if (scrollRafRef.current !== null || typeof window === 'undefined') return;
    const step = () => {
      if (!sessionRef.current?.isDragging) {
        scrollRafRef.current = null;
        return;
      }
      const y = lastPointerYRef.current;
      const vh = window.innerHeight;
      let delta = 0;
      if (y < EDGE_SCROLL_ZONE_PX) {
        const ratio = (EDGE_SCROLL_ZONE_PX - y) / EDGE_SCROLL_ZONE_PX;
        delta = -Math.max(4, Math.round(ratio * EDGE_SCROLL_MAX_STEP_PX));
      } else if (y > vh - EDGE_SCROLL_ZONE_PX) {
        const ratio = (y - (vh - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX;
        delta = Math.max(4, Math.round(ratio * EDGE_SCROLL_MAX_STEP_PX));
      }
      if (delta !== 0) {
        window.scrollBy(0, delta);
      }
      scrollRafRef.current = requestAnimationFrame(step);
    };
    scrollRafRef.current = requestAnimationFrame(step);
  }, []);

  // Synchronously attach global non-passive pointermove/up/cancel/keydown listeners during active drag only (PERF-11, zero pointerdown->pointerup race)
  const attachWindowListeners = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (detachWindowListenersRef.current) {
      detachWindowListenersRef.current();
      detachWindowListenersRef.current = null;
    }

    const onPointerMove = (event: PointerEvent) => {
      const sess = sessionRef.current;
      if (!sess || event.pointerId !== sess.pointerId) return;

      lastPointerYRef.current = event.clientY;

      if (!sess.isDragging) {
        const dist = Math.hypot(
          event.clientX - sess.startX,
          event.clientY - sess.startY,
        );
        if (!sess.touchReady) {
          // On touch pointers, moving before hold delay cancels drag so page scrolling is never hijacked
          if (dist > TOUCH_SCROLL_SLOP_PX) {
            cleanupSession();
          }
          return;
        }
        if (dist <= latestRef.current.activationDistancePx) {
          return;
        }
        sess.isDragging = true;
        startEdgeAutoScrollLoop();
      }

      event.preventDefault();
      const cfg = latestRef.current;
      const hit = computePointerHitTarget({
        clientX: event.clientX,
        clientY: event.clientY,
        activeId: sess.activeId,
        fromGroupId: sess.fromGroupId,
        items: cfg.items,
        getId: cfg.getId,
        getGroupId: cfg.getGroupId,
        allowCrossGroup: cfg.allowCrossGroup,
        itemElements: itemElementsRef.current,
        groupElements: groupElementsRef.current,
      });

      scheduleAutoExpandIfNeeded(hit.overGroupId);

      setSyncedDragState({
        isDragging: true,
        activeId: sess.activeId,
        activeLabel: sess.activeLabel,
        fromGroupId: sess.fromGroupId,
        overItemId: hit.overItemId,
        overGroupId: hit.overGroupId,
        dropPosition: hit.dropPosition,
        pointerX: event.clientX,
        pointerY: event.clientY,
      });
    };

    const onPointerUp = (event: PointerEvent) => {
      const sess = sessionRef.current;
      if (!sess || event.pointerId !== sess.pointerId) return;

      const wasDragging = sess.isDragging;
      const finalDrag = dragStateRef.current;
      cleanupSession();

      if (!wasDragging || !finalDrag.overGroupId || !finalDrag.dropPosition) {
        return;
      }

      const cfg = latestRef.current;
      const toGroupId = finalDrag.overGroupId;
      if (!cfg.allowCrossGroup && toGroupId !== sess.fromGroupId) {
        return;
      }

      const { buckets } = buildGroupBuckets(
        cfg.items,
        cfg.getId,
        cfg.getGroupId,
        cfg.groupOrder,
      );

      const rawTargetIds = buckets.get(toGroupId) ?? [];
      const targetWithoutActive = rawTargetIds.filter(
        (id) => id !== sess.activeId,
      );

      let insertIndex = targetWithoutActive.length;
      if (
        finalDrag.overItemId &&
        finalDrag.overItemId !== sess.activeId &&
        (finalDrag.dropPosition === 'before' ||
          finalDrag.dropPosition === 'after')
      ) {
        const overIdx = targetWithoutActive.indexOf(finalDrag.overItemId);
        if (overIdx !== -1) {
          insertIndex =
            finalDrag.dropPosition === 'after' ? overIdx + 1 : overIdx;
        }
      }

      const payload = buildReorderPayload({
        activeId: sess.activeId,
        fromGroupId: sess.fromGroupId,
        toGroupId,
        buckets,
        insertIndex,
      });

      if (payload) {
        announceMove(payload.activeId, payload.toGroupId, payload.toIndex);
        void cfg.onReorder(payload);
      }
    };

    const onPointerCancel = (event: PointerEvent) => {
      const sess = sessionRef.current;
      if (!sess || event.pointerId !== sess.pointerId) return;
      cleanupSession();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && sessionRef.current) {
        event.preventDefault();
        cleanupSession();
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);

    detachWindowListenersRef.current = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [
    announceMove,
    cleanupSession,
    scheduleAutoExpandIfNeeded,
    setSyncedDragState,
    startEdgeAutoScrollLoop,
  ]);

  useEffect(() => {
    return () => {
      const sess = sessionRef.current;
      if (sess?.touchHoldTimer !== null && sess?.touchHoldTimer !== undefined) {
        clearTimeout(sess.touchHoldTimer);
        sess.touchHoldTimer = null;
      }
      const detach = detachWindowListenersRef.current;
      if (detach) {
        detachWindowListenersRef.current = null;
        detach();
      }
      clearAutoExpandTimer();
      stopEdgeAutoScroll();
    };
  }, [clearAutoExpandTimer, stopEdgeAutoScroll]);

  const handleKeyboardMove = useCallback(
    (id: string, direction: PointerDndDirection): boolean => {
      const cfg = latestRef.current;
      if (cfg.disabled) return false;

      const payload = computeKeyboardReorder({
        id,
        direction,
        items: cfg.items,
        getId: cfg.getId,
        getGroupId: cfg.getGroupId,
        groupOrder: cfg.groupOrder,
        allowCrossGroup: cfg.allowCrossGroup,
        isGroupCollapsed: cfg.isGroupCollapsed,
        onHoverCollapsedGroup: cfg.onHoverCollapsedGroup,
      });

      if (!payload) return false;
      announceMove(payload.activeId, payload.toGroupId, payload.toIndex);
      void cfg.onReorder(payload);
      return true;
    },
    [announceMove],
  );

  const getHandleProps = useCallback(
    (id: string): PointerDndHandleProps => ({
      disabled,
      'aria-roledescription': 'مقبض إعادة الترتيب',
      'aria-disabled': disabled,
      'data-dnd-handle': 'true',
      style: { touchAction: 'none' },
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        if (latestRef.current.disabled) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (sessionRef.current?.isDragging) return;
        if (sessionRef.current) cleanupSession();

        const item = itemById.get(id);
        if (!item) return;

        const fromGroupId = latestRef.current.getGroupId(item);
        const activeLabel = latestRef.current.getLabel
          ? latestRef.current.getLabel(item)
          : '';

        event.stopPropagation();

        const targetEl = event.currentTarget;
        try {
          targetEl.setPointerCapture(event.pointerId);
        } catch {
          // ignore if capture unsupported
        }

        lastPointerYRef.current = event.clientY;
        const isTouch = event.pointerType === 'touch';
        const session: PendingSession = {
          activeId: id,
          activeLabel,
          fromGroupId,
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          startX: event.clientX,
          startY: event.clientY,
          isDragging: false,
          touchReady: !isTouch,
          touchHoldTimer: null,
          captureEl: targetEl,
        };
        if (isTouch) {
          session.touchHoldTimer = setTimeout(() => {
            if (sessionRef.current === session) {
              session.touchHoldTimer = null;
              session.touchReady = true;
            }
          }, TOUCH_HOLD_DELAY_MS);
        }
        sessionRef.current = session;
        attachWindowListeners();
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
        if (latestRef.current.disabled) return;
        if (event.altKey && !event.ctrlKey && !event.metaKey) {
          if (event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            handleKeyboardMove(id, 'up');
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            event.stopPropagation();
            handleKeyboardMove(id, 'down');
          }
        }
      },
    }),
    [attachWindowListeners, cleanupSession, disabled, handleKeyboardMove, itemById],
  );

  const getItemProps = useCallback(
    (id: string): PointerDndItemProps => {
      let refCb = itemRefCallbacksRef.current.get(id);
      if (!refCb) {
        refCb = (el: HTMLElement | null) => {
          if (el) {
            itemElementsRef.current.set(id, el);
          } else {
            itemElementsRef.current.delete(id);
          }
        };
        itemRefCallbacksRef.current.set(id, refCb);
      }

      const item = itemById.get(id);
      const groupId = item ? getGroupId(item) : '';
      const isDraggingThis = dragState.isDragging && dragState.activeId === id;
      const dropPosForThis =
        dragState.isDragging &&
        dragState.overItemId === id &&
        dragState.activeId !== id &&
        (dragState.dropPosition === 'before' ||
          dragState.dropPosition === 'after')
          ? dragState.dropPosition
          : undefined;

      return {
        ref: refCb,
        'data-dnd-item-id': id,
        'data-dnd-group-id': groupId,
        ...(isDraggingThis ? { 'data-dnd-dragging': 'true' as const } : {}),
        ...(dropPosForThis ? { 'data-dnd-drop-position': dropPosForThis } : {}),
      };
    },
    [dragState, getGroupId, itemById],
  );

  const getGroupDropProps = useCallback(
    (groupId: string): PointerDndGroupDropProps => {
      let refCb = groupRefCallbacksRef.current.get(groupId);
      if (!refCb) {
        refCb = (el: HTMLElement | null) => {
          if (el) {
            groupElementsRef.current.set(groupId, el);
          } else {
            groupElementsRef.current.delete(groupId);
          }
        };
        groupRefCallbacksRef.current.set(groupId, refCb);
      }

      const isOverGroup =
        dragState.isDragging && dragState.overGroupId === groupId;

      return {
        ref: refCb,
        'data-dnd-group-drop': groupId,
        ...(isOverGroup ? { 'data-dnd-group-over': 'true' as const } : {}),
      };
    },
    [dragState],
  );

  return {
    dragState,
    getHandleProps,
    getItemProps,
    getGroupDropProps,
    handleKeyboardMove,
    liveAnnouncement,
  };
}
