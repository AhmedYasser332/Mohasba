'use client';

import React, { useEffect, useLayoutEffect, useRef } from 'react';

export interface EntityContextMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface EntityContextMenuProps {
  position: { x: number; y: number } | null;
  title?: string;
  items: readonly EntityContextMenuItem[];
  onClose: () => void;
}

export function EntityContextMenu({
  position,
  title,
  items,
  onClose,
}: EntityContextMenuProps): React.JSX.Element | null {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || !position) return;
    const margin = 8;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const preferredX =
      position.x - rect.width >= margin ? position.x - rect.width : position.x;
    const clampedX = Math.max(
      margin,
      Math.min(preferredX, vw - rect.width - margin),
    );
    const preferredY =
      position.y + rect.height <= vh - margin
        ? position.y
        : position.y - rect.height;
    const clampedY = Math.max(
      margin,
      Math.min(preferredY, vh - rect.height - margin),
    );
    el.style.left = `${clampedX}px`;
    el.style.top = `${clampedY}px`;
  }, [position, items.length, title]);

  useEffect(() => {
    if (!position) return;
    const firstEnabled = menuRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    );
    firstEnabled?.focus();

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return;
      }
      onCloseRef.current();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    const onScroll = () => onCloseRef.current();
    const onBlur = () => onCloseRef.current();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [position]);

  if (!position || items.length === 0) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={title ?? 'خيارات'}
      className="week-context-menu entity-context-menu"
      data-testid="entity-context-menu"
      style={{
        left: `${Math.max(8, position.x - 196)}px`,
        top: `${Math.max(8, position.y)}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        const enabledButtons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="menuitem"]:not(:disabled)',
          ),
        );
        if (enabledButtons.length === 0) return;
        const currentIdx = enabledButtons.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          const next = enabledButtons[(currentIdx + 1) % enabledButtons.length];
          next?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          const prev =
            enabledButtons[
              (currentIdx - 1 + enabledButtons.length) % enabledButtons.length
            ];
          prev?.focus();
        } else if (e.key === 'Home') {
          e.preventDefault();
          enabledButtons[0]?.focus();
        } else if (e.key === 'End') {
          e.preventDefault();
          enabledButtons[enabledButtons.length - 1]?.focus();
        } else if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      {title && <div className="entity-context-menu-title">{title}</div>}
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          className={`week-context-menu-item ${item.danger ? 'is-missed' : ''}`}
          data-testid={`entity-menu-item-${item.id}`}
          onClick={() => {
            if (item.disabled) return;
            onClose();
            item.onSelect();
          }}
        >
          <span className="week-context-menu-item-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}
