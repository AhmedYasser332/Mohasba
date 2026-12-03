'use client';

import React, { useCallback, useMemo, useState } from 'react';
import {
  AR_STRINGS,
  countOpenQadaaForAction,
  resolveActiveTargetVersion,
  type Action,
  type AnalyticsRole,
} from '@/domain';
import {
  PointerDragGhost,
  usePointerDnd,
  type PointerDndReorderPayload,
} from '../../hooks/use-pointer-dnd';
import { useMohasba } from '../../store/mohasba-provider';
import {
  usePersistedBoolean,
  usePersistedStringSet,
} from '../../utils/disclosure-storage';
import { AppDialog } from '../app-dialog';
import {
  IconArchive,
  IconChevronDown,
  IconCross,
  IconEdit,
  IconExpiredAlert,
  IconGripVertical,
  IconPlus,
  IconRefresh,
  IconTarget,
  IconTrash,
} from '../icons';
import { Tooltip } from '../tooltip';
import {
  DeleteConfirmDialog,
  type DeleteConfirmState,
} from './delete-confirm-dialog';
import { TargetEvolutionDialog } from './target-evolution-dialog';

interface ActionFormState {
  id: string | null;
  title: string;
  period_id: string;
  bound_time_period_id: string;
  default_disabled_days: number[];
  include_in_normal_day_preset: boolean;
  is_mosque_action: boolean;
  is_qadaa_eligible: boolean;
  supports_percentage: boolean;
  analytics_role: AnalyticsRole;
  initial_target_label: string;
  original_is_qadaa_eligible: boolean;
}

const WEEKDAY_OPTIONS: ReadonlyArray<{ day: number; label: string }> = [
  { day: 6, label: 'السبت' },
  { day: 0, label: 'الأحد' },
  { day: 1, label: 'الاثنين' },
  { day: 2, label: 'الثلاثاء' },
  { day: 3, label: 'الأربعاء' },
  { day: 4, label: 'الخميس' },
  { day: 5, label: 'الجمعة' },
];

const ROLE_LABELS: Record<AnalyticsRole, string> = {
  standard: 'عادي / سنن وأذكار',
  core_jamaah: AR_STRINGS.analytics.coreJamaahLabel,
  core_habit: 'عادة أساسية',
};

