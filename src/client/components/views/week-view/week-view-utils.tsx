'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import {
  AR_STRINGS,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  makeCellKey,
  type Action,
  type AvailabilityOverride,
  type CellStatus,
  type EffectiveCellState,
  type Period,
} from '@/domain';
import type { CellMutationInput } from '../../../sync/outbox-engine';
import type { CellDisplayInfo } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import { IconCheck, IconCross, IconDash, IconQadaa } from '../../icons';

/** Max gap between clicks/taps on the same cell to count as a repeat (cycle) click. */
export const MULTI_TAP_WINDOW_MS = 450;
export const SINGLE_CLICK_COALESCE_HOLD_MS = 1_200;
export const MAX_SESSION_UNDO_ENTRIES = 30;
export const DRAG_SELECT_THRESHOLD_PX = 6;

export interface WeekViewProps {
  oneGlanceMode: boolean;
  onSetOneGlanceMode: (enabled: boolean) => void;
  onNavigateToSettings?: (section: 'periods' | 'backup') => void;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
}

export interface GridCoord {
  row: number;
  col: number;
}

export interface GridSelection {
  anchor: GridCoord;
  extent: GridCoord;
}

export interface GridRect {
  r1: number;
  r2: number;
  c1: number;
  c2: number;
}

export interface VisibleGridRow {
  rowIndex: number;
  action: Action;
  group: Period;
  side: 'TIME_BOUND' | 'DAILY_GROUP';
}

type ClipboardCellKind =
  | 'DONE'
  | 'MISSED'
  | 'QADAA_DONE'
  | 'PERCENT'
  | 'DISABLED'
  | 'EMPTY';

export interface ClipboardCellSnapshot {
  kind: ClipboardCellKind;
  percentValue: number | null;
}

export interface ClipboardMatrix {
  rows: number;
  cols: number;
  cells: ClipboardCellSnapshot[][];
}

export interface FillDragState {
  sourceRect: GridRect;
  sourceMatrix: ClipboardMatrix;
  startX: number;
  startY: number;
  target: GridCoord;
  sourceSide: 'TIME_BOUND' | 'DAILY_GROUP';
}

export interface SessionUndoEntry {
  batchId: string | null;
  mutationId: string | null;
  priorInputs: CellMutationInput[];
  appliedInputs: CellMutationInput[];
  createdAt: number;
}

export interface ContextMenuState {
  x: number;
  y: number;
}

export type InlineRenameSurface =
  | 'desktop-std'
  | 'desktop-glance'
  | 'mobile-cards'
  | 'mobile-compact';

export interface InlineRenameState {
  kind: 'period' | 'action';
  id: string;
  originalTitle: string;
  draft: string;
  surface: InlineRenameSurface;
}

export function formatCellTooltipDescription(display: CellDisplayInfo): string {
  let stateText = 'فارغ';
  switch (display.state) {
    case 'DONE':
      stateText = AR_STRINGS.statuses.DONE;
      break;
    case 'QADAA_DONE':
      stateText = AR_STRINGS.statuses.QADAA_DONE;
      break;
    case 'MISSED':
      stateText = AR_STRINGS.statuses.MISSED;
      break;
    case 'PERCENT':
      stateText = `نسبة ${display.percentValue ?? 0}%`;
      break;
    case 'DISABLED':
      stateText = 'معذور / معطل';
      break;
    case 'UNLOGGED_EXPIRED':
      stateText = 'غير مسجل (انتهى وقته)';
      break;
    case 'INACTIVE':
      stateText = 'غير مفعل';
      break;
    case 'PENDING':
    default:
      stateText = 'فارغ';
      break;
  }
  const trimmedNote = display.note.trim();
  if (!trimmedNote) {
    return `الحالة: ${stateText}`;
  }
  const shortNote =
    trimmedNote.length > 72 ? `${trimmedNote.slice(0, 72)}…` : trimmedNote;
  return `الحالة: ${stateText} — ملاحظة: ${shortNote}`;
}

export function InlineRenameInput({
  value,
  maxLength,
  disabled,
  ariaLabel,
  compact,
  onChange,
  onCommit,
  onCancel,
}: {
  value: string;
  maxLength: number;
  disabled: boolean;
  ariaLabel: string;
  compact?: boolean;
  onChange: (next: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  return (
    <input
      ref={inputRef}
      type="text"
      className={`inline-rename-input ${compact ? 'is-compact' : ''}`}
      data-testid="inline-rename-input"
      aria-label={ariaLabel}
      maxLength={maxLength}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          onCommit();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
          return;
        }
        e.stopPropagation();
      }}
      onBlur={() => onCommit()}
    />
  );
}

export function useCellButtonRefs() {
  const cellButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const callbacksRef = useRef<
    Map<string, (el: HTMLButtonElement | null) => void>
  >(new Map());

  const getCellButtonRef = useCallback((coordKey: string) => {
    let cb = callbacksRef.current.get(coordKey);
    if (!cb) {
      cb = (el: HTMLButtonElement | null) => {
        if (el) {
          cellButtonRefs.current.set(coordKey, el);
        } else {
          cellButtonRefs.current.delete(coordKey);
        }
      };
      callbacksRef.current.set(coordKey, cb);
    }
    return cb;
  }, []);

  return { cellButtonRefs, getCellButtonRef };
}

