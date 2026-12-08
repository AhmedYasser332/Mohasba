'use client';

import { useEffect, useRef } from 'react';
import {
  matchesShortcutEvent,
  type Action,
  type KeyboardShortcutBinding,
  type KnownShortcutActionId,
} from '@/domain';
import type { CellDisplayInfo } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import type {
  DragSelectRefState,
  PeriodDragRefState,
  RowHeaderDragRefState,
} from './use-week-grid-pointer';
import {
  isCellPostArchived,
  isEditableTarget,
  type ClipboardCellSnapshot,
  type ContextMenuState,
  type FillDragState,
  type GridCoord,
  type GridRect,
  type GridSelection,
  type InlineRenameState,
  type VisibleGridRow,
} from './week-view-utils';

interface UseWeekGridKeyboardParams {
  oneGlanceMode: boolean;
  onSetOneGlanceMode: (enabled: boolean) => void;
  enterKeyMode: 'editor' | 'move_down';
  todayIslamicDate: string | null;
  todayColIdx: number;
  weekDates: readonly string[];
  visibleGridRows: readonly VisibleGridRow[];
  rightRowCount: number;
  effectiveShortcuts: Record<KnownShortcutActionId, KeyboardShortcutBinding>;
  isCtrlYBoundElsewhere: boolean;
  inlineRename: InlineRenameState | null;
  hasQuickEditModal: boolean;
  normalDialogOpen: boolean;
  hasEntityContextMenu: boolean;
  contextMenu: ContextMenuState | null;
  copiedRect: GridRect | null;
  focusedCell: GridCoord | null;
  selection: GridSelection | null;
  extraCoordsCount: number;
  selectedCellCount: number;
  desktopGridAreaRef: React.RefObject<HTMLDivElement | null>;
  bulkBarRef: React.RefObject<HTMLDivElement | null>;
  cellButtonRefs: React.MutableRefObject<Map<string, HTMLButtonElement>>;
  fillDragRef: React.MutableRefObject<FillDragState | null>;
  dragSelectRef: React.MutableRefObject<DragSelectRefState | null>;
  rowHeaderDragRef: React.MutableRefObject<RowHeaderDragRefState | null>;
  periodDragRef: React.MutableRefObject<PeriodDragRefState | null>;
  pendingJumpTodayFocusRef: React.MutableRefObject<boolean>;
  cancelInlineRename: () => void;
  cancelActiveDragAndCopy: () => void;
  clearAllInteractionState: (options?: { restoreFocus?: boolean }) => void;
  clearSelection: () => void;
  setEntityContextMenuNull: () => void;
  setContextMenuNull: () => void;
  setFocusedCell: React.Dispatch<React.SetStateAction<GridCoord | null>>;
  setSelection: React.Dispatch<React.SetStateAction<GridSelection | null>>;
  setExtraCoords: React.Dispatch<React.SetStateAction<GridCoord[]>>;
  focusGridCell: (row: number, col: number) => void;
  restoreFocusToGrid: (coord?: GridCoord | null) => void;
  navigateWeek: (nextAnchor: string) => void;
  getTargetCoords: () => GridCoord[];
  applyTargetStateToCoords: (
    coords: readonly GridCoord[],
    target: ClipboardCellSnapshot,
    options?: {
      announceFeedback?: boolean;
      actionNameAr?: string;
      clearSelection?: boolean;
      restoreFocus?: boolean;
    },
  ) => Promise<void>;
  handleSelectAllActiveTable: () => void;
  handleSelectDayColumn: (
    colIdx: number,
    sideScope?: 'TIME_BOUND' | 'DAILY_GROUP',
  ) => void;
  handleCopySelection: () => void;
  handleCutSelection: () => Promise<void>;
  handlePasteSelection: () => Promise<void>;
  handleFillDownShortcut: () => Promise<void>;
  handleMultiCellSpaceToggle: () => Promise<void>;
  handleCellPrimaryCycle: (
    action: Action,
    logDate: string,
    display: CellDisplayInfo,
  ) => Promise<void>;
  handleAltArrowReorder: (
    actionId: string,
    direction: 'up' | 'down',
    focusCol: number,
  ) => void;
  tryTriggerSessionUndoShortcut: () => boolean;
  tryTriggerSessionRedoShortcut: () => boolean;
  onOpenCellEditor: (target: CellEditorTarget) => void;
}

