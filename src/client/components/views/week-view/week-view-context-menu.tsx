'use client';

import React from 'react';
import {
  IconArrowDown,
  IconCheck,
  IconClipboard,
  IconCopy,
  IconCross,
  IconDash,
  IconQadaa,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import type {
  ClipboardCellSnapshot,
  ContextMenuState,
  GridRect,
} from './week-view-utils';

interface WeekViewContextMenuProps {
  contextMenuRef: React.RefObject<HTMLDivElement | null>;
  contextMenu: ContextMenuState | null;
  selectedCellCount: number;
  selectedHasPercentageEligible: boolean;
  selectedHasQadaaEligible: boolean;
  hasClipboard: boolean;
  selectedRect: GridRect | null;
  onClose: () => void;
  onApplyState: (
    snapshot: ClipboardCellSnapshot,
    actionNameAr: string,
  ) => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onFillDown: () => void;
}

export function WeekViewContextMenu({
  contextMenuRef,
  contextMenu,
  selectedCellCount,
  selectedHasPercentageEligible,
  selectedHasQadaaEligible,
  hasClipboard,
  selectedRect,
  onClose,
  onApplyState,
  onCopy,
  onCut,
  onPaste,
  onFillDown,
}: WeekViewContextMenuProps) {
  if (!contextMenu || selectedCellCount < 2) return null;

  return (
    <div
      ref={contextMenuRef}
      role="menu"
      aria-label="إجراءات التحديد المتعدد"
      className="week-context-menu"
      data-testid="week-context-menu"
      style={{
        left: `${Math.max(8, contextMenu.x - 212)}px`,
        top: `${Math.max(8, contextMenu.y)}px`,
      }}
      onKeyDown={(e) => {
        const items = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>(
            '[role="menuitem"]',
          ),
        );
        if (items.length === 0) return;
        const currentIdx = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          items[(currentIdx + 1 + items.length) % items.length]?.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          items[(currentIdx - 1 + items.length) % items.length]?.focus();
        } else if (e.key === 'Home') {
          e.preventDefault();
          items[0]?.focus();
        } else if (e.key === 'End') {
          e.preventDefault();
          items[items.length - 1]?.focus();
        }
      }}
    >
      <button
        type="button"
        role="menuitem"
        className="week-context-menu-item is-done"
        onClick={() => {
          onClose();
          onApplyState({ kind: 'DONE', percentValue: null }, 'تم تحديد تم للكل');
        }}
      >
        <span className="week-context-menu-item-label">
          <IconCheck size="sm" />
          <span>تم للكل</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="week-context-menu-item is-missed"
        onClick={() => {
          onClose();
          onApplyState(
            { kind: 'MISSED', percentValue: null },
            'تم تحديد فات للكل',
          );
        }}
      >
        <span className="week-context-menu-item-label">
          <IconCross size="sm" />
          <span>فات للكل</span>
        </span>
      </button>

      {selectedHasPercentageEligible && (
        <button
          type="button"
          role="menuitem"
          className="week-context-menu-item"
          onClick={() => {
            onClose();
            onApplyState({ kind: 'PERCENT', percentValue: 50 }, 'تم تحديد 50%');
          }}
        >
          <span className="week-context-menu-item-label nums">
            <span>50% للكل</span>
          </span>
        </button>
      )}

      {selectedHasQadaaEligible && (
        <button
          type="button"
          role="menuitem"
          className="week-context-menu-item"
          onClick={() => {
            onClose();
            onApplyState(
              { kind: 'QADAA_DONE', percentValue: null },
              'تم تسجيل القضاء',
            );
          }}
        >
          <span className="week-context-menu-item-label">
            <IconQadaa size="sm" />
            <span>قضاء للكل</span>
          </span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        className="week-context-menu-item"
        onClick={() => {
          onClose();
          onApplyState({ kind: 'DISABLED', percentValue: null }, 'تم تعطيل');
        }}
      >
        <span className="week-context-menu-item-label">
          <IconDash size="sm" />
          <span>تعطيل للكل</span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        className="week-context-menu-item"
        onClick={() => {
          onClose();
          onApplyState({ kind: 'EMPTY', percentValue: null }, 'تم مسح الحالات');
        }}
      >
        <span className="week-context-menu-item-label">
          <span>مسح الخلايا</span>
        </span>
      </button>

      <div role="separator" className="week-context-menu-divider" />

      <button
        type="button"
        role="menuitem"
        className="week-context-menu-item"
        onClick={() => {
          onClose();
          onCopy();
        }}
      >
        <span className="week-context-menu-item-label">
          <IconCopy size="sm" />
          <span>نسخ</span>
        </span>
        <kbd className="week-context-menu-kbd" dir="ltr">
          Ctrl+C
        </kbd>
      </button>

      <button
        type="button"
        role="menuitem"
        className="week-context-menu-item"
        onClick={() => {
          onClose();
          onCut();
        }}
      >
        <span className="week-context-menu-item-label">
          <span>قص</span>
        </span>
        <kbd className="week-context-menu-kbd" dir="ltr">
          Ctrl+X
        </kbd>
      </button>

      {hasClipboard && (
        <button
          type="button"
          role="menuitem"
          className="week-context-menu-item"
          onClick={() => {
            onClose();
            onPaste();
          }}
        >
          <span className="week-context-menu-item-label">
            <IconClipboard size="sm" />
            <span>لصق</span>
          </span>
          <kbd className="week-context-menu-kbd" dir="ltr">
            Ctrl+V
          </kbd>
        </button>
      )}

      {selectedRect && selectedRect.r2 > selectedRect.r1 && (
        <Tooltip
          content="تعبئة لأسفل"
          description="ينسخ حالة الصف الأول المحدد ويكررها على الصفوف التي تحته"
          shortcut={['Ctrl', 'D']}
        >
          <button
            type="button"
            role="menuitem"
            className="week-context-menu-item"
            onClick={() => {
              onClose();
              onFillDown();
            }}
          >
            <span className="week-context-menu-item-label">
              <IconArrowDown size="sm" />
              <span>تعبئة لأسفل (من الصف الأول)</span>
            </span>
            <kbd className="week-context-menu-kbd" dir="ltr">
              Ctrl+D
            </kbd>
          </button>
        </Tooltip>
      )}
    </div>
  );
}
