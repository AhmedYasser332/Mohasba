'use client';

import React, { useMemo, useState } from 'react';
import {
  computeHistorySafeArchiveDate,
  type Period,
  type PeriodSide,
} from '@/domain';
import {
  PointerDragGhost,
  usePointerDnd,
  type PointerDndReorderPayload,
} from '../../hooks/use-pointer-dnd';
import { useMohasba } from '../../store/mohasba-provider';
import { usePersistedBoolean } from '../../utils/disclosure-storage';
import { AppDialog } from '../app-dialog';
import {
  IconArchive,
  IconCross,
  IconGripVertical,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconTrash,
} from '../icons';
import { Tooltip } from '../tooltip';
import {
  DeleteConfirmDialog,
  type DeleteConfirmState,
} from './delete-confirm-dialog';
import {
  formatAnchorSummaryAr,
  PeriodScheduleFields,
  type PeriodScheduleValue,
} from './period-schedule-fields';

const SIDE_SECTIONS: ReadonlyArray<{ side: PeriodSide; label: string }> = [
  { side: 'TIME_BOUND', label: 'الفترات الموقوتة' },
  { side: 'DAILY_GROUP', label: 'المجموعات اليومية' },
];

interface PeriodFormState extends PeriodScheduleValue {
  id: string | null;
  title: string;
  side: PeriodSide;
}

const DEFAULT_FORM: PeriodFormState = {
  id: null,
  title: '',
  side: 'TIME_BOUND',
  start_anchor: 'ISHA',
  start_offset_min: 0,
  start_fixed_hhmm: '21:00',
  end_anchor: 'FAJR',
  end_offset_min: 0,
  end_fixed_hhmm: '23:30',
  ntfy_enabled: true,
  ntfy_mode: 'pre_expiry',
  ntfy_offset_min: 25,
};

