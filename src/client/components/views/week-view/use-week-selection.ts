'use client';

import type React from 'react';
import type { Action, Period } from '@/domain';
import type { useKeyedLongPress } from '../../../hooks/use-long-press';
import type { CellDisplayInfo } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import type {
  DragSelectRefState,
  PeriodAnchorRefState,
  PeriodDragRefState,
  RowHeaderDragRefState,
} from './use-week-grid-pointer';
import {
  MULTI_TAP_WINDOW_MS,
  isCellPostArchived,
  type ClipboardMatrix,
  type ContextMenuState,
  type FillDragState,
  type GridCoord,
  type GridRect,
  type GridSelection,
  type VisibleGridRow,
} from './week-view-utils';

export interface LastCellTapRefState {
  key: string;
  at: number;
  plannedFrom?: string;
  plannedTo?: string;
}

interface UseWeekSelectionParams {
  oneGlanceMode: boolean;
  rightRowCount: number;
  weekDates: readonly string[];
  visibleGridRows: readonly VisibleGridRow[];
  actionsByPeriodId: ReadonlyMap<string, Action[]>;
  selection: GridSelection | null;
  selectedRect: GridRect | null;
  extraCoords: readonly GridCoord[];
  selectedCoordSet: ReadonlySet<string>;
  selectedCoordsList: readonly GridCoord[];
  selectedCellCount: number;
  effectiveFocusedCell: GridCoord | null;
  longPress: ReturnType<typeof useKeyedLongPress<string>>;
  lastPointerTypeRef: React.MutableRefObject<string>;
  lastCellTapRef: React.MutableRefObject<LastCellTapRefState | null>;
  fillDragRef: React.MutableRefObject<FillDragState | null>;
  dragSelectRef: React.MutableRefObject<DragSelectRefState | null>;
  periodAnchorRef: React.MutableRefObject<PeriodAnchorRefState | null>;
  periodDragRef: React.MutableRefObject<PeriodDragRefState | null>;
  rowHeaderDragRef: React.MutableRefObject<RowHeaderDragRefState | null>;
  suppressNextClickRef: React.MutableRefObject<boolean>;
  suppressNextPeriodClickRef: React.MutableRefObject<boolean>;
  suppressNextRowTitleClickRef: React.MutableRefObject<boolean>;
  setSelectedBulkDate: React.Dispatch<React.SetStateAction<string | null>>;
  setSelection: React.Dispatch<React.SetStateAction<GridSelection | null>>;
  setExtraCoords: React.Dispatch<React.SetStateAction<GridCoord[]>>;
  setFocusedCell: React.Dispatch<React.SetStateAction<GridCoord | null>>;
  setContextMenu: React.Dispatch<React.SetStateAction<ContextMenuState | null>>;
  setFillDrag: React.Dispatch<React.SetStateAction<FillDragState | null>>;
  setIsGridDragging: React.Dispatch<React.SetStateAction<boolean>>;
  clearSelection: () => void;
  focusGridCell: (row: number, col: number) => void;
  resolveDisplay: (action: Action, logDate: string) => CellDisplayInfo;
  buildMatrixFromRect: (rect: GridRect) => ClipboardMatrix;
  handleCellPrimaryCycle: (
    action: Action,
    logDate: string,
    display: CellDisplayInfo,
    options?: {
      stateOverride?: CellDisplayInfo['state'];
      onPlanned?: (
        fromState: CellDisplayInfo['state'],
        toState: CellDisplayInfo['state'],
      ) => void;
    },
  ) => Promise<void>;
  onOpenCellEditor: (target: CellEditorTarget) => void;
}

