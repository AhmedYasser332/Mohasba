'use client';

import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  type AnalyticsRole,
  type DisabledDaysScheduleEntry,
  type Period,
  type PeriodSide,
} from '@/domain';
import { useMohasba } from '../store/mohasba-provider';
import { AppDialog } from './app-dialog';
import {
  IconArchive,
  IconCheck,
  IconCross,
  IconExpiredAlert,
  IconRefresh,
  IconTarget,
  IconTrash,
} from './icons';
import {
  DeleteConfirmDialog,
  type DeleteConfirmState,
} from './settings/delete-confirm-dialog';
import {
  PeriodScheduleFields,
  type PeriodScheduleValue,
} from './settings/period-schedule-fields';
import { TargetEvolutionDialog } from './settings/target-evolution-dialog';
import { Tooltip } from './tooltip';

export const WEEKDAY_OPTIONS: ReadonlyArray<{ day: number; label: string }> = [
  { day: 6, label: 'السبت' },
  { day: 0, label: 'الأحد' },
  { day: 1, label: 'الاثنين' },
  { day: 2, label: 'الثلاثاء' },
  { day: 3, label: 'الأربعاء' },
  { day: 4, label: 'الخميس' },
  { day: 5, label: 'الجمعة' },
];

const WEEKDAY_LABEL_BY_DAY = new Map<number, string>(
  WEEKDAY_OPTIONS.map((opt) => [opt.day, opt.label]),
);

export function areNumberArraysEqual(
  a: readonly number[],
  b: readonly number[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function areStringSetsEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  const sa = Array.from(new Set(a)).sort();
  const sb = Array.from(new Set(b)).sort();
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

export function formatDisabledDaysScheduleSummary(
  schedule: readonly DisabledDaysScheduleEntry[],
): string {
  return [...schedule]
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from))
    .map((entry) => {
      const dateLabel =
        entry.effective_from === '1970-01-01'
          ? 'من البداية'
          : `من ${entry.effective_from}`;
      const dayLabels =
        entry.disabled_days.length === 0
          ? 'بدون تعطيل'
          : entry.disabled_days
              .map((d) => WEEKDAY_LABEL_BY_DAY.get(d) ?? String(d))
              .join('، ');
      return `${dateLabel}: ${dayLabels}`;
    })
    .join(' · ');
}

export function MultiPeriodBindingField({
  timeBoundPeriods,
  selectedPeriodIds,
  onToggle,
  onClear,
  disabled = false,
}: {
  timeBoundPeriods: readonly Period[];
  selectedPeriodIds: readonly string[];
  onToggle: (periodId: string) => void;
  onClear: () => void;
  disabled?: boolean;
}) {
  const selectedSet = new Set(selectedPeriodIds);
  return (
    <div className="field-label multi-period-field">
      <div className="multi-period-header">
        <span>ربط بفترات صلاة (اختياري)</span>
        {selectedPeriodIds.length > 0 && (
          <button
            type="button"
            className="btn multi-period-clear-btn"
            data-testid="bound-periods-clear-btn"
            disabled={disabled}
            onClick={onClear}
          >
            بدون ربط
          </button>
        )}
      </div>
      <div
        className="multi-period-chips"
        role="group"
        aria-label="ربط بفترات صلاة (اختياري)"
      >
        {timeBoundPeriods.map((tp) => {
          const active = selectedSet.has(tp.id);
          return (
            <button
              key={tp.id}
              type="button"
              className={`btn multi-period-chip ${active ? 'btn-primary is-selected' : ''}`}
              aria-pressed={active}
              data-testid={`bound-period-chip-${tp.id}`}
              disabled={disabled}
              onClick={() => onToggle(tp.id)}
            >
              {active && <IconCheck size="sm" />}
              <span>{tp.title}</span>
            </button>
          );
        })}
      </div>
      <p className="field-help">
        عند اختيار فترة أو أكثر، ينتقل العمل تلقائياً عبر الفترات المحددة خلال اليوم في شاشة «الآن».
      </p>
    </div>
  );
}