export function formatArabicCells(count: number): string {
  if (count === 1) return 'خانة واحدة';
  if (count === 2) return 'خانتين';
  if (count >= 3 && count <= 10) return `${count} خانات`;
  return `${count} خانة`;
}

export function doesUndoEntryMatchLiveLogs(
  entry: SessionUndoEntry,
  logsByKey: ReadonlyMap<
    string,
    {
      status: CellStatus | null;
      percent_value: number | null;
      availability_override: AvailabilityOverride | null;
      note: string | null;
    }
  >,
): boolean {
  for (const input of entry.appliedInputs) {
    const liveLog = logsByKey.get(makeCellKey(input.action.id, input.logDate));
    if (!liveLog) {
      const isEmptyTarget =
        (input.status ?? null) === null &&
        (input.availability_override ?? null) === null &&
        (input.note ?? null) === null;
      if (isEmptyTarget) {
        continue;
      }
      return false;
    }
    if (
      (liveLog.status ?? null) !== (input.status ?? null) ||
      (liveLog.percent_value ?? null) !== (input.percent_value ?? null) ||
      (liveLog.availability_override ?? null) !==
        (input.availability_override ?? null) ||
      (liveLog.note ?? null) !== (input.note ?? null)
    ) {
      return false;
    }
  }
  return true;
}

export function normalizeRect(selection: GridSelection): GridRect {
  return {
    r1: Math.min(selection.anchor.row, selection.extent.row),
    r2: Math.max(selection.anchor.row, selection.extent.row),
    c1: Math.min(selection.anchor.col, selection.extent.col),
    c2: Math.max(selection.anchor.col, selection.extent.col),
  };
}

export function isCoordInRect(
  row: number,
  col: number,
  rect: GridRect | null,
): boolean {
  if (!rect) return false;
  return row >= rect.r1 && row <= rect.r2 && col >= rect.c1 && col <= rect.c2;
}

export function getFillPreviewRect(
  fillDrag: FillDragState | null,
): GridRect | null {
  if (!fillDrag) return null;
  const { sourceRect, target } = fillDrag;
  if (target.row > sourceRect.r2) {
    return {
      r1: sourceRect.r2 + 1,
      r2: target.row,
      c1: sourceRect.c1,
      c2: sourceRect.c2,
    };
  }
  if (target.row < sourceRect.r1) {
    return {
      r1: target.row,
      r2: sourceRect.r1 - 1,
      c1: sourceRect.c1,
      c2: sourceRect.c2,
    };
  }
  if (target.col > sourceRect.c2) {
    return {
      r1: sourceRect.r1,
      r2: sourceRect.r2,
      c1: sourceRect.c2 + 1,
      c2: target.col,
    };
  }
  if (target.col < sourceRect.c1) {
    return {
      r1: sourceRect.r1,
      r2: sourceRect.r2,
      c1: target.col,
      c2: sourceRect.c1 - 1,
    };
  }
  return null;
}

export function getFillTargetEntries(
  fillDrag: FillDragState,
): Array<{ coord: GridCoord; snapshot: ClipboardCellSnapshot }> {
  const previewRect = getFillPreviewRect(fillDrag);
  if (!previewRect) return [];
  const { sourceRect, sourceMatrix } = fillDrag;
  const entries: Array<{ coord: GridCoord; snapshot: ClipboardCellSnapshot }> =
    [];

  for (let r = previewRect.r1; r <= previewRect.r2; r += 1) {
    const srcRow =
      (((r - sourceRect.r1) % sourceMatrix.rows) + sourceMatrix.rows) %
      sourceMatrix.rows;
    for (let c = previewRect.c1; c <= previewRect.c2; c += 1) {
      const srcCol =
        (((c - sourceRect.c1) % sourceMatrix.cols) + sourceMatrix.cols) %
        sourceMatrix.cols;
      const snapshot = sourceMatrix.cells[srcRow]?.[srcCol];
      if (!snapshot) continue;
      entries.push({ coord: { row: r, col: c }, snapshot });
    }
  }
  return entries;
}

export function snapshotCellFromDisplay(
  display: CellDisplayInfo,
): ClipboardCellSnapshot {
  switch (display.state) {
    case 'DONE':
      return { kind: 'DONE', percentValue: null };
    case 'MISSED':
      return { kind: 'MISSED', percentValue: null };
    case 'QADAA_DONE':
      return { kind: 'QADAA_DONE', percentValue: null };
    case 'PERCENT':
      return { kind: 'PERCENT', percentValue: display.percentValue ?? 50 };
    case 'DISABLED':
      return { kind: 'DISABLED', percentValue: null };
    default:
      return { kind: 'EMPTY', percentValue: null };
  }
}

