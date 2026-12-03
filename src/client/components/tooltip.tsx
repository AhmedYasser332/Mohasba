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
import { useMohasba } from '../store/mohasba-provider';

type TooltipChildProps = React.HTMLAttributes<HTMLElement> & {
  ref?: React.Ref<HTMLElement>;
  disabled?: boolean;
};

export interface TooltipProps {
  content: string;
  description?: string;
  shortcut?: string | readonly string[];
  shortcutId?: KnownShortcutActionId;
  children: React.ReactElement<TooltipChildProps>;
  disabled?: boolean;
}

interface TooltipCoords {
  top: number;
  left: number;
  ready: boolean;
}

const VIEWPORT_MARGIN = 8;
const GAP_PX = 6;
const OPEN_DELAY_COLD_MS = 240;
const WARM_WINDOW_MS = 450;
const HOVER_CLOSE_GRACE_MS = 100;

let lastTooltipClosedAt = 0;
let activeTooltip: { id: string; close: () => void } | null = null;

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
  try {
    return useMohasba().settings?.keyboard_shortcuts;
  } catch {
    return undefined;
  }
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

function computeTooltipCoords(
  triggerRect: DOMRect,
  tipRect: DOMRect,
  viewportW: number,
  viewportH: number,
): TooltipCoords {
  let left = triggerRect.left + triggerRect.width / 2 - tipRect.width / 2;
  const maxLeft = Math.max(
    VIEWPORT_MARGIN,
    viewportW - tipRect.width - VIEWPORT_MARGIN,
  );
  left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);

  let top = triggerRect.bottom + GAP_PX;
  if (top + tipRect.height > viewportH - VIEWPORT_MARGIN) {
    const flippedTop = triggerRect.top - tipRect.height - GAP_PX;
    if (flippedTop >= VIEWPORT_MARGIN) {
      top = flippedTop;
    } else {
      top = Math.max(
        VIEWPORT_MARGIN,
        viewportH - tipRect.height - VIEWPORT_MARGIN,
      );
    }
  }

  return {
    top: Math.round(top),
    left: Math.round(left),
    ready: true,
  };
}

/**
 * Enterprise-grade React Portal tooltip with warm-up delay, dynamic shortcut binding lookup,
 * native <dialog> Top Layer portal support, disabled-child focus wrapper,
 * RTL viewport clamping, and WCAG 1.4.13 compliance.
 */
export function Tooltip({
  content,
  description,
  shortcut,
  shortcutId,
  children,
  disabled = false,
}: TooltipProps) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeImmediately = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    if (isOpenRef.current) {
      lastTooltipClosedAt = Date.now();
      isOpenRef.current = false;
    }
    if (activeTooltip?.id === tooltipId) {
      activeTooltip = null;
    }
    setOpen(false);
  }, [clearCloseTimer, clearOpenTimer, tooltipId]);

  useEffect(() => {
    if (disabled) {
      clearOpenTimer();
      clearCloseTimer();
      isOpenRef.current = false;
      if (activeTooltip?.id === tooltipId) {
        activeTooltip = null;
      }
    }
  }, [clearCloseTimer, clearOpenTimer, disabled, tooltipId]);

  useEffect(() => {
    return () => {
      clearOpenTimer();
      clearCloseTimer();
      if (activeTooltip?.id === tooltipId) {
        activeTooltip = null;
      }
    };
  }, [clearCloseTimer, clearOpenTimer, tooltipId]);

  const openNow = useCallback(
    (target?: HTMLElement | null) => {
      if (disabled || !content.trim() || isTouchRef.current) return;
      const resolvedTrigger = target ?? triggerRef.current;
      if (target) {
        triggerRef.current = target;
      }
      clearOpenTimer();
      clearCloseTimer();
      if (activeTooltip && activeTooltip.id !== tooltipId) {
        activeTooltip.close();
      }
      activeTooltip = { id: tooltipId, close: closeImmediately };
      isOpenRef.current = true;
      setPortalTarget(resolvePortalTarget(resolvedTrigger));
      setCoords((prev) => ({ ...prev, ready: false }));
      setOpen(true);
    },
    [
      clearCloseTimer,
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
      clearCloseTimer();

      const isWarm = Date.now() - lastTooltipClosedAt <= WARM_WINDOW_MS;
      if (isWarm || isOpenRef.current) {
        openNow(target);
        return;
      }

      clearOpenTimer();
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = null;
        openNow(target);
      }, OPEN_DELAY_COLD_MS);
    },
    [clearCloseTimer, clearOpenTimer, content, disabled, openNow],
  );

  const scheduleClose = useCallback(() => {
    clearOpenTimer();
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      closeImmediately();
    }, HOVER_CLOSE_GRACE_MS);
  }, [clearCloseTimer, clearOpenTimer, closeImmediately]);

  const trimmedDescription = description?.trim() ?? '';
  const effectiveOpen = open && !disabled && content.trim().length > 0;
  const keycapsSignature = keycaps.join('+');

  useLayoutEffect(() => {
    if (!effectiveOpen || !triggerRef.current || !tipRef.current) return;

    const updatePosition = () => {
      if (!triggerRef.current || !tipRef.current) return;
      const triggerRect = triggerRef.current.getBoundingClientRect();
      const tipRect = tipRef.current.getBoundingClientRect();
      setCoords(
        computeTooltipCoords(
          triggerRect,
          tipRect,
          window.innerWidth,
          window.innerHeight,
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
          scheduleOpen(e.currentTarget);
        }}
        onMouseLeave={() => {
          scheduleClose();
        }}
        onFocus={(e) => {
          if (!isTouchRef.current) {
            let isFocusVisible = true;
            try {
              isFocusVisible = e.currentTarget.matches(':focus-visible');
            } catch {
              isFocusVisible = true;
            }
            if (isFocusVisible) {
              openNow(e.currentTarget);
            }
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
          scheduleOpen(e.currentTarget);
          childProps.onMouseEnter?.(e);
        },
        onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
          scheduleClose();
          childProps.onMouseLeave?.(e);
        },
        onFocus: (e: React.FocusEvent<HTMLElement>) => {
          if (!isTouchRef.current) {
            let isFocusVisible = true;
            try {
              isFocusVisible = e.currentTarget.matches(':focus-visible');
            } catch {
              isFocusVisible = true;
            }
            if (isFocusVisible) {
              openNow(e.currentTarget);
            }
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
            onMouseEnter={clearCloseTimer}
            onMouseLeave={scheduleClose}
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
