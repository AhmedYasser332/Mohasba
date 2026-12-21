'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { computeHistorySafeArchiveDate, type Action } from '@/domain';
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
import { ActionEditDialog } from './actions/action-edit-dialog';
import { ActionRenameDialog } from './actions/action-rename-dialog';
import { formatUnsavedCountLabel } from './actions/actions-form-utils';
import { ActionsGroupList } from './actions/actions-group-list';
import { useActionsEditor } from './actions/use-actions-editor';
import {
  DeleteConfirmDialog,
  type DeleteConfirmState,
} from './delete-confirm-dialog';
import { TargetEvolutionDialog } from './target-evolution-dialog';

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

  const editor = useActionsEditor({
    actions,
    actionsById,
    periodsById,
    sortedPeriods,
    activeTimeBoundIdSet,
    dndActions,
    logs,
    logsByKey,
    effectiveToday,
    isOnline,
    deleteConfirmOpen: Boolean(deleteConfirm),
    createAction,
    updateAction,
    batchUpdateActions,
    setExpandedPeriodIds,
    setFeedback,
  });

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
        editor.clearDraftForActionId(action.id);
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
        editor.clearDraftForActionId(deletedId);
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

  return (
    <div className="settings-sections-stack">
      {!editor.isEditOrRenameOpen && editor.unsavedCount > 0 && (
        <div
          className="actions-unsaved-bar"
          data-testid="actions-unsaved-bar"
          role="region"
          aria-label="تعديلات غير محفوظة"
        >
          <span className="actions-unsaved-bar-text nums">
            {formatUnsavedCountLabel(editor.unsavedCount)}
          </span>
          <div className="actions-unsaved-bar-actions">
            <button
              type="button"
              className="btn"
              data-testid="actions-discard-all-btn"
              disabled={editor.saveAllBusy}
              onClick={editor.handleDiscardAllDrafts}
            >
              تجاهل التعديلات
            </button>
            <button
              type="button"
              className="btn btn-live nums"
              data-testid="actions-save-all-btn"
              aria-busy={editor.saveAllBusy}
              disabled={!isOnline || editor.saveAllBusy}
              onClick={() => {
                void editor.handleSaveAllDrafts();
              }}
            >
              {editor.saveAllBusy && (
                <span className="btn-spinner" aria-hidden="true" />
              )}
              <span>
                {editor.saveAllBusy
                  ? 'جاري الحفظ...'
                  : `حفظ الكل (${editor.unsavedCount})`}
              </span>
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`status-note flex flex-wrap items-center justify-between gap-2 ${feedback.isError ? 'is-error' : ''}`}
        >
          <span>{feedback.text}</span>
          {feedback.isError && editor.failedEditRecovery && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="actions-reopen-failed-edit-btn"
              onClick={editor.reopenFailedEdit}
            >
              إعادة الفتح مع التعديلات
            </button>
          )}
        </div>
      )}

      <div className="sr-only" aria-live="assertive" role="status">
        {liveAnnouncement}
      </div>

      <ActionsGroupList
        periodsCount={periods.length}
        visiblePeriods={visiblePeriods}
        visibleActionsByPeriod={visibleActionsByPeriod}
        targetVersions={targetVersions}
        effectiveToday={effectiveToday}
        effectiveDrafts={editor.effectiveDrafts}
        expandedPeriodIds={expandedPeriodIds}
        allPeriodsExpanded={allPeriodsExpanded}
        showArchived={showArchived}
        archivedCount={archivedCount}
        isOnline={isOnline}
        deleteBusy={deleteBusy}
        onNavigateToPeriods={onNavigateToPeriods}
        onExpandAll={() =>
          setExpandedPeriodIds(new Set(visiblePeriods.map((p) => p.id)))
        }
        onCollapseAll={() => setExpandedPeriodIds(new Set())}
        onToggleShowArchived={() => setShowArchived((prev) => !prev)}
        onOpenCreate={editor.openCreateDialog}
        onTogglePeriodExpanded={togglePeriodExpanded}
        onOpenRename={editor.openRenameDialog}
        onOpenEvolve={editor.setEvolveAction}
        onOpenEdit={editor.openEditDialog}
        onToggleArchive={(action) => {
          void handleToggleArchive(action);
        }}
        onRequestDelete={(action) => {
          void handleRequestDeleteAction(action);
        }}
        getHandleProps={getHandleProps}
        getItemProps={getItemProps}
        getGroupDropProps={getGroupDropProps}
      />

      <PointerDragGhost dragState={dragState} />

      <ActionEditDialog
        open={editor.editDialogOpen}
        form={editor.form}
        setForm={editor.setForm}
        sortedPeriods={sortedPeriods}
        timeBoundPeriods={timeBoundPeriods}
        selectedFormPeriod={editor.selectedFormPeriod}
        currentEditedSavedAction={editor.currentEditedSavedAction}
        showEditDisabledEffectivePanel={editor.showEditDisabledEffectivePanel}
        liveQadaaWarningCount={editor.liveQadaaWarningCount}
        editNavIndex={editor.editNavIndex}
        totalNavCount={dndActions.length}
        isOnline={isOnline}
        createBusy={editor.createBusy}
        saveAllBusy={editor.saveAllBusy}
        unsavedCount={editor.unsavedCount}
        otherUnsavedCount={editor.otherUnsavedCount}
        onClose={editor.closeEditDialog}
        onNavigateBy={editor.navigateEditBy}
        onToggleDisabledDay={editor.toggleDisabledDay}
        onToggleBoundPeriod={editor.toggleBoundPeriod}
        onSubmit={(e) => {
          void editor.handleSaveAction(e);
        }}
        onDiscardAllDrafts={editor.handleDiscardAllDrafts}
        onSaveAllDrafts={() => {
          void editor.handleSaveAllDrafts();
        }}
      />

      <ActionRenameDialog
        renameTarget={editor.renameTarget}
        renameTitle={editor.renameTitle}
        onRenameTitleChange={editor.setRenameTitle}
        renameNavIndex={editor.renameNavIndex}
        totalNavCount={dndActions.length}
        isOnline={isOnline}
        busy={editor.createBusy}
        saveAllBusy={editor.saveAllBusy}
        unsavedCount={editor.unsavedCount}
        otherUnsavedCount={editor.otherUnsavedCount}
        onClose={editor.closeRenameDialog}
        onNavigateBy={editor.navigateRenameBy}
        onSubmit={(e) => {
          void editor.handleSimpleRenameSubmit(e);
        }}
        onDiscardAllDrafts={editor.handleDiscardAllDrafts}
        onSaveAllDrafts={() => {
          void editor.handleSaveAllDrafts();
        }}
      />

      <TargetEvolutionDialog
        action={editor.evolveAction}
        onClose={() => editor.setEvolveAction(null)}
        onChanged={(msg) => setFeedback({ text: msg, isError: false })}
        onNavigateNext={() => editor.navigateEvolveBy(1)}
        onNavigatePrev={() => editor.navigateEvolveBy(-1)}
        canNavigateNext={
          editor.evolveNavIndex >= 0 &&
          editor.evolveNavIndex < dndActions.length - 1
        }
        canNavigatePrev={editor.evolveNavIndex > 0}
        navCounter={
          editor.evolveNavIndex >= 0
            ? `${editor.evolveNavIndex + 1} / ${dndActions.length}`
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
