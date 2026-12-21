'use client';

import '../../../app/ux-week.css';
import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Action, Period, WindowLookupCache } from '@/domain';
import { useKeyedLongPress } from '../../hooks/use-long-press';
import { PointerDragGhost } from '../../hooks/use-pointer-dnd';
import { useMohasba, useMohasbaClock } from '../../store/mohasba-provider';
import { usePersistedBooleanRecord } from '../../utils/disclosure-storage';
import {
  computeCellScore,
  resolveCellDisplay,
  type CellDisplayInfo,
} from '../cell-display';
import { createCrosshairCoordinator } from './table-crosshair-stage';
import { useWeekBulkAndEntityActions } from './week-view/use-week-bulk-and-entity-actions';
import { useWeekClipboardFill } from './week-view/use-week-clipboard-fill';
import { useWeekGridHistory } from './week-view/use-week-grid-history';
import { useWeekGridKeyboard } from './week-view/use-week-grid-keyboard';
import {
  useWeekGridModel,
  useWeekJumpTodayEffects,
} from './week-view/use-week-grid-model';
import {
  useWeekGridPointer,
  type DragSelectRefState,
  type PeriodAnchorRefState,
  type PeriodDragRefState,
  type RowHeaderDragRefState,
} from './week-view/use-week-grid-pointer';
import {
  useWeekSelection,
  type LastCellTapRefState,
} from './week-view/use-week-selection';
import { WeekViewBulkBar } from './week-view/week-view-bulk-bar';
import { WeekViewContextMenu } from './week-view/week-view-context-menu';
import type { DesktopMatrixCellSharedProps } from './week-view/week-view-desktop-cell';
import { WeekViewDialogs } from './week-view/week-view-dialogs';
import { WeekViewMobile } from './week-view/week-view-mobile';
import { WeekViewOneGlanceTable } from './week-view/week-view-one-glance-table';
import { WeekViewStandardTable } from './week-view/week-view-standard-table';
import {
  WeekViewHintStrip,
  WeekViewToolbar,
} from './week-view/week-view-toolbar';
import {
  getDesktopViewportServerSnapshot,
  getDesktopViewportSnapshot,
  subscribeDesktopViewport,
  useCellButtonRefs,
  type ContextMenuState,
  type FillDragState,
  type GridCoord,
  type GridSelection,
  type WeekViewProps,
} from './week-view/week-view-utils';

