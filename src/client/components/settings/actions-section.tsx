'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AR_STRINGS,
  computeHistorySafeArchiveDate,
  countOpenQadaaForAction,
  getActionBoundPeriodIds,
  isValidCalendarIsoDate,
  makeCellKey,
  normalizeDisabledDaysList,
  resolveActiveTargetVersion,
  suggestEvolutionEffectiveDate,
  type Action,
  type AnalyticsRole,
  type Period,
} from '@/domain';
import {
  PointerDragGhost,
  usePointerDnd,
  type PointerDndReorderPayload,
} from '../../hooks/use-pointer-dnd';
import type { LocalDailyLog } from '../../db/idb';
import { useMohasba } from '../../store/mohasba-provider';
import {
  usePersistedBoolean,
  usePersistedStringSet,
} from '../../utils/disclosure-storage';
import { AppDialog } from '../app-dialog';
import {
  IconArchive,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCross,
  IconEdit,
  IconExpiredAlert,
  IconGripVertical,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconTarget,
  IconTrash,
} from '../icons';
import {
  DisabledDaysSchedulePanel,
  MultiPeriodBindingField,
  WEEKDAY_OPTIONS,
  areNumberArraysEqual,
  areStringSetsEqual,
} from '../quick-edit-dialogs';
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
  bound_time_period_ids: string[];
  default_disabled_days: number[];
  disabled_days_effective_from: string;
  apply_disabled_days_from_start: boolean;
  disabled_days_touched: boolean;
  include_in_normal_day_preset: boolean;
  is_mosque_action: boolean;
  is_qadaa_eligible: boolean;
  supports_percentage: boolean;
  analytics_role: AnalyticsRole;
  initial_target_label: string;
  original_is_qadaa_eligible: boolean;
}

