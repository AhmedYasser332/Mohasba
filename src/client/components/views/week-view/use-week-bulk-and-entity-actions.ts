'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeHistorySafeArchiveDate,
  planDeferToQadaa,
  planExcuseDay,
  planNormalDay,
  type Action,
  type Period,
  type AppSettings,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import {
  usePointerDnd,
  type PointerDndReorderPayload,
} from '../../../hooks/use-pointer-dnd';
import type {
  CellMutationInput,
  EnqueueResult,
} from '../../../sync/outbox-engine';
import { formatArabicDateFull } from '../../cell-display';
import type { EntityContextMenuItem } from '../../quick-edit-dialogs';
import {
  formatArabicCells,
  type ContextMenuState,
  type GridCoord,
  type InlineRenameState,
  type InlineRenameSurface,
  type SessionUndoEntry,
  type VisibleGridRow,
} from './week-view-utils';

interface SchemaOpResult {
  ok: boolean;
  errorMessage?: string;
}

interface UseWeekBulkAndEntityActionsParams {
  settings: AppSettings | null;
  periods: readonly Period[];
  actions: readonly Action[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  nowMs: number;
  todayIslamicDate: string | null;
  effectiveBulkDate: string;
  isOnline: boolean;
  oneGlanceMode: boolean;
  periodsById: ReadonlyMap<string, Period>;
  allStandardGroupIds: readonly string[];
  standardDndItems: readonly Action[];
  visibleGridRows: readonly VisibleGridRow[];
  rowIndexByActionId: ReadonlyMap<string, number>;
  rightRowCount: number;
  collapsedGroups: Record<string, boolean>;
  setCollapsedGroups: React.Dispatch<
    React.SetStateAction<Record<string, boolean>>
  >;
  setContextMenu: React.Dispatch<React.SetStateAction<ContextMenuState | null>>;
  restoreFocusToGrid: (coord?: GridCoord | null) => void;
  capturePriorSnapshot: (action: Action, logDate: string) => CellMutationInput;
  pushUndoEntry: (
    entry: Omit<SessionUndoEntry, 'createdAt'> & { createdAt?: number },
  ) => void;
  logBulkNormalDay: (logDate: string) => Promise<EnqueueResult>;
  logBulkDeferToQadaa: (
    logDate: string,
    options?: { nowMs?: number },
  ) => Promise<EnqueueResult>;
  logBulkExcuseDay: (
    logDate: string,
    options?: { includeMissed?: boolean },
  ) => Promise<EnqueueResult>;
  reorderSchema: (payload: {
    target: 'periods' | 'actions';
    items: Array<{ id: string; sort_order: number; period_id?: string }>;
  }) => Promise<SchemaOpResult>;
  updateAction: (
    id: string,
    patch: { title?: string; archived_at?: string | null },
  ) => Promise<SchemaOpResult>;
  updatePeriod: (
    id: string,
    patch: { title?: string },
  ) => Promise<SchemaOpResult>;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
}

export function useWeekBulkAndEntityActions({
  settings,
  periods,
  actions,
  logsByKey,
  nowMs,
  todayIslamicDate,
  effectiveBulkDate,
  isOnline,
  oneGlanceMode,
  periodsById,
  allStandardGroupIds,
  standardDndItems,
  visibleGridRows,
  rowIndexByActionId,
  rightRowCount,
  collapsedGroups,
  setCollapsedGroups,
  setContextMenu,
  restoreFocusToGrid,
  capturePriorSnapshot,
  pushUndoEntry,
  logBulkNormalDay,
  logBulkDeferToQadaa,
  logBulkExcuseDay,
  reorderSchema,
  updateAction,
  updatePeriod,
  onActionFeedback,
}: UseWeekBulkAndEntityActionsParams) {
  const [normalDialogOpen, setNormalDialogOpen] = useState(false);
  const [excuseDialogOpen, setExcuseDialogOpen] = useState(false);
  const [excuseIncludeMissed, setExcuseIncludeMissed] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [dndSaving, setDndSaving] = useState(false);
  const pendingReorderFocusRef = useRef<{ actionId: string; col: number } | null>(
    null,
  );
  const [inlineRename, setInlineRename] = useState<InlineRenameState | null>(null);
  const [inlineRenameSaving, setInlineRenameSaving] = useState(false);
  const inlineRenameCommitGuardRef = useRef(false);
  const [quickEditActionId, setQuickEditActionId] = useState<string | null>(null);
  const [quickEditPeriodId, setQuickEditPeriodId] = useState<string | null>(null);
  const [createActionPeriodId, setCreateActionPeriodId] = useState<string | null>(
    null,
  );
  const [entityContextMenu, setEntityContextMenu] = useState<{
    position: { x: number; y: number };
    title: string;
    items: EntityContextMenuItem[];
  } | null>(null);

  const quickEditAction = useMemo(
    () =>
      quickEditActionId
        ? (actions.find((a) => a.id === quickEditActionId) ?? null)
        : null,
    [actions, quickEditActionId],
  );
  const quickEditPeriod = useMemo(
    () =>
      quickEditPeriodId
        ? (periods.find((p) => p.id === quickEditPeriodId) ?? null)
        : null,
    [periods, quickEditPeriodId],
  );
  const createActionPeriod = useMemo(
    () =>
      createActionPeriodId
        ? (periods.find((p) => p.id === createActionPeriodId) ?? null)
        : null,
    [createActionPeriodId, periods],
  );

  const cancelInlineRename = useCallback(() => {
    inlineRenameCommitGuardRef.current = true;
    setInlineRename(null);
  }, []);

  const handleDndReorder = useCallback(
    async (payload: PointerDndReorderPayload) => {
      if (!isOnline || dndSaving) return;
      setDndSaving(true);
      try {
        const res = await reorderSchema({
          target: 'actions',
          items: payload.updates.map((u) => ({
            id: u.id,
            sort_order: u.sortOrder,
            period_id: u.groupId,
          })),
        });
        if (res.ok) {
          onActionFeedback('تم حفظ الترتيب الجديد للأعمال');
        } else {
          onActionFeedback(res.errorMessage ?? 'تعذر حفظ الترتيب الجديد');
        }
      } finally {
        setDndSaving(false);
      }
    },
    [dndSaving, isOnline, onActionFeedback, reorderSchema],
  );

  const handleHoverCollapsedGroup = useCallback(
    (groupId: string) => {
      setCollapsedGroups((prev) =>
        prev[groupId] ? { ...prev, [groupId]: false } : prev,
      );
    },
    [setCollapsedGroups],
  );

  const dndDisabled = !isOnline || dndSaving || inlineRename !== null;
  const dnd = usePointerDnd<Action>({
    items: standardDndItems as Action[],
    getId: useCallback((a: Action) => a.id, []),
    getGroupId: useCallback((a: Action) => a.period_id, []),
    getLabel: useCallback((a: Action) => a.title, []),
    groupOrder: allStandardGroupIds as string[],
    getGroupLabel: useCallback(
      (gid: string) => periodsById.get(gid)?.title ?? '',
      [periodsById],
    ),
    isGroupCollapsed: useCallback(
      (gid: string) => Boolean(collapsedGroups[gid]),
      [collapsedGroups],
    ),
    allowCrossGroup: true,
    disabled: dndDisabled,
    onReorder: handleDndReorder,
    onHoverCollapsedGroup: handleHoverCollapsedGroup,
  });

  const handleAltArrowReorder = useCallback(
    (actionId: string, direction: 'up' | 'down', focusCol: number) => {
      if (!isOnline) {
        onActionFeedback('إعادة الترتيب متاحة عند الاتصال بالإنترنت فقط', {
          isError: true,
        });
        return;
      }
      if (dndSaving || inlineRename !== null) return;
      if (oneGlanceMode) {
        const rowIdx = rowIndexByActionId.get(actionId);
        if (rowIdx === undefined) return;
        const rowMeta = visibleGridRows[rowIdx];
        if (!rowMeta) return;
        if (
          direction === 'up' &&
          rowMeta.side === 'DAILY_GROUP' &&
          rowIdx === rightRowCount
        ) {
          return;
        }
        if (
          direction === 'down' &&
          rowMeta.side === 'TIME_BOUND' &&
          rowIdx === rightRowCount - 1
        ) {
          return;
        }
      }
      pendingReorderFocusRef.current = { actionId, col: focusCol };
      const moved = dnd.handleKeyboardMove(actionId, direction);
      if (!moved) pendingReorderFocusRef.current = null;
    },
    [
      dnd,
      dndSaving,
      inlineRename,
      isOnline,
      onActionFeedback,
      oneGlanceMode,
      rightRowCount,
      rowIndexByActionId,
      visibleGridRows,
    ],
  );

  useEffect(() => {
    const pending = pendingReorderFocusRef.current;
    if (!pending || dndSaving) return;
    const nextRow = rowIndexByActionId.get(pending.actionId);
    if (nextRow === undefined) {
      pendingReorderFocusRef.current = null;
      return;
    }
    pendingReorderFocusRef.current = null;
    restoreFocusToGrid({ row: nextRow, col: pending.col });
  }, [dndSaving, restoreFocusToGrid, rowIndexByActionId]);

  const normalDayEligibleCount = useMemo(() => {
    if (!effectiveBulkDate) return 0;
    return planNormalDay({
      logDate: effectiveBulkDate,
      actions: actions as Action[],
      periods: periods as Period[],
      logsByKey,
    }).length;
  }, [actions, effectiveBulkDate, logsByKey, periods]);

  const deferQadaaEligibleCount = useMemo(() => {
    if (!settings || !effectiveBulkDate) return 0;
    return planDeferToQadaa({
      logDate: effectiveBulkDate,
      actions: actions as Action[],
      periods: periods as Period[],
      settings,
      logsByKey,
      now: nowMs,
    }).length;
  }, [actions, effectiveBulkDate, logsByKey, nowMs, periods, settings]);

  const excuseDayEmptyCount = useMemo(() => {
    if (!effectiveBulkDate) return 0;
    return planExcuseDay({
      logDate: effectiveBulkDate,
      actions: actions as Action[],
      periods: periods as Period[],
      logsByKey,
      includeMissed: false,
    }).length;
  }, [actions, effectiveBulkDate, logsByKey, periods]);

  const excuseDayWithMissedCount = useMemo(() => {
    if (!effectiveBulkDate) return 0;
    return planExcuseDay({
      logDate: effectiveBulkDate,
      actions: actions as Action[],
      periods: periods as Period[],
      logsByKey,
      includeMissed: true,
    }).length;
  }, [actions, effectiveBulkDate, logsByKey, periods]);

  const excuseDayMissedCount = Math.max(
    0,
    excuseDayWithMissedCount - excuseDayEmptyCount,
  );
  const excuseDayEligibleCount = excuseIncludeMissed
    ? excuseDayWithMissedCount
    : excuseDayEmptyCount;

  const toggleGroup = (periodId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [periodId]: !prev[periodId] }));
  };

  const startInlineRename = (
    kind: 'action' | 'period',
    id: string,
    title: string,
    surface: InlineRenameSurface,
  ) => {
    if (!isOnline) {
      onActionFeedback('إعادة التسمية متاحة عند الاتصال بالإنترنت فقط');
      return;
    }
    setContextMenu(null);
    setEntityContextMenu(null);
    inlineRenameCommitGuardRef.current = false;
    setInlineRename({ kind, id, surface, originalTitle: title, draft: title });
  };

  const commitInlineRename = async () => {
    if (
      inlineRenameCommitGuardRef.current ||
      !inlineRename ||
      inlineRenameSaving
    ) {
      return;
    }
    inlineRenameCommitGuardRef.current = true;
    const current = inlineRename;
    const trimmed = current.draft.trim();
    if (!trimmed || trimmed === current.originalTitle.trim()) {
      setInlineRename(null);
      return;
    }
    if (!isOnline) {
      setInlineRename(null);
      onActionFeedback('إعادة التسمية متاحة عند الاتصال بالإنترنت فقط', {
        isError: true,
      });
      return;
    }
    setInlineRenameSaving(true);
    try {
      const res =
        current.kind === 'action'
          ? await updateAction(current.id, { title: trimmed })
          : await updatePeriod(current.id, { title: trimmed });
      if (res.ok) {
        onActionFeedback(`تم تغيير الاسم إلى: ${trimmed}`);
      } else {
        onActionFeedback(res.errorMessage ?? 'تعذر حفظ الاسم الجديد', {
          isError: true,
        });
      }
    } finally {
      setInlineRenameSaving(false);
      setInlineRename(null);
    }
  };

  const handleQuickToggleActionArchive = async (action: Action) => {
    if (!isOnline) {
      onActionFeedback('الأرشفة متاحة عند الاتصال بالإنترنت فقط', {
        isError: true,
      });
      return;
    }
    const isArchived = action.archived_at !== null;
    const refToday = todayIslamicDate ?? new Date().toISOString().slice(0, 10);
    const res = await updateAction(action.id, {
      archived_at: isArchived
        ? null
        : computeHistorySafeArchiveDate(action.active_from, refToday),
    });
    if (res.ok) {
      onActionFeedback(
        isArchived
          ? `تمت استعادة العمل: ${action.title}`
          : `تمت أرشفة العمل: ${action.title}`,
      );
    } else {
      onActionFeedback(res.errorMessage ?? 'تعذر تغيير حالة الأرشفة', {
        isError: true,
      });
    }
  };

  const openActionEntityMenu = (
    action: Action,
    position: { x: number; y: number },
    surface: InlineRenameSurface,
  ) => {
    setContextMenu(null);
    const isArchived = action.archived_at !== null;
    setEntityContextMenu({
      position,
      title: action.title,
      items: [
        {
          id: 'edit-action',
          label: 'تعديل العمل...',
          onSelect: () => setQuickEditActionId(action.id),
        },
        {
          id: 'rename-action',
          label: 'إعادة تسمية',
          disabled: !isOnline,
          onSelect: () =>
            startInlineRename('action', action.id, action.title, surface),
        },
        {
          id: 'archive-action',
          label: isArchived ? 'استعادة العمل' : 'أرشفة العمل',
          danger: !isArchived,
          disabled: !isOnline,
          onSelect: () => {
            void handleQuickToggleActionArchive(action);
          },
        },
      ],
    });
  };

  const openPeriodEntityMenu = (
    group: Period,
    position: { x: number; y: number },
    surface: InlineRenameSurface,
    options?: { showCollapseToggle?: boolean },
  ) => {
    setContextMenu(null);
    const isCollapsed = Boolean(collapsedGroups[group.id]);
    const items: EntityContextMenuItem[] = [
      {
        id: 'add-action',
        label: '+ إضافة عمل لهذه الفترة',
        disabled: !isOnline,
        onSelect: () => setCreateActionPeriodId(group.id),
      },
      {
        id: 'edit-period',
        label: 'تعديل الفترة...',
        onSelect: () => setQuickEditPeriodId(group.id),
      },
      {
        id: 'rename-period',
        label: 'إعادة تسمية',
        disabled: !isOnline,
        onSelect: () =>
          startInlineRename('period', group.id, group.title, surface),
      },
    ];
    if (options?.showCollapseToggle) {
      items.push({
        id: 'toggle-period-collapse',
        label: isCollapsed ? 'توسيع الفترة' : 'طي الفترة',
        onSelect: () => toggleGroup(group.id),
      });
    }
    setEntityContextMenu({ position, title: group.title, items });
  };

  const handleDeferToQadaa = async () => {
    if (
      bulkBusy ||
      !settings ||
      !effectiveBulkDate ||
      deferQadaaEligibleCount === 0
    ) {
      return;
    }
    setBulkBusy(true);
    try {
      const deferNowMs = Date.now();
      const planned = planDeferToQadaa({
        logDate: effectiveBulkDate,
        actions: actions as Action[],
        periods: periods as Period[],
        settings,
        logsByKey,
        now: deferNowMs,
      });
      const actionsById = new Map(actions.map((a) => [a.id, a]));
      const plannedPairs = planned
        .map((m) => {
          const act = actionsById.get(m.action_id);
          return act ? { mutation: m, action: act } : null;
        })
        .filter(
          (
            pair,
          ): pair is { mutation: (typeof planned)[number]; action: Action } =>
            Boolean(pair),
        );
      const priorInputs = plannedPairs.map(({ action: act }) =>
        capturePriorSnapshot(act, effectiveBulkDate),
      );
      const res = await logBulkDeferToQadaa(effectiveBulkDate, {
        nowMs: deferNowMs,
      });
      if (res.items.length > 0) {
        const appliedInputs: CellMutationInput[] = plannedPairs.map(
          ({ action: act, mutation: m }) => ({
            action: act,
            logDate: effectiveBulkDate,
            availability_override: m.availability_override,
            status: 'MISSED',
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
          }),
        );
        pushUndoEntry({
          batchId: res.batchId,
          mutationId: res.batchId ? null : (res.items[0]?.mutation_id ?? null),
          priorInputs,
          appliedInputs,
        });
        onActionFeedback(
          `تم ترحيل ${formatArabicCells(res.items.length)} منتهية للقضاء`,
        );
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const handleApplyNormalDay = async () => {
    if (bulkBusy || !effectiveBulkDate) return;
    setBulkBusy(true);
    try {
      const planned = planNormalDay({
        logDate: effectiveBulkDate,
        actions: actions as Action[],
        periods: periods as Period[],
        logsByKey,
      });
      const actionsById = new Map(actions.map((a) => [a.id, a]));
      const plannedPairs = planned
        .map((m) => {
          const act = actionsById.get(m.action_id);
          return act ? { mutation: m, action: act } : null;
        })
        .filter(
          (
            pair,
          ): pair is { mutation: (typeof planned)[number]; action: Action } =>
            Boolean(pair),
        );
      const priorInputs = plannedPairs.map(({ action: act }) =>
        capturePriorSnapshot(act, effectiveBulkDate),
      );
      const res = await logBulkNormalDay(effectiveBulkDate);
      setNormalDialogOpen(false);
      if (res.items.length > 0) {
        const appliedInputs: CellMutationInput[] = plannedPairs.map(
          ({ action: act, mutation: m }) => ({
            action: act,
            logDate: effectiveBulkDate,
            availability_override: m.availability_override,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
          }),
        );
        pushUndoEntry({
          batchId: res.batchId,
          mutationId: res.batchId ? null : (res.items[0]?.mutation_id ?? null),
          priorInputs,
          appliedInputs,
        });
        onActionFeedback(
          `تم تطبيق يوم اعتيادي (${formatArabicCells(res.items.length)})`,
        );
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExcuseDay = async () => {
    if (bulkBusy || !effectiveBulkDate || excuseDayEligibleCount === 0) return;
    setBulkBusy(true);
    try {
      const planned = planExcuseDay({
        logDate: effectiveBulkDate,
        actions: actions as Action[],
        periods: periods as Period[],
        logsByKey,
        includeMissed: excuseIncludeMissed,
      });
      const actionsById = new Map(actions.map((a) => [a.id, a]));
      const plannedActions = planned
        .map((m) => actionsById.get(m.action_id))
        .filter((a): a is Action => Boolean(a));
      const priorInputs = plannedActions.map((act) =>
        capturePriorSnapshot(act, effectiveBulkDate),
      );
      const res = await logBulkExcuseDay(effectiveBulkDate, {
        includeMissed: excuseIncludeMissed,
      });
      setExcuseDialogOpen(false);
      setExcuseIncludeMissed(false);
      if (res.items.length > 0) {
        const appliedInputs: CellMutationInput[] = plannedActions.map((act) => ({
          action: act,
          logDate: effectiveBulkDate,
          availability_override: 'DISABLED',
          status: null,
          percent_value: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
        }));
        pushUndoEntry({
          batchId: res.batchId,
          mutationId: res.batchId ? null : (res.items[0]?.mutation_id ?? null),
          priorInputs,
          appliedInputs,
        });
        onActionFeedback(
          `تم إعذار يوم ${formatArabicDateFull(effectiveBulkDate)} (${formatArabicCells(res.items.length)})`,
        );
      }
    } finally {
      setBulkBusy(false);
    }
  };

  return {
    normalDialogOpen,
    setNormalDialogOpen,
    excuseDialogOpen,
    setExcuseDialogOpen,
    excuseIncludeMissed,
    setExcuseIncludeMissed,
    bulkBusy,
    dndSaving,
    dnd,
    handleAltArrowReorder,
    inlineRename,
    setInlineRename,
    inlineRenameSaving,
    cancelInlineRename,
    startInlineRename,
    commitInlineRename,
    quickEditAction,
    setQuickEditActionId,
    quickEditPeriod,
    setQuickEditPeriodId,
    createActionPeriod,
    setCreateActionPeriodId,
    entityContextMenu,
    setEntityContextMenu,
    normalDayEligibleCount,
    deferQadaaEligibleCount,
    excuseDayEmptyCount,
    excuseDayWithMissedCount,
    excuseDayMissedCount,
    excuseDayEligibleCount,
    toggleGroup,
    openActionEntityMenu,
    openPeriodEntityMenu,
    handleDeferToQadaa,
    handleApplyNormalDay,
    handleExcuseDay,
  };
}