export function PeriodsSection() {
  const {
    settings,
    periods,
    isOnline,
    todayIslamicDate,
    createPeriod,
    updatePeriod,
    deletePeriod,
    reorderSchema,
  } = useMohasba();

  const [showArchived, setShowArchived] = usePersistedBoolean(
    'mohasba.ui.settings-periods-show-archived',
    false,
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(
    null,
  );
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<PeriodFormState>(DEFAULT_FORM);

  const sortedPeriods = useMemo(() => {
    return [...periods].sort((a, b) => a.sort_order - b.sort_order);
  }, [periods]);

  const visiblePeriods = useMemo(() => {
    if (showArchived) return sortedPeriods;
    return sortedPeriods.filter((p) => p.archived_at === null);
  }, [showArchived, sortedPeriods]);

  const archivedCount = useMemo(
    () => periods.filter((p) => p.archived_at !== null).length,
    [periods],
  );

  const handleDndReorder = (payload: PointerDndReorderPayload) => {
    if (!isOnline) return;
    const side = payload.toGroupId as PeriodSide;
    const baseOrder = side === 'TIME_BOUND' ? 1 : 101;
    const archivedTailIds = showArchived
      ? []
      : sortedPeriods
          .filter((p) => p.side === side && p.archived_at !== null)
          .map((p) => p.id);

    const items = [...payload.targetGroupItemIds, ...archivedTailIds].map(
      (id, idx) => ({
        id,
        sort_order: baseOrder + idx,
      }),
    );

    if (items.length === 0) return;

    setFeedback(null);
    void reorderSchema({ target: 'periods', items }).then((res) => {
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? 'تعذر إعادة ترتيب الفترات.',
          isError: true,
        });
      }
    });
  };

  const {
    dragState,
    getHandleProps,
    getItemProps,
    getGroupDropProps,
    liveAnnouncement,
  } = usePointerDnd<Period>({
    items: visiblePeriods,
    getId: (p) => p.id,
    getGroupId: (p) => p.side,
    getLabel: (p) => p.title,
    groupOrder: SIDE_SECTIONS.map((s) => s.side),
    getGroupLabel: (side) =>
      SIDE_SECTIONS.find((s) => s.side === side)?.label ?? '',
    allowCrossGroup: false,
    disabled: !isOnline || busy,
    onReorder: handleDndReorder,
  });

  const openCreateDialog = () => {
    setFeedback(null);
    setForm(DEFAULT_FORM);
    setDialogOpen(true);
  };

  const openEditDialog = (period: Period) => {
    setFeedback(null);
    setForm({
      id: period.id,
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
    });
    setDialogOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || !form.title.trim()) return;

    const isTimeBound = form.side === 'TIME_BOUND';
    const payloadBase = {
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
    };

    if (form.id) {
      if (busy) return;
      setBusy(true);
      setFeedback(null);
      try {
        const res = await updatePeriod(form.id, payloadBase, {
          optimistic: false,
        });
        if (res.ok) {
          setDialogOpen(false);
          setFeedback({
            text: 'تم تحديث الفترة بنجاح.',
            isError: false,
          });
        } else {
          setFeedback({
            text: res.errorMessage ?? 'تعذر حفظ الفترة.',
            isError: true,
          });
        }
      } finally {
        setBusy(false);
      }
      return;
    }

    if (busy) return;
    setBusy(true);
    setFeedback(null);

    try {
      const sameSide = periods.filter((p) => p.side === form.side);
      const maxOrder = sameSide.reduce(
        (acc, p) => Math.max(acc, p.sort_order),
        form.side === 'TIME_BOUND' ? 0 : 100,
      );
      const res = await createPeriod({
        ...payloadBase,
        side: form.side,
        sort_order: maxOrder + 1,
      });

      if (res.ok) {
        setDialogOpen(false);
        setFeedback({
          text: 'تمت إضافة الفترة بنجاح.',
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر حفظ الفترة.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleArchive = async (period: Period) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const isArchived = period.archived_at !== null;
      const fallbackDate = new Date().toISOString().slice(0, 10);
      const archiveDate = computeHistorySafeArchiveDate(
        period.active_from,
        todayIslamicDate ?? fallbackDate,
      );
      const res = await updatePeriod(
        period.id,
        {
          archived_at: isArchived ? null : archiveDate,
        },
        { optimistic: false },
      );
      if (res.ok) {
        setFeedback({
          text: isArchived
            ? `تمت استعادة الفترة: ${period.title}`
            : `تمت أرشفة الفترة: ${period.title} (تتوقف أعمالها من بعد تاريخ الأرشفة مع حفظ السجل السابق).`,
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر تغيير حالة الأرشفة.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRequestDelete = async (period: Period) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await deletePeriod(period.id, { force: false });
      if (res.ok) {
        setFeedback({
          text: `تم حذف الفترة نهائياً: ${period.title}`,
          isError: false,
        });
        return;
      }
      if (res.errorCode === 'HAS_HISTORY' || res.errorCode === 'HAS_CHILDREN') {
        const actionCount = Number(res.errorDetails?.action_count ?? 0);
        const logCount = Number(res.errorDetails?.log_count ?? 0);
        const boundActionCount = Number(
          res.errorDetails?.bound_action_count ?? 0,
        );
        setDeleteError(null);
        setDeleteConfirm({
          entityType: 'period',
          id: period.id,
          title: period.title,
          isArchived: period.archived_at !== null,
          actionCount,
          logCount,
          boundActionCount,
        });
        return;
      }
      setFeedback({
        text: res.errorMessage ?? 'تعذر حذف الفترة.',
        isError: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmForceDelete = async () => {
    if (!deleteConfirm || !isOnline || busy) return;
    setBusy(true);
    setDeleteError(null);
    setFeedback(null);
    try {
      const res = await deletePeriod(deleteConfirm.id, { force: true });
      if (res.ok) {
        const deletedTitle = deleteConfirm.title;
        setDeleteConfirm(null);
        setDeleteError(null);
        setFeedback({
          text: `تم حذف الفترة نهائياً: ${deletedTitle}`,
          isError: false,
        });
      } else {
        setDeleteError(res.errorMessage ?? 'تعذر حذف الفترة.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveFromDeleteDialog = () => {
    if (!deleteConfirm) return;
    const period = periods.find((p) => p.id === deleteConfirm.id);
    setDeleteConfirm(null);
    if (period && period.archived_at === null) {
      void handleToggleArchive(period);
    }
  };

  return (
    <div className="settings-sections-stack">
      {feedback && (
        <div
          className={`status-note ${feedback.isError ? 'is-error' : ''}`}
          role="status"
        >
          {feedback.text}
        </div>
      )}

      <div className="sr-only" aria-live="assertive" role="status">
        {liveAnnouncement}
      </div>

      <section className="settings-group" aria-labelledby="periods-group-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="periods-group-title" className="settings-group-title">
              الفترات الموقوتة والمجموعات اليومية
            </h3>
            <p className="settings-group-desc">
              اسحب مقبض النقاط الست أو استخدم Alt مع الأسهم لإعادة ترتيب كل جانب؛ يمكنك ربط أي فترة بأوقات الصلاة أو بساعة محددة.
            </p>
          </div>

          <div className="settings-group-actions">
            {archivedCount > 0 && (
              <Tooltip
                content={
                  showArchived
                    ? 'إخفاء الفترات المؤرشفة'
                    : 'إظهار الفترات المؤرشفة'
                }
                description="يعرض الفترات التي أرشفتها سابقاً لإمكانية استعادتها أو حذفها."
              >
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowArchived((prev) => !prev)}
                >
                  {showArchived
                    ? 'إخفاء المؤرشف'
                    : `عرض المؤرشف (${archivedCount})`}
                </button>
              </Tooltip>
            )}
            <Tooltip
              content={
                isOnline
                  ? 'إضافة فترة زمنية أو مجموعة يومية جديدة'
                  : 'إضافة الفترات متاحة عند الاتصال بالإنترنت فقط'
              }
              description="يمكن ربط الفترة بأوقات الصلاة أو تحديد ساعة دقيقة ثابتة للبداية أو النهاية."
            >
              <button
                type="button"
                className="btn btn-live"
                data-testid="add-period-btn"
                disabled={!isOnline || busy}
                onClick={openCreateDialog}
              >
                <IconPlus size="sm" />
                <span>إضافة فترة</span>
              </button>
            </Tooltip>
          </div>
        </div>

        <div className="settings-group-body">
          {SIDE_SECTIONS.map((sideMeta) => {
          const sidePeriods = visiblePeriods.filter(
            (p) => p.side === sideMeta.side,
          );
          if (sidePeriods.length === 0) return null;

          const groupDropProps = getGroupDropProps(sideMeta.side);

          return (
            <div key={sideMeta.side} className="schema-group" {...groupDropProps}>
              <div className="schema-side-heading">{sideMeta.label}</div>
              <div>
                {sidePeriods.map((period) => {
                  const isArchived = period.archived_at !== null;
                  const itemProps = getItemProps(period.id);
                  const isDragging =
                    itemProps['data-dnd-dragging'] === 'true';
                  const dropPos = itemProps['data-dnd-drop-position'];

                  return (
                    <div
                      key={period.id}
                      {...itemProps}
                      className={[
                        'schema-item-row',
                        isArchived ? 'is-archived' : '',
                        isDragging ? 'is-dragging' : '',
                        dropPos === 'before' ? 'is-drop-before' : '',
                        dropPos === 'after' ? 'is-drop-after' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-testid={`period-row-${period.id}`}
                    >
                      <div className="schema-row-lead">
                        <Tooltip
                          content={
                            isOnline
                              ? 'إعادة ترتيب الفترة'
                              : 'إعادة الترتيب متاحة عند الاتصال بالإنترنت فقط'
                          }
                          description={
                            isOnline
                              ? 'اسحب المقبض أو اضغط Alt مع السهمين للأعلى والأسفل لتغيير الترتيب داخل نفس القسم.'
                              : undefined
                          }
                          shortcut={isOnline ? ['Alt', '↑ / ↓'] : undefined}
                        >
                          <button
                            type="button"
                            className="drag-handle"
                            data-testid={`period-drag-handle-${period.id}`}
                            aria-label={`إعادة ترتيب ${period.title}`}
                            {...getHandleProps(period.id)}
                          >
                            <IconGripVertical size="sm" />
                          </button>
                        </Tooltip>

                        <div className="schema-item-main">
                          <div className="action-title-line">
                            <span className="action-title">{period.title}</span>
                            {isArchived && (
                              <span className="target-tag">مؤرشفة</span>
                            )}
                          </div>
                          <div className="schema-item-meta nums">
                            <span>{formatAnchorSummaryAr(period)}</span>
                            {period.side === 'TIME_BOUND' && (
                              <span>
                                التنبيه:{' '}
                                {period.ntfy_enabled
                                  ? `${period.ntfy_mode === 'post_start' ? 'بعد البداية' : 'قبل الانتهاء'} (${period.ntfy_offset_min} د)`
                                  : 'متوقف'}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="schema-item-actions is-compact-icons">
                        <Tooltip
                          content={
                            isOnline
                              ? `خصائص فترة ${period.title}`
                              : 'التعديل متاح عند الاتصال بالإنترنت فقط'
                          }
                          description="تغيير الاسم أو أوقات البداية والنهاية أو إعدادات التذكير."
                        >
                          <button
                            type="button"
                            className="btn btn-icon schema-row-icon-btn"
                            data-testid={`period-edit-${period.id}`}
                            aria-label="خصائص"
                            disabled={!isOnline}
                            onClick={() => openEditDialog(period)}
                          >
                            <IconSettings size="sm" />
                          </button>
                        </Tooltip>
                        <Tooltip
                          content={
                            isOnline
                              ? isArchived
                                ? `استعادة فترة ${period.title}`
                                : `أرشفة فترة ${period.title}`
                              : 'تغيير الأرشفة متاح عند الاتصال بالإنترنت فقط'
                          }
                          description={
                            isArchived
                              ? 'إعادة تفعيل الفترة في شاشات اليوم والأسبوع مع حفظ سجلها.'
                              : 'إخفاء الفترة وإيقاف تسجيل جميع أعمالها من بعد تاريخ الأرشفة مع الحفاظ على جميع سجلاتها السابقة.'
                          }
                        >
                          <button
                            type="button"
                            className="btn btn-icon schema-row-icon-btn"
                            data-testid={`period-archive-${period.id}`}
                            aria-label={isArchived ? 'استعادة' : 'أرشفة'}
                            disabled={!isOnline || busy}
                            onClick={() => {
                              void handleToggleArchive(period);
                            }}
                          >
                            {isArchived ? (
                              <IconRefresh size="sm" />
                            ) : (
                              <IconArchive size="sm" />
                            )}
                          </button>
                        </Tooltip>
                        <Tooltip
                          content={
                            isOnline
                              ? `حذف فترة ${period.title}`
                              : 'الحذف متاح عند الاتصال بالإنترنت فقط'
                          }
                          description="يحذف الفترة مباشرة إذا كانت فارغة، أو يعرض تأكيداً قبل حذف السجلات المرتبطة."
                        >
                          <button
                            type="button"
                            className="btn btn-icon btn-danger schema-row-icon-btn"
                            data-testid={`period-delete-${period.id}`}
                            aria-label="حذف"
                            disabled={!isOnline || busy}
                            onClick={() => {
                              void handleRequestDelete(period);
                            }}
                          >
                            <IconTrash size="sm" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
        </div>
      </section>

      <PointerDragGhost dragState={dragState} />

      {/* Period Create / Edit Dialog */}
      <AppDialog
        open={dialogOpen}
        canDismiss={!busy}
        onRequestClose={() => {
          if (!busy) setDialogOpen(false);
        }}
        className="app-dialog dialog-wide"
        aria-labelledby="period-dialog-title"
      >
        {dialogOpen && (
          <form
            onSubmit={(e) => {
              void handleSaveForm(e);
            }}
          >
            <div className="dialog-head">
              <h2 className="dialog-title" id="period-dialog-title">
                {form.id ? `تعديل فترة: ${form.title}` : 'إضافة فترة جديدة'}
              </h2>
              <Tooltip content="إغلاق النافذة" shortcut="Esc">
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label="إغلاق"
                  disabled={busy}
                  onClick={() => {
                    if (!busy) setDialogOpen(false);
                  }}
                >
                  <IconCross size="sm" />
                </button>
              </Tooltip>
            </div>

            <div className="dialog-body dialog-body-scroll">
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
                    content="نوع الفترة"
                    description="«فترة صلاة موقوتة» لها وقت بداية ونهاية محدد وتنبيه ntfy، بينما «مجموعة يومية» مفتوحة طوال اليوم."
                  >
                    <select
                      className="field-select"
                      disabled={form.id !== null}
                      value={form.side}
                      onChange={(e) =>
                        setForm((prev) => ({
                          ...prev,
                          side: e.target.value as PeriodSide,
                        }))
                      }
                    >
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

            <div className="dialog-foot">
              <Tooltip content="إلغاء التعديلات والرجوع" shortcut="Esc">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (!busy) setDialogOpen(false);
                  }}
                  disabled={busy}
                >
                  إلغاء
                </button>
              </Tooltip>
              <button
                type="submit"
                className="btn btn-live"
                aria-busy={busy}
                disabled={!isOnline || busy}
              >
                {busy && (
                  <span className="btn-spinner" aria-hidden="true" />
                )}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ الفترة'}</span>
              </button>
            </div>
          </form>
        )}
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
          handleArchiveFromDeleteDialog();
        }}
        onConfirmForceDelete={() => {
          void handleConfirmForceDelete();
        }}
      />
    </div>
  );
}
