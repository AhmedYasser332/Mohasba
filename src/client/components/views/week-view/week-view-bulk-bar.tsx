'use client';

import React from 'react';
import {
  IconCheck,
  IconClipboard,
  IconCopy,
  IconCross,
  IconDash,
  IconQadaa,
  IconX,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import {
  formatArabicCells,
  type ClipboardCellSnapshot,
} from './week-view-utils';

interface WeekViewBulkBarProps {
  bulkBarRef: React.RefObject<HTMLDivElement | null>;
  selectedCellCount: number;
  selectedHasPercentageEligible: boolean;
  selectedHasQadaaEligible: boolean;
  hasClipboard: boolean;
  onApplyState: (
    snapshot: ClipboardCellSnapshot,
    actionNameAr: string,
  ) => void;
  onCopy: () => void;
  onPaste: () => void;
  onClearSelection: () => void;
}

export function WeekViewBulkBar({
  bulkBarRef,
  selectedCellCount,
  selectedHasPercentageEligible,
  selectedHasQadaaEligible,
  hasClipboard,
  onApplyState,
  onCopy,
  onPaste,
  onClearSelection,
}: WeekViewBulkBarProps) {
  if (selectedCellCount < 2) return null;

  return (
    <div className="week-bulk-bar-wrap">
      <div
        ref={bulkBarRef}
        className="week-bulk-bar"
        role="toolbar"
        aria-label="إجراءات التحديد المتعدد"
        data-testid="week-bulk-bar"
      >
        <span className="week-bulk-count nums">
          {formatArabicCells(selectedCellCount)}
        </span>

        <Tooltip
          content="تم للكل"
          description="تسجيل جميع الخلايا المحددة بحالة «تم»"
          shortcut="1"
        >
          <button
            type="button"
            className="btn btn-live"
            aria-label="تم للكل"
            onClick={() =>
              onApplyState(
                { kind: 'DONE', percentValue: null },
                'تم تحديد تم للكل',
              )
            }
          >
            <IconCheck size="sm" />
            <span>تم</span>
          </button>
        </Tooltip>

        <Tooltip
          content="فات للكل"
          description="تسجيل جميع الخلايا المحددة بحالة «فات»"
          shortcut="2"
        >
          <button
            type="button"
            className="btn btn-danger"
            aria-label="فات للكل"
            onClick={() =>
              onApplyState(
                { kind: 'MISSED', percentValue: null },
                'تم تحديد فات للكل',
              )
            }
          >
            <IconCross size="sm" />
            <span>فات</span>
          </button>
        </Tooltip>

        {selectedHasPercentageEligible && (
          <Tooltip
            content="نسبة 50% للكل"
            description="تسجيل نسبة إنجاز 50% للخلايا الداعمة للنسبة"
            shortcut="4"
          >
            <button
              type="button"
              className="btn"
              aria-label="نسبة 50%"
              onClick={() =>
                onApplyState(
                  { kind: 'PERCENT', percentValue: 50 },
                  'تم تحديد 50%',
                )
              }
            >
              <span className="nums">50%</span>
            </button>
          </Tooltip>
        )}

        {selectedHasQadaaEligible && (
          <Tooltip
            content="قضاء للكل"
            description="تسجيل قضاء الخلايا المحددة المؤهلة للقضاء"
            shortcut="3"
          >
            <button
              type="button"
              className="btn"
              onClick={() =>
                onApplyState(
                  { kind: 'QADAA_DONE', percentValue: null },
                  'تم تسجيل القضاء',
                )
              }
            >
              <IconQadaa size="sm" />
              <span>قضاء</span>
            </button>
          </Tooltip>
        )}

        <Tooltip
          content="تعطيل للكل"
          description="استثناء الأيام المحددة كمعذورة من المحاسبة"
          shortcut="X"
        >
          <button
            type="button"
            className="btn"
            aria-label="تعطيل للكل"
            onClick={() =>
              onApplyState(
                { kind: 'DISABLED', percentValue: null },
                'تم تعطيل',
              )
            }
          >
            <IconDash size="sm" />
            <span>تعطيل</span>
          </button>
        </Tooltip>

        <Tooltip
          content="مسح الخلايا"
          description="إزالة الحالة المسجلة وإرجاع الخلايا المحددة فارغة"
          shortcut="0"
        >
          <button
            type="button"
            className="btn"
            onClick={() =>
              onApplyState(
                { kind: 'EMPTY', percentValue: null },
                'تم مسح الحالات',
              )
            }
          >
            <span>مسح</span>
          </button>
        </Tooltip>

        <Tooltip
          content="نسخ التحديد"
          description="نسخ حالات الخلايا المحددة للصقها في موضع آخر"
          shortcut={['Ctrl', 'C']}
        >
          <button type="button" className="btn" onClick={onCopy}>
            <IconCopy size="sm" />
            <span>نسخ</span>
          </button>
        </Tooltip>

        {hasClipboard && (
          <Tooltip
            content="لصق التحديد"
            description="تطبيق الحالات المنسوخة على الخلايا المحددة"
            shortcut={['Ctrl', 'V']}
          >
            <button type="button" className="btn" onClick={onPaste}>
              <IconClipboard size="sm" />
              <span>لصق</span>
            </button>
          </Tooltip>
        )}

        <Tooltip
          content="إلغاء التحديد"
          description="إلغاء تحديد الخلايا والعودة إلى الجدول"
          shortcut="Esc"
        >
          <button
            type="button"
            className="btn btn-icon week-bulk-close"
            aria-label="إلغاء التحديد"
            onClick={onClearSelection}
          >
            <IconX size="sm" />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