export function WeekView({
  oneGlanceMode,
  onSetOneGlanceMode,
  onNavigateToSettings,
  onOpenCellEditor,
  onActionFeedback,
}: WeekViewProps) {
  const isDesktopViewport = useSyncExternalStore(
    subscribeDesktopViewport,
    getDesktopViewportSnapshot,
    getDesktopViewportServerSnapshot,
  );

  const {
    settings,
    periods,
    actions,
    targetVersions,
    logsByKey,
    outbox,
    todayIslamicDate,
    isOnline,
    getLastUndoCreatedAt,
    fetchLogsRange,
    logCellBatch,
    logBulkNormalDay,
    logBulkDeferToQadaa,
    logBulkExcuseDay,
    undoLastAction,
    undoMutation,
    undoBatch,
    dismissUndoToast,
    reorderSchema,
    updateAction,
    updatePeriod,
  } = useMohasba();
  const { nowMs, activeWindowResolution } = useMohasbaClock();

  const [weekAnchorDate, setWeekAnchorDate] = useState<string | null>(null);
  const [selectedBulkDate, setSelectedBulkDate] = useState<string | null>(null);
  const [mobileCompactGrid, setMobileCompactGrid] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = usePersistedBooleanRecord(
    'mohasba.ui.week-collapsed-groups',
    {},
  );
  const [crosshairCoordinator] = useState(() => createCrosshairCoordinator());
  const [focusedCell, setFocusedCell] = useState<GridCoord | null>(null);
  const [selection, setSelection] = useState<GridSelection | null>(null);
  const [extraCoords, setExtraCoords] = useState<GridCoord[]>([]);
  const [fillDrag, setFillDrag] = useState<FillDragState | null>(null);
  const [isGridDragging, setIsGridDragging] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const lastCellTapRef = useRef<LastCellTapRefState | null>(null);
  const pendingJumpTodayFocusRef = useRef(false);
  const { cellButtonRefs, getCellButtonRef } = useCellButtonRefs();
  const desktopGridAreaRef = useRef<HTMLDivElement | null>(null);
  const bulkBarRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const lastPointerTypeRef = useRef<string>('mouse');
  const fillDragRef = useRef<FillDragState | null>(null);
  const dragSelectRef = useRef<DragSelectRefState | null>(null);
  const periodAnchorRef = useRef<PeriodAnchorRefState | null>(null);
  const periodDragRef = useRef<PeriodDragRefState | null>(null);
  const rowHeaderDragRef = useRef<RowHeaderDragRefState | null>(null);
  const suppressNextClickRef = useRef(false);
  const suppressNextPeriodClickRef = useRef(false);
  const suppressNextRowTitleClickRef = useRef(false);
  const fillCommitHandlerRef = useRef<(fd: FillDragState) => void>(() => {});
  const restoreFocusHandlerRef = useRef<() => void>(() => {});

  // Derived grid geometry, rows, dates, selection sets, default mode & old-week fetch
  const model = useWeekGridModel({
    settings,
    periods,
    actions,
    targetVersions,
    nowMs,
    activeWindowResolution,
    todayIslamicDate,
    weekAnchorDate,
    selectedBulkDate,
    oneGlanceMode,
    collapsedGroups,
    focusedCell,
    selection,
    extraCoords,
    fillDrag,
    isOnline,
    onSetOneGlanceMode,
    fetchLogsRange,
    onActionFeedback,
  });

  const clearSelection = useCallback(() => {
    setSelection(null);
    setExtraCoords([]);
    setContextMenu(null);
  }, []);

  const focusGridCell = useCallback(
    (row: number, col: number) => {
      setFocusedCell({ row, col });
      const btn = cellButtonRefs.current.get(`${row}:${col}`);
      if (btn && !btn.disabled) {
        btn.focus({ preventScroll: true });
        if (typeof btn.scrollIntoView === 'function') {
          btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }
    },
    [cellButtonRefs],
  );

  const restoreFocusToGrid = useCallback(
    (coord?: GridCoord | null) => {
      const target = coord ?? model.effectiveFocusedCell;
      if (!target) return;
      requestAnimationFrame(() => {
        focusGridCell(target.row, target.col);
      });
    },
    [focusGridCell, model.effectiveFocusedCell],
  );

  useEffect(() => {
    restoreFocusHandlerRef.current = () => restoreFocusToGrid();
  }, [restoreFocusToGrid]);

  // Restore exact coordinate focus to grid cell whenever CellEditorDialog closes (Enter -> Note -> Enter)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onEditorClosed = () => {
      restoreFocusHandlerRef.current();
    };
    window.addEventListener('mohasba:cell-editor-closed', onEditorClosed);
    return () => {
      window.removeEventListener('mohasba:cell-editor-closed', onEditorClosed);
    };
  }, []);

  // 30-step Session Undo/Redo Stack
  const history = useWeekGridHistory({
    logsByKey,
    outbox,
    logCellBatch,
    undoMutation,
    undoBatch,
    dismissUndoToast,
    getLastUndoCreatedAt,
    onActionFeedback,
  });

  // Bulk-day planners, DnD reorder, inline rename & entity context menus
  const bulkEntity = useWeekBulkAndEntityActions({
    settings,
    periods,
    actions,
    logsByKey,
    nowMs,
    todayIslamicDate,
    effectiveBulkDate: model.effectiveBulkDate,
    isOnline,
    oneGlanceMode,
    periodsById: model.periodsById,
    allStandardGroupIds: model.allStandardGroupIds,
    standardDndItems: model.standardDndItems,
    visibleGridRows: model.visibleGridRows,
    rowIndexByActionId: model.rowIndexByActionId,
    rightRowCount: model.rightRowCount,
    collapsedGroups,
    setCollapsedGroups,
    setContextMenu,
    restoreFocusToGrid,
    capturePriorSnapshot: history.capturePriorSnapshot,
    pushUndoEntry: history.pushUndoEntry,
    logBulkNormalDay,
    logBulkDeferToQadaa,
    logBulkExcuseDay,
    reorderSchema,
    updateAction,
    updatePeriod,
    onActionFeedback,
  });

  // Per-render lookup cache + cell display resolver
  const windowCache: WindowLookupCache = new Map();
  const resolveDisplay = (action: Action, logDate: string): CellDisplayInfo =>
    resolveCellDisplay({
      action,
      logDate,
      logsByKey,
      periodsById: model.periodsById,
      periods,
      targetVersions,
      targetVersionsById: model.targetVersionsById,
      settings: settings!,
      nowMs,
      windowCache,
    });

  // Clipboard, Fill-Handle, Primary Cycle & Period Quick-Complete
  const clipboardFill = useWeekClipboardFill({
    oneGlanceMode,
    rightRowCount: model.rightRowCount,
    weekDates: model.weekDates,
    visibleGridRows: model.visibleGridRows,
    actionsByPeriodId: model.actionsByPeriodId,
    outbox,
    effectiveFocusedCell: model.effectiveFocusedCell,
    selectedRect: model.selectedRect,
    extraCoords,
    selectedCoordSet: model.selectedCoordSet,
    selectedCoordsList: model.selectedCoordsList,
    selectedCellCount: model.selectedCellCount,
    isContiguousMultiSelected: model.isContiguousMultiSelected,
    resolveDisplay,
    capturePriorSnapshot: history.capturePriorSnapshot,
    buildCellMutationForTarget: history.buildCellMutationForTarget,
    pushUndoEntry: history.pushUndoEntry,
    logCellBatch,
    dismissUndoToast,
    clearSelection,
    restoreFocusToGrid,
    onOpenCellEditor,
    onActionFeedback,
  });

  // Keep latest fill-commit closure available to the window pointerup listener without re-binding.
  useEffect(() => {
    fillCommitHandlerRef.current = clipboardFill.handleFillCommit;
  });

  const { setCopiedRect } = clipboardFill;
  const { setEntityContextMenu } = bulkEntity;

  const cancelActiveDragAndCopy = useCallback(() => {
    fillDragRef.current = null;
    setFillDrag(null);
    dragSelectRef.current = null;
    periodDragRef.current = null;
    periodAnchorRef.current = null;
    setIsGridDragging(false);
    setCopiedRect(null);
    document.body.style.cursor = '';
  }, [setCopiedRect]);

  const clearAllInteractionState = useCallback(
    (options?: { restoreFocus?: boolean }) => {
      fillDragRef.current = null;
      setFillDrag(null);
      dragSelectRef.current = null;
      periodDragRef.current = null;
      periodAnchorRef.current = null;
      setIsGridDragging(false);
      setSelection(null);
      setExtraCoords([]);
      setCopiedRect(null);
      setContextMenu(null);
      setEntityContextMenu(null);
      document.body.style.cursor = '';
      if (options?.restoreFocus) {
        restoreFocusHandlerRef.current();
      }
    },
    [setCopiedRect, setEntityContextMenu],
  );

  const navigateWeek = useCallback(
    (nextAnchor: string) => {
      setWeekAnchorDate(nextAnchor);
      setSelection(null);
      setExtraCoords([]);
      setCopiedRect(null);
      setContextMenu(null);
      setEntityContextMenu(null);
      periodDragRef.current = null;
      periodAnchorRef.current = null;
    },
    [setCopiedRect, setEntityContextMenu],
  );

  useWeekGridPointer({
    oneGlanceMode,
    rightRowCount: model.rightRowCount,
    visibleGridRows: model.visibleGridRows,
    weekDatesLength: model.weekDates.length,
    selection,
    extraCoords,
    contextMenu,
    selectedCellCount: model.selectedCellCount,
    bulkBarRef,
    contextMenuRef,
    fillDragRef,
    dragSelectRef,
    periodAnchorRef,
    periodDragRef,
    rowHeaderDragRef,
    suppressNextClickRef,
    suppressNextPeriodClickRef,
    suppressNextRowTitleClickRef,
    fillCommitHandlerRef,
    setFillDrag,
    setIsGridDragging,
    setExtraCoords,
    setSelection,
    setFocusedCell,
    setContextMenu,
    clearSelection,
  });

  const longPress = useKeyedLongPress<string>({
    delayMs: 450,
    armDelayMs: 120,
    moveThresholdPx: 10,
    touchOnly: true,
  });

  const sel = useWeekSelection({
    oneGlanceMode,
    rightRowCount: model.rightRowCount,
    weekDates: model.weekDates,
    visibleGridRows: model.visibleGridRows,
    actionsByPeriodId: model.actionsByPeriodId,
    selection,
    selectedRect: model.selectedRect,
    extraCoords,
    selectedCoordSet: model.selectedCoordSet,
    selectedCoordsList: model.selectedCoordsList,
    selectedCellCount: model.selectedCellCount,
    effectiveFocusedCell: model.effectiveFocusedCell,
    longPress,
    lastPointerTypeRef,
    lastCellTapRef,
    fillDragRef,
    dragSelectRef,
    periodAnchorRef,
    periodDragRef,
    rowHeaderDragRef,
    suppressNextClickRef,
    suppressNextPeriodClickRef,
    suppressNextRowTitleClickRef,
    setSelectedBulkDate,
    setSelection,
    setExtraCoords,
    setFocusedCell,
    setContextMenu,
    setFillDrag,
    setIsGridDragging,
    clearSelection,
    focusGridCell,
    resolveDisplay,
    buildMatrixFromRect: clipboardFill.buildMatrixFromRect,
    handleCellPrimaryCycle: clipboardFill.handleCellPrimaryCycle,
    onOpenCellEditor,
  });

  useWeekJumpTodayEffects({
    todayIslamicDate,
    todayColIdx: model.todayColIdx,
    weekDates: model.weekDates,
    effectiveFocusedRow: model.effectiveFocusedCell?.row,
    pendingJumpTodayFocusRef,
    navigateWeek,
    restoreFocusToGrid,
  });

  const setEntityContextMenuNull = useCallback(
    () => setEntityContextMenu(null),
    [setEntityContextMenu],
  );
  const setContextMenuNull = useCallback(() => setContextMenu(null), []);

  const { handleGridCellKeyDown } = useWeekGridKeyboard({
    oneGlanceMode,
    onSetOneGlanceMode,
    enterKeyMode: settings?.enter_key_mode ?? 'editor',
    todayIslamicDate,
    todayColIdx: model.todayColIdx,
    weekDates: model.weekDates,
    visibleGridRows: model.visibleGridRows,
    rightRowCount: model.rightRowCount,
    effectiveShortcuts: model.effectiveShortcuts,
    isCtrlYBoundElsewhere: model.isCtrlYBoundElsewhere,
    inlineRename: bulkEntity.inlineRename,
    hasOpenModal:
      bulkEntity.quickEditAction !== null ||
      bulkEntity.quickEditPeriod !== null ||
      bulkEntity.createActionPeriod !== null ||
      bulkEntity.normalDialogOpen ||
      bulkEntity.excuseDialogOpen,
    hasEntityContextMenu: bulkEntity.entityContextMenu !== null,
    contextMenu,
    copiedRect: clipboardFill.copiedRect,
    focusedCell,
    selection,
    extraCoordsCount: extraCoords.length,
    selectedCellCount: model.selectedCellCount,
    desktopGridAreaRef,
    bulkBarRef,
    cellButtonRefs,
    fillDragRef,
    dragSelectRef,
    rowHeaderDragRef,
    periodDragRef,
    pendingJumpTodayFocusRef,
    cancelInlineRename: bulkEntity.cancelInlineRename,
    cancelActiveDragAndCopy,
    clearAllInteractionState,
    clearSelection,
    setEntityContextMenuNull,
    setContextMenuNull,
    setFocusedCell,
    setSelection,
    setExtraCoords,
    focusGridCell,
    restoreFocusToGrid,
    navigateWeek,
    getTargetCoords: clipboardFill.getTargetCoords,
    applyTargetStateToCoords: clipboardFill.applyTargetStateToCoords,
    handleSelectAllActiveTable: sel.handleSelectAllActiveTable,
    handleSelectDayColumn: sel.handleSelectDayColumn,
    handleCopySelection: clipboardFill.handleCopySelection,
    handleCutSelection: clipboardFill.handleCutSelection,
    handlePasteSelection: clipboardFill.handlePasteSelection,
    handleFillDownShortcut: clipboardFill.handleFillDownShortcut,
    handleMultiCellSpaceToggle: clipboardFill.handleMultiCellSpaceToggle,
    handleCellPrimaryCycle: clipboardFill.handleCellPrimaryCycle,
    handleAltArrowReorder: bulkEntity.handleAltArrowReorder,
    tryTriggerSessionUndoShortcut: history.tryTriggerSessionUndoShortcut,
    tryTriggerSessionRedoShortcut: history.tryTriggerSessionRedoShortcut,
    onOpenCellEditor,
  });

  if (!settings || !todayIslamicDate || model.weekDates.length === 0) {
    return null;
  }

  const computeWeekRate = (action: Action): string => {
    let sum = 0;
    let count = 0;
    for (const d of model.weekDates) {
      const display = resolveDisplay(action, d);
      const score = computeCellScore(display.state, display.percentValue);
      if (score !== null) {
        sum += score;
        count += 1;
      }
    }
    return count > 0 ? `${Math.round((sum / count) * 100)}%` : '-';
  };

  const activeDayCol = model.effectiveFocusedCell?.col ?? model.todayColIdx;
  const activeDayDate = model.weekDates[activeDayCol] ?? todayIslamicDate;

  const cellSharedProps: DesktopMatrixCellSharedProps = {
    todayIslamicDate,
    oneGlanceMode,
    isGridDragging,
    focusedCell,
    effectiveFocusedCell: model.effectiveFocusedCell,
    selectedCellCount: model.selectedCellCount,
    extraCoordsCount: extraCoords.length,
    selectedCoordSet: model.selectedCoordSet,
    visibleGridRows: model.visibleGridRows,
    copiedRect: clipboardFill.copiedRect,
    fillDrag,
    fillPreviewRect: model.fillPreviewRect,
    isContiguousMultiSelected: model.isContiguousMultiSelected,
    selectedRect: model.selectedRect,
    crosshairCoord: model.crosshairCoord,
    longPress,
    getCellButtonRef,
    resolveDisplay,
    onCellFocus: sel.handleDesktopCellFocus,
    onCellPointerDown: sel.handleDesktopCellPointerDown,
    onCellClick: sel.handleDesktopCellClick,
    onCellContextMenu: sel.handleDesktopCellContextMenu,
    onCellKeyDown: handleGridCellKeyDown,
    onFillHandleDoubleClick: clipboardFill.handleFillHandleDoubleClick,
    onFillHandlePointerDown: sel.handleFillHandlePointerDown,
  };

  const onPeriodSelectClick = (
    group: Period,
    isCollapsed: boolean,
    e: React.MouseEvent,
  ) => {
    if (suppressNextPeriodClickRef.current) {
      suppressNextPeriodClickRef.current = false;
      return;
    }
    if (isCollapsed) {
      setCollapsedGroups((prev) => ({ ...prev, [group.id]: false }));
    } else {
      sel.handleSelectPeriodColumn(group.id, activeDayCol, e);
    }
  };

  const onOneGlancePeriodClick = (group: Period, e: React.MouseEvent) => {
    if (suppressNextPeriodClickRef.current) {
      suppressNextPeriodClickRef.current = false;
      return;
    }
    sel.handleSelectPeriodColumn(group.id, activeDayCol, e);
  };

  const onRowTitleClick = (rowIndex: number, e: React.MouseEvent) => {
    if (suppressNextRowTitleClickRef.current) {
      suppressNextRowTitleClickRef.current = false;
      return;
    }
    sel.handleSelectActionRow(rowIndex, e);
  };

  return (
    <>
      <WeekViewToolbar
        weekDates={model.weekDates}
        todayIslamicDate={todayIslamicDate}
        showHijriDate={settings.show_hijri_date}
        effectiveAnchor={model.effectiveAnchor}
        oneGlanceMode={oneGlanceMode}
        onSetOneGlanceMode={onSetOneGlanceMode}
        activeGroups={model.activeGroups}
        collapsedGroups={collapsedGroups}
        onToggleCollapseAll={(allIds, nextCollapsed) => {
          setCollapsedGroups((prev) => {
            const next = { ...prev };
            for (const id of allIds) next[id] = nextCollapsed;
            return next;
          });
        }}
        loadingWeekRange={model.loadingWeekRange}
        whiteDaysByIso={model.whiteDaysByIso}
        effectiveBulkDate={model.effectiveBulkDate}
        bulkBusy={bulkEntity.bulkBusy}
        deferQadaaEligibleCount={bulkEntity.deferQadaaEligibleCount}
        excuseDayEmptyCount={bulkEntity.excuseDayEmptyCount}
        excuseDayMissedCount={bulkEntity.excuseDayMissedCount}
        excuseDayWithMissedCount={bulkEntity.excuseDayWithMissedCount}
        periodsCount={periods.length}
        onNavigateWeek={navigateWeek}
        onJumpToday={() => {
          if (model.weekDates.includes(todayIslamicDate)) {
            restoreFocusToGrid({
              row: model.effectiveFocusedCell?.row ?? 0,
              col: model.todayColIdx,
            });
          } else {
            pendingJumpTodayFocusRef.current = true;
            navigateWeek(todayIslamicDate);
          }
        }}
        onSelectBulkDate={(nextDate) => {
          setSelectedBulkDate(nextDate);
          const nextCol = model.weekDates.indexOf(nextDate);
          if (nextCol >= 0) {
            setFocusedCell((prev) => ({ row: prev?.row ?? 0, col: nextCol }));
          }
        }}
        onOpenNormalDialog={() => bulkEntity.setNormalDialogOpen(true)}
        onDeferToQadaa={() => {
          void bulkEntity.handleDeferToQadaa();
        }}
        onOpenExcuseDialog={() => {
          bulkEntity.setExcuseIncludeMissed(
            bulkEntity.excuseDayEmptyCount === 0 &&
              bulkEntity.excuseDayMissedCount > 0,
          );
          bulkEntity.setExcuseDialogOpen(true);
        }}
        onNavigateToSettings={onNavigateToSettings}
      />

      {periods.length > 0 && isDesktopViewport && (
        <div className="matrix-desktop-wrap">
          <WeekViewHintStrip
            isOnline={isOnline}
            oneGlanceMode={oneGlanceMode}
            dndSaving={bulkEntity.dndSaving}
            onUndo={() => {
              if (history.hasUndoEntries()) {
                history.enqueueSessionHistoryOp(history.handleSessionUndo);
              } else {
                void undoLastAction().then((res) => {
                  if (res.undoneCount > 0) {
                    onActionFeedback('تم التراجع عن آخر تعديل');
                  }
                });
              }
            }}
            onRedo={() => {
              if (history.hasRedoEntries()) {
                history.enqueueSessionHistoryOp(history.handleSessionRedo);
              }
            }}
          />

          <div
            ref={desktopGridAreaRef}
            className={isGridDragging ? 'is-grid-dragging' : undefined}
          >
            {oneGlanceMode ? (
              <div className="overview-split" data-testid="one-glance-split">
                {(['TIME_BOUND', 'DAILY_GROUP'] as const).map((side) => (
                  <WeekViewOneGlanceTable
                    key={side}
                    side={side}
                    crosshairCoordinator={crosshairCoordinator}
                    weekDates={model.weekDates}
                    whiteDaysByIso={model.whiteDaysByIso}
                    todayIslamicDate={todayIslamicDate}
                    todayColIdx={model.todayColIdx}
                    activeDayCol={activeDayCol}
                    activeDayDate={activeDayDate}
                    effectiveBulkDate={model.effectiveBulkDate}
                    showNormalDayBadge={model.showNormalDayBadge}
                    rightRowCount={model.rightRowCount}
                    groups={
                      side === 'TIME_BOUND'
                        ? model.activeGroups.right
                        : model.activeGroups.left
                    }
                    actionsByPeriodId={model.actionsByPeriodId}
                    rowIndexByActionId={model.rowIndexByActionId}
                    targetVersions={targetVersions}
                    livePeriodIds={model.livePeriodIds}
                    inlineRename={bulkEntity.inlineRename}
                    inlineRenameSaving={bulkEntity.inlineRenameSaving}
                    setInlineRename={bulkEntity.setInlineRename}
                    cellSharedProps={cellSharedProps}
                    isRowFullySelected={sel.isRowFullySelected}
                    isColFullySelected={sel.isColFullySelected}
                    isPeriodFullySelected={sel.isPeriodFullySelected}
                    getPeriodQuickDoneState={sel.getPeriodQuickDoneState}
                    computeWeekRate={computeWeekRate}
                    startInlineRename={bulkEntity.startInlineRename}
                    commitInlineRename={bulkEntity.commitInlineRename}
                    cancelInlineRename={bulkEntity.cancelInlineRename}
                    openPeriodEntityMenu={bulkEntity.openPeriodEntityMenu}
                    openActionEntityMenu={bulkEntity.openActionEntityMenu}
                    handleSelectDayColumn={sel.handleSelectDayColumn}
                    handlePeriodHeaderPointerDown={
                      sel.handlePeriodHeaderPointerDown
                    }
                    onOneGlancePeriodClick={onOneGlancePeriodClick}
                    handleQuickCompletePeriod={
                      clipboardFill.handleQuickCompletePeriod
                    }
                    handleRowHeaderPointerDown={sel.handleRowHeaderPointerDown}
                    onRowTitleClick={onRowTitleClick}
                    handleAltArrowReorder={bulkEntity.handleAltArrowReorder}
                  />
                ))}
              </div>
            ) : (
              <WeekViewStandardTable
                crosshairCoordinator={crosshairCoordinator}
                weekDates={model.weekDates}
                whiteDaysByIso={model.whiteDaysByIso}
                todayIslamicDate={todayIslamicDate}
                todayColIdx={model.todayColIdx}
                activeDayCol={activeDayCol}
                activeDayDate={activeDayDate}
                effectiveBulkDate={model.effectiveBulkDate}
                ianaTimezone={settings.iana_timezone}
                isOnline={isOnline}
                showNormalDayBadge={model.showNormalDayBadge}
                activeGroups={model.activeGroups}
                actionsByPeriodId={model.actionsByPeriodId}
                rowIndexByActionId={model.rowIndexByActionId}
                targetVersions={targetVersions}
                collapsedGroups={collapsedGroups}
                livePeriodIds={model.livePeriodIds}
                todayWindowsByPeriodId={model.todayWindowsByPeriodId}
                dnd={bulkEntity.dnd}
                inlineRename={bulkEntity.inlineRename}
                inlineRenameSaving={bulkEntity.inlineRenameSaving}
                setInlineRename={bulkEntity.setInlineRename}
                cellSharedProps={cellSharedProps}
                isRowFullySelected={sel.isRowFullySelected}
                isColFullySelected={sel.isColFullySelected}
                isPeriodFullySelected={sel.isPeriodFullySelected}
                getPeriodQuickDoneState={sel.getPeriodQuickDoneState}
                computeWeekRate={computeWeekRate}
                toggleGroup={bulkEntity.toggleGroup}
                startInlineRename={bulkEntity.startInlineRename}
                commitInlineRename={bulkEntity.commitInlineRename}
                cancelInlineRename={bulkEntity.cancelInlineRename}
                openPeriodEntityMenu={bulkEntity.openPeriodEntityMenu}
                openActionEntityMenu={bulkEntity.openActionEntityMenu}
                handleSelectDayColumn={sel.handleSelectDayColumn}
                handlePeriodHeaderPointerDown={sel.handlePeriodHeaderPointerDown}
                onPeriodSelectClick={onPeriodSelectClick}
                handleQuickCompletePeriod={
                  clipboardFill.handleQuickCompletePeriod
                }
                handleRowHeaderPointerDown={sel.handleRowHeaderPointerDown}
                onRowTitleClick={onRowTitleClick}
                handleAltArrowReorder={bulkEntity.handleAltArrowReorder}
              />
            )}
          </div>

          <WeekViewBulkBar
            bulkBarRef={bulkBarRef}
            selectedCellCount={model.selectedCellCount}
            selectedHasPercentageEligible={model.selectedHasPercentageEligible}
            selectedHasQadaaEligible={model.selectedHasQadaaEligible}
            hasClipboard={clipboardFill.hasClipboard}
            onApplyState={(snapshot, actionNameAr) => {
              void clipboardFill.applyTargetStateToCoords(
                clipboardFill.getTargetCoords(),
                snapshot,
                {
                  announceFeedback: true,
                  actionNameAr,
                  clearSelection: true,
                  restoreFocus: true,
                },
              );
            }}
            onCopy={() =>
              clipboardFill.handleCopySelection({
                clearSelection: true,
                restoreFocus: true,
              })
            }
            onPaste={() => {
              void clipboardFill.handlePasteSelection({ restoreFocus: true });
            }}
            onClearSelection={() => {
              clearSelection();
              restoreFocusToGrid();
            }}
          />

          <WeekViewContextMenu
            contextMenuRef={contextMenuRef}
            contextMenu={contextMenu}
            selectedCellCount={model.selectedCellCount}
            selectedHasPercentageEligible={model.selectedHasPercentageEligible}
            selectedHasQadaaEligible={model.selectedHasQadaaEligible}
            hasClipboard={clipboardFill.hasClipboard}
            selectedRect={model.selectedRect}
            onClose={() => setContextMenu(null)}
            onApplyState={(snapshot, actionNameAr) => {
              setContextMenu(null);
              void clipboardFill.applyTargetStateToCoords(
                clipboardFill.getTargetCoords(),
                snapshot,
                {
                  announceFeedback: true,
                  actionNameAr,
                  clearSelection: true,
                  restoreFocus: true,
                },
              );
            }}
            onCopy={() => {
              setContextMenu(null);
              clipboardFill.handleCopySelection({
                clearSelection: true,
                restoreFocus: true,
              });
            }}
            onCut={() => {
              setContextMenu(null);
              void clipboardFill.handleCutSelection({ restoreFocus: true });
            }}
            onPaste={() => {
              setContextMenu(null);
              void clipboardFill.handlePasteSelection({ restoreFocus: true });
            }}
            onFillDown={() => {
              setContextMenu(null);
              void clipboardFill.handleFillDownShortcut({ restoreFocus: true });
            }}
          />
        </div>
      )}

      {periods.length > 0 && !isDesktopViewport && (
        <WeekViewMobile
          mobileCompactGrid={mobileCompactGrid}
          setMobileCompactGrid={setMobileCompactGrid}
          weekDates={model.weekDates}
          whiteDaysByIso={model.whiteDaysByIso}
          todayIslamicDate={todayIslamicDate}
          activeGroups={model.activeGroups}
          actionsByPeriodId={model.actionsByPeriodId}
          collapsedGroups={collapsedGroups}
          showNormalDayBadge={model.showNormalDayBadge}
          inlineRename={bulkEntity.inlineRename}
          inlineRenameSaving={bulkEntity.inlineRenameSaving}
          setInlineRename={bulkEntity.setInlineRename}
          longPress={longPress}
          resolveDisplay={resolveDisplay}
          computeWeekRate={computeWeekRate}
          toggleGroup={bulkEntity.toggleGroup}
          startInlineRename={bulkEntity.startInlineRename}
          commitInlineRename={bulkEntity.commitInlineRename}
          cancelInlineRename={bulkEntity.cancelInlineRename}
          openPeriodEntityMenu={bulkEntity.openPeriodEntityMenu}
          openActionEntityMenu={bulkEntity.openActionEntityMenu}
          onOpenCellEditor={onOpenCellEditor}
          handleCellPrimaryCycle={clipboardFill.handleCellPrimaryCycle}
        />
      )}

      <PointerDragGhost dragState={bulkEntity.dnd.dragState} />
      <div className="sr-only" aria-live="assertive" role="status">
        {bulkEntity.dnd.liveAnnouncement}
      </div>

      <WeekViewDialogs
        bulkBusy={bulkEntity.bulkBusy}
        effectiveBulkDate={model.effectiveBulkDate}
        normalDialogOpen={bulkEntity.normalDialogOpen}
        normalDayEligibleCount={bulkEntity.normalDayEligibleCount}
        onCloseNormalDialog={() => bulkEntity.setNormalDialogOpen(false)}
        onApplyNormalDay={() => {
          void bulkEntity.handleApplyNormalDay();
        }}
        excuseDialogOpen={bulkEntity.excuseDialogOpen}
        excuseIncludeMissed={bulkEntity.excuseIncludeMissed}
        excuseDayMissedCount={bulkEntity.excuseDayMissedCount}
        excuseDayEligibleCount={bulkEntity.excuseDayEligibleCount}
        onSetExcuseIncludeMissed={bulkEntity.setExcuseIncludeMissed}
        onCloseExcuseDialog={() => bulkEntity.setExcuseDialogOpen(false)}
        onApplyExcuseDay={() => {
          void bulkEntity.handleExcuseDay();
        }}
        entityContextMenu={bulkEntity.entityContextMenu}
        onCloseEntityContextMenu={() => bulkEntity.setEntityContextMenu(null)}
        quickEditAction={bulkEntity.quickEditAction}
        onCloseQuickEditAction={() => bulkEntity.setQuickEditActionId(null)}
        quickEditPeriod={bulkEntity.quickEditPeriod}
        onCloseQuickEditPeriod={() => bulkEntity.setQuickEditPeriodId(null)}
        createActionPeriod={bulkEntity.createActionPeriod}
        onCloseCreateActionPeriod={() => bulkEntity.setCreateActionPeriodId(null)}
        onActionCreated={(title) => onActionFeedback(`تمت إضافة العمل: ${title}`)}
      />
    </>
  );
}
