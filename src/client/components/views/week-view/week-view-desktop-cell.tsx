'use client';

import React from 'react';
import type { Action } from '@/domain';
import type { useKeyedLongPress } from '../../../hooks/use-long-press';
import {
  formatArabicDateFull,
  getCellStateClass,
  type CellDisplayInfo,
} from '../../cell-display';
import { Tooltip } from '../../tooltip';
import {
  formatCellTooltipDescription,
  isCellPostArchived,
  isCoordInRect,
  renderCellGlyph,
  type FillDragState,
  type GridCoord,
  type GridRect,
  type VisibleGridRow,
} from './week-view-utils';

export interface DesktopMatrixCellSharedProps {
  todayIslamicDate: string;
  oneGlanceMode: boolean;
  isGridDragging: boolean;
  focusedCell: GridCoord | null;
  effectiveFocusedCell: GridCoord | null;
  selectedCellCount: number;
  extraCoordsCount: number;
  selectedCoordSet: ReadonlySet<string>;
  visibleGridRows: readonly VisibleGridRow[];
  copiedRect: GridRect | null;
  fillDrag: FillDragState | null;
  fillPreviewRect: GridRect | null;
  isContiguousMultiSelected: boolean;
  selectedRect: GridRect | null;
  crosshairCoord: {
    row: number;
    col: number;
    side: 'TIME_BOUND' | 'DAILY_GROUP' | undefined;
  } | null;
  longPress: ReturnType<typeof useKeyedLongPress<string>>;
  getCellButtonRef: (
    coordKey: string,
  ) => (el: HTMLButtonElement | null) => void;
  resolveDisplay: (action: Action, logDate: string) => CellDisplayInfo;
  onCellFocus: (rowIndex: number, colIndex: number) => void;
  onCellPointerDown: (
    e: React.PointerEvent<HTMLButtonElement>,
    params: {
      action: Action;
      logDate: string;
      rowIndex: number;
      colIndex: number;
      desktopCellKey: string;
      nonInteractive: boolean;
    },
  ) => void;
  onCellClick: (
    e: React.MouseEvent<HTMLButtonElement>,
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
  ) => void;
  onCellContextMenu: (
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
  ) => void;
  onCellKeyDown: (
    e: React.KeyboardEvent<HTMLButtonElement>,
    rowIndex: number,
    colIndex: number,
    action: Action,
    logDate: string,
    display: CellDisplayInfo,
  ) => void;
  onFillHandleDoubleClick: (rowIndex: number, colIndex: number) => void;
  onFillHandlePointerDown: (
    e: React.PointerEvent<HTMLSpanElement>,
    rowIndex: number,
    colIndex: number,
    isMultiSelectionCorner: boolean,
  ) => void;
}

export interface DesktopMatrixCellProps extends DesktopMatrixCellSharedProps {
  action: Action;
  logDate: string;
  rowIndex: number;
  colIndex: number;
  dayLabel: string;
  rowSide: 'TIME_BOUND' | 'DAILY_GROUP';
}

