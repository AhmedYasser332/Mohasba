'use client';

import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  formatShortcutKeycaps,
  isShortcutCustomized,
  resolveEffectiveShortcuts,
  type KeyboardShortcutsMap,
  type KnownShortcutActionId,
} from '@/domain';
import { useKeyboardShortcuts } from '../store/mohasba-provider';

type TooltipChildProps = React.HTMLAttributes<HTMLElement> & {
  ref?: React.Ref<HTMLElement>;
  disabled?: boolean;
};

export type TooltipPlacement = 'bottom' | 'top' | 'inline-end' | 'inline-start';

export interface TooltipProps {
  content: string;
  description?: string;
  shortcut?: string | readonly string[];
  shortcutId?: KnownShortcutActionId;
  placement?: TooltipPlacement;
  children: React.ReactElement<TooltipChildProps>;
  disabled?: boolean;
}

interface TooltipCoords {
  top: number;
  left: number;
  ready: boolean;
}

const VIEWPORT_MARGIN = 8;
const GAP_PX = 8;
/**
 * Industry-standard hover timing (Radix UI 700ms / macOS HIG 700ms / VS Code 500–700ms / Floating UI restMs):
 * - Cold open requires the pointer to rest for 650ms so casual mouse sweeps never trigger unsolicited popups.
 * - Warm open uses a brief 180ms grace (only if the previous tooltip stayed open >= 250ms) instead of 0ms flashing.
 * - Close is immediate (0ms) with pointer-events: none so non-interactive tooltips can never trap or block clicks.
 */
const OPEN_DELAY_COLD_MS = 650;
const OPEN_DELAY_WARM_MS = 180;
const WARM_WINDOW_MS = 250;
const MIN_OPEN_TO_WARM_MS = 250;
const MOVE_RESET_THRESHOLD_PX = 4;

let lastTooltipClosedAt = 0;
let activeTooltip: { id: string; close: () => void } | null = null;

const FOCUS_NAV_KEYS = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]);
const FOCUS_NAV_MODALITY_WINDOW_MS = 250;
let lastKeyboardNavAt = 0;
let pointerModalityActive = false;
let modalityListenerCount = 0;

function onDocumentKeyDownForModality(e: KeyboardEvent): void {
  if (FOCUS_NAV_KEYS.has(e.key)) {
    lastKeyboardNavAt = Date.now();
    pointerModalityActive = false;
  }
}

function onDocumentPointerDownForModality(): void {
  pointerModalityActive = true;
  lastKeyboardNavAt = 0;
}

function retainTooltipModalityListeners(): () => void {
  if (typeof document === 'undefined') return () => {};
  if (modalityListenerCount === 0) {
    document.addEventListener('keydown', onDocumentKeyDownForModality, {
      capture: true,
      passive: true,
    });
    document.addEventListener(
      'pointerdown',
      onDocumentPointerDownForModality,
      { capture: true, passive: true },
    );
  }
  modalityListenerCount += 1;
  return () => {
    modalityListenerCount = Math.max(0, modalityListenerCount - 1);
    if (modalityListenerCount === 0) {
      document.removeEventListener('keydown', onDocumentKeyDownForModality, true);
      document.removeEventListener(
        'pointerdown',
        onDocumentPointerDownForModality,
        true,
      );
    }
  };
}

/**
 * Pure check deciding whether a focus event came from recent keyboard focus navigation
 * rather than programmatic mount/modal focus (`dialog.showModal()`) or pointer clicks.
 */
export function isKeyboardFocusModalityActive(
  nowMs: number,
  keyboardNavAt: number,
  pointerActive: boolean,
): boolean {
  if (pointerActive || keyboardNavAt <= 0) return false;
  return nowMs - keyboardNavAt <= FOCUS_NAV_MODALITY_WINDOW_MS;
}

