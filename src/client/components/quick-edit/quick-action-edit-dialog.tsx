'use client';

import React, { useId, useMemo, useState } from 'react';
import {
  AR_STRINGS,
  computeHistorySafeArchiveDate,
  countOpenQadaaForAction,
  getActionBoundPeriodIds,
  makeCellKey,
  normalizeDisabledDaysList,
  resolveActiveTargetVersion,
  suggestEvolutionEffectiveDate,
  type Action,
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
import { TargetEvolutionDialog } from '../settings/target-evolution-dialog';
import { Tooltip } from '../tooltip';
import {
  QuickActionEditFields,
  type ActionEditFormState,
} from './quick-action-edit-fields';
import { areNumberArraysEqual } from './quick-edit-shared';

export interface QuickActionEditDialogProps {
  action: Action | null;
  onClose: () => void;
}

function QuickActionEditContent({
  action,
  onClose,
}: {
  action: Action;
  onClose: () => void;
}) {
  const {
    periods,
    logs,
    logsByKey,
    targetVersions,
    isOnline,
    todayIslamicDate,
    updateAction,
    deleteAction,
  } = useMohasba();

  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [evolveOpen, setEvolveOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(
    null,
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const effectiveToday =
    todayIslamicDate ?? new Date().toISOString().slice(0, 10);

  const [form, setForm] = useState<ActionEditFormState>(() => {
    const todayLog = logsByKey.get(makeCellKey(action.id, effectiveToday));
    return {
      title: action.title,
      period_id: action.period_id,
      bound_time_period_ids: getActionBoundPeriodIds(action),
      default_disabled_days: normalizeDisabledDaysList(
        action.default_disabled_days,
      ),
      disabled_days_effective_from: suggestEvolutionEffectiveDate(
        todayLog,
        effectiveToday,
      ),
      apply_disabled_days_from_start: false,
      include_in_normal_day_preset: action.include_in_normal_day_preset,
      is_mosque_action: action.is_mosque_action,
      is_qadaa_eligible: action.is_qadaa_eligible,
      supports_percentage: action.supports_percentage,
      analytics_role: action.analytics_role,
    };
  });

  const sortedPeriods = useMemo(
    () =>
      [...periods]
        .filter((p) => p.archived_at === null || p.id === action.period_id)
        .sort((a, b) => a.sort_order - b.sort_order),
    [action.period_id, periods],
  );

  const timeBoundPeriods = useMemo(
    () =>
      sortedPeriods.filter(
        (p) => p.side === 'TIME_BOUND' && p.archived_at === null,
      ),
    [sortedPeriods],
  );

  const selectedPeriod = useMemo(
    () => periods.find((p) => p.id === form.period_id) ?? null,
    [form.period_id, periods],
  );

  const activeTarget = useMemo(
    () => resolveActiveTargetVersion(targetVersions, action.id, effectiveToday),
    [action.id, effectiveToday, targetVersions],
  );

  const liveQadaaWarningCount = useMemo(() => {
    if (!action.is_qadaa_eligible || form.is_qadaa_eligible) return 0;
    return countOpenQadaaForAction(action.id, logs, effectiveToday, action);
  }, [action, effectiveToday, form.is_qadaa_eligible, logs]);

  const [disabledDaysTouched, setDisabledDaysTouched] = useState(false);

  const toggleDisabledDay = (day: number) => {
    setDisabledDaysTouched(true);
    setForm((prev) => {
      const exists = prev.default_disabled_days.includes(day);
      const next = exists
        ? prev.default_disabled_days.filter((d) => d !== day)
        : [...prev.default_disabled_days, day];
      return {
        ...prev,
        default_disabled_days: normalizeDisabledDaysList(next),
      };
    });
  };

  const toggleBoundPeriod = (periodId: string) => {
    setForm((prev) => {
      const exists = prev.bound_time_period_ids.includes(periodId);
      return {
        ...prev,
        bound_time_period_ids: exists
          ? prev.bound_time_period_ids.filter((id) => id !== periodId)
          : [...prev.bound_time_period_ids, periodId],
      };
    });
  };

  const normalizedFormDisabledDays = useMemo(
    () => normalizeDisabledDaysList(form.default_disabled_days),
    [form.default_disabled_days],
  );
  const baselineDisabledDays = useMemo(
    () => normalizeDisabledDaysList(action.default_disabled_days),
    [action.default_disabled_days],
  );
  const disabledDaysChanged =
    disabledDaysTouched ||
    !areNumberArraysEqual(normalizedFormDisabledDays, baselineDisabledDays);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy || !form.title.trim() || !form.period_id) return;

    setBusy(true);
    setError(null);
    try {
      const boundIds =
        selectedPeriod?.side === 'DAILY_GROUP'
          ? form.bound_time_period_ids.filter((id) =>
              timeBoundPeriods.some((tp) => tp.id === id),
            )
          : [];

      const patch: Record<string, unknown> = {
        title: form.title.trim(),
        period_id: form.period_id,
        bound_time_period_ids: boundIds,
        bound_time_period_id: boundIds[0] ?? null,
        include_in_normal_day_preset: form.include_in_normal_day_preset,
        is_mosque_action: form.is_mosque_action,
        is_qadaa_eligible: form.is_qadaa_eligible,
        supports_percentage: form.supports_percentage,
        analytics_role: form.analytics_role,
      };

      if (disabledDaysChanged) {
        patch.default_disabled_days = normalizedFormDisabledDays;
        if (form.apply_disabled_days_from_start) {
          patch.apply_disabled_days_from_start = true;
        } else {
          patch.disabled_days_effective_from = form.disabled_days_effective_from;
        }
      }

      const res = await updateAction(action.id, patch, { optimistic: false });

      if (res.ok) {
        onClose();
      } else {
        setError(res.errorMessage ?? 'تعذر تحديث العمل.');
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
      const isArchived = action.archived_at !== null;
      const res = await updateAction(action.id, {
        archived_at: isArchived
          ? null
          : computeHistorySafeArchiveDate(action.active_from, effectiveToday),
      });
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
      const res = await deleteAction(action.id, { force: false });
      if (res.ok) {
        onClose();
        return;
      }
      if (res.errorCode === 'HAS_HISTORY') {
        const logCount = Number(res.errorDetails?.log_count ?? 0);
        setDeleteError(null);
        setDeleteConfirm({
          entityType: 'action',
          id: action.id,
          title: action.title,
          isArchived: action.archived_at !== null,
          actionCount: 0,
          logCount,
        });
        return;
      }
      setError(res.errorMessage ?? 'تعذر حذف العمل.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmForceDelete = async () => {
    if (!deleteConfirm || !isOnline || busy) return;
    setBusy(true);
    setDeleteError(null);
    try {
      const res = await deleteAction(deleteConfirm.id, { force: true });
      if (res.ok) {
        setDeleteConfirm(null);
        onClose();
      } else {
        setDeleteError(res.errorMessage ?? 'تعذر حذف العمل.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveFromDeleteDialog = async () => {
    setDeleteConfirm(null);
    if (action.archived_at === null) {
      await handleToggleArchive();
    }
  };

  const isArchived = action.archived_at !== null;

  return (
    <>
      <AppDialog
        open={true}
        onRequestClose={onClose}
        canDismiss={!busy && !deleteConfirm && !evolveOpen}
        className="app-dialog dialog-wide"
        data-testid="quick-action-edit-dialog"
        aria-labelledby={titleId}
      >
        <form
          onSubmit={(e) => {
            void handleSave(e);
          }}
        >
          <div className="dialog-head">
            <h2 className="dialog-title" id={titleId}>
              تعديل العمل: {action.title}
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

            <QuickActionEditFields
              action={action}
              form={form}
              setForm={setForm}
              sortedPeriods={sortedPeriods}
              timeBoundPeriods={timeBoundPeriods}
              selectedPeriod={selectedPeriod}
              activeTarget={activeTarget}
              liveQadaaWarningCount={liveQadaaWarningCount}
              disabledDaysChanged={disabledDaysChanged}
              disabled={!isOnline || busy}
              onToggleBoundPeriod={toggleBoundPeriod}
              onToggleDisabledDay={toggleDisabledDay}
              onMarkDisabledDaysTouched={() => setDisabledDaysTouched(true)}
              onOpenEvolveTarget={() => setEvolveOpen(true)}
            />
          </div>

          <div className="dialog-foot quick-edit-dialog-foot">
            <div className="quick-edit-danger-group">
              <Tooltip
                content={
                  isArchived ? 'استعادة العمل المؤرشف' : 'أرشفة العمل'
                }
                description={
                  isArchived
                    ? 'إعادة إظهار العمل في الأيام القادمة.'
                    : 'إخفاء العمل من الأيام القادمة مع الحفاظ على تاريخه في التحليلات.'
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
                content="حذف العمل نهائياً"
                description="يحذف العمل مباشرة إن لم يكن له سجل، أو يطلب تأكيداً قبل حذف سجلاته."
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
                data-testid="quick-action-edit-save"
                aria-busy={busy}
                disabled={!isOnline || busy || !form.title.trim()}
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ التعديلات'}</span>
              </button>
            </div>
          </div>
        </form>
      </AppDialog>

      <TargetEvolutionDialog
        action={evolveOpen ? action : null}
        onClose={() => setEvolveOpen(false)}
      />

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

export function QuickActionEditDialog({
  action,
  onClose,
}: QuickActionEditDialogProps): React.JSX.Element | null {
  if (!action) return null;
  return (
    <QuickActionEditContent key={action.id} action={action} onClose={onClose} />
  );
}
