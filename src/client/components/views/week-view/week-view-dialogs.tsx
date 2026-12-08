'use client';

import React from 'react';
import { AR_STRINGS, type Action, type Period } from '@/domain';
import { AppDialog } from '../../app-dialog';
import { formatArabicDateFull } from '../../cell-display';
import { IconCross } from '../../icons';
import {
  EntityContextMenu,
  QuickActionCreateDialog,
  QuickActionEditDialog,
  QuickPeriodEditDialog,
  type EntityContextMenuItem,
} from '../../quick-edit-dialogs';
import { Tooltip } from '../../tooltip';
import { formatArabicCells } from './week-view-utils';

interface WeekViewDialogsProps {
  bulkBusy: boolean;
  effectiveBulkDate: string;
  normalDialogOpen: boolean;
  normalDayEligibleCount: number;
  onCloseNormalDialog: () => void;
  onApplyNormalDay: () => void;
  excuseDialogOpen: boolean;
  excuseIncludeMissed: boolean;
  excuseDayMissedCount: number;
  excuseDayEligibleCount: number;
  onSetExcuseIncludeMissed: (checked: boolean) => void;
  onCloseExcuseDialog: () => void;
  onApplyExcuseDay: () => void;
  entityContextMenu: {
    position: { x: number; y: number };
    title: string;
    items: EntityContextMenuItem[];
  } | null;
  onCloseEntityContextMenu: () => void;
  quickEditAction: Action | null;
  onCloseQuickEditAction: () => void;
  quickEditPeriod: Period | null;
  onCloseQuickEditPeriod: () => void;
  createActionPeriod: Period | null;
  onCloseCreateActionPeriod: () => void;
  onActionCreated: (title: string) => void;
}

export function WeekViewDialogs({
  bulkBusy,
  effectiveBulkDate,
  normalDialogOpen,
  normalDayEligibleCount,
  onCloseNormalDialog,
  onApplyNormalDay,
  excuseDialogOpen,
  excuseIncludeMissed,
  excuseDayMissedCount,
  excuseDayEligibleCount,
  onSetExcuseIncludeMissed,
  onCloseExcuseDialog,
  onApplyExcuseDay,
  entityContextMenu,
  onCloseEntityContextMenu,
  quickEditAction,
  onCloseQuickEditAction,
  quickEditPeriod,
  onCloseQuickEditPeriod,
  createActionPeriod,
  onCloseCreateActionPeriod,
  onActionCreated,
}: WeekViewDialogsProps) {
  return (
    <>
      <AppDialog
        open={normalDialogOpen}
        onRequestClose={onCloseNormalDialog}
        canDismiss={!bulkBusy}
        className="app-dialog"
        aria-labelledby="normal-day-dialog-title"
      >
        <div className="dialog-head">
          <h2 className="dialog-title" id="normal-day-dialog-title">
            {AR_STRINGS.week.normalDayButton}
          </h2>
          <Tooltip
            content="إغلاق"
            description="إغلاق نافذة تعبئة اليوم العادي"
            shortcut="Esc"
          >
            <button
              type="button"
              className="btn btn-icon"
              aria-label="إغلاق"
              disabled={bulkBusy}
              onClick={onCloseNormalDialog}
            >
              <IconCross size="sm" />
            </button>
          </Tooltip>
        </div>

        <div className="dialog-body">
          <p className="m-0">
            سيتم تعبئة{' '}
            <strong className="nums">
              {formatArabicCells(normalDayEligibleCount)}
            </strong>{' '}
            فارغة فقط ليوم{' '}
            <strong>{formatArabicDateFull(effectiveBulkDate)}</strong> بحالة
            «تم».
          </p>
          <p className="m-0 panel-meta">
            الأعمال الجوهرية والصلوات الفائتة المعلّمة مسبقاً لا تُمسّ ولا
            تُستبدل تلقائياً.
          </p>
        </div>

        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            disabled={bulkBusy}
            onClick={onCloseNormalDialog}
          >
            {AR_STRINGS.week.cancel}
          </button>
          <button
            type="button"
            className="btn btn-live"
            disabled={bulkBusy || normalDayEligibleCount === 0}
            onClick={onApplyNormalDay}
          >
            تطبيق التعبئة
          </button>
        </div>
      </AppDialog>

      <AppDialog
        open={excuseDialogOpen}
        onRequestClose={() => {
          if (!bulkBusy) onCloseExcuseDialog();
        }}
        className="app-dialog"
        aria-labelledby="excuse-day-title"
      >
        <div className="dialog-head">
          <h2 className="dialog-title" id="excuse-day-title">
            إعذار اليوم (سفر أو مرض)
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            disabled={bulkBusy}
            onClick={onCloseExcuseDialog}
          >
            <IconCross size="sm" />
          </button>
        </div>
        <div className="dialog-body">
          <p className="m-0">
            سيتم تعيين{' '}
            <strong className="nums">
              {formatArabicCells(excuseDayEligibleCount)}
            </strong>{' '}
            {excuseIncludeMissed ? 'فارغة أو فائتة' : 'فارغة'} في يوم{' '}
            <strong>{formatArabicDateFull(effectiveBulkDate)}</strong> كمعذورة.
          </p>
          {excuseDayMissedCount > 0 && (
            <label className="pref-toggle-card mt-2">
              <input
                type="checkbox"
                data-testid="excuse-include-missed-checkbox"
                checked={excuseIncludeMissed}
                disabled={bulkBusy}
                onChange={(e) => onSetExcuseIncludeMissed(e.target.checked)}
              />
              <span className="pref-toggle-text">
                <span className="pref-heading nums">
                  تضمين الأعمال الفائتة (✕) في هذا اليوم أيضاً (
                  {excuseDayMissedCount})
                </span>
                <span className="pref-helper">
                  يحوّل الفوائت المسجّلة اليوم إلى معذورة مع الحفاظ الكامل على
                  الأعمال المكتملة (✓) أو الجزئية (%).
                </span>
              </span>
            </label>
          )}
          <p className="m-0 panel-meta">
            الأعمال المكتملة (✓) والجزئية (%) لا تُمسّ أبداً، والأيام المعذورة
            لا تُنقص نسبة التزامك في التحليل، ويمكنك التراجع بضغطة واحدة.
          </p>
        </div>
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            disabled={bulkBusy}
            onClick={onCloseExcuseDialog}
          >
            إلغاء
          </button>
          <button
            type="button"
            className="btn btn-live"
            data-testid="confirm-excuse-day-btn"
            disabled={bulkBusy || excuseDayEligibleCount === 0}
            onClick={onApplyExcuseDay}
          >
            تأكيد إعذار اليوم
          </button>
        </div>
      </AppDialog>

      <EntityContextMenu
        position={entityContextMenu?.position ?? null}
        title={entityContextMenu?.title}
        items={entityContextMenu?.items ?? []}
        onClose={onCloseEntityContextMenu}
      />

      <QuickActionEditDialog
        action={quickEditAction}
        onClose={onCloseQuickEditAction}
      />

      <QuickPeriodEditDialog
        period={quickEditPeriod}
        onClose={onCloseQuickEditPeriod}
      />

      <QuickActionCreateDialog
        period={createActionPeriod}
        onClose={onCloseCreateActionPeriod}
        onCreated={onActionCreated}
      />
    </>
  );
}
