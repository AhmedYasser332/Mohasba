'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import {
  DRAG_SELECT_THRESHOLD_PX,
  type ContextMenuState,
  type FillDragState,
  type GridCoord,
  type GridSelection,
  type VisibleGridRow,
} from './week-view-utils';

export interface DragSelectRefState {
  startX: number;
  startY: number;
  anchor: GridCoord;
  lastExtent: GridCoord;
  anchorSide: 'TIME_BOUND' | 'DAILY_GROUP';
  active: boolean;
}

export interface PeriodAnchorRefState {
  periodId: string;
  side: 'TIME_BOUND' | 'DAILY_GROUP';
  colIdx: number;
}

export interface PeriodDragRefState {
  startX: number;
  startY: number;
  anchorPeriodId: string;
  anchorFirstRow: number;
  anchorLastRow: number;
  anchorSide: 'TIME_BOUND' | 'DAILY_GROUP';
  colIdx: number;
  lastPeriodId: string;
  active: boolean;
}

export interface RowHeaderDragRefState {
  startX: number;
  startY: number;
  anchorRow: number;
  anchorSide: 'TIME_BOUND' | 'DAILY_GROUP';
  lastRow: number;
  active: boolean;
}

interface UseWeekGridPointerParams {
  oneGlanceMode: boolean;
  rightRowCount: number;
  visibleGridRows: readonly VisibleGridRow[];
  weekDatesLength: number;
  selection: GridSelection | null;
  extraCoords: readonly GridCoord[];
  contextMenu: ContextMenuState | null;
  selectedCellCount: number;
  bulkBarRef: React.RefObject<HTMLDivElement | null>;
  contextMenuRef: React.RefObject<HTMLDivElement | null>;
  fillDragRef: React.MutableRefObject<FillDragState | null>;
  dragSelectRef: React.MutableRefObject<DragSelectRefState | null>;
  periodAnchorRef: React.MutableRefObject<PeriodAnchorRefState | null>;
  periodDragRef: React.MutableRefObject<PeriodDragRefState | null>;
  rowHeaderDragRef: React.MutableRefObject<RowHeaderDragRefState | null>;
  suppressNextClickRef: React.MutableRefObject<boolean>;
  suppressNextPeriodClickRef: React.MutableRefObject<boolean>;
  suppressNextRowTitleClickRef: React.MutableRefObject<boolean>;
  fillCommitHandlerRef: React.MutableRefObject<(fd: FillDragState) => void>;
  setFillDrag: React.Dispatch<React.SetStateAction<FillDragState | null>>;
  setIsGridDragging: React.Dispatch<React.SetStateAction<boolean>>;
  setExtraCoords: React.Dispatch<React.SetStateAction<GridCoord[]>>;
  setSelection: React.Dispatch<React.SetStateAction<GridSelection | null>>;
  setFocusedCell: React.Dispatch<React.SetStateAction<GridCoord | null>>;
  setContextMenu: React.Dispatch<React.SetStateAction<ContextMenuState | null>>;
  clearSelection: () => void;
}