export function DisabledDaysSchedulePanel({
  showEffectivePanel,
  effectiveFrom,
  onEffectiveFromChange,
  applyFromStart,
  onApplyFromStartChange,
  schedule,
  disabled = false,
}: {
  showEffectivePanel: boolean;
  effectiveFrom: string;
  onEffectiveFromChange: (date: string) => void;
  applyFromStart: boolean;
  onApplyFromStartChange: (checked: boolean) => void;
  schedule?: readonly DisabledDaysScheduleEntry[];
  disabled?: boolean;
}) {
  return (
    <>
      {showEffectivePanel && (
        <div className="disabled-days-panel">
          <div className="disabled-days-panel-row">
            <label className="field-label">
              <span>يسري تعديل التعطيل من تاريخ</span>
              <input
                type="date"
                className="field-input nums"
                data-testid="disabled-days-effective-from-input"
                required={!applyFromStart}
                disabled={disabled || applyFromStart}
                value={effectiveFrom}
                onChange={(e) => onEffectiveFromChange(e.target.value)}
              />
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                data-testid="disabled-days-from-start-checkbox"
                disabled={disabled}
                checked={applyFromStart}
                onChange={(e) => onApplyFromStartChange(e.target.checked)}
              />
              <span>تطبيق من بداية الاستخدام (أثر رجعي)</span>
            </label>
          </div>
        </div>
      )}
      {schedule && schedule.length > 0 && (
        <div
          className="disabled-days-schedule-summary nums"
          data-testid="disabled-days-schedule-summary"
        >
          <strong>جدول التعطيل:</strong>
          <span>{formatDisabledDaysScheduleSummary(schedule)}</span>
        </div>
      )}
    </>
  );
}

export interface QuickActionEditDialogProps {
  action: Action | null;
  onClose: () => void;
}

export interface QuickPeriodEditDialogProps {
  period: Period | null;
  onClose: () => void;
}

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

interface ActionEditFormState {
  title: string;
  period_id: string;
  bound_time_period_ids: string[];
  default_disabled_days: number[];
  disabled_days_effective_from: string;
  apply_disabled_days_from_start: boolean;
  include_in_normal_day_preset: boolean;
  is_mosque_action: boolean;
  is_qadaa_eligible: boolean;
  supports_percentage: boolean;
  analytics_role: AnalyticsRole;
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