const ROLE_LABELS: Record<AnalyticsRole, string> = {
  standard: 'عادي / سنن وأذكار',
  core_jamaah: AR_STRINGS.analytics.coreJamaahLabel,
  core_habit: 'عادة أساسية',
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

function buildFormStateFromAction(
  action: Action,
  effectiveToday: string,
  todayLog?: LocalDailyLog,
): ActionFormState {
  return {
    id: action.id,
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
    disabled_days_touched: false,
    include_in_normal_day_preset: action.include_in_normal_day_preset,
    is_mosque_action: action.is_mosque_action,
    is_qadaa_eligible: action.is_qadaa_eligible,
    supports_percentage: action.supports_percentage,
    analytics_role: action.analytics_role,
    initial_target_label: '',
    original_is_qadaa_eligible: action.is_qadaa_eligible,
  };
}

function isActionDraftDirty(
  draft: ActionFormState,
  saved: Action,
  periodsById: ReadonlyMap<string, Period>,
  activeTimeBoundIdSet: ReadonlySet<string>,
): boolean {
  if (draft.title.trim() !== saved.title) return true;
  if (draft.period_id !== saved.period_id) return true;

  const targetPeriod = periodsById.get(draft.period_id);
  const draftBoundIds =
    targetPeriod?.side === 'DAILY_GROUP'
      ? draft.bound_time_period_ids.filter((id) => activeTimeBoundIdSet.has(id))
      : [];
  const savedBoundIds = getActionBoundPeriodIds(saved).filter((id) =>
    activeTimeBoundIdSet.has(id),
  );
  if (!areStringSetsEqual(draftBoundIds, savedBoundIds)) return true;

  const normDraftDays = normalizeDisabledDaysList(draft.default_disabled_days);
  const normSavedDays = normalizeDisabledDaysList(saved.default_disabled_days);
  if (
    draft.disabled_days_touched ||
    !areNumberArraysEqual(normDraftDays, normSavedDays)
  ) {
    return true;
  }

  if (draft.include_in_normal_day_preset !== saved.include_in_normal_day_preset)
    return true;
  if (draft.is_mosque_action !== saved.is_mosque_action) return true;
  if (draft.is_qadaa_eligible !== saved.is_qadaa_eligible) return true;
  if (draft.supports_percentage !== saved.supports_percentage) return true;
  if (draft.analytics_role !== saved.analytics_role) return true;

  return false;
}

function buildActionPatchFromDraft(
  draft: ActionFormState,
  saved: Action,
  periodsById: ReadonlyMap<string, Period>,
  activeTimeBoundIdSet: ReadonlySet<string>,
): Record<string, unknown> {
  const targetPeriod = periodsById.get(draft.period_id);
  const boundIds =
    targetPeriod?.side === 'DAILY_GROUP'
      ? draft.bound_time_period_ids.filter((id) => activeTimeBoundIdSet.has(id))
      : [];

  const patch: Record<string, unknown> = {
    title: draft.title.trim(),
    period_id: draft.period_id,
    bound_time_period_ids: boundIds,
    bound_time_period_id: boundIds[0] ?? null,
    include_in_normal_day_preset: draft.include_in_normal_day_preset,
    is_mosque_action: draft.is_mosque_action,
    is_qadaa_eligible: draft.is_qadaa_eligible,
    supports_percentage: draft.supports_percentage,
    analytics_role: draft.analytics_role,
  };

  const normDraftDays = normalizeDisabledDaysList(draft.default_disabled_days);
  const normSavedDays = normalizeDisabledDaysList(saved.default_disabled_days);
  if (
    draft.disabled_days_touched ||
    !areNumberArraysEqual(normDraftDays, normSavedDays)
  ) {
    patch.default_disabled_days = normDraftDays;
    if (draft.apply_disabled_days_from_start) {
      patch.apply_disabled_days_from_start = true;
    } else {
      patch.disabled_days_effective_from = draft.disabled_days_effective_from;
    }
  }

  return patch;
}

function formatUnsavedCountLabel(count: number): string {
  if (count === 1) return 'لديك عمل واحد بتعديلات غير محفوظة';
  if (count === 2) return 'لديك عملان بتعديلات غير محفوظة';
  return `لديك ${count} أعمال بتعديلات غير محفوظة`;
}

export function ActionsSection({
  onNavigateToPeriods,
}: {
  onNavigateToPeriods?: () => void;
} = {}) {
  const {
    periods,
    actions,
    targetVersions,
    logs,
    logsByKey,
    isOnline,
    todayIslamicDate,
    createAction,
    updateAction,
    batchUpdateActions,
    deleteAction,
    reorderSchema,
  } = useMohasba();

  const [showArchived, setShowArchived] = usePersistedBoolean(
    'mohasba.ui.settings-actions-show-archived',
    false,
  );
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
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

  const [pendingActionDrafts, setPendingActionDrafts] = useState<
    Record<string, ActionFormState>
  >({});

  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [form, setForm] = useState<ActionFormState | null>(null);

  const [renameTarget, setRenameTarget] = useState<Action | null>(null);
  const [renameTitle, setRenameTitle] = useState('');

  const [evolveAction, setEvolveAction] = useState<Action | null>(null);

  const sortedPeriods = useMemo(
    () => [...periods].sort((a, b) => a.sort_order - b.sort_order),
    [periods],
  );

  const periodsById = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods],
  );

  const actionsById = useMemo(
    () => new Map(actions.map((a) => [a.id, a])),
    [actions],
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

  const activeTimeBoundIdSet = useMemo(
    () => new Set(timeBoundPeriods.map((tp) => tp.id)),
    [timeBoundPeriods],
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
    const actionObj = actionsById.get(form.id);
    if (!actionObj) return 0;
    return countOpenQadaaForAction(
      actionObj.id,
      logs,
      effectiveToday,
      actionObj,
    );
  }, [actionsById, effectiveToday, form, logs]);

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

  const effectiveDrafts = useMemo(() => {
    const next: Record<string, ActionFormState> = {};
    for (const [id, draft] of Object.entries(pendingActionDrafts)) {
      const saved = actionsById.get(id);
      if (
        saved &&
        isActionDraftDirty(draft, saved, periodsById, activeTimeBoundIdSet)
      ) {
        next[id] = draft;
      }
    }
    if (editDialogOpen && form?.id) {
      const saved = actionsById.get(form.id);
      if (
        saved &&
        isActionDraftDirty(form, saved, periodsById, activeTimeBoundIdSet)
      ) {
        next[form.id] = form;
      } else {
        delete next[form.id];
      }
    } else if (renameTarget) {
      const saved = actionsById.get(renameTarget.id);
      if (saved) {
        const base =
          next[saved.id] ??
          buildFormStateFromAction(
            saved,
            effectiveToday,
            logsByKey.get(makeCellKey(saved.id, effectiveToday)),
          );
        const merged: ActionFormState = { ...base, title: renameTitle };
        if (
          isActionDraftDirty(merged, saved, periodsById, activeTimeBoundIdSet)
        ) {
          next[saved.id] = merged;
        } else {
          delete next[saved.id];
        }
      }
    }
    return next;
  }, [
    actionsById,
    activeTimeBoundIdSet,
    editDialogOpen,
    effectiveToday,
    form,
    logsByKey,
    pendingActionDrafts,
    periodsById,
    renameTarget,
    renameTitle,
  ]);

  const unsavedCount = Object.keys(effectiveDrafts).length;
  const activeDialogActionId =
    editDialogOpen && form?.id
      ? form.id
      : renameTarget
        ? renameTarget.id
        : null;
  const otherUnsavedCount = Object.keys(effectiveDrafts).filter(
    (id) => id !== activeDialogActionId,
  ).length;
  const isEditOrRenameOpen = Boolean(
    (editDialogOpen && form) || renameTarget,
  );

  const isGroupCollapsed = useCallback(
    (periodId: string) => !expandedPeriodIds.has(periodId),
    [expandedPeriodIds],
  );

  const handleHoverCollapsedGroup = useCallback(
    (periodId: string) => {
      setExpandedPeriodIds((prev) => {
        if (prev.has(periodId)) return prev;
        const next = new Set(prev);
        next.add(periodId);
        return next;
      });
    },
    [setExpandedPeriodIds],
  );

  const handleDndReorder = async (payload: PointerDndReorderPayload) => {
    if (!isOnline) return;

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

    setFeedback(null);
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
    disabled: !isOnline,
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

  const stageEditDraft = useCallback(
    (currentForm: ActionFormState | null) => {
      if (!currentForm?.id) return;
      const saved = actionsById.get(currentForm.id);
      if (!saved) return;
      const dirty = isActionDraftDirty(
        currentForm,
        saved,
        periodsById,
        activeTimeBoundIdSet,
      );
      setPendingActionDrafts((prev) => {
        if (!dirty) {
          if (!(saved.id in prev)) return prev;
          const next = { ...prev };
          delete next[saved.id];
          return next;
        }
        return { ...prev, [saved.id]: currentForm };
      });
    },
    [actionsById, activeTimeBoundIdSet, periodsById],
  );

  const stageRenameDraft = useCallback(
    (target: Action | null, titleText: string) => {
      if (!target) return;
      const saved = actionsById.get(target.id);
      if (!saved) return;
      setPendingActionDrafts((prev) => {
        const base =
          prev[saved.id] ??
          buildFormStateFromAction(
            saved,
            effectiveToday,
            logsByKey.get(makeCellKey(saved.id, effectiveToday)),
          );
        const merged: ActionFormState = { ...base, title: titleText };
        const dirty = isActionDraftDirty(
          merged,
          saved,
          periodsById,
          activeTimeBoundIdSet,
        );
        if (!dirty) {
          if (!(saved.id in prev)) return prev;
          const next = { ...prev };
          delete next[saved.id];
          return next;
        }
        return { ...prev, [saved.id]: merged };
      });
    },
    [actionsById, activeTimeBoundIdSet, effectiveToday, logsByKey, periodsById],
  );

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
      bound_time_period_ids: [],
      default_disabled_days: [],
      disabled_days_effective_from: effectiveToday,
      apply_disabled_days_from_start: false,
      disabled_days_touched: false,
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
    const staged = pendingActionDrafts[action.id];
    setForm(
      staged ??
        buildFormStateFromAction(
          action,
          effectiveToday,
          logsByKey.get(makeCellKey(action.id, effectiveToday)),
        ),
    );
    setEditDialogOpen(true);
  };

  const closeEditDialog = useCallback(() => {
    stageEditDraft(form);
    setEditDialogOpen(false);
    setForm(null);
  }, [form, stageEditDraft]);

  const openRenameDialog = (action: Action) => {
    setFeedback(null);
    setRenameTarget(action);
    setRenameTitle(pendingActionDrafts[action.id]?.title ?? action.title);
  };

  const closeRenameDialog = useCallback(() => {
    stageRenameDraft(renameTarget, renameTitle);
    setRenameTarget(null);
    setRenameTitle('');
  }, [renameTarget, renameTitle, stageRenameDraft]);

  const editNavIndex = useMemo(() => {
    if (!editDialogOpen || !form?.id) return -1;
    return dndActions.findIndex((a) => a.id === form.id);
  }, [dndActions, editDialogOpen, form]);

  const renameNavIndex = useMemo(() => {
    if (!renameTarget) return -1;
    return dndActions.findIndex((a) => a.id === renameTarget.id);
  }, [dndActions, renameTarget]);

  const evolveNavIndex = useMemo(() => {
    if (!evolveAction) return -1;
    return dndActions.findIndex((a) => a.id === evolveAction.id);
  }, [dndActions, evolveAction]);

  const navigateEditBy = useCallback(
    (delta: -1 | 1) => {
      if (!form?.id) return;
      const idx = dndActions.findIndex((a) => a.id === form.id);
      if (idx < 0) return;
      const nextAction = dndActions[idx + delta];
      if (!nextAction) return;
      stageEditDraft(form);
      const nextStaged = pendingActionDrafts[nextAction.id];
      setForm(
        nextStaged ??
          buildFormStateFromAction(
            nextAction,
            effectiveToday,
            logsByKey.get(makeCellKey(nextAction.id, effectiveToday)),
          ),
      );
    },
    [
      dndActions,
      effectiveToday,
      form,
      logsByKey,
      pendingActionDrafts,
      stageEditDraft,
    ],
  );

  const navigateRenameBy = useCallback(
    (delta: -1 | 1) => {
      if (!renameTarget) return;
      const idx = dndActions.findIndex((a) => a.id === renameTarget.id);
      if (idx < 0) return;
      const nextAction = dndActions[idx + delta];
      if (!nextAction) return;
      stageRenameDraft(renameTarget, renameTitle);
      setRenameTarget(nextAction);
      setRenameTitle(
        pendingActionDrafts[nextAction.id]?.title ?? nextAction.title,
      );
    },
    [dndActions, pendingActionDrafts, renameTarget, renameTitle, stageRenameDraft],
  );

  const navigateEvolveBy = useCallback(
    (delta: -1 | 1) => {
      if (!evolveAction) return;
      const idx = dndActions.findIndex((a) => a.id === evolveAction.id);
      if (idx < 0) return;
      const nextAction = dndActions[idx + delta];
      if (!nextAction) return;
      setEvolveAction(nextAction);
    },
    [dndActions, evolveAction],
  );

  useEffect(() => {
    const isEditNavActive = Boolean(editDialogOpen && form?.id);
    const isRenameNavActive = Boolean(renameTarget);
    if ((!isEditNavActive && !isRenameNavActive) || deleteConfirm) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!e.altKey && isEditableTarget(e.target)) return;

      e.preventDefault();
      const delta: -1 | 1 = e.key === 'ArrowLeft' ? 1 : -1;
      if (isEditNavActive) {
        navigateEditBy(delta);
      } else if (isRenameNavActive) {
        navigateRenameBy(delta);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    deleteConfirm,
    editDialogOpen,
    form?.id,
    navigateEditBy,
    navigateRenameBy,
    renameTarget,
  ]);

  const toggleDisabledDay = (day: number) => {
    setForm((prev) => {
      if (!prev) return prev;
      const exists = prev.default_disabled_days.includes(day);
      const next = exists
        ? prev.default_disabled_days.filter((d) => d !== day)
        : [...prev.default_disabled_days, day];
      return {
        ...prev,
        default_disabled_days: normalizeDisabledDaysList(next),
        disabled_days_touched: true,
      };
    });
  };

  const toggleBoundPeriod = (periodId: string) => {
    setForm((prev) => {
      if (!prev) return prev;
      const exists = prev.bound_time_period_ids.includes(periodId);
      return {
        ...prev,
        bound_time_period_ids: exists
          ? prev.bound_time_period_ids.filter((id) => id !== periodId)
          : [...prev.bound_time_period_ids, periodId],
      };
    });
  };

  const handleSaveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || !isOnline || createBusy || !form.title.trim() || !form.period_id) {
      return;
    }

    setFeedback(null);
    const selectedPeriod = periodsById.get(form.period_id);
    const boundIds =
      selectedPeriod?.side === 'DAILY_GROUP'
        ? form.bound_time_period_ids.filter((id) => activeTimeBoundIdSet.has(id))
        : [];

    if (form.id) {
      const saved = actionsById.get(form.id);
      const patch = saved
        ? buildActionPatchFromDraft(
            form,
            saved,
            periodsById,
            activeTimeBoundIdSet,
          )
        : {
            title: form.title.trim(),
            period_id: form.period_id,
            bound_time_period_ids: boundIds,
            bound_time_period_id: boundIds[0] ?? null,
            default_disabled_days: normalizeDisabledDaysList(
              form.default_disabled_days,
            ),
            include_in_normal_day_preset: form.include_in_normal_day_preset,
            is_mosque_action: form.is_mosque_action,
            is_qadaa_eligible: form.is_qadaa_eligible,
            supports_percentage: form.supports_percentage,
            analytics_role: form.analytics_role,
          };

      const savedTitle = form.title.trim();
      const savedId = form.id;
      const res = await updateAction(savedId, patch);
      if (res.ok) {
        setPendingActionDrafts((prev) => {
          if (!(savedId in prev)) return prev;
          const next = { ...prev };
          delete next[savedId];
          return next;
        });
        setEditDialogOpen(false);
        setForm(null);
        setFeedback({
          text: `تم تحديث العمل: ${savedTitle}`,
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر تحديث العمل.',
          isError: true,
        });
      }
      return;
    }

    setCreateBusy(true);
    try {
      const siblings = actions.filter((a) => a.period_id === form.period_id);
      const maxSort = siblings.reduce(
        (acc, a) => Math.max(acc, a.sort_order),
        0,
      );
      const initialTargetLabel = form.initial_target_label.trim();
      const normDisabled = normalizeDisabledDaysList(form.default_disabled_days);
      const res = await createAction({
        title: form.title.trim(),
        period_id: form.period_id,
        bound_time_period_ids: boundIds,
        bound_time_period_id: boundIds[0] ?? null,
        sort_order: maxSort + 1,
        default_disabled_days: normDisabled,
        ...(normDisabled.length > 0
          ? form.apply_disabled_days_from_start
            ? { apply_disabled_days_from_start: true }
            : { disabled_days_effective_from: form.disabled_days_effective_from }
          : {}),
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
        setForm(null);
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
    } finally {
      setCreateBusy(false);
    }
  };

  const handleSimpleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !isOnline || !renameTitle.trim()) return;
    setFeedback(null);
    const trimmed = renameTitle.trim();
    const targetId = renameTarget.id;
    const res = await updateAction(targetId, {
      title: trimmed,
    });
    if (res.ok) {
      setPendingActionDrafts((prev) => {
        const existingDraft = prev[targetId];
        if (!existingDraft) return prev;
        const saved = actionsById.get(targetId);
        if (!saved) return prev;
        const updatedSaved = { ...saved, title: trimmed };
        const updatedDraft = { ...existingDraft, title: trimmed };
        if (
          isActionDraftDirty(
            updatedDraft,
            updatedSaved,
            periodsById,
            activeTimeBoundIdSet,
          )
        ) {
          return { ...prev, [targetId]: updatedDraft };
        }
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
      setRenameTarget(null);
      setRenameTitle('');
      setFeedback({
        text: `تم تعديل الاسم إلى: ${trimmed}`,
        isError: false,
      });
    } else {
      setFeedback({
        text: res.errorMessage ?? 'تعذر تعديل الاسم.',
        isError: true,
      });
    }
  };

  const handleSaveAllDrafts = async () => {
    if (!isOnline) return;
    const entries = Object.entries(effectiveDrafts);
    if (entries.length === 0) return;

    const invalid = entries.find(([, draft]) => !draft.title.trim());
    if (invalid) {
      setFeedback({
        text: 'تعذر حفظ الكل: يوجد عمل باسم فارغ، يرجى كتابة الاسم أولاً.',
        isError: true,
      });
      return;
    }

    const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    for (const [id, draft] of entries) {
      const saved = actionsById.get(id);
      if (!saved) continue;
      const normDraftDays = normalizeDisabledDaysList(
        draft.default_disabled_days,
      );
      const normSavedDays = normalizeDisabledDaysList(
        saved.default_disabled_days,
      );
      const needsDisabledEffectiveDate =
        (draft.disabled_days_touched ||
          !areNumberArraysEqual(normDraftDays, normSavedDays)) &&
        !draft.apply_disabled_days_from_start;
      if (
        needsDisabledEffectiveDate &&
        !isValidCalendarIsoDate(draft.disabled_days_effective_from)
      ) {
        setFeedback({
          text: `يرجى تحديد تاريخ سريان صحيح لأيام تعطيل العمل «${saved.title}» قبل حفظ الكل.`,
          isError: true,
        });
        return;
      }
      updates.push({
        id,
        patch: buildActionPatchFromDraft(
          draft,
          saved,
          periodsById,
          activeTimeBoundIdSet,
        ),
      });
    }

    if (updates.length === 0) {
      setPendingActionDrafts({});
      return;
    }

    const res = await batchUpdateActions(updates);
    if (res.ok) {
      setPendingActionDrafts({});
      setEditDialogOpen(false);
      setForm(null);
      setRenameTarget(null);
      setRenameTitle('');
      setFeedback({
        text: `تم حفظ تعديلات ${updates.length} أعمال بنجاح.`,
        isError: false,
      });
    } else {
      setFeedback({
        text: res.errorMessage ?? 'تعذر حفظ بعض التعديلات.',
        isError: true,
      });
    }
  };

  const handleDiscardAllDrafts = () => {
    setPendingActionDrafts({});
    setEditDialogOpen(false);
    setForm(null);
    setRenameTarget(null);
    setRenameTitle('');
    setFeedback({
      text: 'تم تجاهل التعديلات غير المحفوظة.',
      isError: false,
    });
  };

  const handleToggleArchive = async (action: Action) => {
    if (!isOnline) return;
    setFeedback(null);
    const isArchived = action.archived_at !== null;
    const res = await updateAction(action.id, {
      archived_at: isArchived
        ? null
        : computeHistorySafeArchiveDate(action.active_from, effectiveToday),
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
  };

  const handleRequestDeleteAction = async (action: Action) => {
    if (!isOnline || deleteBusy) return;
    setDeleteBusy(true);
    setFeedback(null);
    try {
      const res = await deleteAction(action.id, { force: false });
      if (res.ok) {
        setPendingActionDrafts((prev) => {
          if (!(action.id in prev)) return prev;
          const next = { ...prev };
          delete next[action.id];
          return next;
        });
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
      setDeleteBusy(false);
    }
  };

  const handleConfirmForceDeleteAction = async () => {
    if (!deleteConfirm || !isOnline || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError(null);
    setFeedback(null);
    try {
      const res = await deleteAction(deleteConfirm.id, { force: true });
      if (res.ok) {
        const deletedId = deleteConfirm.id;
        const deletedTitle = deleteConfirm.title;
        setPendingActionDrafts((prev) => {
          if (!(deletedId in prev)) return prev;
          const next = { ...prev };
          delete next[deletedId];
          return next;
        });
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
      setDeleteBusy(false);
    }
  };

  const handleArchiveFromDeleteDialog = async () => {
    if (!deleteConfirm) return;
    const action = actionsById.get(deleteConfirm.id);
    setDeleteConfirm(null);
    if (action && action.archived_at === null) {
      await handleToggleArchive(action);
    }
  };

  const selectedFormPeriod = form
    ? periodsById.get(form.period_id) ?? null
    : null;
  const currentEditedSavedAction =
    form?.id ? actionsById.get(form.id) ?? null : null;

  const showEditDisabledEffectivePanel = useMemo(() => {
    if (!form) return false;
    const normFormDays = normalizeDisabledDaysList(form.default_disabled_days);
    if (!currentEditedSavedAction) {
      return normFormDays.length > 0;
    }
    if (form.disabled_days_touched) return true;
    const normSavedDays = normalizeDisabledDaysList(
      currentEditedSavedAction.default_disabled_days,
    );
    return !areNumberArraysEqual(normFormDays, normSavedDays);
  }, [currentEditedSavedAction, form]);

  return (
    <div className="settings-sections-stack">
      {!isEditOrRenameOpen && unsavedCount > 0 && (
        <div
          className="actions-unsaved-bar"
          data-testid="actions-unsaved-bar"
          role="region"
          aria-label="تعديلات غير محفوظة"
        >
          <span className="actions-unsaved-bar-text nums">
            {formatUnsavedCountLabel(unsavedCount)}
          </span>
          <div className="actions-unsaved-bar-actions">
            <button
              type="button"
              className="btn"
              data-testid="actions-discard-all-btn"
              onClick={handleDiscardAllDrafts}
            >
              تجاهل التعديلات
            </button>
            <button
              type="button"
              className="btn btn-live nums"
              data-testid="actions-save-all-btn"
              disabled={!isOnline}
              onClick={() => {
                void handleSaveAllDrafts();
              }}
            >
              حفظ الكل ({unsavedCount})
            </button>
          </div>
        </div>
      )}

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
                disabled={!isOnline || periods.length === 0}
                onClick={openCreateDialog}
              >
                <IconPlus size="sm" />
                <span>إضافة عمل</span>
              </button>
            </Tooltip>
          </div>
        </div>

        <div className="settings-group-body">
          {periods.length === 0 && (
            <div className="notice-bar" data-testid="actions-blank-slate-guide">
              <span>
                أضف أول فترة أو مجموعة أولاً قبل إضافة الأعمال اليومية.
              </span>
              {onNavigateToPeriods && (
                <button
                  type="button"
                  className="btn btn-live"
                  onClick={onNavigateToPeriods}
                >
                  الانتقال لإضافة أول فترة
                </button>
              )}
            </div>
          )}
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
                        const isUnsaved = Boolean(effectiveDrafts[action.id]);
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
                              isUnsaved ? 'is-unsaved' : '',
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
                                  {isUnsaved && (
                                    <span
                                      className="action-unsaved-badge"
                                      data-testid={`action-unsaved-badge-${action.id}`}
                                    >
                                      تعديل غير محفوظ
                                    </span>
                                  )}
                                </div>
                                <div className="schema-item-meta">
                                  {action.include_in_normal_day_preset && (
                                    <span className="action-normal-day-badge">
                                      يوم اعتيادي
                                    </span>
                                  )}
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
                              <div className="action-row-actions-bar">
                                <Tooltip
                                  content="إعادة تسمية سريعة"
                                  description="يغيّر اسم العمل الظاهر دون فتح نسخة هدف جديدة أو التأثير على السجلات السابقة."
                                >
                                  <button
                                    type="button"
                                    className="btn btn-icon action-row-icon-btn"
                                    data-testid={`action-rename-${action.id}`}
                                    aria-label={`إعادة تسمية سريعة: ${action.title}`}
                                    disabled={!isOnline}
                                    onClick={() => openRenameDialog(action)}
                                  >
                                    <IconEdit size="sm" />
                                  </button>
                                </Tooltip>

                                <Tooltip
                                  content="تطوير الهدف"
                                  description="يضيف نسخة هدف جديدة بتاريخ سريان محدد لحفظ تاريخ التدرّج ونتائج القضاء السابقة."
                                >
                                  <button
                                    type="button"
                                    className="btn btn-icon action-row-icon-btn"
                                    data-testid={`action-evolve-${action.id}`}
                                    aria-label={`تطوير الهدف: ${action.title}`}
                                    disabled={!isOnline}
                                    onClick={() => setEvolveAction(action)}
                                  >
                                    <IconTarget size="sm" />
                                  </button>
                                </Tooltip>

                                <Tooltip
                                  content="خصائص العمل"
                                  description="ضبط الفترة، القضاء، النسبة المئوية، المسجد، أيام التعطيل، والدور التحليلي."
                                >
                                  <button
                                    type="button"
                                    className="btn btn-icon action-row-icon-btn"
                                    data-testid={`action-edit-${action.id}`}
                                    aria-label={`خصائص العمل: ${action.title}`}
                                    disabled={!isOnline}
                                    onClick={() => openEditDialog(action)}
                                  >
                                    <IconSettings size="sm" />
                                  </button>
                                </Tooltip>

                                <Tooltip
                                  content={isArchived ? 'استعادة' : 'أرشفة'}
                                  description={
                                    isArchived
                                      ? 'يُعيد العمل للظهور في الجدول اليومي والأسبوعي.'
                                      : 'يُخفي العمل من الجداول الجديدة مع الحفاظ الكامل على تاريخه وإحصائياته.'
                                  }
                                >
                                  <button
                                    type="button"
                                    className="btn btn-icon action-row-icon-btn"
                                    data-testid={`action-archive-${action.id}`}
                                    aria-label={
                                      isArchived
                                        ? `استعادة: ${action.title}`
                                        : `أرشفة: ${action.title}`
                                    }
                                    disabled={!isOnline}
                                    onClick={() => {
                                      void handleToggleArchive(action);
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
                                  content="حذف"
                                  description={
                                    isOnline
                                      ? 'يحذف العمل نهائياً (أو يقترح الأرشفة أولاً إذا كان مرتبطاً بسجلات).'
                                      : 'الحذف متاح عند الاتصال بالإنترنت فقط.'
                                  }
                                >
                                  <button
                                    type="button"
                                    className="btn btn-icon btn-danger action-row-icon-btn"
                                    data-testid={`action-delete-${action.id}`}
                                    aria-label={`حذف: ${action.title}`}
                                    disabled={!isOnline || deleteBusy}
                                    onClick={() => {
                                      void handleRequestDeleteAction(action);
                                    }}
                                  >
                                    <IconTrash size="sm" />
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
        onRequestClose={closeEditDialog}
        canDismiss={!createBusy}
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
              <div className="dialog-head-main">
                <h2 className="dialog-title" id="action-dialog-title">
                  {form.id ? `تعديل خصائص: ${form.title}` : 'إضافة عمل جديد'}
                </h2>
                {form.id && editNavIndex >= 0 && (
                  <div
                    className="dialog-nav-group"
                    role="group"
                    aria-label="التنقل بين الأعمال"
                  >
                    <Tooltip content="العمل السابق" shortcut={['Alt', '→']}>
                      <button
                        type="button"
                        className="btn btn-icon dialog-nav-btn"
                        data-testid="dialog-nav-prev"
                        aria-label="العمل السابق"
                        disabled={editNavIndex <= 0}
                        onClick={() => navigateEditBy(-1)}
                      >
                        <IconChevronRight size="sm" />
                      </button>
                    </Tooltip>
                    <span
                      className="dialog-nav-counter nums"
                      data-testid="dialog-nav-counter"
                    >
                      <bdi dir="ltr">
                        {editNavIndex + 1} / {dndActions.length}
                      </bdi>
                    </span>
                    <Tooltip content="العمل التالي" shortcut={['Alt', '←']}>
                      <button
                        type="button"
                        className="btn btn-icon dialog-nav-btn"
                        data-testid="dialog-nav-next"
                        aria-label="العمل التالي"
                        disabled={editNavIndex >= dndActions.length - 1}
                        onClick={() => navigateEditBy(1)}
                      >
                        <IconChevronLeft size="sm" />
                      </button>
                    </Tooltip>
                  </div>
                )}
              </div>
              <Tooltip content="إغلاق" shortcut={['Esc']}>
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label="إغلاق"
                  disabled={createBusy}
                  onClick={closeEditDialog}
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

              {selectedFormPeriod?.side === 'DAILY_GROUP' && (
                <MultiPeriodBindingField
                  timeBoundPeriods={timeBoundPeriods}
                  selectedPeriodIds={form.bound_time_period_ids}
                  onToggle={toggleBoundPeriod}
                  onClear={() =>
                    setForm((prev) =>
                      prev ? { ...prev, bound_time_period_ids: [] } : prev,
                    )
                  }
                />
              )}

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
                <DisabledDaysSchedulePanel
                  showEffectivePanel={showEditDisabledEffectivePanel}
                  effectiveFrom={form.disabled_days_effective_from}
                  onEffectiveFromChange={(date) =>
                    setForm((prev) =>
                      prev
                        ? {
                            ...prev,
                            disabled_days_effective_from: date,
                            disabled_days_touched: true,
                          }
                        : prev,
                    )
                  }
                  applyFromStart={form.apply_disabled_days_from_start}
                  onApplyFromStartChange={(checked) =>
                    setForm((prev) =>
                      prev
                        ? {
                            ...prev,
                            apply_disabled_days_from_start: checked,
                            disabled_days_touched: true,
                          }
                        : prev,
                    )
                  }
                  schedule={currentEditedSavedAction?.disabled_days_schedule}
                />
              </div>
            </div>

            <div
              className={`dialog-foot ${otherUnsavedCount > 0 ? 'has-unsaved-bar' : ''}`}
            >
              {otherUnsavedCount > 0 && (
                <div className="dialog-unsaved-footer-bar">
                  <span className="actions-unsaved-bar-text nums">
                    {formatUnsavedCountLabel(unsavedCount)}
                  </span>
                  <div className="actions-unsaved-bar-actions">
                    <button
                      type="button"
                      className="btn"
                      data-testid="actions-discard-all-btn"
                      onClick={handleDiscardAllDrafts}
                    >
                      تجاهل التعديلات
                    </button>
                    <button
                      type="button"
                      className="btn btn-live nums"
                      data-testid="actions-save-all-btn"
                      disabled={!isOnline}
                      onClick={() => {
                        void handleSaveAllDrafts();
                      }}
                    >
                      حفظ الكل ({unsavedCount})
                    </button>
                  </div>
                </div>
              )}
              <div className="dialog-foot-actions-row">
                <button
                  type="button"
                  className="btn"
                  onClick={closeEditDialog}
                  disabled={createBusy}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="btn btn-live"
                  data-testid="action-edit-save"
                  aria-busy={createBusy}
                  disabled={!isOnline || createBusy}
                >
                  {createBusy && (
                    <span className="btn-spinner" aria-hidden="true" />
                  )}
                  <span>{createBusy ? 'جاري الإنشاء...' : 'حفظ العمل'}</span>
                </button>
              </div>
            </div>
          </form>
        )}
      </AppDialog>

      {/* Simple Rename Dialog */}
      <AppDialog
        open={Boolean(renameTarget)}
        onRequestClose={closeRenameDialog}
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
              <div className="dialog-head-main">
                <h2 className="dialog-title" id="simple-rename-title">
                  {AR_STRINGS.settings.simpleRenameAction}
                </h2>
                {renameNavIndex >= 0 && (
                  <div
                    className="dialog-nav-group"
                    role="group"
                    aria-label="التنقل بين الأعمال"
                  >
                    <Tooltip content="العمل السابق" shortcut={['Alt', '→']}>
                      <button
                        type="button"
                        className="btn btn-icon dialog-nav-btn"
                        data-testid="dialog-nav-prev"
                        aria-label="العمل السابق"
                        disabled={renameNavIndex <= 0}
                        onClick={() => navigateRenameBy(-1)}
                      >
                        <IconChevronRight size="sm" />
                      </button>
                    </Tooltip>
                    <span
                      className="dialog-nav-counter nums"
                      data-testid="dialog-nav-counter"
                    >
                      <bdi dir="ltr">
                        {renameNavIndex + 1} / {dndActions.length}
                      </bdi>
                    </span>
                    <Tooltip content="العمل التالي" shortcut={['Alt', '←']}>
                      <button
                        type="button"
                        className="btn btn-icon dialog-nav-btn"
                        data-testid="dialog-nav-next"
                        aria-label="العمل التالي"
                        disabled={renameNavIndex >= dndActions.length - 1}
                        onClick={() => navigateRenameBy(1)}
                      >
                        <IconChevronLeft size="sm" />
                      </button>
                    </Tooltip>
                  </div>
                )}
              </div>
              <Tooltip content="إغلاق" shortcut={['Esc']}>
                <button
                  type="button"
                  className="btn btn-icon"
                  aria-label="إغلاق"
                  onClick={closeRenameDialog}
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
                  data-testid="action-rename-input"
                  required
                  maxLength={120}
                  value={renameTitle}
                  onChange={(e) => setRenameTitle(e.target.value)}
                />
              </label>
            </div>
            <div
              className={`dialog-foot ${otherUnsavedCount > 0 ? 'has-unsaved-bar' : ''}`}
            >
              {otherUnsavedCount > 0 && (
                <div className="dialog-unsaved-footer-bar">
                  <span className="actions-unsaved-bar-text nums">
                    {formatUnsavedCountLabel(unsavedCount)}
                  </span>
                  <div className="actions-unsaved-bar-actions">
                    <button
                      type="button"
                      className="btn"
                      data-testid="actions-discard-all-btn"
                      onClick={handleDiscardAllDrafts}
                    >
                      تجاهل التعديلات
                    </button>
                    <button
                      type="button"
                      className="btn btn-live nums"
                      data-testid="actions-save-all-btn"
                      disabled={!isOnline}
                      onClick={() => {
                        void handleSaveAllDrafts();
                      }}
                    >
                      حفظ الكل ({unsavedCount})
                    </button>
                  </div>
                </div>
              )}
              <div className="dialog-foot-actions-row">
                <button
                  type="button"
                  className="btn"
                  onClick={closeRenameDialog}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="btn btn-live"
                  data-testid="action-rename-save"
                  disabled={!isOnline}
                >
                  حفظ الاسم
                </button>
              </div>
            </div>
          </form>
        )}
      </AppDialog>

      {/* Target Evolution Dialog */}
      <TargetEvolutionDialog
        action={evolveAction}
        onClose={() => setEvolveAction(null)}
        onChanged={(msg) => setFeedback({ text: msg, isError: false })}
        onNavigateNext={() => navigateEvolveBy(1)}
        onNavigatePrev={() => navigateEvolveBy(-1)}
        canNavigateNext={
          evolveNavIndex >= 0 && evolveNavIndex < dndActions.length - 1
        }
        canNavigatePrev={evolveNavIndex > 0}
        navCounter={
          evolveNavIndex >= 0
            ? `${evolveNavIndex + 1} / ${dndActions.length}`
            : null
        }
      />

      <DeleteConfirmDialog
        target={deleteConfirm}
        busy={deleteBusy}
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