export function useWeekGridPointer(params: UseWeekGridPointerParams): void {
  const {
    oneGlanceMode,
    rightRowCount,
    visibleGridRows,
    weekDatesLength,
    selection,
    extraCoords,
    contextMenu,
    selectedCellCount,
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
  } = params;

  const extraCoordsRef = useRef<readonly GridCoord[]>(extraCoords);
  useEffect(() => {
    extraCoordsRef.current = extraCoords;
  }, [extraCoords]);

  const gridBoundsRef = useRef({
    oneGlanceMode: false,
    rightRowCount: 0,
    totalRows: 0,
    totalCols: 7,
    visibleSides: [] as ('TIME_BOUND' | 'DAILY_GROUP')[],
    periodRanges: new Map<
      string,
      { firstRow: number; lastRow: number; side: 'TIME_BOUND' | 'DAILY_GROUP' }
    >(),
  });

  useEffect(() => {
    const periodRanges = new Map<
      string,
      { firstRow: number; lastRow: number; side: 'TIME_BOUND' | 'DAILY_GROUP' }
    >();
    for (const r of visibleGridRows) {
      const existing = periodRanges.get(r.group.id);
      if (existing) {
        existing.lastRow = r.rowIndex;
      } else {
        periodRanges.set(r.group.id, {
          firstRow: r.rowIndex,
          lastRow: r.rowIndex,
          side: r.side,
        });
      }
    }
    gridBoundsRef.current = {
      oneGlanceMode,
      rightRowCount,
      totalRows: visibleGridRows.length,
      totalCols: Math.max(1, weekDatesLength),
      visibleSides: visibleGridRows.map((r) => r.side),
      periodRanges,
    };
  }, [oneGlanceMode, rightRowCount, visibleGridRows, weekDatesLength]);

  useEffect(() => {
    const findCoordFromPoint = (
      clientX: number,
      clientY: number,
    ): GridCoord | null => {
      const el = document.elementFromPoint(clientX, clientY);
      const cellEl =
        el?.closest<HTMLElement>('[data-grid-row][data-grid-col]') ??
        el
          ?.closest<HTMLElement>('td.cell-status')
          ?.querySelector<HTMLElement>('[data-grid-row][data-grid-col]');
      if (!cellEl) return null;
      const row = Number(cellEl.dataset.gridRow);
      const col = Number(cellEl.dataset.gridCol);
      if (Number.isNaN(row) || Number.isNaN(col)) return null;
      return { row, col };
    };

    let moveRafId: number | null = null;
    let pendingPointer: { clientX: number; clientY: number } | null = null;

    const processPointerMove = (clientX: number, clientY: number) => {
      const fd = fillDragRef.current;
      if (fd) {
        const over = findCoordFromPoint(clientX, clientY);
        if (!over) return;
        const bounds = gridBoundsRef.current;
        if (
          bounds.oneGlanceMode &&
          bounds.visibleSides[over.row] !== fd.sourceSide
        ) {
          return;
        }
        const { sourceRect } = fd;
        const dRow =
          over.row > sourceRect.r2
            ? over.row - sourceRect.r2
            : over.row < sourceRect.r1
              ? sourceRect.r1 - over.row
              : 0;
        const dCol =
          over.col > sourceRect.c2
            ? over.col - sourceRect.c2
            : over.col < sourceRect.c1
              ? sourceRect.c1 - over.col
              : 0;

        let lockedTarget: GridCoord;
        if (dRow === 0 && dCol === 0) {
          lockedTarget = { row: sourceRect.r2, col: sourceRect.c2 };
        } else if (
          dRow > dCol ||
          (dRow === dCol &&
            Math.abs(clientY - fd.startY) >= Math.abs(clientX - fd.startX))
        ) {
          lockedTarget = { row: over.row, col: sourceRect.c2 };
        } else {
          lockedTarget = { row: sourceRect.r2, col: over.col };
        }

        if (
          lockedTarget.row !== fd.target.row ||
          lockedTarget.col !== fd.target.col
        ) {
          const nextFd: FillDragState = { ...fd, target: lockedTarget };
          fillDragRef.current = nextFd;
          setFillDrag(nextFd);
        }
        return;
      }

      const rd = rowHeaderDragRef.current;
      if (rd) {
        const el = document.elementFromPoint(clientX, clientY);
        const rowEl = el?.closest<HTMLElement>('tr[data-grid-row]');
        const hoveredRow = rowEl ? Number(rowEl.dataset.gridRow) : NaN;
        const dist = Math.hypot(clientX - rd.startX, clientY - rd.startY);
        const bounds = gridBoundsRef.current;
        const endCol = Math.max(0, bounds.totalCols - 1);
        if (!rd.active) {
          if (
            dist <= 4 &&
            (Number.isNaN(hoveredRow) || hoveredRow === rd.anchorRow)
          ) {
            return;
          }
          rd.active = true;
          setIsGridDragging(true);
          setExtraCoords([]);
          window.getSelection()?.removeAllRanges();
          setSelection({
            anchor: { row: rd.anchorRow, col: 0 },
            extent: { row: rd.anchorRow, col: endCol },
          });
        }
        if (Number.isNaN(hoveredRow)) return;
        let clampedRow = hoveredRow;
        if (bounds.oneGlanceMode) {
          const minRow = rd.anchorSide === 'TIME_BOUND' ? 0 : bounds.rightRowCount;
          const maxRow =
            rd.anchorSide === 'TIME_BOUND'
              ? Math.max(0, bounds.rightRowCount - 1)
              : Math.max(bounds.rightRowCount, bounds.totalRows - 1);
          clampedRow = Math.min(Math.max(hoveredRow, minRow), maxRow);
        }
        if (clampedRow === rd.lastRow) return;
        rd.lastRow = clampedRow;
        const minRow = Math.min(rd.anchorRow, clampedRow);
        const maxRow = Math.max(rd.anchorRow, clampedRow);
        setSelection({
          anchor: { row: minRow, col: 0 },
          extent: { row: maxRow, col: endCol },
        });
        setFocusedCell({ row: clampedRow, col: 0 });
        return;
      }

      const pd = periodDragRef.current;
      if (pd) {
        const el = document.elementFromPoint(clientX, clientY);
        const periodEl = el?.closest<HTMLElement>('[data-period-id]');
        const hoveredPeriodId = periodEl?.dataset.periodId;
        const dist = Math.hypot(clientX - pd.startX, clientY - pd.startY);
        const bounds = gridBoundsRef.current;
        const endCol = Math.max(0, bounds.totalCols - 1);
        if (!pd.active) {
          if (
            dist <= 4 &&
            (!hoveredPeriodId || hoveredPeriodId === pd.anchorPeriodId)
          ) {
            return;
          }
          pd.active = true;
          setIsGridDragging(true);
          setExtraCoords([]);
          window.getSelection()?.removeAllRanges();
          periodAnchorRef.current = {
            periodId: pd.anchorPeriodId,
            side: pd.anchorSide,
            colIdx: pd.colIdx,
          };
          setSelection({
            anchor: { row: pd.anchorFirstRow, col: 0 },
            extent: { row: pd.anchorLastRow, col: endCol },
          });
        }
        if (!hoveredPeriodId) return;
        const targetRange = bounds.periodRanges.get(hoveredPeriodId);
        if (!targetRange) return;
        if (bounds.oneGlanceMode && targetRange.side !== pd.anchorSide) return;
        if (hoveredPeriodId === pd.lastPeriodId) return;
        pd.lastPeriodId = hoveredPeriodId;
        const minRow = Math.min(pd.anchorFirstRow, targetRange.firstRow);
        const maxRow = Math.max(pd.anchorLastRow, targetRange.lastRow);
        setSelection({
          anchor: { row: minRow, col: 0 },
          extent: { row: maxRow, col: endCol },
        });
        setFocusedCell({ row: targetRange.firstRow, col: 0 });
        return;
      }

      const ds = dragSelectRef.current;
      if (!ds) return;
      if (!ds.active) {
        const dist = Math.hypot(clientX - ds.startX, clientY - ds.startY);
        if (dist <= DRAG_SELECT_THRESHOLD_PX) return;
        ds.active = true;
        setIsGridDragging(true);
        setExtraCoords([]);
        window.getSelection()?.removeAllRanges();
      }

      const over = findCoordFromPoint(clientX, clientY);
      if (over) {
        const bounds = gridBoundsRef.current;
        let clamped = over;
        if (bounds.oneGlanceMode) {
          const minRow =
            ds.anchorSide === 'TIME_BOUND' ? 0 : bounds.rightRowCount;
          const maxRow =
            ds.anchorSide === 'TIME_BOUND'
              ? Math.max(0, bounds.rightRowCount - 1)
              : Math.max(bounds.rightRowCount, bounds.totalRows - 1);
          clamped = {
            row: Math.min(Math.max(over.row, minRow), maxRow),
            col: over.col,
          };
        }
        if (
          clamped.row === ds.lastExtent.row &&
          clamped.col === ds.lastExtent.col
        ) {
          return;
        }
        ds.lastExtent = clamped;
        setSelection({ anchor: ds.anchor, extent: clamped });
        setFocusedCell(clamped);
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (
        !fillDragRef.current &&
        !rowHeaderDragRef.current &&
        !periodDragRef.current &&
        !dragSelectRef.current
      ) {
        return;
      }
      pendingPointer = { clientX: event.clientX, clientY: event.clientY };
      if (moveRafId === null) {
        moveRafId = window.requestAnimationFrame(() => {
          moveRafId = null;
          const pt = pendingPointer;
          pendingPointer = null;
          if (pt) {
            processPointerMove(pt.clientX, pt.clientY);
          }
        });
      }
    };

    const onPointerUp = (event: PointerEvent) => {
      if (moveRafId !== null) {
        window.cancelAnimationFrame(moveRafId);
        moveRafId = null;
      }
      if (pendingPointer && event.type !== 'pointercancel') {
        const pt = pendingPointer;
        pendingPointer = null;
        processPointerMove(pt.clientX, pt.clientY);
      } else {
        pendingPointer = null;
      }

      const fd = fillDragRef.current;
      if (fd) {
        fillDragRef.current = null;
        setFillDrag(null);
        setIsGridDragging(false);
        document.body.style.cursor = '';
        suppressNextClickRef.current = true;
        if (event.type !== 'pointercancel') {
          fillCommitHandlerRef.current(fd);
        }
      }

      const rd = rowHeaderDragRef.current;
      if (rd) {
        if (rd.active) {
          setIsGridDragging(false);
          suppressNextRowTitleClickRef.current = true;
          setTimeout(() => {
            suppressNextRowTitleClickRef.current = false;
          }, 0);
        }
        rowHeaderDragRef.current = null;
      }

      const pd = periodDragRef.current;
      if (pd) {
        if (pd.active) {
          setIsGridDragging(false);
          suppressNextPeriodClickRef.current = true;
          setTimeout(() => {
            suppressNextPeriodClickRef.current = false;
          }, 0);
        }
        periodDragRef.current = null;
      }

      const ds = dragSelectRef.current;
      if (!ds) return;
      if (ds.active) {
        setIsGridDragging(false);
        suppressNextClickRef.current = true;
        if (
          ds.lastExtent.row === ds.anchor.row &&
          ds.lastExtent.col === ds.anchor.col &&
          extraCoordsRef.current.length === 0
        ) {
          setSelection(null);
        }
      }
      dragSelectRef.current = null;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      if (moveRafId !== null) {
        window.cancelAnimationFrame(moveRafId);
      }
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      document.body.style.cursor = '';
    };
  }, [
    dragSelectRef,
    fillCommitHandlerRef,
    fillDragRef,
    periodAnchorRef,
    periodDragRef,
    rowHeaderDragRef,
    setExtraCoords,
    setFillDrag,
    setFocusedCell,
    setIsGridDragging,
    setSelection,
    suppressNextClickRef,
    suppressNextPeriodClickRef,
    suppressNextRowTitleClickRef,
  ]);

  useEffect(() => {
    if (selection === null && extraCoords.length === 0) return;
    const onPointerDown = (e: PointerEvent) => {
      if (fillDragRef.current) return;
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (bulkBarRef.current?.contains(target)) return;
      if (contextMenuRef.current?.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest(
          'dialog, .portal-tooltip, [data-grid-row][data-grid-col], .col-day-btn, .row-title-btn, .cell-period, .period-select-btn, .period-quick-done-btn, .group-select-btn, .entity-context-menu, .inline-rename-input',
        )
      ) {
        return;
      }
      clearSelection();
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [
    bulkBarRef,
    clearSelection,
    contextMenuRef,
    extraCoords.length,
    fillDragRef,
    selection,
  ]);

  useLayoutEffect(() => {
    const el = contextMenuRef.current;
    if (!el || !contextMenu || selectedCellCount < 2) return;
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = el.getBoundingClientRect();

    const rawLeft =
      contextMenu.x - rect.width >= margin
        ? contextMenu.x - rect.width
        : contextMenu.x;
    const left = Math.max(margin, Math.min(vw - rect.width - margin, rawLeft));

    const rawTop =
      contextMenu.y + rect.height <= vh - margin
        ? contextMenu.y
        : contextMenu.y - rect.height;
    const top = Math.max(margin, Math.min(vh - rect.height - margin, rawTop));

    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [contextMenu, contextMenuRef, selectedCellCount]);

  useEffect(() => {
    if (!contextMenu || selectedCellCount < 2) return;
    const focusTimer = requestAnimationFrame(() => {
      contextMenuRef.current
        ?.querySelector<HTMLButtonElement>('[role="menuitem"]')
        ?.focus();
    });
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (target instanceof Node && contextMenuRef.current?.contains(target)) {
        return;
      }
      setContextMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      cancelAnimationFrame(focusTimer);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [contextMenu, contextMenuRef, selectedCellCount, setContextMenu]);
}