            <div className="field-grid">
              <label className="field-label">
                <span>اسم العمل</span>
                <input
                  type="text"
                  className="field-input"
                  required
                  maxLength={120}
                  disabled={!isOnline || busy}
                  value={form.title}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, title: e.target.value }))
                  }
                />
              </label>

              <label className="field-label">
                <span>الفترة / المجموعة</span>
                <select
                  className="field-select"
                  disabled={!isOnline || busy}
                  value={form.period_id}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, period_id: e.target.value }))
                  }
                >
                  {sortedPeriods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="field-grid">
              <label className="field-label">
                <span>الدور التحليلي</span>
                <Tooltip
                  content="تصنيف العمل في التحليلات"
                  description="«الجماعة الأولى» للصلوات المفروضة في وقتها، و«عادة أساسية» لأهم الأوراد اليومية، و«عادي» لبقية السنن والأذكار."
                >
                  <select
                    className="field-select"
                    disabled={!isOnline || busy}
                    value={form.analytics_role}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        analytics_role: e.target.value as AnalyticsRole,
                      }))
                    }
                  >
                    <option value="standard">عادي / سنن وأذكار</option>
                    <option value="core_jamaah">
                      {AR_STRINGS.analytics.coreJamaahLabel}
                    </option>
                    <option value="core_habit">عادة أساسية</option>
                  </select>
                </Tooltip>
              </label>
            </div>

            {selectedPeriod?.side === 'DAILY_GROUP' && (
              <MultiPeriodBindingField
                timeBoundPeriods={timeBoundPeriods}
                selectedPeriodIds={form.bound_time_period_ids}
                disabled={!isOnline || busy}
                onToggle={toggleBoundPeriod}
                onClear={() =>
                  setForm((prev) => ({ ...prev, bound_time_period_ids: [] }))
                }
              />
            )}

            <div className="field-grid">
              <Tooltip
                content="تفعيل القضاء عند الفوات"
                description="عند فوات العمل أو انتهاء وقته يظهر في تبويب «القضاء» لمتابعته حتى تقضيه."
              >
                <label className="check-row">
                  <input
                    type="checkbox"
                    disabled={!isOnline || busy}
                    checked={form.is_qadaa_eligible}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        is_qadaa_eligible: e.target.checked,
                      }))
                    }
                  />
                  <span>قابل للقضاء عند الفوات</span>
                </label>
              </Tooltip>

              <Tooltip
                content="دعم تسجيل النسبة المئوية"
                description="يتيح تسجيل إنجاز جزئي مثل 50% أو 75% بدل الإتمام الكامل فقط."
              >
                <label className="check-row">
                  <input
                    type="checkbox"
                    disabled={!isOnline || busy}
                    checked={form.supports_percentage}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        supports_percentage: e.target.checked,
                      }))
                    }
                  />
                  <span>يدعم تسجيل نسبة مئوية</span>
                </label>
              </Tooltip>

              <Tooltip
                content="إدراجه في زر «تم ما في المسجد»"
                description="يُعلَّم «تم» بضغطة واحدة مع أعمال المسجد أثناء نافذة الصلاة."
              >
                <label className="check-row">
                  <input
                    type="checkbox"
                    disabled={!isOnline || busy}
                    checked={form.is_mosque_action}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        is_mosque_action: e.target.checked,
                      }))
                    }
                  />
                  <span>ضمن زر تم ما في المسجد</span>
                </label>
              </Tooltip>

              <Tooltip
                content="إدراجه في زر «يوم اعتيادي»"
                description="يُعلَّم «تم» تلقائياً عند استخدام اختصار «يوم اعتيادي» من الجدول الأسبوعي."
              >
                <label className="check-row">
                  <input
                    type="checkbox"
                    disabled={!isOnline || busy}
                    checked={form.include_in_normal_day_preset}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        include_in_normal_day_preset: e.target.checked,
                      }))
                    }
                  />
                  <span>ضمن زر يوم اعتيادي</span>
                </label>
              </Tooltip>
            </div>

            {liveQadaaWarningCount > 0 && (
              <div className="confirm-banner" role="alert">
                <div className="flex items-center gap-2">
                  <IconExpiredAlert size="sm" />
                  <span className="nums">
                    {AR_STRINGS.settings.qadaaDisableWarning}{' '}
                    <strong>{liveQadaaWarningCount}</strong>
                  </span>
                </div>
              </div>
            )}

            <div className="field-label">
              <span>أيام التعطيل الافتراضية (غير مطلوبة عادةً)</span>
              <div className="weekday-chips">
                {WEEKDAY_OPTIONS.map((opt) => {
                  const active = form.default_disabled_days.includes(opt.day);
                  return (
                    <Tooltip
                      key={opt.day}
                      content={
                        active
                          ? `مفعّل التعطيل يوم ${opt.label}`
                          : `تعطيل افتراضي يوم ${opt.label}`
                      }
                      description="الأيام المعطّلة تظهر كمعذورة ولا تدخل في نسبة الالتزام أو القضاء ما لم تفعّلها يدوياً."
                    >
                      <button
                        type="button"
                        className={`btn ${active ? 'btn-primary' : ''}`}
                        aria-pressed={active}
                        disabled={!isOnline || busy}
                        onClick={() => toggleDisabledDay(opt.day)}
                      >
                        {opt.label}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
              <DisabledDaysSchedulePanel
                showEffectivePanel={disabledDaysChanged}
                effectiveFrom={form.disabled_days_effective_from}
                onEffectiveFromChange={(date) => {
                  setDisabledDaysTouched(true);
                  setForm((prev) => ({
                    ...prev,
                    disabled_days_effective_from: date,
                  }));
                }}
                applyFromStart={form.apply_disabled_days_from_start}
                onApplyFromStartChange={(checked) => {
                  setDisabledDaysTouched(true);
                  setForm((prev) => ({
                    ...prev,
                    apply_disabled_days_from_start: checked,
                  }));
                }}
                schedule={action.disabled_days_schedule}
                disabled={!isOnline || busy}
              />
            </div>

            <div className="quick-edit-target-row">
              <div className="quick-edit-target-info">
                <span className="panel-meta">الهدف الحالي:</span>{' '}
                <strong className="nums">
                  {activeTarget ? activeTarget.target_label : 'غير محدد'}
                </strong>
              </div>
              <Tooltip
                content="تطوير أو تعديل الهدف"
                description="ينشئ إصداراً جديداً للهدف بدءاً من تاريخ محدد دون تغيير أرقام الأيام السابقة."
              >
                <button
                  type="button"
                  className="btn"
                  disabled={!isOnline || busy}
                  onClick={() => setEvolveOpen(true)}
                >
                  <IconTarget size="sm" />
                  <span>{AR_STRINGS.settings.evolveTargetAction}</span>
                </button>
              </Tooltip>
            </div>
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

interface QuickActionCreateDialogProps {
  period: Period | null;
  onClose: () => void;
  onCreated?: (title: string) => void;
}

function QuickActionCreateContent({
  period,
  onClose,
  onCreated,
}: {
  period: Period;
  onClose: () => void;
  onCreated?: (title: string) => void;
}) {
  const { actions, createAction, isOnline } = useMohasba();
  const [title, setTitle] = useState('');
  const [targetLabel, setTargetLabel] = useState('');
  const [supportsQadaa, setSupportsQadaa] = useState(
    period.side === 'TIME_BOUND',
  );
  const [supportsPercentage, setSupportsPercentage] = useState(false);
  const [isMosqueAction, setIsMosqueAction] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setError('أدخل اسم العمل أولاً.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const periodMaxSort = actions
        .filter((a) => a.period_id === period.id)
        .reduce((max, a) => Math.max(max, a.sort_order), 0);
      const trimmedTarget = targetLabel.trim();
      const res = await createAction({
        period_id: period.id,
        title: trimmed,
        sort_order: periodMaxSort + 1,
        is_qadaa_eligible: supportsQadaa,
        supports_percentage: supportsPercentage,
        is_mosque_action: period.side === 'TIME_BOUND' ? isMosqueAction : false,
        ...(trimmedTarget
          ? {
              initial_target: {
                target_label: trimmedTarget,
                target_value: null,
                target_unit: null,
                direction: 'level_up',
              },
            }
          : {}),
      });
      if (!res.ok) {
        setError(res.errorMessage ?? 'تعذر إضافة العمل.');
        return;
      }
      onCreated?.(trimmed);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <AppDialog
      open
      onRequestClose={() => {
        if (!busy) onClose();
      }}
      aria-labelledby="quick-action-create-title"
      data-testid="quick-action-create-dialog"
    >
      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
      >
        <div className="dialog-head">
          <h2 className="dialog-title" id="quick-action-create-title">
            إضافة عمل جديد في «{period.title}»
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            disabled={busy}
            onClick={onClose}
          >
            <IconCross size="sm" />
          </button>
        </div>
        <div className="dialog-body dialog-body-scroll">
          {error && (
            <div className="status-note is-error" role="alert">
              {error}
            </div>
          )}
          <label className="field-label">
            <span>اسم العمل</span>
            <input
              type="text"
              className="field-input"
              data-testid="quick-create-action-title"
              required
              maxLength={120}
              autoFocus
              placeholder="مثال: ركعتا الضحى أو ورد القرآن"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="field-label">
            <span>الهدف الحالي (اختياري)</span>
            <input
              type="text"
              className="field-input"
              data-testid="quick-create-action-target"
              maxLength={80}
              placeholder="مثال: 4 صفحات / 15 دقيقة"
              value={targetLabel}
              onChange={(e) => setTargetLabel(e.target.value)}
            />
          </label>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={supportsQadaa}
                onChange={(e) => setSupportsQadaa(e.target.checked)}
              />
              <span>يدعم القضاء عند فوات وقته</span>
            </label>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={supportsPercentage}
                onChange={(e) => setSupportsPercentage(e.target.checked)}
              />
              <span>يدعم الإنجاز الجزئي بالنسبة المئوية (%)</span>
            </label>
            {period.side === 'TIME_BOUND' && (
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={isMosqueAction}
                  onChange={(e) => setIsMosqueAction(e.target.checked)}
                />
                <span>ضمن أعمال المسجد (يُسجّل بضغطة «تم المسجد»)</span>
              </label>
            )}
          </div>
        </div>
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onClose}
          >
            إلغاء
          </button>
          <button
            type="submit"
            className="btn btn-live"
            data-testid="quick-create-action-submit"
            disabled={!isOnline || busy || !title.trim()}
          >
            {busy ? 'جاري الإضافة...' : 'إضافة العمل'}
          </button>
        </div>
      </form>
    </AppDialog>
  );
}

export function QuickActionCreateDialog({
  period,
  onClose,
  onCreated,
}: QuickActionCreateDialogProps): React.JSX.Element | null {
  if (!period) return null;
  return (
    <QuickActionCreateContent
      key={period.id}
      period={period}
      onClose={onClose}
      onCreated={onCreated}
    />
  );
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