function shouldOpenTooltipOnFocus(target: HTMLElement): boolean {
  if (
    !isKeyboardFocusModalityActive(
      Date.now(),
      lastKeyboardNavAt,
      pointerModalityActive,
    )
  ) {
    return false;
  }
  try {
    return target.matches(':focus-visible');
  } catch {
    return true;
  }
}

function subscribeNoop() {
  return () => {};
}

function getClientTrue() {
  return true;
}

function getServerFalse() {
  return false;
}

function assignRef(
  ref: React.Ref<HTMLElement> | undefined,
  node: HTMLElement | null,
) {
  if (!ref) return;
  if (typeof ref === 'function') {
    ref(node);
  } else {
    (ref as React.MutableRefObject<HTMLElement | null>).current = node;
  }
}

function useOptionalKeyboardShortcuts(): KeyboardShortcutsMap | undefined {
  return useKeyboardShortcuts();
}

function parseExplicitShortcut(
  shortcut: string | readonly string[] | undefined,
): string[] {
  if (!shortcut) return [];
  if (Array.isArray(shortcut)) {
    return shortcut.map((s) => String(s).trim()).filter(Boolean);
  }
  const trimmed = String(shortcut).trim();
  if (!trimmed) return [];
  return trimmed
    .split(/\s+\+\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function resolvePortalTarget(trigger: HTMLElement | null): HTMLElement {
  const openDialog = trigger?.closest('dialog[open]');
  if (openDialog instanceof HTMLElement) {
    return openDialog;
  }
  return document.body;
}

function isTriggerInHorizontalRow(trigger: HTMLElement | null): boolean {
  let parent = trigger?.parentElement ?? null;
  while (parent) {
    const style = window.getComputedStyle(parent);
    if (style.display === 'contents') {
      parent = parent.parentElement;
      continue;
    }
    return (
      style.display.includes('flex') &&
      style.flexDirection.startsWith('row')
    );
  }
  return false;
}

function resolveEffectivePlacement(
  placement: TooltipPlacement,
  trigger: HTMLElement | null,
): TooltipPlacement {
  if (
    (placement === 'inline-end' || placement === 'inline-start') &&
    isTriggerInHorizontalRow(trigger)
  ) {
    return 'bottom';
  }
  return placement;
}

export function computeTooltipCoords(
  triggerRect: DOMRect,
  tipRect: DOMRect,
  viewportW: number,
  viewportH: number,
  placement: TooltipPlacement = 'bottom',
  isRtl = true,
): TooltipCoords {
  const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(min, value), Math.max(min, max));

  const placeVertical = (preferred: 'bottom' | 'top'): TooltipCoords => {
    const left = clamp(
      triggerRect.left + triggerRect.width / 2 - tipRect.width / 2,
      VIEWPORT_MARGIN,
      viewportW - tipRect.width - VIEWPORT_MARGIN,
    );

    const belowTop = triggerRect.bottom + GAP_PX;
    const aboveTop = triggerRect.top - tipRect.height - GAP_PX;
    const fitsBelow = belowTop + tipRect.height <= viewportH - VIEWPORT_MARGIN;
    const fitsAbove = aboveTop >= VIEWPORT_MARGIN;

    let top: number;
    if (preferred === 'top') {
      if (fitsAbove) {
        top = aboveTop;
      } else if (fitsBelow) {
        top = belowTop;
      } else {
        top = clamp(aboveTop, VIEWPORT_MARGIN, viewportH - tipRect.height - VIEWPORT_MARGIN);
      }
    } else if (fitsBelow) {
      top = belowTop;
    } else if (fitsAbove) {
      top = aboveTop;
    } else {
      top = clamp(belowTop, VIEWPORT_MARGIN, viewportH - tipRect.height - VIEWPORT_MARGIN);
    }

    return {
      top: Math.round(top),
      left: Math.round(left),
      ready: true,
    };
  };

  if (placement === 'inline-end' || placement === 'inline-start') {
    // In RTL, inline-end is to the left of the trigger; in LTR, to the right.
    const preferLeft =
      (placement === 'inline-end' && isRtl) ||
      (placement === 'inline-start' && !isRtl);
    const leftCandidate = triggerRect.left - tipRect.width - GAP_PX;
    const rightCandidate = triggerRect.right + GAP_PX;
    const fitsLeft = leftCandidate >= VIEWPORT_MARGIN;
    const fitsRight = rightCandidate + tipRect.width <= viewportW - VIEWPORT_MARGIN;

    let chosenLeft: number | null = null;
    if (preferLeft) {
      if (fitsLeft) chosenLeft = leftCandidate;
      else if (fitsRight) chosenLeft = rightCandidate;
    } else if (fitsRight) {
      chosenLeft = rightCandidate;
    } else if (fitsLeft) {
      chosenLeft = leftCandidate;
    }

    if (chosenLeft !== null) {
      const top = clamp(
        triggerRect.top + triggerRect.height / 2 - tipRect.height / 2,
        VIEWPORT_MARGIN,
        viewportH - tipRect.height - VIEWPORT_MARGIN,
      );
      return {
        top: Math.round(top),
        left: Math.round(chosenLeft),
        ready: true,
      };
    }

    return placeVertical('bottom');
  }

  return placeVertical(placement);
}

/**
 * Enterprise-grade non-blocking React Portal tooltip with pointer-rest hover intent,
 * logical RTL side placement, dynamic shortcut binding lookup, native <dialog> Top Layer
 * portal support, disabled-child focus wrapper, and instant dismiss on leave/click/Escape.
 */
export function Tooltip({
  content,
  description,
  shortcut,
  shortcutId,
  placement = 'bottom',
  children,
  disabled = false,
}: TooltipProps) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const openedAtRef = useRef(0);
  const isTouchRef = useRef(false);
  const isOpenRef = useRef(false);

  const keyboardShortcuts = useOptionalKeyboardShortcuts();

  const { keycaps, isCustomized } = useMemo(() => {
    if (shortcutId) {
      const effective = resolveEffectiveShortcuts(keyboardShortcuts);
      return {
        keycaps: formatShortcutKeycaps(effective[shortcutId]),
        isCustomized: isShortcutCustomized(shortcutId, keyboardShortcuts),
      };
    }
    return {
      keycaps: parseExplicitShortcut(shortcut),
      isCustomized: false,
    };
  }, [keyboardShortcuts, shortcut, shortcutId]);

  const mounted = useSyncExternalStore(
    subscribeNoop,
    getClientTrue,
    getServerFalse,
  );
  const [open, setOpen] = useState(false);
  const [prevDisabled, setPrevDisabled] = useState(disabled);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [coords, setCoords] = useState<TooltipCoords>({
    top: -9999,
    left: -9999,
    ready: false,
  });

  if (disabled !== prevDisabled) {
    setPrevDisabled(disabled);
    if (disabled && open) {
      setOpen(false);
    }
  }

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const closeImmediately = useCallback(() => {
    clearOpenTimer();
    lastPointerRef.current = null;
    if (isOpenRef.current) {
      if (Date.now() - openedAtRef.current >= MIN_OPEN_TO_WARM_MS) {
        lastTooltipClosedAt = Date.now();
      }
      isOpenRef.current = false;
    }
    if (activeTooltip?.id === tooltipId) {
      activeTooltip = null;
    }
    setOpen(false);
  }, [clearOpenTimer, tooltipId]);

  useEffect(() => {
    if (disabled) {
      clearOpenTimer();
      lastPointerRef.current = null;
      isOpenRef.current = false;
      if (activeTooltip?.id === tooltipId) {
        activeTooltip = null;
      }
    }
  }, [clearOpenTimer, disabled, tooltipId]);

  useEffect(() => {
    const releaseModality = retainTooltipModalityListeners();
    return () => {
      releaseModality();
      clearOpenTimer();
      if (activeTooltip?.id === tooltipId) {
        activeTooltip = null;
      }
    };
  }, [clearOpenTimer, tooltipId]);

  const openNow = useCallback(
    (target?: HTMLElement | null) => {
      if (disabled || !content.trim() || isTouchRef.current) return;
      const resolvedTrigger = target ?? triggerRef.current;
      if (target) {
        triggerRef.current = target;
      }
      clearOpenTimer();
      if (activeTooltip && activeTooltip.id !== tooltipId) {
        activeTooltip.close();
      }
      activeTooltip = { id: tooltipId, close: closeImmediately };
      isOpenRef.current = true;
      openedAtRef.current = Date.now();
      setPortalTarget(resolvePortalTarget(resolvedTrigger));
      setCoords((prev) => ({ ...prev, ready: false }));
      setOpen(true);
    },
    [
      clearOpenTimer,
      closeImmediately,
      content,
      disabled,
      tooltipId,
    ],
  );

  const scheduleOpen = useCallback(
    (target?: HTMLElement | null) => {
      if (disabled || !content.trim() || isTouchRef.current) return;
      if (target) {
        triggerRef.current = target;
      }
      if (isOpenRef.current) return;

      const isWarm = Date.now() - lastTooltipClosedAt <= WARM_WINDOW_MS;
      const delayMs = isWarm ? OPEN_DELAY_WARM_MS : OPEN_DELAY_COLD_MS;

      clearOpenTimer();
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = null;
        openNow(target);
      }, delayMs);
    },
    [clearOpenTimer, content, disabled, openNow],
  );

  const handlePointerMoveRest = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (isTouchRef.current || isOpenRef.current || !openTimerRef.current) {
        return;
      }
      const prev = lastPointerRef.current;
      if (!prev) {
        lastPointerRef.current = { x: e.clientX, y: e.clientY };
        return;
      }
      const dist = Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
      if (dist >= MOVE_RESET_THRESHOLD_PX) {
        lastPointerRef.current = { x: e.clientX, y: e.clientY };
        scheduleOpen(e.currentTarget);
      }
    },
    [scheduleOpen],
  );

  const trimmedDescription = description?.trim() ?? '';
  const effectiveOpen = open && !disabled && content.trim().length > 0;
  const keycapsSignature = keycaps.join('+');

  useLayoutEffect(() => {
    if (!effectiveOpen || !triggerRef.current || !tipRef.current) return;

    const updatePosition = () => {
      if (!triggerRef.current || !tipRef.current) return;
      const triggerRect = triggerRef.current.getBoundingClientRect();
      const tipRect = tipRef.current.getBoundingClientRect();
      const isRtl =
        window.getComputedStyle(document.documentElement).direction !== 'ltr';
      const resolvedPlacement = resolveEffectivePlacement(
        placement,
        triggerRef.current,
      );
      setCoords(
        computeTooltipCoords(
          triggerRect,
          tipRect,
          window.innerWidth,
          window.innerHeight,
          resolvedPlacement,
          isRtl,
        ),
      );
    };

    updatePosition();

    const handleScrollOrResize = () => {
      closeImmediately();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeImmediately();
      }
    };

    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [
    closeImmediately,
    content,
    effectiveOpen,
    isCustomized,
    keycapsSignature,
    placement,
    trimmedDescription,
  ]);

  const childProps = children.props;
  const existingDescribedBy = childProps['aria-describedby'];
  const mergedDescribedBy = effectiveOpen
    ? existingDescribedBy
      ? `${existingDescribedBy} ${tooltipId}`
      : tooltipId
    : existingDescribedBy;

  const isChildDisabled = Boolean(childProps.disabled);
  const isBlockControl =
    children.type === 'select' ||
    children.type === 'input' ||
    children.type === 'textarea';

  const triggerNode =
    isChildDisabled && !disabled ? (
      <span
        ref={(node: HTMLSpanElement | null) => {
          triggerRef.current = node;
        }}
        tabIndex={0}
        className={`portal-tooltip-disabled-wrap${isBlockControl ? ' is-block' : ''}`}
        aria-describedby={mergedDescribedBy}
        onPointerDown={(e) => {
          isTouchRef.current = e.pointerType === 'touch';
          closeImmediately();
        }}
        onPointerEnter={(e) => {
          isTouchRef.current = e.pointerType === 'touch';
          if (isTouchRef.current) {
            closeImmediately();
          }
        }}
        onMouseEnter={(e) => {
          lastPointerRef.current = { x: e.clientX, y: e.clientY };
          scheduleOpen(e.currentTarget);
        }}
        onMouseMove={(e) => {
          handlePointerMoveRest(e);
        }}
        onMouseLeave={() => {
          closeImmediately();
        }}
        onFocus={(e) => {
          if (!isTouchRef.current && shouldOpenTooltipOnFocus(e.currentTarget)) {
            openNow(e.currentTarget);
          }
        }}
        onBlur={() => {
          closeImmediately();
        }}
        onClick={() => {
          closeImmediately();
        }}
      >
        {children}
      </span>
    ) : (
      React.cloneElement(children, {
        ref: (node: HTMLElement | null) => {
          triggerRef.current = node;
          assignRef(childProps.ref, node);
        },
        'aria-describedby': mergedDescribedBy,
        onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
          isTouchRef.current = e.pointerType === 'touch';
          closeImmediately();
          childProps.onPointerDown?.(e);
        },
        onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
          isTouchRef.current = e.pointerType === 'touch';
          if (isTouchRef.current) {
            closeImmediately();
          }
          childProps.onPointerEnter?.(e);
        },
        onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
          lastPointerRef.current = { x: e.clientX, y: e.clientY };
          scheduleOpen(e.currentTarget);
          childProps.onMouseEnter?.(e);
        },
        onMouseMove: (e: React.MouseEvent<HTMLElement>) => {
          handlePointerMoveRest(e);
          childProps.onMouseMove?.(e);
        },
        onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
          closeImmediately();
          childProps.onMouseLeave?.(e);
        },
        onFocus: (e: React.FocusEvent<HTMLElement>) => {
          if (!isTouchRef.current && shouldOpenTooltipOnFocus(e.currentTarget)) {
            openNow(e.currentTarget);
          }
          childProps.onFocus?.(e);
        },
        onBlur: (e: React.FocusEvent<HTMLElement>) => {
          closeImmediately();
          childProps.onBlur?.(e);
        },
        onClick: (e: React.MouseEvent<HTMLElement>) => {
          closeImmediately();
          childProps.onClick?.(e);
        },
      })
    );

  const effectivePortalTarget =
    mounted && effectiveOpen
      ? (portalTarget && portalTarget.isConnected ? portalTarget : document.body)
      : null;

  return (
    <>
      {triggerNode}
      {effectivePortalTarget &&
        createPortal(
          <div
            ref={tipRef}
            id={tooltipId}
            role="tooltip"
            className={`portal-tooltip ${coords.ready ? 'is-ready' : ''} ${trimmedDescription ? 'has-description' : ''}`}
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
            }}
          >
            <div className="portal-tooltip-header">
              <span className="portal-tooltip-text">{content}</span>
              {keycaps.length > 0 && (
                <span className="portal-tooltip-keys" dir="ltr">
                  {keycaps.map((cap, idx) => (
                    <React.Fragment key={`${cap}-${idx}`}>
                      {idx > 0 && (
                        <span
                          className="portal-tooltip-plus"
                          aria-hidden="true"
                        >
                          +
                        </span>
                      )}
                      <kbd className="portal-tooltip-kbd nums">{cap}</kbd>
                    </React.Fragment>
                  ))}
                </span>
              )}
              {isCustomized && (
                <span className="portal-tooltip-custom-tag">مخصص</span>
              )}
            </div>
            {trimmedDescription && (
              <span className="portal-tooltip-desc">{trimmedDescription}</span>
            )}
          </div>,
          effectivePortalTarget,
        )}
    </>
  );
}
