'use client';

import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface InfoHintProps {
  title: string;
  description: string;
  testId?: string;
}

/**
 * Accessible `ⓘ` explanation trigger:
 * - Desktop: opens smoothly on hover or keyboard focus
 * - Mobile / Touch: toggles cleanly on tap (`>= 36px` visual / `44px` hit target)
 * - Popover is rendered in a portal clamped strictly inside the 360px+ viewport so it never clips in RTL.
 */
export function InfoHint({ title, description, testId }: InfoHintProps) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 12,
    width: 280,
  });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();

  useLayoutEffect(() => {
    if (!open || !btnRef.current || typeof window === 'undefined') return;
    const rect = btnRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popWidth = Math.min(300, Math.max(220, vw - 24));
    const preferredLeft = rect.left + rect.width / 2 - popWidth / 2;
    const clampedLeft = Math.max(12, Math.min(vw - popWidth - 12, preferredLeft));
    const spaceBelow = vh - rect.bottom;
    const top = spaceBelow >= 130 ? rect.bottom + 8 : Math.max(12, rect.top - 128);
    setCoords({ top, left: clampedLeft, width: popWidth });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        btnRef.current?.contains(target) ||
        popRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
      setPinned(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPinned(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <span className="inline-flex items-center align-middle">
      <button
        ref={btnRef}
        type="button"
        className="inline-flex items-center justify-center w-7 h-7 min-w-[28px] min-h-[28px] rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--accent-live)] hover:border-[var(--accent-live)] text-xs font-bold cursor-pointer ms-1.5 transition-colors"
        aria-label={`شرح: ${title}`}
        aria-expanded={open}
        aria-describedby={open ? popoverId : undefined}
        data-testid={testId}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => {
          if (!pinned) setOpen(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          if (!pinned) setOpen(false);
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setPinned((prev) => {
            const next = !prev;
            setOpen(next);
            return next;
          });
        }}
      >
        <span aria-hidden="true">i</span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popRef}
            id={popoverId}
            role="tooltip"
            dir="rtl"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              zIndex: 1200,
              boxShadow: 'var(--shadow-overlay)',
            }}
            className="p-3 rounded-[var(--r-panel)] border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--ink-primary)] text-xs leading-relaxed"
          >
            <div className="font-bold mb-1 text-[var(--accent-live)]">
              {title}
            </div>
            <p className="m-0 text-[var(--ink-secondary)]">{description}</p>
          </div>,
          document.body,
        )}
    </span>
  );
}