export function useWeekGridKeyboard(params: UseWeekGridKeyboardParams) {
  const {
    oneGlanceMode,
    onSetOneGlanceMode,
    enterKeyMode,
    todayIslamicDate,
    todayColIdx,
    weekDates,
    visibleGridRows,
    rightRowCount,
    effectiveShortcuts,
    isCtrlYBoundElsewhere,
    inlineRename,
    hasQuickEditModal,
    normalDialogOpen,
    hasEntityContextMenu,
    contextMenu,
    copiedRect,
    focusedCell,
    selection,
    extraCoordsCount,
    selectedCellCount,
    desktopGridAreaRef,
    bulkBarRef,
    cellButtonRefs,
    fillDragRef,
    dragSelectRef,
    rowHeaderDragRef,
    periodDragRef,
    pendingJumpTodayFocusRef,
    cancelInlineRename,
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
    getTargetCoords,
    applyTargetStateToCoords,
    handleSelectAllActiveTable,
    handleSelectDayColumn,
    handleCopySelection,
    handleCutSelection,
    handlePasteSelection,
    handleFillDownShortcut,
    handleMultiCellSpaceToggle,
    handleCellPrimaryCycle,
    handleAltArrowReorder,
    tryTriggerSessionUndoShortcut,
    tryTriggerSessionRedoShortcut,
    onOpenCellEditor,
  } = params;

  const windowKeyDownHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});

  const handleCellStateHotkey = (
    event: {
      code: string;
      key: string;
      ctrlKey: boolean;
      metaKey: boolean;
      altKey: boolean;
      preventDefault: () => void;
    },
    coords: GridCoord[],
  ): boolean => {
    if (event.ctrlKey || event.metaKey || event.altKey || coords.length === 0) {
      return false;
    }
    if (event.code === 'Digit1' || event.code === 'Numpad1') {
      event.preventDefault();
      void applyTargetStateToCoords(coords, {
        kind: 'DONE',
        percentValue: null,
      });
      return true;
    }
    if (event.code === 'Digit2' || event.code === 'Numpad2') {
      event.preventDefault();
      void applyTargetStateToCoords(coords, {
        kind: 'MISSED',
        percentValue: null,
      });
      return true;
    }
    if (event.code === 'Digit3' || event.code === 'Numpad3') {
      event.preventDefault();
      void applyTargetStateToCoords(coords, {
        kind: 'QADAA_DONE',
        percentValue: null,
      });
      return true;
    }
    if (event.code === 'Digit4' || event.code === 'Numpad4') {
      event.preventDefault();
      void applyTargetStateToCoords(coords, {
        kind: 'PERCENT',
        percentValue: 50,
      });
      return true;
    }
    if (
      event.code === 'Digit0' ||
      event.code === 'Numpad0' ||
      event.key === 'Delete' ||
      event.key === 'Backspace'
    ) {
      event.preventDefault();
      void applyTargetStateToCoords(coords, {
        kind: 'EMPTY',
        percentValue: null,
      });
      return true;
    }
    if (event.code === 'KeyX') {
      event.preventDefault();
      void applyTargetStateToCoords(
        coords,
        { kind: 'DISABLED', percentValue: null },
        { announceFeedback: true, actionNameAr: 'تم تعطيل' },
      );
      return true;
    }
    return false;
  };

  const handleWindowKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (inlineRename !== null) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelInlineRename();
      }
      return;
    }
    if (
      hasQuickEditModal ||
      normalDialogOpen ||
      document.querySelector(
        'dialog[open], [role="dialog"][aria-modal="true"]',
      ) !== null ||
      isEditableTarget(e.target) ||
      isEditableTarget(document.activeElement)
    ) {
      return;
    }

    if (matchesShortcutEvent(e, effectiveShortcuts.undo)) {
      if (tryTriggerSessionUndoShortcut()) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }

    const mod = e.ctrlKey || e.metaKey;

    const isCtrlYFallback =
      !isCtrlYBoundElsewhere &&
      mod &&
      !e.altKey &&
      !e.shiftKey &&
      e.code === 'KeyY';
    if (matchesShortcutEvent(e, effectiveShortcuts.redo) || isCtrlYFallback) {
      if (tryTriggerSessionRedoShortcut()) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }

    if (e.key === 'Escape') {
      if (hasEntityContextMenu) {
        e.preventDefault();
        e.stopPropagation();
        setEntityContextMenuNull();
        return;
      }
      if (contextMenu) {
        e.preventDefault();
        e.stopPropagation();
        setContextMenuNull();
        restoreFocusToGrid();
        return;
      }
      if (
        copiedRect !== null ||
        fillDragRef.current !== null ||
        dragSelectRef.current !== null ||
        rowHeaderDragRef.current !== null ||
        periodDragRef.current !== null
      ) {
        e.preventDefault();
        e.stopPropagation();
        rowHeaderDragRef.current = null;
        cancelActiveDragAndCopy();
        return;
      }
      const hasActiveSingleFocus =
        focusedCell !== null &&
        document.activeElement instanceof Element &&
        document.activeElement.matches('[data-grid-row][data-grid-col]') &&
        (desktopGridAreaRef.current?.contains(document.activeElement) ?? false);
      if (selectedCellCount > 0 || hasActiveSingleFocus) {
        e.preventDefault();
        e.stopPropagation();
        if (selectedCellCount > 0) {
          clearAllInteractionState({ restoreFocus: true });
        } else {
          setFocusedCell(null);
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }
      }
      return;
    }

    if (e.defaultPrevented) return;

    const targetNode = e.target instanceof Node ? e.target : null;
    const isFocusInGrid =
      targetNode !== null &&
      (desktopGridAreaRef.current?.contains(targetNode) ?? false);
    const isFocusInBulkBar =
      targetNode !== null &&
      (bulkBarRef.current?.contains(targetNode) ?? false);
    const isFocusOnCellButton =
      targetNode instanceof Element &&
      targetNode.matches('[data-grid-row][data-grid-col]');

    if (selectedCellCount === 0 && !isFocusInGrid && !isFocusInBulkBar) {
      return;
    }

    if (
      mod &&
      !e.altKey &&
      ((!e.shiftKey && e.code === 'KeyA') ||
        (e.shiftKey && e.code === 'Space'))
    ) {
      e.preventDefault();
      e.stopPropagation();
      handleSelectAllActiveTable();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyC') {
      e.preventDefault();
      e.stopPropagation();
      handleCopySelection();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyX') {
      e.preventDefault();
      e.stopPropagation();
      void handleCutSelection();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyV') {
      e.preventDefault();
      e.stopPropagation();
      void handlePasteSelection();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyD') {
      e.preventDefault();
      e.stopPropagation();
      void handleFillDownShortcut();
      return;
    }

    if (mod || e.altKey || isFocusOnCellButton) return;

    if (e.code === 'Space' && !e.shiftKey) {
      if (isFocusInBulkBar) return;
      if (selectedCellCount > 0) {
        e.preventDefault();
        void handleMultiCellSpaceToggle();
      }
      return;
    }

    if (selectedCellCount > 0) {
      handleCellStateHotkey(e, getTargetCoords());
    }
  };

  useEffect(() => {
    windowKeyDownHandlerRef.current = handleWindowKeyDown;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      windowKeyDownHandlerRef.current(e);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const handleGridCellKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    row: number,
    col: number,
    action: Action,
    logDate: string,
    display: CellDisplayInfo,
  ) => {
    if (
      inlineRename !== null ||
      hasQuickEditModal ||
      normalDialogOpen ||
      isEditableTarget(event.target)
    ) {
      return;
    }

    if (matchesShortcutEvent(event, effectiveShortcuts.toggle_one_glance)) {
      event.preventDefault();
      event.stopPropagation();
      onSetOneGlanceMode(!oneGlanceMode);
      return;
    }
    if (matchesShortcutEvent(event, effectiveShortcuts.jump_today)) {
      event.preventDefault();
      event.stopPropagation();
      if (todayIslamicDate) {
        if (weekDates.includes(todayIslamicDate)) {
          restoreFocusToGrid({ row, col: todayColIdx });
        } else {
          pendingJumpTodayFocusRef.current = true;
          navigateWeek(todayIslamicDate);
        }
      }
      return;
    }

    const mod = event.ctrlKey || event.metaKey;

    if (event.key === 'Escape') {
      return;
    }

    if (
      event.altKey &&
      !mod &&
      !event.shiftKey &&
      (event.key === 'ArrowUp' || event.key === 'ArrowDown')
    ) {
      event.preventDefault();
      event.stopPropagation();
      handleAltArrowReorder(
        action.id,
        event.key === 'ArrowUp' ? 'up' : 'down',
        col,
      );
      return;
    }

    if (event.code === 'Space' && event.shiftKey && mod && !event.altKey) {
      event.preventDefault();
      handleSelectAllActiveTable();
      return;
    }
    if (event.code === 'Space' && event.shiftKey && !mod && !event.altKey) {
      event.preventDefault();
      setExtraCoords([]);
      setSelection({
        anchor: { row, col: 0 },
        extent: { row, col: weekDates.length - 1 },
      });
      return;
    }
    if (event.code === 'Space' && mod && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      const rowMeta = visibleGridRows[row];
      handleSelectDayColumn(col, oneGlanceMode ? rowMeta?.side : undefined);
      return;
    }

    let nextRow = row;
    let nextCol = col;
    let isNav = false;
    let isEdgeJump = false;
    let isCrossSideJump = false;

    const curSide = visibleGridRows[row]?.side ?? 'TIME_BOUND';
    const sideMinRow =
      oneGlanceMode && curSide === 'DAILY_GROUP' ? rightRowCount : 0;
    const sideMaxRow =
      oneGlanceMode && curSide === 'TIME_BOUND'
        ? Math.max(0, rightRowCount - 1)
        : Math.max(0, visibleGridRows.length - 1);

    if (mod && !event.altKey) {
      const curGroupId = visibleGridRows[row]?.group.id;
      let blockStart = row;
      while (
        blockStart - 1 >= sideMinRow &&
        visibleGridRows[blockStart - 1]?.group.id === curGroupId
      ) {
        blockStart -= 1;
      }
      let blockEnd = row;
      while (
        blockEnd + 1 <= sideMaxRow &&
        visibleGridRows[blockEnd + 1]?.group.id === curGroupId
      ) {
        blockEnd += 1;
      }

      if (event.key === 'ArrowLeft') {
        nextCol = weekDates.length - 1;
        isNav = true;
        isEdgeJump = true;
      } else if (event.key === 'ArrowRight') {
        nextCol = 0;
        isNav = true;
        isEdgeJump = true;
      } else if (event.key === 'ArrowUp') {
        nextRow =
          row > blockStart ? blockStart : Math.max(sideMinRow, blockStart - 1);
        isNav = true;
        isEdgeJump = true;
      } else if (event.key === 'ArrowDown') {
        nextRow =
          row < blockEnd ? blockEnd : Math.min(sideMaxRow, blockEnd + 1);
        isNav = true;
        isEdgeJump = true;
      } else if (event.key === 'Home') {
        nextRow = sideMinRow;
        nextCol = 0;
        isNav = true;
        isEdgeJump = true;
      } else if (event.key === 'End') {
        nextRow = sideMaxRow;
        nextCol = weekDates.length - 1;
        isNav = true;
        isEdgeJump = true;
      }
    } else if (!event.altKey) {
      if (event.key === 'ArrowLeft') {
        if (
          oneGlanceMode &&
          !event.shiftKey &&
          curSide === 'TIME_BOUND' &&
          col === weekDates.length - 1 &&
          visibleGridRows.length > rightRowCount
        ) {
          nextRow = Math.min(rightRowCount + row, visibleGridRows.length - 1);
          nextCol = 0;
          isCrossSideJump = true;
        } else {
          nextCol = Math.min(weekDates.length - 1, col + 1);
        }
        isNav = true;
      } else if (event.key === 'ArrowRight') {
        if (
          oneGlanceMode &&
          !event.shiftKey &&
          curSide === 'DAILY_GROUP' &&
          col === 0 &&
          rightRowCount > 0
        ) {
          const relativeRow = row - rightRowCount;
          nextRow = Math.min(Math.max(0, relativeRow), rightRowCount - 1);
          nextCol = weekDates.length - 1;
          isCrossSideJump = true;
        } else {
          nextCol = Math.max(0, col - 1);
        }
        isNav = true;
      } else if (event.key === 'ArrowUp') {
        nextRow = Math.max(0, row - 1);
        isNav = true;
      } else if (event.key === 'ArrowDown') {
        nextRow = Math.min(visibleGridRows.length - 1, row + 1);
        isNav = true;
      } else if (event.key === 'Home') {
        nextCol = 0;
        isNav = true;
      } else if (event.key === 'End') {
        nextCol = weekDates.length - 1;
        isNav = true;
      }
    }

    if (isNav) {
      event.preventDefault();
      if (isCrossSideJump) {
        const destMin = curSide === 'TIME_BOUND' ? rightRowCount : 0;
        const destMax =
          curSide === 'TIME_BOUND'
            ? visibleGridRows.length - 1
            : Math.max(0, rightRowCount - 1);
        const colStep = curSide === 'TIME_BOUND' ? 1 : -1;
        const candidateCols: number[] = [];
        for (
          let c = nextCol;
          c >= 0 && c < weekDates.length;
          c += colStep
        ) {
          candidateCols.push(c);
        }
        let resolved = false;
        for (const candCol of candidateCols) {
          const directBtn = cellButtonRefs.current.get(
            `${nextRow}:${candCol}`,
          );
          if (directBtn && !directBtn.disabled) {
            nextCol = candCol;
            resolved = true;
            break;
          }
          for (let offset = 1; offset <= destMax - destMin; offset += 1) {
            for (const candRow of [nextRow + offset, nextRow - offset]) {
              if (candRow >= destMin && candRow <= destMax) {
                const btn = cellButtonRefs.current.get(
                  `${candRow}:${candCol}`,
                );
                if (btn && !btn.disabled) {
                  nextRow = candRow;
                  nextCol = candCol;
                  resolved = true;
                  break;
                }
              }
            }
            if (resolved) break;
          }
          if (resolved) break;
        }
        if (!resolved) {
          return;
        }
      } else if (!isEdgeJump) {
        const stepRow = Math.sign(nextRow - row);
        const stepCol = Math.sign(nextCol - col);
        let candidateRow = nextRow;
        let candidateCol = nextCol;
        while (
          candidateRow >= 0 &&
          candidateRow < visibleGridRows.length &&
          candidateCol >= 0 &&
          candidateCol < weekDates.length
        ) {
          const btn = cellButtonRefs.current.get(
            `${candidateRow}:${candidateCol}`,
          );
          if (btn && !btn.disabled) break;
          if (stepRow === 0 && stepCol === 0) break;
          candidateRow += stepRow;
          candidateCol += stepCol;
        }
        if (
          candidateRow >= 0 &&
          candidateRow < visibleGridRows.length &&
          candidateCol >= 0 &&
          candidateCol < weekDates.length
        ) {
          const targetBtn = cellButtonRefs.current.get(
            `${candidateRow}:${candidateCol}`,
          );
          if (targetBtn && !targetBtn.disabled) {
            nextRow = candidateRow;
            nextCol = candidateCol;
          }
        }
      }

      if (event.shiftKey) {
        const anchor = selection?.anchor ?? { row, col };
        let clampedExtent: GridCoord = { row: nextRow, col: nextCol };
        if (oneGlanceMode) {
          const anchorSide = visibleGridRows[anchor.row]?.side ?? 'TIME_BOUND';
          const minRow = anchorSide === 'TIME_BOUND' ? 0 : rightRowCount;
          const maxRow =
            anchorSide === 'TIME_BOUND'
              ? Math.max(0, rightRowCount - 1)
              : Math.max(rightRowCount, visibleGridRows.length - 1);
          clampedExtent = {
            row: Math.min(Math.max(nextRow, minRow), maxRow),
            col: nextCol,
          };
        }
        setExtraCoords([]);
        setSelection({ anchor, extent: clampedExtent });
        focusGridCell(clampedExtent.row, clampedExtent.col);
      } else {
        clearSelection();
        focusGridCell(nextRow, nextCol);
      }
      return;
    }

    if (
      (event.key === 'F2' && !mod && !event.altKey) ||
      event.key === 'ContextMenu' ||
      (event.shiftKey && event.key === 'F10')
    ) {
      event.preventDefault();
      if (!isCellPostArchived(action, logDate)) {
        onOpenCellEditor({ action, logDate });
      }
      return;
    }

    if (event.key === 'Enter' && !mod && !event.altKey) {
      event.preventDefault();
      if (enterKeyMode === 'move_down') {
        const delta = event.shiftKey ? -1 : 1;
        let targetRow = Math.min(Math.max(row + delta, sideMinRow), sideMaxRow);
        while (targetRow >= sideMinRow && targetRow <= sideMaxRow) {
          const btn = cellButtonRefs.current.get(`${targetRow}:${col}`);
          if (btn && !btn.disabled) break;
          if (
            (delta > 0 && targetRow >= sideMaxRow) ||
            (delta < 0 && targetRow <= sideMinRow)
          ) {
            break;
          }
          targetRow += delta;
        }
        const targetBtn = cellButtonRefs.current.get(`${targetRow}:${col}`);
        clearSelection();
        if (targetBtn && !targetBtn.disabled) {
          focusGridCell(targetRow, col);
        }
      } else if (!isCellPostArchived(action, logDate)) {
        onOpenCellEditor({ action, logDate });
      }
      return;
    }

    if (mod || event.altKey) return;

    if (event.code === 'Space' && !event.shiftKey) {
      event.preventDefault();
      if (selectedCellCount >= 2 || extraCoordsCount > 0) {
        void handleMultiCellSpaceToggle();
      } else {
        clearSelection();
        void handleCellPrimaryCycle(action, logDate, display);
      }
      return;
    }

    handleCellStateHotkey(event, getTargetCoords());
  };

  return { handleGridCellKeyDown };
}