export function DesktopMatrixCell({
  action,
  logDate,
  rowIndex,
  colIndex,
  dayLabel,
  rowSide,
  todayIslamicDate,
  oneGlanceMode,
  isGridDragging,
  focusedCell,
  effectiveFocusedCell,
  selectedCellCount,
  extraCoordsCount,
  selectedCoordSet,
  visibleGridRows,
  copiedRect,
  fillDrag,
  fillPreviewRect,
  isContiguousMultiSelected,
  selectedRect,
  crosshairCoord,
  longPress,
  getCellButtonRef,
  resolveDisplay,
  onCellFocus,
  onCellPointerDown,
  onCellClick,
  onCellContextMenu,
  onCellKeyDown,
  onFillHandleDoubleClick,
  onFillHandlePointerDown,
}: DesktopMatrixCellProps) {
  const display = resolveDisplay(action, logDate);
  const nonInteractive = isCellPostArchived(action, logDate);
  const hasNote = display.note.trim().length > 0;
  const coordKey = `${rowIndex}:${colIndex}`;
  const desktopCellKey = `dt:${action.id}:${logDate}`;
  const isTabStop =
    !nonInteractive &&
    effectiveFocusedCell !== null &&
    effectiveFocusedCell.row === rowIndex &&
    effectiveFocusedCell.col === colIndex;
  const isFocused =
    !nonInteractive &&
    focusedCell !== null &&
    effectiveFocusedCell !== null &&
    effectiveFocusedCell.row === rowIndex &&
    effectiveFocusedCell.col === colIndex;

  const isSelected =
    (selectedCellCount >= 2 || extraCoordsCount > 0) &&
    selectedCoordSet.has(coordKey);
  const sameSideAbove =
    !oneGlanceMode || visibleGridRows[rowIndex - 1]?.side === rowSide;
  const sameSideBelow =
    !oneGlanceMode || visibleGridRows[rowIndex + 1]?.side === rowSide;
  const isSelTop =
    isSelected &&
    (!sameSideAbove || !selectedCoordSet.has(`${rowIndex - 1}:${colIndex}`));
  const isSelBottom =
    isSelected &&
    (!sameSideBelow || !selectedCoordSet.has(`${rowIndex + 1}:${colIndex}`));
  const isSelStart =
    isSelected && !selectedCoordSet.has(`${rowIndex}:${colIndex - 1}`);
  const isSelEnd =
    isSelected && !selectedCoordSet.has(`${rowIndex}:${colIndex + 1}`);

  const isCopied = isCoordInRect(rowIndex, colIndex, copiedRect);
  const isCopyTop =
    isCopied &&
    (!sameSideAbove || !isCoordInRect(rowIndex - 1, colIndex, copiedRect));
  const isCopyBottom =
    isCopied &&
    (!sameSideBelow || !isCoordInRect(rowIndex + 1, colIndex, copiedRect));
  const isCopyStart =
    isCopied && !isCoordInRect(rowIndex, colIndex - 1, copiedRect);
  const isCopyEnd =
    isCopied && !isCoordInRect(rowIndex, colIndex + 1, copiedRect);

  const isFillSource =
    fillDrag !== null && isCoordInRect(rowIndex, colIndex, fillDrag.sourceRect);
  const isFillPreview =
    isCoordInRect(rowIndex, colIndex, fillPreviewRect) && !isFillSource;

  const isMultiSelectionCorner =
    isContiguousMultiSelected &&
    selectedRect !== null &&
    rowIndex === selectedRect.r2 &&
    colIndex === selectedRect.c2;
  const isFillEligible =
    !nonInteractive &&
    (isMultiSelectionCorner ||
      (selectedCellCount < 2 && extraCoordsCount === 0));

  const isTodayCell = logDate === todayIslamicDate;
  const isColCrosshair =
    crosshairCoord !== null &&
    crosshairCoord.col === colIndex &&
    (!oneGlanceMode || crosshairCoord.side === rowSide);

  const cellButton = (
    <button
      ref={getCellButtonRef(coordKey)}
      type="button"
      role="gridcell"
      tabIndex={isTabStop ? 0 : -1}
      disabled={nonInteractive}
      aria-selected={isSelected}
      aria-label={`${action.title} ${dayLabel}${hasNote ? ' — يحتوي على ملاحظة' : ''}`}
      data-testid={`week-cell-${action.id}-${logDate}`}
      data-grid-row={rowIndex}
      data-grid-col={colIndex}
      className={`m-cell nums ${getCellStateClass(display.state)} ${
        longPress.pressingKey === desktopCellKey ? 'is-pressing' : ''
      } ${isFocused ? 'is-grid-focused' : ''} ${
        isSelected ? 'is-grid-selected' : ''
      } ${isSelTop ? 'is-sel-top' : ''} ${
        isSelBottom ? 'is-sel-bottom' : ''
      } ${isSelStart ? 'is-sel-start' : ''} ${
        isSelEnd ? 'is-sel-end' : ''
      } ${isCopied ? 'is-grid-copied' : ''} ${
        isCopyTop ? 'is-copy-top' : ''
      } ${isCopyBottom ? 'is-copy-bottom' : ''} ${
        isCopyStart ? 'is-copy-start' : ''
      } ${isCopyEnd ? 'is-copy-end' : ''} ${
        isFillSource ? 'is-fill-source' : ''
      } ${isFillPreview ? 'is-fill-preview' : ''}`}
      onFocus={() => {
        if (!nonInteractive) {
          onCellFocus(rowIndex, colIndex);
        }
      }}
      onPointerDown={(e) =>
        onCellPointerDown(e, {
          action,
          logDate,
          rowIndex,
          colIndex,
          desktopCellKey,
          nonInteractive,
        })
      }
      onPointerMove={longPress.handlePointerMove}
      onPointerUp={longPress.handlePointerUp}
      onPointerCancel={longPress.handlePointerCancel}
      onClick={(event) =>
        onCellClick(event, {
          action,
          logDate,
          rowIndex,
          colIndex,
          coordKey,
          desktopCellKey,
          display,
          nonInteractive,
        })
      }
      onContextMenu={(e) =>
        onCellContextMenu(e, {
          action,
          logDate,
          rowIndex,
          colIndex,
          coordKey,
          desktopCellKey,
          nonInteractive,
        })
      }
      onKeyDown={(e) =>
        onCellKeyDown(e, rowIndex, colIndex, action, logDate, display)
      }
    >
      {renderCellGlyph(display.state, display.percentValue)}
      {hasNote && <span className="m-cell-note-dot" aria-hidden="true" />}
    </button>
  );

  return (
    <td
      className={`cell-status ${isTodayCell ? 'is-today' : ''} ${
        isColCrosshair ? 'is-col-crosshair' : ''
      }`}
      role="presentation"
      data-col-index={colIndex}
    >
      <div
        className={`m-cell-wrap ${isFocused ? 'has-focus' : ''} ${
          isFillEligible ? 'is-fill-eligible' : ''
        } ${isMultiSelectionCorner ? 'is-fill-corner' : ''} ${
          isFillSource ? 'is-fill-source' : ''
        } ${isCopied ? 'is-copy-wrap' : ''} ${
          isCopyTop ? 'is-copy-top' : ''
        } ${isCopyBottom ? 'is-copy-bottom' : ''} ${
          isCopyStart ? 'is-copy-start' : ''
        } ${isCopyEnd ? 'is-copy-end' : ''}`}
      >
        {hasNote ? (
          <Tooltip
            content={`${action.title} — ${formatArabicDateFull(logDate)}`}
            description={formatCellTooltipDescription(display)}
            disabled={isGridDragging || nonInteractive}
          >
            {cellButton}
          </Tooltip>
        ) : (
          cellButton
        )}

        {!nonInteractive && (
          <span
            className="m-fill-handle"
            data-testid="fill-handle"
            aria-hidden="true"
            onDoubleClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onFillHandleDoubleClick(rowIndex, colIndex);
            }}
            onPointerDown={(e) =>
              onFillHandlePointerDown(
                e,
                rowIndex,
                colIndex,
                isMultiSelectionCorner,
              )
            }
          />
        )}
      </div>
    </td>
  );
}