export function isCellPostArchived(
  action: Action,
  logDate: string,
  parentPeriod?: Pick<Period, 'active_from' | 'archived_at'> | null,
): boolean {
  if (!isActionActiveOnDate(action, logDate)) return true;
  if (parentPeriod != null && !isPeriodActiveOnDate(parentPeriod, logDate)) {
    return true;
  }
  return false;
}

export function isVisibleInWeek(
  item: { active_from?: string; archived_at: string | null },
  weekDates: readonly string[],
): boolean {
  return weekDates.some(
    (d) =>
      (item.active_from === undefined || d >= item.active_from) &&
      (item.archived_at === null || d <= item.archived_at),
  );
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
  );
}

export function serializeClipboardToTsv(matrix: ClipboardMatrix): string {
  return matrix.cells
    .map((row) =>
      row
        .map((cell) => {
          switch (cell.kind) {
            case 'DONE':
              return 'DONE';
            case 'MISSED':
              return 'MISSED';
            case 'QADAA_DONE':
              return 'QADAA';
            case 'PERCENT':
              return `${cell.percentValue ?? 50}%`;
            case 'DISABLED':
              return 'DISABLED';
            case 'EMPTY':
            default:
              return '';
          }
        })
        .join('\t'),
    )
    .join('\n');
}

function parseTsvCellToken(raw: string): ClipboardCellSnapshot | null {
  const token = raw.trim();
  if (!token) {
    return { kind: 'EMPTY', percentValue: null };
  }
  const upper = token.toUpperCase();
  if (
    upper === 'DONE' ||
    upper === '✓' ||
    upper === '100%' ||
    token === 'تم'
  ) {
    return { kind: 'DONE', percentValue: null };
  }
  if (
    upper === 'MISSED' ||
    upper === '✕' ||
    upper === '0%' ||
    token === 'فات'
  ) {
    return { kind: 'MISSED', percentValue: null };
  }
  if (upper === 'QADAA' || upper === 'QADAA_DONE' || token === 'قضاء') {
    return { kind: 'QADAA_DONE', percentValue: null };
  }
  if (
    upper === 'DISABLED' ||
    upper === '-' ||
    upper === 'X' ||
    token === 'معذور'
  ) {
    return { kind: 'DISABLED', percentValue: null };
  }
  const pctMatch = /^(\d{1,3})\s*%$/.exec(token);
  if (pctMatch) {
    const val = Number(pctMatch[1]);
    if (val >= 100) return { kind: 'DONE', percentValue: null };
    if (val <= 0) return { kind: 'MISSED', percentValue: null };
    return { kind: 'PERCENT', percentValue: val };
  }
  return null;
}

export function parseTsvToClipboard(text: string): ClipboardMatrix | null {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return null;
  const rawLines = normalized.split('\n');
  while (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }
  const rows: ClipboardCellSnapshot[][] = [];
  let maxCols = 0;
  let validTokens = 0;

  for (const line of rawLines) {
    const tokens = line.split('\t');
    const parsedRow: ClipboardCellSnapshot[] = [];
    for (const token of tokens) {
      const parsed = parseTsvCellToken(token);
      if (parsed) {
        if (parsed.kind !== 'EMPTY') validTokens += 1;
        parsedRow.push(parsed);
      } else {
        parsedRow.push({ kind: 'EMPTY', percentValue: null });
      }
    }
    maxCols = Math.max(maxCols, parsedRow.length);
    rows.push(parsedRow);
  }

  if (rows.length === 0 || maxCols === 0 || validTokens === 0) return null;
  for (const row of rows) {
    while (row.length < maxCols) {
      row.push({ kind: 'EMPTY', percentValue: null });
    }
  }
  return { rows: rows.length, cols: maxCols, cells: rows };
}

export function renderCellGlyph(state: EffectiveCellState, pct: number | null) {
  switch (state) {
    case 'DONE':
      return <IconCheck size="sm" />;
    case 'MISSED':
      return <IconCross size="sm" />;
    case 'QADAA_DONE':
      return <IconQadaa size="sm" />;
    case 'PERCENT':
      return (
        <>
          <span>{pct ?? 0}%</span>
          <span
            className="m-cell-bar"
            style={{ width: `${Math.min(100, Math.max(0, pct ?? 0))}%` }}
          />
        </>
      );
    case 'DISABLED':
      return <IconDash size="sm" />;
    case 'INACTIVE':
    case 'UNLOGGED_EXPIRED':
    case 'PENDING':
    default:
      return null;
  }
}

const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';

export function subscribeDesktopViewport(listener: () => void): () => void {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return () => {};
  }
  const mql = window.matchMedia(DESKTOP_MEDIA_QUERY);
  mql.addEventListener('change', listener);
  return () => mql.removeEventListener('change', listener);
}

export function getDesktopViewportSnapshot(): boolean {
  if (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return true;
  }
  return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
}

export function getDesktopViewportServerSnapshot(): boolean {
  return true;
}
