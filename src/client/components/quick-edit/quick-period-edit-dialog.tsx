'use client';

import React, { useId, useState } from 'react';
import {
  AR_STRINGS,
  computeHistorySafeArchiveDate,
  type Period,
  type PeriodSide,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { AppDialog } from '../app-dialog';
import {
  IconArchive,
  IconCross,
  IconRefresh,
  IconTrash,
} from '../icons';
import {
  DeleteConfirmDialog,
  type DeleteConfirmState,
} from '../settings/delete-confirm-dialog';
import {
  PeriodScheduleFields,
  type PeriodScheduleValue,
} from '../settings/period-schedule-fields';
import { Tooltip } from '../tooltip';

export interface QuickPeriodEditDialogProps {
  period: Period | null;
  onClose: () => void;
}

interface PeriodEditFormState extends PeriodScheduleValue {
  title: string;
  side: PeriodSide;
}

function QuickPeriodEditContent({
  period,
  onClose,
}: {
  period: Period;
  onClose: () => void;
}) {
  const { settings, isOnline, todayIslamicDate, updatePeriod, deletePeriod } =
    useMohasba();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(
    null,
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [form, setForm] = useState<PeriodEditFormState>(() => ({
    title: period.title,
    side: period.side,
    start_anchor: period.start_anchor ?? 'FAJR',
    start_offset_min: period.start_offset_min,
    start_fixed_hhmm: period.start_fixed_hhmm ?? '05:00',
    end_anchor: period.end_anchor ?? 'SUNRISE',
    end_offset_min: period.end_offset_min,
    end_fixed_hhmm: period.end_fixed_hhmm ?? '06:00',
    ntfy_enabled: period.ntfy_enabled,
    ntfy_mode: period.ntfy_mode ?? 'pre_expiry',
    ntfy_offset_min: period.ntfy_offset_min,
  }));

  const effectiveToday =
    todayIslamicDate ?? new Date().toISOString().slice(0, 10);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy || !form.title.trim()) return;

    setBusy(true);
    setError(null);
    try {
      const isTimeBound = form.side === 'TIME_BOUND';
      const res = await updatePeriod(
        period.id,
        {
          title: form.title.trim(),
          start_anchor: isTimeBound ? form.start_anchor : null,
          start_offset_min: isTimeBound ? Number(form.start_offset_min) || 0 : 0,
          start_fixed_hhmm:
            isTimeBound && form.start_anchor === 'FIXED_TIME'
              ? form.start_fixed_hhmm
              : null,
          end_anchor: isTimeBound ? form.end_anchor : null,
          end_offset_min: isTimeBound ? Number(form.end_offset_min) || 0 : 0,
          end_fixed_hhmm:
            isTimeBound && form.end_anchor === 'FIXED_TIME'
              ? form.end_fixed_hhmm
              : null,
          ntfy_enabled: isTimeBound ? form.ntfy_enabled : false,
          ntfy_mode: isTimeBound ? form.ntfy_mode : null,
          ntfy_offset_min: Math.min(
            180,
            Math.max(1, Number(form.ntfy_offset_min) || 25),
          ),
        },
        { optimistic: false },
      );

      if (res.ok) {
        onClose();
      } else {
        setError(res.errorMessage ?? 'تعذر حفظ الفترة.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!isOnline || busy) return;
    setBusy(true);
    setError(null);
    try {
      const isArchived = period.archived_at !== null;
      const res = await updatePeriod(
        period.id,
        {
          archived_at: isArchived
            ? null
            : computeHistorySafeArchiveDate(period.active_from, effectiveToday),
        },
        { optimistic: false },
      );
      if (res.ok) {
        onClose();
      } else {
        setError(res.errorMessage ?? 'تعذر تغيير حالة الأرشفة.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRequestDelete = async () => {
    if (!isOnline || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await deletePeriod(period.id, { force: false });
      if (res.ok) {
        onClose();
        return;
      }
      if (res.errorCode === 'HAS_HISTORY' || res.errorCode === 'HAS_CHILDREN') {
        setDeleteError(null);
        setDeleteConfirm({
          entityType: 'period',
          id: period.id,
          title: period.title,
          isArchived: period.archived_at !== null,
          actionCount: Number(res.errorDetails?.action_count ?? 0),
          logCount: Number(res.errorDetails?.log_count ?? 0),
          boundActionCount: Number(res.errorDetails?.bound_action_count ?? 0),
        });
        return;
      }
      setError(res.errorMessage ?? 'تعذر حذف الفترة.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmForceDelete = async () => {
    if (!deleteConfirm || !isOnline || busy) return;
    setBusy(true);
    setDeleteError(null);
    try {
      const res = await deletePeriod(deleteConfirm.id, { force: true });
      if (res.ok) {
        setDeleteConfirm(null);
        onClose();
      } else {
        setDeleteError(res.errorMessage ?? 'تعذر حذف الفترة.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveFromDeleteDialog = async () => {
    setDeleteConfirm(null);
    if (period.archived_at === null) {
      await handleToggleArchive();
    }
  };

  const isArchived = period.archived_at !== null;

  return (
    <>
      <AppDialog
        open={true}
        onRequestClose={onClose}
        canDismiss={!busy && !deleteConfirm}
        className="app-dialog dialog-wide"
        data-testid="quick-period-edit-dialog"
        aria-labelledby={titleId}
      >
        <form
          onSubmit={(e) => {
            void handleSave(e);
          }}
        >
          <div className="dialog-head">
            <h2 className="dialog-title" id={titleId}>
              تعديل الفترة: {period.title}
            </h2>
            <Tooltip content="إغلاق النافذة" shortcut="Esc">
              <button
                type="button"
                className="btn btn-icon"
                aria-label="إغلاق"
                disabled={busy}
                onClick={onClose}
              >
                <IconCross size="sm" />
              </button>
            </Tooltip>
          </div>

          <div className="dialog-body dialog-body-scroll">
            {!isOnline && (
              <div className="status-note" role="status">
                التعديل متاح عند الاتصال بالإنترنت فقط.
              </div>
            )}

            {error && (
              <div className="status-note is-error" role="alert">
                {error}
              </div>
            )}

            <div className="field-grid">
              <label className="field-label">
                <span>اسم الفترة</span>
                <input
                  type="text"
                  className="field-input"
                  required
                  maxLength={80}
                  disabled={!isOnline || busy}
                  value={form.title}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, title: e.target.value }))
                  }
                />
              </label>

              <label className="field-label">
                <span>النوع</span>
                <Tooltip
                  content="نوع الفترة ثابت بعد الإنشاء"
                  description="لا يمكن تحويل فترة صلاة موقوتة إلى مجموعة يومية أو العكس بعد حفظها."
                >
                  <select className="field-select" disabled value={form.side}>
                    <option value="TIME_BOUND">فترة صلاة موقوتة</option>
                    <option value="DAILY_GROUP">مجموعة يومية</option>
                  </select>
                </Tooltip>
              </label>
            </div>

            {form.side === 'TIME_BOUND' && (
              <PeriodScheduleFields
                value={{
                  start_anchor: form.start_anchor,
                  start_offset_min: form.start_offset_min,
                  start_fixed_hhmm: form.start_fixed_hhmm,
                  end_anchor: form.end_anchor,
                  end_offset_min: form.end_offset_min,
                  end_fixed_hhmm: form.end_fixed_hhmm,
                  ntfy_enabled: form.ntfy_enabled,
                  ntfy_mode: form.ntfy_mode,
                  ntfy_offset_min: form.ntfy_offset_min,
                }}
                onChange={(next) =>
                  setForm((prev) => ({
                    ...prev,
                    ...next,
                  }))
                }
                disabled={!isOnline || busy}
                settings={settings}
                todayIslamicDate={todayIslamicDate}
              />
            )}
          </div>

          <div className="dialog-foot quick-edit-dialog-foot">
            <div className="quick-edit-danger-group">
              <Tooltip
                content={
                  isArchived ? 'استعادة الفترة المؤرشفة' : 'أرشفة الفترة'
                }
                description={
                  isArchived
                    ? 'إعادة إظهار الفترة وأعمالها في الأيام القادمة.'
                    : 'إخفاء الفترة وإيقاف تسجيل جميع أعمالها من بعد تاريخ الأرشفة مع الحفاظ على سجلها السابق.'
                }
              >
                <button
                  type="button"
                  className="btn"
                  disabled={!isOnline || busy}
                  onClick={() => {
                    void handleToggleArchive();
                  }}
                >
                  {isArchived ? (
                    <>
                      <IconRefresh size="sm" />
                      <span>{AR_STRINGS.settings.restoreAction}</span>
                    </>
                  ) : (
                    <>
                      <IconArchive size="sm" />
                      <span>{AR_STRINGS.settings.archiveAction}</span>
                    </>
                  )}
                </button>
              </Tooltip>
              <Tooltip
                content="حذف الفترة نهائياً"
                description="يحذف الفترة مباشرة إن كانت فارغة، أو يطلب تأكيداً قبل حذف أعمالها وسجلاتها."
              >
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={!isOnline || busy}
                  onClick={() => {
                    void handleRequestDelete();
                  }}
                >
                  <IconTrash size="sm" />
                  <span>حذف نهائي</span>
                </button>
              </Tooltip>
            </div>

            <div className="quick-edit-primary-group">
              <Tooltip content="إلغاء التعديلات" shortcut="Esc">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={onClose}
                >
                  إلغاء
                </button>
              </Tooltip>
              <button
                type="submit"
                className="btn btn-live"
                data-testid="quick-period-edit-save"
                aria-busy={busy}
                disabled={!isOnline || busy || !form.title.trim()}
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ الفترة'}</span>
              </button>
            </div>
          </div>
        </form>
      </AppDialog>

      <DeleteConfirmDialog
        target={deleteConfirm}
        busy={busy}
        error={deleteError}
        onClose={() => {
          setDeleteConfirm(null);
          setDeleteError(null);
        }}
        onArchiveInstead={() => {
          void handleArchiveFromDeleteDialog();
        }}
        onConfirmForceDelete={() => {
          void handleConfirmForceDelete();
        }}
      />
    </>
  );
}

export function QuickPeriodEditDialog({
  period,
  onClose,
}: QuickPeriodEditDialogProps): React.JSX.Element | null {
  if (!period) return null;
  return (
    <QuickPeriodEditContent key={period.id} period={period} onClose={onClose} />
  );
}