export function ActionsSection() {
  const {
    periods,
    actions,
    targetVersions,
    logs,
    isOnline,
    todayIslamicDate,
    createAction,
    updateAction,
    deleteAction,
    reorderSchema,
  } = useMohasba();

  const [showArchived, setShowArchived] = usePersistedBoolean(
    'mohasba.ui.settings-actions-show-archived',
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

  const [expandedPeriodIds, setExpandedPeriodIds] = usePersistedStringSet(
    'mohasba.ui.settings-actions-expanded-periods',
  );

  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [form, setForm] = useState<ActionFormState | null>(null);

  const [renameTarget, setRenameTarget] = useState<Action | null>(null);
  const [renameTitle, setRenameTitle] = useState('');

  const [evolveAction, setEvolveAction] = useState<Action | null>(null);

  const sortedPeriods = useMemo(
    () => [...periods].sort((a, b) => a.sort_order - b.sort_order),
    [periods],
  );

  const visiblePeriods = useMemo(() => {
    if (showArchived) return sortedPeriods;
    return sortedPeriods.filter((p) => p.archived_at === null);
  }, [showArchived, sortedPeriods]);

  const timeBoundPeriods = useMemo(
    () =>
      sortedPeriods.filter(
        (p) => p.side === 'TIME_BOUND' && p.archived_at === null,
      ),
    [sortedPeriods],
  );

  const archivedCount = useMemo(
    () => actions.filter((a) => a.archived_at !== null).length,
    [actions],
  );

  const effectiveToday =
    todayIslamicDate ?? new Date().toISOString().slice(0, 10);

  const liveQadaaWarningCount = useMemo(() => {
    if (!form || !form.id) return 0;
    if (!form.original_is_qadaa_eligible || form.is_qadaa_eligible) return 0;
    const actionObj = actions.find((a) => a.id === form.id);
    if (!actionObj) return 0;
    return countOpenQadaaForAction(
      actionObj.id,
      logs,
      effectiveToday,
      actionObj,
    );
  }, [actions, effectiveToday, form, logs]);

  const visibleActionsByPeriod = useMemo(() => {
    const map = new Map<string, Action[]>();
    for (const p of visiblePeriods) {
      const list = actions
        .filter((a) => a.period_id === p.id)
        .filter((a) => showArchived || a.archived_at === null)
        .sort((a, b) => a.sort_order - b.sort_order);
      map.set(p.id, list);
    }
    return map;
  }, [actions, showArchived, visiblePeriods]);

  const dndActions = useMemo(() => {
    const flat: Action[] = [];
    for (const p of visiblePeriods) {
      flat.push(...(visibleActionsByPeriod.get(p.id) ?? []));
    }
    return flat;
  }, [visibleActionsByPeriod, visiblePeriods]);

  const periodTitleById = useMemo(
    () => new Map(periods.map((p) => [p.id, p.title])),
    [periods],
  );

  const isGroupCollapsed = useCallback(
    (periodId: string) => !expandedPeriodIds.has(periodId),
    [expandedPeriodIds],
  );

  const handleHoverCollapsedGroup = useCallback((periodId: string) => {
    setExpandedPeriodIds((prev) => {
      if (prev.has(periodId)) return prev;
      const next = new Set(prev);
      next.add(periodId);
      return next;
    });
  }, [setExpandedPeriodIds]);

  const handleDndReorder = async (payload: PointerDndReorderPayload) => {
    if (!isOnline || busy) return;

    const items: Array<{ id: string; sort_order: number; period_id?: string }> =
      [];

    const buildPeriodItems = (periodId: string, orderedVisibleIds: string[]) => {
      const archivedTailIds = showArchived
        ? []
        : actions
            .filter(
              (a) =>
                a.period_id === periodId &&
                a.archived_at !== null &&
                a.id !== payload.activeId,
            )
            .sort((a, b) => a.sort_order - b.sort_order)
            .map((a) => a.id);

      const fullIds = [...orderedVisibleIds, ...archivedTailIds];
      fullIds.forEach((id, idx) => {
        const movedAcross =
          payload.fromGroupId !== payload.toGroupId && id === payload.activeId;
        items.push({
          id,
          sort_order: idx + 1,
          ...(movedAcross ? { period_id: payload.toGroupId } : {}),
        });
      });
    };

    buildPeriodItems(payload.toGroupId, payload.targetGroupItemIds);
    if (payload.fromGroupId !== payload.toGroupId) {
      buildPeriodItems(payload.fromGroupId, payload.sourceGroupItemIds);
    }

    if (items.length === 0) return;

    setBusy(true);
    setFeedback(null);
    try {
      const res = await reorderSchema({ target: 'actions', items });
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? 'تعذر إعادة ترتيب الأعمال.',
          isError: true,
        });
      } else if (payload.fromGroupId !== payload.toGroupId) {
        const targetName = periodTitleById.get(payload.toGroupId) ?? '';
        setFeedback({
          text: `تم نقل العمل إلى «${targetName}» بنجاح.`,
          isError: false,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const {
    dragState,
    getHandleProps,
    getItemProps,
    getGroupDropProps,
    liveAnnouncement,
  } = usePointerDnd<Action>({
    items: dndActions,
    getId: (a) => a.id,
    getGroupId: (a) => a.period_id,
    getLabel: (a) => a.title,
    groupOrder: visiblePeriods.map((p) => p.id),
    getGroupLabel: (pid) => periodTitleById.get(pid) ?? '',
    isGroupCollapsed,
    allowCrossGroup: true,
    disabled: !isOnline || busy,
    onReorder: handleDndReorder,
    onHoverCollapsedGroup: handleHoverCollapsedGroup,
  });

  const allPeriodsExpanded =
    visiblePeriods.length > 0 &&
    visiblePeriods.every((p) => expandedPeriodIds.has(p.id));

  const togglePeriodExpanded = (periodId: string) => {
    setExpandedPeriodIds((prev) => {
      const next = new Set(prev);
      if (next.has(periodId)) {
        next.delete(periodId);
      } else {
        next.add(periodId);
      }
      return next;
    });
  };

  const expandAllPeriods = () => {
    setExpandedPeriodIds(new Set(visiblePeriods.map((p) => p.id)));
  };

  const collapseAllPeriods = () => {
    setExpandedPeriodIds(new Set());
  };

  const openCreateDialog = () => {
    const defaultPeriodId =
      sortedPeriods.find((p) => p.archived_at === null)?.id ??
      sortedPeriods[0]?.id ??
      '';
    setFeedback(null);
    setForm({
      id: null,
      title: '',
      period_id: defaultPeriodId,
      bound_time_period_id: '',
      default_disabled_days: [],
      include_in_normal_day_preset: false,
      is_mosque_action: false,
      is_qadaa_eligible: false,
      supports_percentage: false,
      analytics_role: 'standard',
      initial_target_label: '',
      original_is_qadaa_eligible: false,
    });
    setEditDialogOpen(true);
  };

  const openEditDialog = (action: Action) => {
    setFeedback(null);
    setForm({
      id: action.id,
      title: action.title,
      period_id: action.period_id,
      bound_time_period_id: action.bound_time_period_id ?? '',
      default_disabled_days: [...action.default_disabled_days],
      include_in_normal_day_preset: action.include_in_normal_day_preset,
      is_mosque_action: action.is_mosque_action,
      is_qadaa_eligible: action.is_qadaa_eligible,
      supports_percentage: action.supports_percentage,
      analytics_role: action.analytics_role,
      initial_target_label: '',
      original_is_qadaa_eligible: action.is_qadaa_eligible,
    });
    setEditDialogOpen(true);
  };

  const toggleDisabledDay = (day: number) => {
    setForm((prev) => {
      if (!prev) return prev;
      const exists = prev.default_disabled_days.includes(day);
      return {
        ...prev,
        default_disabled_days: exists
          ? prev.default_disabled_days.filter((d) => d !== day)
          : [...prev.default_disabled_days, day],
      };
    });
  };

  const handleSaveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || !isOnline || busy || !form.title.trim() || !form.period_id) {
      return;
    }

    setBusy(true);
    setFeedback(null);

    try {
      const selectedPeriod = periods.find((p) => p.id === form.period_id);
      const boundId =
        selectedPeriod?.side === 'DAILY_GROUP' && form.bound_time_period_id
          ? form.bound_time_period_id
          : null;

      if (form.id) {
        const res = await updateAction(form.id, {
          title: form.title.trim(),
          period_id: form.period_id,
          bound_time_period_id: boundId,
          default_disabled_days: form.default_disabled_days,
          include_in_normal_day_preset: form.include_in_normal_day_preset,
          is_mosque_action: form.is_mosque_action,
          is_qadaa_eligible: form.is_qadaa_eligible,
          supports_percentage: form.supports_percentage,
          analytics_role: form.analytics_role,
        });
        if (res.ok) {
          setEditDialogOpen(false);
          setFeedback({
            text: `تم تحديث العمل: ${form.title.trim()}`,
            isError: false,
          });
        } else {
          setFeedback({
            text: res.errorMessage ?? 'تعذر تحديث العمل.',
            isError: true,
          });
        }
      } else {
        const siblings = actions.filter((a) => a.period_id === form.period_id);
        const maxSort = siblings.reduce(
          (acc, a) => Math.max(acc, a.sort_order),
          0,
        );
        const initialTargetLabel = form.initial_target_label.trim();
        const res = await createAction({
          title: form.title.trim(),
          period_id: form.period_id,
          bound_time_period_id: boundId,
          sort_order: maxSort + 1,
          default_disabled_days: form.default_disabled_days,
          include_in_normal_day_preset: form.include_in_normal_day_preset,
          is_mosque_action: form.is_mosque_action,
          is_qadaa_eligible: form.is_qadaa_eligible,
          supports_percentage: form.supports_percentage,
          analytics_role: form.analytics_role,
          ...(initialTargetLabel
            ? {
                initial_target: {
                  target_label: initialTargetLabel,
                  direction: 'level_up',
                },
              }
            : {}),
        });
        if (res.ok) {
          setExpandedPeriodIds((prev) => {
            const next = new Set(prev);
            next.add(form.period_id);
            return next;
          });
          setEditDialogOpen(false);
          setFeedback({
            text: `تمت إضافة العمل: ${form.title.trim()}`,
            isError: false,
          });
        } else {
          setFeedback({
            text: res.errorMessage ?? 'تعذر إنشاء العمل.',
            isError: true,
          });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSimpleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !isOnline || busy || !renameTitle.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateAction(renameTarget.id, {
        title: renameTitle.trim(),
      });
      if (res.ok) {
        setRenameTarget(null);
        setFeedback({
          text: `تم تعديل الاسم إلى: ${renameTitle.trim()}`,
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر تعديل الاسم.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleArchive = async (action: Action) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const isArchived = action.archived_at !== null;
      const res = await updateAction(action.id, {
        archived_at: isArchived ? null : effectiveToday,
      });
      if (res.ok) {
        setFeedback({
          text: isArchived
            ? `تمت استعادة العمل: ${action.title}`
            : `تمت أرشفة العمل: ${action.title}`,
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

  const handleRequestDeleteAction = async (action: Action) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await deleteAction(action.id, { force: false });
      if (res.ok) {
        setFeedback({
          text: `تم حذف العمل نهائياً: ${action.title}`,
          isError: false,
        });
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
      setFeedback({
        text: res.errorMessage ?? 'تعذر حذف العمل.',
        isError: true,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmForceDeleteAction = async () => {
    if (!deleteConfirm || !isOnline || busy) return;
    setBusy(true);
    setDeleteError(null);
    setFeedback(null);
    try {
      const res = await deleteAction(deleteConfirm.id, { force: true });
      if (res.ok) {
        const deletedTitle = deleteConfirm.title;
        setDeleteConfirm(null);
        setDeleteError(null);
        setFeedback({
          text: `تم حذف العمل نهائياً: ${deletedTitle}`,
          isError: false,
        });
      } else {
        setDeleteError(res.errorMessage ?? 'تعذر حذف العمل.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveFromDeleteDialog = async () => {
    if (!deleteConfirm) return;
    const action = actions.find((a) => a.id === deleteConfirm.id);
    setDeleteConfirm(null);
    if (action && action.archived_at === null) {
      await handleToggleArchive(action);
    }
  };

  const selectedFormPeriod = form
    ? periods.find((p) => p.id === form.period_id)
    : null;

  return (
    <div className="settings-sections-stack">
      {feedback && (
        <div className={`status-note ${feedback.isError ? 'is-error' : ''}`}>
          {feedback.text}
        </div>
      )}

      <div className="sr-only" aria-live="assertive" role="status">
        {liveAnnouncement}
      </div>

      <section className="settings-group" aria-labelledby="actions-group-title">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="actions-group-title" className="settings-group-title">
              قائمة الأعمال حسب الفترات
            </h3>
            <p className="settings-group-desc">
              اسحب من مقبض الترتيب لنقل العمل داخل الفترة أو بين الفترات؛ الأرشفة تحفظ السجل التاريخي بالكامل.
            </p>
          </div>
          <div className="settings-group-actions">
            <Tooltip
              content="توسيع كل الفترات"
              description="يفتح جميع مجموعات الفترات لعرض الأعمال بداخلها."
            >
              <button
                type="button"
                className="btn"
                data-testid="actions-expand-all-btn"
                disabled={visiblePeriods.length === 0 || allPeriodsExpanded}
                onClick={expandAllPeriods}
              >
                توسيع الفترات
              </button>
            </Tooltip>
            <Tooltip
              content="طيّ كل الفترات"
              description="يغلق جميع مجموعات الفترات للاختصار."
            >
              <button
                type="button"
                className="btn"
                data-testid="actions-collapse-all-btn"
                disabled={expandedPeriodIds.size === 0}
                onClick={collapseAllPeriods}
              >
                طيّ الفترات
              </button>
            </Tooltip>
            {archivedCount > 0 && (
              <Tooltip
                content={showArchived ? 'إخفاء الأعمال المؤرشفة' : 'عرض الأعمال المؤرشفة'}
                description="يُظهر أو يخفي الأعمال المؤرشفة لإمكانية استعادتها أو حذفها نهائياً."
              >
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowArchived((prev) => !prev)}
                >
                  {showArchived ? 'إخفاء المؤرشف' : `عرض المؤرشف (${archivedCount})`}
                </button>
              </Tooltip>
            )}
            <Tooltip
              content="إضافة عمل جديد"
              description={
                isOnline
                  ? 'ينشئ عملاً جديداً ضمن الفترة المختارة مع تحديد خصائص القضاء والنسبة والمسجد.'
                  : 'إضافة الأعمال متاحة أثناء الاتصال بالإنترنت فقط.'
              }
            >
              <button
                type="button"
                className="btn btn-live"
                data-testid="add-action-btn"
                disabled={!isOnline || busy || periods.length === 0}
                onClick={openCreateDialog}
              >
                <IconPlus size="sm" />
                <span>إضافة عمل</span>
              </button>
            </Tooltip>
          </div>
        </div>

        <div className="settings-group-body">
          {visiblePeriods.map((period) => {
            const visibleInPeriod = visibleActionsByPeriod.get(period.id) ?? [];
            if (
              visibleInPeriod.length === 0 &&
              period.archived_at !== null
            ) {
              return null;
            }

            const isPeriodOpen = expandedPeriodIds.has(period.id);
            const groupDropProps = getGroupDropProps(period.id);
            const isOverGroup = groupDropProps['data-dnd-group-over'] === 'true';

            return (
              <div
                key={period.id}
                className="nested-period-group"
                {...groupDropProps}
              >
                <h4 className="nested-period-heading">
                  <Tooltip
                    content={isPeriodOpen ? `طيّ أعمال ${period.title}` : `عرض أعمال ${period.title}`}
                    description="اضغط لفتح أو إغلاق قائمة الأعمال داخل هذه الفترة."
                  >
                    <button
                      type="button"
                      id={`actions-period-trigger-${period.id}`}
                      className={`nested-period-trigger ${isOverGroup ? 'is-drop-target' : ''}`}
                      data-testid={`actions-period-toggle-${period.id}`}
                      aria-expanded={isPeriodOpen}
                      aria-controls={`actions-period-panel-${period.id}`}
                      onClick={() => togglePeriodExpanded(period.id)}
                    >
                      <span className="accordion-title-group">
                        <IconChevronDown
                          size="sm"
                          className={`accordion-chevron ${isPeriodOpen ? '' : 'is-closed'}`}
                        />
                        <span>{period.title}</span>
                      </span>
                      <span className="count-chip nums">
                        {visibleInPeriod.length}
                      </span>
                    </button>
                  </Tooltip>
                </h4>

                {isPeriodOpen && (
                  <div
                    id={`actions-period-panel-${period.id}`}
                    role="region"
                    aria-labelledby={`actions-period-trigger-${period.id}`}
                    className={`nested-period-body ${isOverGroup ? 'is-drop-target' : ''}`}
                  >
                    {visibleInPeriod.length === 0 ? (
                      <div className="empty-state">
                        <span>لا توجد أعمال في هذه الفترة؛ اسحب عملاً هنا لإضافته.</span>
                      </div>
                    ) : (
                      visibleInPeriod.map((action) => {
                        const activeTarget = resolveActiveTargetVersion(
                          targetVersions,
                          action.id,
                          effectiveToday,
                        );
                        const isArchived = action.archived_at !== null;
                        const itemProps = getItemProps(action.id);
                        const isDragging =
                          itemProps['data-dnd-dragging'] === 'true';
                        const dropPos = itemProps['data-dnd-drop-position'];

                        return (
                          <div
                            key={action.id}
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
                            data-testid={`settings-action-${action.id}`}
                          >
                            <div className="schema-row-lead">
                              <Tooltip
                                content="إعادة ترتيب أو نقل العمل"
                                description={
                                  isOnline
                                    ? 'اسحب لإعادة الترتيب أو النقل لفترة أخرى.'
                                    : 'إعادة الترتيب متاحة عند الاتصال بالإنترنت فقط.'
                                }
                                shortcut={['Alt', '↑ / ↓']}
                              >
                                <button
                                  type="button"
                                  className="drag-handle"
                                  data-testid={`action-drag-handle-${action.id}`}
                                  aria-label={`إعادة ترتيب ${action.title}`}
                                  {...getHandleProps(action.id)}
                                >
                                  <IconGripVertical size="sm" />
                                </button>
                              </Tooltip>

                              <div className="schema-item-main">
                                <div className="action-title-line">
                                  <span className="action-title">
                                    {action.title}
                                  </span>
                                  {activeTarget && (
                                    <span className="target-tag">
                                      {activeTarget.target_label}
                                    </span>
                                  )}
                                  {isArchived && (
                                    <span className="target-tag">مؤرشف</span>
                                  )}
                                </div>
                                <div className="schema-item-meta">
                                  {action.is_qadaa_eligible && <span>يُقضى</span>}
                                  {action.supports_percentage && (
                                    <span>نسبة مئوية</span>
                                  )}
                                  {action.is_mosque_action && <span>مسجد</span>}
                                  {action.analytics_role !== 'standard' && (
                                    <span>
                                      {ROLE_LABELS[action.analytics_role]}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="schema-item-actions">
                              <div className="schema-action-cluster">
                                <Tooltip
                                  content="تعديل الاسم فقط"
                                  description="يغيّر اسم العمل الظاهر دون فتح نسخة هدف جديدة أو التأثير على السجلات السابقة."
                                >
                                  <button
                                    type="button"
                                    className="btn"
                                    data-testid={`action-rename-${action.id}`}
                                    disabled={!isOnline || busy}
                                    onClick={() => {
                                      setRenameTarget(action);
                                      setRenameTitle(action.title);
                                    }}
                                  >
                                    <span>
                                      {AR_STRINGS.settings.simpleRenameAction}
                                    </span>
                                  </button>
                                </Tooltip>
                                <Tooltip
                                  content="تطوير الهدف"
                                  description="يضيف نسخة هدف جديدة بتاريخ سريان محدد لحفظ تاريخ التدرّج ونتائج القضاء السابقة."
                                >
                                  <button
                                    type="button"
                                    className="btn"
                                    data-testid={`action-evolve-${action.id}`}
                                    disabled={!isOnline || busy}
                                    onClick={() => setEvolveAction(action)}
                                  >
                                    <IconTarget size="sm" />
                                    <span>
                                      {AR_STRINGS.settings.evolveTargetAction}
                                    </span>
                                  </button>
                                </Tooltip>
                              </div>

                              <div className="schema-action-cluster">
                                <Tooltip
                                  content="تعديل خصائص العمل"
                                  description="ضبط الفترة، القضاء، النسبة المئوية، المسجد، أيام التعطيل، والدور التحليلي."
                                >
                                  <button
                                    type="button"
                                    className="btn"
                                    data-testid={`action-edit-${action.id}`}
                                    disabled={!isOnline || busy}
                                    onClick={() => openEditDialog(action)}
                                  >
                                    <IconEdit size="sm" />
                                    <span>خصائص</span>
                                  </button>
                                </Tooltip>
                                <Tooltip
                                  content={
                                    isArchived
                                      ? 'استعادة العمل المؤرشف'
                                      : 'أرشفة العمل'
                                  }
                                  description={
                                    isArchived
                                      ? 'يُعيد العمل للظهور في الجدول اليومي والأسبوعي.'
                                      : 'يُخفي العمل من الجداول الجديدة مع الحفاظ الكامل على تاريخه وإحصائياته.'
                                  }
                                >
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={!isOnline || busy}
                                    onClick={() => {
                                      void handleToggleArchive(action);
                                    }}
                                  >
                                    {isArchived ? (
                                      <>
                                        <IconRefresh size="sm" />
                                        <span>
                                          {AR_STRINGS.settings.restoreAction}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <IconArchive size="sm" />
                                        <span>
                                          {AR_STRINGS.settings.archiveAction}
                                        </span>
                                      </>
                                    )}
                                  </button>
                                </Tooltip>
                                <Tooltip
                                  content={`حذف عمل ${action.title}`}
                                  description={
                                    isOnline
                                      ? 'يحذف العمل نهائياً (أو يقترح الأرشفة أولاً إذا كان مرتبطاً بسجلات).'
                                      : 'الحذف متاح عند الاتصال بالإنترنت فقط.'
                                  }
                                >
                                  <button
                                    type="button"
                                    className="btn btn-danger"
                                    data-testid={`action-delete-${action.id}`}
                                    disabled={!isOnline || busy}
                                    onClick={() => {
                                      void handleRequestDeleteAction(action);
                                    }}
                                  >
                                    <IconTrash size="sm" />
                                    <span>حذف</span>
                                  </button>
                                </Tooltip>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <PointerDragGhost dragState={dragState} />

      {/* Create / Full Edit Action Dialog */}
      <AppDialog
        open={editDialogOpen && Boolean(form)}
        onRequestClose={() => setEditDialogOpen(false)}
        className="app-dialog dialog-wide"
        aria-labelledby="action-dialog-title"
      >
        {editDialogOpen && form && (
          <form
            onSubmit={(e) => {
              void handleSaveAction(e);
            }}
          >
            <div className="dialog-head">
              <h2 className="dialog-title" id="action-dialog-title">
                {form.id ? `تعديل خصائص: ${form.title}` : 'إضافة عمل جديد'}
              </h2>
              <Tooltip content="إغلاق" shortcut={['Esc']}>
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label="إغلاق"
                  onClick={() => setEditDialogOpen(false)}
                >
                  <IconCross size="sm" />
                </button>
              </Tooltip>
            </div>

            <div className="dialog-body dialog-body-scroll">
              <div className="field-grid">
                <label className="field-label">
                  <span>اسم العمل</span>
                  <input
                    type="text"
                    className="field-input"
                    required
                    maxLength={120}
                    value={form.title}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev ? { ...prev, title: e.target.value } : prev,
                      )
                    }
                  />
                </label>

                <label className="field-label">
                  <span>الفترة / المجموعة</span>
                  <select
                    className="field-select"
                    value={form.period_id}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev ? { ...prev, period_id: e.target.value } : prev,
                      )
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
                  <select
                    className="field-select"
                    value={form.analytics_role}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev
                          ? {
                              ...prev,
                              analytics_role: e.target.value as AnalyticsRole,
                            }
                          : prev,
                      )
                    }
                  >
                    <option value="standard">عادي / سنن وأذكار</option>
                    <option value="core_jamaah">
                      {AR_STRINGS.analytics.coreJamaahLabel}
                    </option>
                    <option value="core_habit">عادة أساسية</option>
                  </select>
                </label>

                {selectedFormPeriod?.side === 'DAILY_GROUP' && (
                  <label className="field-label">
                    <span>ربط بفترة صلاة (اختياري)</span>
                    <select
                      className="field-select"
                      value={form.bound_time_period_id}
                      onChange={(e) =>
                        setForm((prev) =>
                          prev
                            ? { ...prev, bound_time_period_id: e.target.value }
                            : prev,
                        )
                      }
                    >
                      <option value="">بدون ربط بفترة</option>
                      {timeBoundPeriods.map((tp) => (
                        <option key={tp.id} value={tp.id}>
                          {tp.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {!form.id && (
                  <label className="field-label">
                    <span>الهدف الابتدائي (اختياري)</span>
                    <input
                      type="text"
                      className="field-input"
                      maxLength={80}
                      placeholder="مثال: 10 صفحات"
                      value={form.initial_target_label}
                      onChange={(e) =>
                        setForm((prev) =>
                          prev
                            ? { ...prev, initial_target_label: e.target.value }
                            : prev,
                        )
                      }
                    />
                  </label>
                )}
              </div>

              <div className="field-grid">
                <label className="check-row">
                  <input
                    type="checkbox"
                    data-testid="action-qadaa-checkbox"
                    checked={form.is_qadaa_eligible}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev
                          ? { ...prev, is_qadaa_eligible: e.target.checked }
                          : prev,
                      )
                    }
                  />
                  <span>قابل للقضاء عند الفوات</span>
                </label>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.supports_percentage}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev
                          ? { ...prev, supports_percentage: e.target.checked }
                          : prev,
                      )
                    }
                  />
                  <span>يدعم تسجيل نسبة مئوية</span>
                </label>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.is_mosque_action}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev
                          ? { ...prev, is_mosque_action: e.target.checked }
                          : prev,
                      )
                    }
                  />
                  <span>ضمن زر تم ما في المسجد</span>
                </label>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={form.include_in_normal_day_preset}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev
                          ? {
                              ...prev,
                              include_in_normal_day_preset: e.target.checked,
                            }
                          : prev,
                      )
                    }
                  />
                  <span>ضمن زر يوم اعتيادي</span>
                </label>
              </div>

              {liveQadaaWarningCount > 0 && (
                <div
                  className="confirm-banner"
                  data-testid="qadaa-disable-warning"
                  role="alert"
                >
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
                      <button
                        key={opt.day}
                        type="button"
                        className={`btn ${active ? 'btn-primary' : ''}`}
                        aria-pressed={active}
                        onClick={() => toggleDisabledDay(opt.day)}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="dialog-foot">
              <button
                type="button"
                className="btn"
                onClick={() => setEditDialogOpen(false)}
                disabled={busy}
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="btn btn-live"
                data-testid="action-edit-save"
                aria-busy={busy}
                disabled={!isOnline || busy}
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ العمل'}</span>
              </button>
            </div>
          </form>
        )}
      </AppDialog>

      {/* Simple Rename Dialog */}
      <AppDialog
        open={Boolean(renameTarget)}
        onRequestClose={() => setRenameTarget(null)}
        className="app-dialog"
        aria-labelledby="simple-rename-title"
      >
        {renameTarget && (
          <form
            onSubmit={(e) => {
              void handleSimpleRenameSubmit(e);
            }}
          >
            <div className="dialog-head">
              <h2 className="dialog-title" id="simple-rename-title">
                {AR_STRINGS.settings.simpleRenameAction}
              </h2>
              <Tooltip content="إغلاق" shortcut={['Esc']}>
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label="إغلاق"
                  onClick={() => setRenameTarget(null)}
                >
                  <IconCross size="sm" />
                </button>
              </Tooltip>
            </div>
            <div className="dialog-body">
              <span className="panel-meta">
                يغيّر الاسم الظاهر فقط دون إنشاء نسخة هدف جديدة أو فترة تكيّف.
              </span>
              <label className="field-label">
                <span>الاسم الجديد</span>
                <input
                  type="text"
                  className="field-input"
                  required
                  maxLength={120}
                  value={renameTitle}
                  onChange={(e) => setRenameTitle(e.target.value)}
                />
              </label>
            </div>
            <div className="dialog-foot">
              <button
                type="button"
                className="btn"
                onClick={() => setRenameTarget(null)}
                disabled={busy}
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="btn btn-live"
                aria-busy={busy}
                disabled={!isOnline || busy}
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ الاسم'}</span>
              </button>
            </div>
          </form>
        )}
      </AppDialog>

      {/* Target Evolution Dialog */}
      <TargetEvolutionDialog
        action={evolveAction}
        onClose={() => setEvolveAction(null)}
        onChanged={(msg) => setFeedback({ text: msg, isError: false })}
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
          void handleConfirmForceDeleteAction();
        }}
      />
    </div>
  );
}
