'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import type { PointerDragState } from './pointer-dnd-types';

/**
 * Compact portal floating drag ghost pill (zero wobble/tilt gimmicks, Al-Mizan Al-Ma'dani).
 */
export function PointerDragGhost({
  dragState,
}: {
  dragState: PointerDragState;
}) {
  if (
    !dragState.isDragging ||
    !dragState.activeLabel ||
    typeof document === 'undefined'
  ) {
    return null;
  }

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const clampedX = Math.max(96, Math.min(vw - 96, Math.round(dragState.pointerX)));
  const clampedY = Math.max(
    12,
    Math.min(vh - 48, Math.round(dragState.pointerY + 12)),
  );

  return createPortal(
    React.createElement(
      'div',
      {
        className: 'dnd-drag-ghost',
        role: 'presentation',
        'aria-hidden': 'true',
        style: {
          position: 'fixed',
          top: 0,
          left: 0,
          maxWidth: 'calc(100vw - 24px)',
          transform: `translate3d(${clampedX}px, ${clampedY}px, 0) translateX(-50%)`,
          willChange: 'transform',
          pointerEvents: 'none',
          zIndex: 80,
        },
      },
      dragState.activeLabel,
    ),
    document.body,
  );
}