export function useWeekSelection({
  oneGlanceMode,
  rightRowCount,
  weekDates,
  visibleGridRows,
  actionsByPeriodId,
  selection,
  selectedRect,
  extraCoords,
  selectedCoordSet,
  selectedCoordsList,
  selectedCellCount,
  effectiveFocusedCell,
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
  buildMatrixFromRect,
  handleCellPrimaryCycle,
  onOpenCellEditor,
}: UseWeekSelectionParams) {
  const handleSelectAllActiveTable = () => {
    if (visibleGridRows.length === 0 || weekDates.length === 0) return;
    const endCol = weekDates.length - 1;
    let startRow = 0;
    let endRow = visibleGridRows.length - 1;

    if (oneGlanceMode) {
      const activeSide =
        visibleGridRows[effectiveFocusedCell?.row ?? 0]?.side ?? 'TIME_BOUND';
      if (activeSide === 'TIME_BOUND') {
        startRow = 0;
        endRow = Math.max(0, rightRowCount - 1);
      } else {
        startRow = rightRowCount;
        endRow = Math.max(rightRowCount, visibleGridRows.length - 1);
      }
    }

    if (startRow > endRow) return;
    setExtraCoords([]);
    setSelection({
      anchor: { row: startRow, col: 0 },
      extent: { row: endRow, col: endCol },
    });
  };

  const toggleCoordsInSelection = (toggled: readonly GridCoord[]) => {
    if (toggled.length === 0) return;
    const nextMap = new Map<string, GridCoord>();
    for (const c of selectedCoordsList) {
      nextMap.set(`${c.row}:${c.col}`, c);
    }

    const allPresent = toggled.every((c) => nextMap.has(`${c.row}:${c.col}`));
    if (allPresent) {
      for (const c of toggled) {
        nextMap.delete(`${c.row}:${c.col}`);
      }
    } else {
      for (const c of toggled) {
        nextMap.set(`${c.row}:${c.col}`, c);
      }
    }

    setSelection(null);
    setExtraCoords(Array.from(nextMap.values()));
  };

  const handleSelectDayColumn = (
    colIdx: number,
    sideScope?: 'TIME_BOUND' | 'DAILY_GROUP',
    event?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => {
    const logDate = weekDates[colIdx];
    if (logDate) {
      setSelectedBulkDate(logDate);
    }
    if (visibleGridRows.length === 0) return;

    let startRow = 0;
    let endRow = visibleGridRows.length - 1;
    if (oneGlanceMode && sideScope === 'TIME_BOUND') {
      startRow = 0;
      endRow = Math.max(0, rightRowCount - 1);
      if (rightRowCount === 0) return;
    } else if (oneGlanceMode && sideScope === 'DAILY_GROUP') {
      startRow = rightRowCount;
      endRow = visibleGridRows.length - 1;
      if (startRow > endRow) return;
    }

    const colCoords: GridCoord[] = [];
    for (let r = startRow; r <= endRow; r += 1) {
      colCoords.push({ row: r, col: colIdx });
    }

    if (event && (event.ctrlKey || event.metaKey)) {
      toggleCoordsInSelection(colCoords);
      focusGridCell(startRow, colIdx);
      return;
    }

    if (event?.shiftKey) {
      const anchorCol =
        selection?.anchor.col ?? effectiveFocusedCell?.col ?? colIdx;
      setExtraCoords([]);
      setSelection({
        anchor: { row: startRow, col: anchorCol },
        extent: { row: endRow, col: colIdx },
      });
      focusGridCell(startRow, colIdx);
      return;
    }

    const isAlreadySelected =
      extraCoords.length === 0 &&
      selectedRect !== null &&
      selectedRect.c1 === colIdx &&
      selectedRect.c2 === colIdx &&
      selectedRect.r1 === startRow &&
      selectedRect.r2 === endRow;

    if (isAlreadySelected) {
      clearSelection();
      return;
    }

    setExtraCoords([]);
    setSelection({
      anchor: { row: startRow, col: colIdx },
      extent: { row: endRow, col: colIdx },
    });
    focusGridCell(startRow, colIdx);
  };

  const handleSelectActionRow = (
    rowIndex: number,
    event?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => {
    if (weekDates.length === 0) return;
    const endCol = weekDates.length - 1;
    const rowCoords: GridCoord[] = [];
    for (let c = 0; c <= endCol; c += 1) {
      rowCoords.push({ row: rowIndex, col: c });
    }

    if (event && (event.ctrlKey || event.metaKey)) {
      toggleCoordsInSelection(rowCoords);
      focusGridCell(rowIndex, 0);
      return;
    }

    if (event?.shiftKey) {
      let anchorRow =
        selection?.anchor.row ?? effectiveFocusedCell?.row ?? rowIndex;
      if (oneGlanceMode) {
        const targetSide = visibleGridRows[rowIndex]?.side ?? 'TIME_BOUND';
        if (visibleGridRows[anchorRow]?.side !== targetSide) {
          anchorRow = rowIndex;
        }
      }
      setExtraCoords([]);
      setSelection({
        anchor: { row: anchorRow, col: 0 },
        extent: { row: rowIndex, col: endCol },
      });
      focusGridCell(rowIndex, 0);
      return;
    }

    const isAlreadySelected =
      extraCoords.length === 0 &&
      selectedRect !== null &&
      selectedRect.r1 === rowIndex &&
      selectedRect.r2 === rowIndex &&
      selectedRect.c1 === 0 &&
      selectedRect.c2 === endCol;

    if (isAlreadySelected) {
      clearSelection();
      return;
    }

    setExtraCoords([]);
    setSelection({
      anchor: { row: rowIndex, col: 0 },
      extent: { row: rowIndex, col: endCol },
    });
    focusGridCell(rowIndex, 0);
  };

  const getPeriodRowRange = (
    periodId: string,
  ): {
    firstRow: number;
    lastRow: number;
    side: 'TIME_BOUND' | 'DAILY_GROUP';
  } | null => {
    let firstRow = -1;
    let lastRow = -1;
    let side: 'TIME_BOUND' | 'DAILY_GROUP' = 'TIME_BOUND';
    for (const r of visibleGridRows) {
      if (r.group.id === periodId) {
        if (firstRow === -1) {
          firstRow = r.rowIndex;
          side = r.side;
        }
        lastRow = r.rowIndex;
      }
    }
    if (firstRow === -1) return null;
    return { firstRow, lastRow, side };
  };

  const handleRowHeaderPointerDown = (
    e: React.PointerEvent<Element>,
    rowIndex: number,
  ) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    suppressNextRowTitleClickRef.current = false;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      return;
    }
    const side = visibleGridRows[rowIndex]?.side ?? 'TIME_BOUND';
    rowHeaderDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      anchorRow: rowIndex,
      anchorSide: side,
      lastRow: rowIndex,
      active: false,
    };
  };

  const isPeriodFullySelected = (periodId: string, _colIdx?: number): boolean => {
    void _colIdx;
    const range = getPeriodRowRange(periodId);
    if (!range || weekDates.length === 0) return false;
    const endCol = weekDates.length - 1;
    for (let r = range.firstRow; r <= range.lastRow; r += 1) {
      for (let c = 0; c <= endCol; c += 1) {
        if (!selectedCoordSet.has(`${r}:${c}`)) return false;
      }
    }
    return true;
  };

  const getPeriodQuickDoneState = (
    group: Period,
    logDate: string,
  ): { hasEditable: boolean; allDone: boolean } => {
    if (!logDate) return { hasEditable: false, allDone: false };
    const groupActions = actionsByPeriodId.get(group.id) ?? [];
    let editableCount = 0;
    let nonDoneCount = 0;
    for (const action of groupActions) {
      if (isCellPostArchived(action, logDate, group)) continue;
      const display = resolveDisplay(action, logDate);
      if (display.state === 'DISABLED' || display.state === 'QADAA_DONE') {
        continue;
      }
      editableCount += 1;
      if (display.state !== 'DONE') {
        nonDoneCount += 1;
      }
    }
    return {
      hasEditable: editableCount > 0,
      allDone: editableCount > 0 && nonDoneCount === 0,
    };
  };

  const handleSelectPeriodColumn = (
    periodId: string,
    colIdx: number,
    event?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  ) => {
    const range = getPeriodRowRange(periodId);
    if (!range || weekDates.length === 0) return;
    const { firstRow, lastRow, side } = range;
    const endCol = weekDates.length - 1;

    const periodCoords: GridCoord[] = [];
    for (let r = firstRow; r <= lastRow; r += 1) {
      for (let c = 0; c <= endCol; c += 1) {
        periodCoords.push({ row: r, col: c });
      }
    }

    if (event && (event.ctrlKey || event.metaKey)) {
      toggleCoordsInSelection(periodCoords);
      periodAnchorRef.current = { periodId, side, colIdx };
      focusGridCell(firstRow, 0);
      return;
    }

    if (event?.shiftKey) {
      let anchorRange = range;
      const storedAnchor = periodAnchorRef.current;
      if (storedAnchor && (!oneGlanceMode || storedAnchor.side === side)) {
        const resolved = getPeriodRowRange(storedAnchor.periodId);
        if (resolved) anchorRange = resolved;
      } else {
        const fallbackRow = selection?.anchor.row ?? effectiveFocusedCell?.row;
        if (fallbackRow !== undefined) {
          const fallbackMeta = visibleGridRows[fallbackRow];
          if (fallbackMeta && (!oneGlanceMode || fallbackMeta.side === side)) {
            const resolved = getPeriodRowRange(fallbackMeta.group.id);
            if (resolved) anchorRange = resolved;
          }
        }
      }
      const minRow = Math.min(anchorRange.firstRow, firstRow);
      const maxRow = Math.max(anchorRange.lastRow, lastRow);
      setExtraCoords([]);
      setSelection({
        anchor: { row: minRow, col: 0 },
        extent: { row: maxRow, col: endCol },
      });
      focusGridCell(firstRow, 0);
      return;
    }

    const isAlreadySelected =
      extraCoords.length === 0 &&
      selectedRect !== null &&
      selectedRect.r1 === firstRow &&
      selectedRect.r2 === lastRow &&
      selectedRect.c1 === 0 &&
      selectedRect.c2 === endCol;

    if (isAlreadySelected) {
      clearSelection();
      periodAnchorRef.current = null;
      return;
    }

    periodAnchorRef.current = { periodId, side, colIdx };
    setExtraCoords([]);
    setSelection({
      anchor: { row: firstRow, col: 0 },
      extent: { row: lastRow, col: endCol },
    });
    focusGridCell(firstRow, 0);
  };

  const handlePeriodHeaderPointerDown = (
    e: React.PointerEvent<Element>,
    group: Period,
    colIdx: number,
  ) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    if ((e.target as Element | null)?.closest('.period-quick-done-btn')) {
      return;
    }
    suppressNextPeriodClickRef.current = false;
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      return;
    }
    const range = getPeriodRowRange(group.id);
    if (!range) return;
    periodDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      anchorPeriodId: group.id,
      anchorFirstRow: range.firstRow,
      anchorLastRow: range.lastRow,
      anchorSide: range.side,
      colIdx,
      lastPeriodId: group.id,
      active: false,
    };
  };

  const isRowFullySelected = (rowIndex: number): boolean => {
    if (weekDates.length === 0) return false;
    for (let c = 0; c < weekDates.length; c += 1) {
      if (!selectedCoordSet.has(`${rowIndex}:${c}`)) return false;
    }
    return true;
  };

  const isColFullySelected = (
    colIdx: number,
    startRow: number,
    endRow: number,
  ): boolean => {
    if (startRow > endRow) return false;
    for (let r = startRow; r <= endRow; r += 1) {
      if (!selectedCoordSet.has(`${r}:${colIdx}`)) return false;
    }
    return true;
  };

  const handleDesktopCellFocus = (rowIndex: number, colIndex: number) => {
    setFocusedCell({ row: rowIndex, col: colIndex });
  };

  const handleDesktopCellPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    params: {
      action: Action;
      logDate: string;
      rowIndex: number;
      colIndex: number;
      desktopCellKey: string;
      nonInteractive: boolean;
    },
  ) => {
    const { action, logDate, rowIndex, colIndex, desktopCellKey, nonInteractive } =
      params;
    if (nonInteractive) return;
    lastPointerTypeRef.current = e.pointerType || 'mouse';
    if (e.pointerType !== 'mouse') {
      longPress.handlePointerDown(e, desktopCellKey, nonInteractive, () => {
        clearSelection();
        setFocusedCell({ row: rowIndex, col: colIndex });
        onOpenCellEditor({ action, logDate });
      });
      return;
    }
    if (e.button !== 0) return;
    suppressNextClickRef.current = false;

    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      suppressNextClickRef.current = true;
      toggleCoordsInSelection([{ row: rowIndex, col: colIndex }]);
      focusGridCell(rowIndex, colIndex);
      return;
    }

    if (e.shiftKey) {
      e.preventDefault();
      suppressNextClickRef.current = true;
      const anchor =
        selection?.anchor ??
        effectiveFocusedCell ?? { row: rowIndex, col: colIndex };
      let extent: GridCoord = { row: rowIndex, col: colIndex };
      if (oneGlanceMode) {
        const anchorSide = visibleGridRows[anchor.row]?.side ?? 'TIME_BOUND';
        const minRow = anchorSide === 'TIME_BOUND' ? 0 : rightRowCount;
        const maxRow =
          anchorSide === 'TIME_BOUND'
            ? Math.max(0, rightRowCount - 1)
            : Math.max(rightRowCount, visibleGridRows.length - 1);
        extent = {
          row: Math.min(Math.max(rowIndex, minRow), maxRow),
          col: colIndex,
        };
      }
      setExtraCoords([]);
      setSelection({ anchor, extent });
      focusGridCell(extent.row, extent.col);
      return;
    }

    const rowMeta = visibleGridRows[rowIndex];
    dragSelectRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      anchor: { row: rowIndex, col: colIndex },
      lastExtent: { row: rowIndex, col: colIndex },
      anchorSide: rowMeta?.side ?? 'TIME_BOUND',
      active: false,
    };
  };

  const handleDesktopCellClick = (
    event: React.MouseEvent<HTMLButtonElement>,
    params: {
      action: Action;
      logDate: string;
      rowIndex: number;
      colIndex: number;
      coordKey: string;
      desktopCellKey: string;
      display: CellDisplayInfo;
      nonInteractive: boolean;
    },
  ) => {
    const {
      action,
      logDate,
      rowIndex,
      colIndex,
      coordKey,
      desktopCellKey,
      display,
      nonInteractive,
    } = params;
    if (nonInteractive) return;
    if (longPress.shouldSuppressClick(event, desktopCellKey)) return;
    if (
      suppressNextClickRef.current ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      suppressNextClickRef.current = false;
      lastCellTapRef.current = null;
      return;
    }
    // Google-Sheets-style select-first: a plain click only selects/focuses
    // (keeping any copy marquee for paste). Repeat clicks on the same cell
    // within MULTI_TAP_WINDOW_MS cycle the state (2 clicks = DONE, 3 = MISSED...).
    const tapAt = performance.now();
    const prevTap = lastCellTapRef.current;
    const isRepeatTap =
      prevTap !== null &&
      prevTap.key === coordKey &&
      tapAt - prevTap.at <= MULTI_TAP_WINDOW_MS;
    lastCellTapRef.current = { key: coordKey, at: tapAt };
    clearSelection();
    setFocusedCell({ row: rowIndex, col: colIndex });
    if (!isRepeatTap) return;
    const staleOverride =
      prevTap?.plannedFrom === display.state && prevTap.plannedTo
        ? (prevTap.plannedTo as CellDisplayInfo['state'])
        : undefined;
    void handleCellPrimaryCycle(action, logDate, display, {
      stateOverride: staleOverride,
      onPlanned: (fromState, toState) => {
        if (lastCellTapRef.current?.key === coordKey) {
          lastCellTapRef.current.plannedFrom = display.state;
          lastCellTapRef.current.plannedTo = toState;
        }
        void fromState;
      },
    });
  };

  const handleDesktopCellContextMenu = (
    e: React.MouseEvent<HTMLButtonElement>,
    params: {
      action: Action;
      logDate: string;
      rowIndex: number;
      colIndex: number;
      coordKey: string;
      desktopCellKey: string;
      nonInteractive: boolean;
    },
  ) => {
    const { action, logDate, rowIndex, colIndex, coordKey, desktopCellKey, nonInteractive } =
      params;
    if (nonInteractive) return;
    if (longPress.shouldSuppressContextMenu(e, desktopCellKey)) {
      return;
    }
    e.preventDefault();
    if (selectedCellCount >= 2 && selectedCoordSet.has(coordKey)) {
      setFocusedCell({ row: rowIndex, col: colIndex });
      setContextMenu({ x: e.clientX, y: e.clientY });
      return;
    }
    setContextMenu(null);
    setFocusedCell({ row: rowIndex, col: colIndex });
    onOpenCellEditor({ action, logDate });
  };

  const handleFillHandlePointerDown = (
    e: React.PointerEvent<HTMLSpanElement>,
    rowIndex: number,
    colIndex: number,
    isMultiSelectionCorner: boolean,
  ) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    const rowMeta = visibleGridRows[rowIndex];
    const sourceRect: GridRect =
      isMultiSelectionCorner && selectedRect
        ? selectedRect
        : {
            r1: rowIndex,
            r2: rowIndex,
            c1: colIndex,
            c2: colIndex,
          };
    const sourceMatrix = buildMatrixFromRect(sourceRect);
    const nextFill: FillDragState = {
      sourceRect,
      sourceMatrix,
      startX: e.clientX,
      startY: e.clientY,
      target: { row: sourceRect.r2, col: sourceRect.c2 },
      sourceSide: rowMeta?.side ?? 'TIME_BOUND',
    };
    fillDragRef.current = nextFill;
    setFillDrag(nextFill);
    setIsGridDragging(true);
    clearSelection();
    setFocusedCell({ row: rowIndex, col: colIndex });
    document.body.style.cursor = 'crosshair';
  };

  return {
    handleSelectAllActiveTable,
    toggleCoordsInSelection,
    handleSelectDayColumn,
    handleSelectActionRow,
    handleRowHeaderPointerDown,
    isPeriodFullySelected,
    getPeriodQuickDoneState,
    handleSelectPeriodColumn,
    handlePeriodHeaderPointerDown,
    isRowFullySelected,
    isColFullySelected,
    handleDesktopCellFocus,
    handleDesktopCellPointerDown,
    handleDesktopCellClick,
    handleDesktopCellContextMenu,
    handleFillHandlePointerDown,
  };
}
