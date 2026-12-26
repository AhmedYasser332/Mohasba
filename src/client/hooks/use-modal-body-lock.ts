'use client';

import { useEffect, useRef } from 'react';

interface ModalStackEntry {
  id: symbol;
  getOnEscape: () => (() => void) | undefined;
}

const modalStack: ModalStackEntry[] = [];
let savedBodyOverflow: string | null = null;
let keydownBound = false;

function handleGlobalModalKeyDown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  const top = modalStack[modalStack.length - 1];
  if (!top) return;
  const handler = top.getOnEscape();
  if (handler) {
    e.preventDefault();
    e.stopPropagation();
    handler();
  }
}

function attachGlobalKeydown() {
  if (keydownBound || typeof window === 'undefined') return;
  window.addEventListener('keydown', handleGlobalModalKeyDown);
  keydownBound = true;
}

function detachGlobalKeydown() {
  if (!keydownBound || typeof window === 'undefined') return;
  window.removeEventListener('keydown', handleGlobalModalKeyDown);
  keydownBound = false;
}

/**
 * Coordinates LIFO Escape handling and body scroll locking across stacked modals.
 * - Keeps `onEscape` in a ref so parent re-renders never reorder `modalStack`
 *   or flicker `document.body.style.overflow`.
 * - Restores the pre-existing `document.body.style.overflow` when the last modal closes.
 */
export function useModalBodyLock(active: boolean, onEscape?: () => void) {
  const onEscapeRef = useRef(onEscape);
  useEffect(() => {
    onEscapeRef.current = onEscape;
  });

  useEffect(() => {
    if (!active || typeof document === 'undefined') return;

    const id = Symbol('modal');
    if (modalStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      attachGlobalKeydown();
    }
    modalStack.push({
      id,
      getOnEscape: () => onEscapeRef.current,
    });

    return () => {
      const idx = modalStack.findIndex((entry) => entry.id === id);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
      if (modalStack.length === 0) {
        document.body.style.overflow = savedBodyOverflow ?? '';
        savedBodyOverflow = null;
        detachGlobalKeydown();
      }
    };
  }, [active]);
}
