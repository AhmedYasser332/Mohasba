'use client';

import React, { useCallback, useEffect, useRef } from 'react';

export interface AppDialogProps {
  open: boolean;
  onRequestClose: () => void;
  /** Called when the browser closes the native <dialog> directly (e.g. repeated Esc). Defaults to onRequestClose. */
  onNativeClose?: () => void;
  /** When false, Esc and outside-backdrop dismissal are blocked (e.g. while an async save/reset is busy). */
  canDismiss?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  className?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'data-testid'?: string;
  children: React.ReactNode;
}

/**
 * Thin wrapper around native <dialog> + showModal() that centralizes:
 * - React `open` state synchronization (including `onClose` for Chromium repeated-Esc)
 * - Pointer-rect bounds outside dismissal (prevents text-selection drag from closing)
 * - Optional dismissal lock (`canDismiss`) and initial focus target
 */
/**
 * Schedules focus restoration to the element focused prior to opening an AppDialog.
 * Skips when another modal is open, focus already moved intentionally elsewhere,
 * or the trigger element was disconnected/disabled.
 */
export function canRestoreDialogFocusTarget(
  target: HTMLElement | null,
  activeElement: Element | null,
  hasOpenDialog: boolean,
): target is HTMLElement {
  if (!target || !target.isConnected || hasOpenDialog) return false;
  if ('disabled' in target && Boolean((target as HTMLButtonElement).disabled)) {
    return false;
  }
  if (
    activeElement &&
    activeElement !== document.body &&
    activeElement !== document.documentElement &&
    activeElement !== target
  ) {
    return false;
  }
  return true;
}

function scheduleRestorePreviousFocus(
  previousFocusRef: React.MutableRefObject<HTMLElement | null>,
): void {
  const target = previousFocusRef.current;
  previousFocusRef.current = null;
  if (!target || typeof queueMicrotask !== 'function') return;
  queueMicrotask(() => {
    const hasOpenDialog = Boolean(document.querySelector('dialog[open]'));
    if (canRestoreDialogFocusTarget(target, document.activeElement, hasOpenDialog)) {
      target.focus({ preventScroll: true });
    }
  });
}

export const AppDialog = React.forwardRef<HTMLDialogElement, AppDialogProps>(
  function AppDialog(
    {
      open,
      onRequestClose,
      onNativeClose,
      canDismiss = true,
      initialFocusRef,
      className = 'app-dialog',
      'aria-labelledby': ariaLabelledBy,
      'aria-describedby': ariaDescribedBy,
      'data-testid': dataTestId,
      children,
    },
    forwardedRef,
  ) {
    const dialogRef = useRef<HTMLDialogElement | null>(null);
    const pointerDownOutsideRef = useRef(false);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const unmountingRef = useRef(false);

    const setRefs = useCallback(
      (node: HTMLDialogElement | null) => {
        dialogRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    useEffect(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      pointerDownOutsideRef.current = false;
      if (open) {
        if (!dialog.open) {
          const activeEl = document.activeElement;
          if (
            activeEl instanceof HTMLElement &&
            activeEl !== document.body &&
            activeEl !== document.documentElement &&
            !dialog.contains(activeEl)
          ) {
            previousFocusRef.current = activeEl;
          }
          dialog.showModal();
        }
        initialFocusRef?.current?.focus();
      } else {
        if (dialog.open) {
          dialog.close();
        }
        scheduleRestorePreviousFocus(previousFocusRef);
      }
    }, [open, initialFocusRef]);

    useEffect(() => {
      unmountingRef.current = false;
      return () => {
        unmountingRef.current = true;
        const dialog = dialogRef.current;
        if (dialog?.open) {
          try {
            dialog.close();
          } catch {
            // ignore if already closed or detached
          }
        }
        scheduleRestorePreviousFocus(previousFocusRef);
      };
    }, []);

    const isInTooltip = (target: EventTarget | null): boolean =>
      target instanceof Element && target.closest('.portal-tooltip') !== null;

    const isOutsideDialog = (
      e: React.PointerEvent<HTMLDialogElement>,
    ): boolean => {
      if (isInTooltip(e.target)) return false;
      const dialog = dialogRef.current;
      if (!dialog) return false;
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    return (
      <dialog
        ref={setRefs}
        className={className}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        data-testid={dataTestId}
        onCancel={(e) => {
          e.preventDefault();
          if (canDismiss) {
            onRequestClose();
          }
        }}
        onPointerDown={(e) => {
          pointerDownOutsideRef.current = isOutsideDialog(e);
        }}
        onPointerCancel={() => {
          pointerDownOutsideRef.current = false;
        }}
        onPointerUp={(e) => {
          const startedOutside = pointerDownOutsideRef.current;
          pointerDownOutsideRef.current = false;
          if (
            startedOutside &&
            !isInTooltip(e.target) &&
            isOutsideDialog(e) &&
            canDismiss
          ) {
            onRequestClose();
          }
        }}
        onClose={(e) => {
          if (open && !canDismiss) {
            // Neutralize Chromium repeated-Esc dismissal of mandatory non-dismissible modals (REL-P3-03)
            const el = e.currentTarget;
            if (!el.open) {
              try {
                el.showModal();
              } catch {
                // ignore if unmounted or already modal
              }
            }
            return;
          }
          if (open && canDismiss && !unmountingRef.current) {
            (onNativeClose ?? onRequestClose)();
          }
        }}
      >
        {children}
      </dialog>
    );
  },
);
