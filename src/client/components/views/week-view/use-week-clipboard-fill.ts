'use client';

import { useRef, useState } from 'react';
import { makeCellKey, type Action, type Period } from '@/domain';
import type { OutboxItem } from '../../../db/idb';
import {
  DEFAULT_UNDO_HOLD_MS,
  type CellMutationInput,
  type EnqueueResult,
} from '../../../sync/outbox-engine';
import type { CellDisplayInfo } from '../../cell-display';
import type { CellEditorTarget } from '../../cell-editor-dialog';
import {
  SINGLE_CLICK_COALESCE_HOLD_MS,
  formatArabicCells,
  getFillTargetEntries,
  isCellPostArchived,
  parseTsvToClipboard,
  serializeClipboardToTsv,
  snapshotCellFromDisplay,
  type ClipboardCellSnapshot,
  type ClipboardMatrix,
  type FillDragState,
  type GridCoord,
  type GridRect,
  type SessionUndoEntry,
  type VisibleGridRow,
} from './week-view-utils';

interface UseWeekClipboardFillParams {
  oneGlanceMode: boolean;
  rightRowCount: number;
  weekDates: readonly string[];
  visibleGridRows: readonly VisibleGridRow[];
  actionsByPeriodId: ReadonlyMap<string, Action[]>;
  outbox: readonly OutboxItem[];
  effectiveFocusedCell: GridCoord | null;
  selectedRect: GridRect | null;
  extraCoords: readonly GridCoord[];
  selectedCoordSet: ReadonlySet<string>;
  selectedCoordsList: readonly GridCoord[];
  selectedCellCount: number;
  isContiguousMultiSelected: boolean;
  resolveDisplay: (action: Action, logDate: string) => CellDisplayInfo;
  capturePriorSnapshot: (action: Action, logDate: string) => CellMutationInput;
  buildCellMutationForTarget: (
    action: Action,
    logDate: string,
    display: CellDisplayInfo,
    target: ClipboardCellSnapshot,
  ) => CellMutationInput;
  pushUndoEntry: (
    entry: Omit<SessionUndoEntry, 'createdAt'> & { createdAt?: number },
  ) => void;
  logCellBatch: (
    inputs: readonly CellMutationInput[],
    holdMs?: number,
    showUndoToast?: boolean,
    options?: { recordProviderUndo?: boolean },
  ) => Promise<EnqueueResult>;
  dismissUndoToast: () => void;
  clearSelection: () => void;
  restoreFocusToGrid: (coord?: GridCoord | null) => void;
  onOpenCellEditor: (target: CellEditorTarget) => void;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
}

export function useWeekClipboardFill({
  oneGlanceMode,
  rightRowCount,
  weekDates,
  visibleGridRows,
  actionsByPeriodId,
  outbox,
  effectiveFocusedCell,
  selectedRect,
  extraCoords,
  selectedCoordSet,
  selectedCoordsList,
  selectedCellCount,
  isContiguousMultiSelected,
  resolveDisplay,
  capturePriorSnapshot,
  buildCellMutationForTarget,
  pushUndoEntry,
  logCellBatch,
  dismissUndoToast,
  clearSelection,
  restoreFocusToGrid,
  onOpenCellEditor,
  onActionFeedback,
}: UseWeekClipboardFillParams) {
  const [copiedRect, setCopiedRect] = useState<GridRect | null>(null);
  const [hasClipboard, setHasClipboard] = useState(false);
  const clipboardRef = useRef<ClipboardMatrix | null>(null);
  const lastWrittenTsvRef = useRef<string | null>(null);

  const getTargetCoords = (): GridCoord[] => {
    if (selectedCoordsList.length > 0) {
      return [...selectedCoordsList];
    }
    if (effectiveFocusedCell) {
      return [effectiveFocusedCell];
    }
    return [];
  };

  const handleCellPrimaryCycle = async (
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
  ) => {
    if (!display.availability.isActive) return;
    const effective: CellDisplayInfo = options?.stateOverride
      ? { ...display, state: options.stateOverride }
      : display;

    if (effective.state === 'QADAA_DONE' || effective.state === 'DISABLED') {
      onOpenCellEditor({ action, logDate });
      return;
    }

    let nextTarget: ClipboardCellSnapshot;
    switch (effective.state) {
      case 'DONE':
      case 'PERCENT':
        nextTarget = { kind: 'MISSED', percentValue: null };
        break;
      case 'MISSED':
        nextTarget = { kind: 'EMPTY', percentValue: null };
        break;
      case 'PENDING':
      case 'UNLOGGED_EXPIRED':
      default:
        nextTarget = { kind: 'DONE', percentValue: null };
        break;
    }

    const prior = capturePriorSnapshot(action, logDate);
    options?.onPlanned?.(
      effective.state,
      nextTarget.kind === 'EMPTY' ? 'PENDING' : nextTarget.kind,
    );
    const mutation = buildCellMutationForTarget(
      action,
      logDate,
      effective,
      nextTarget,
    );
    const wasPercentOverwrite = effective.state === 'PERCENT';
    const res = await logCellBatch(
      [mutation],
      wasPercentOverwrite ? DEFAULT_UNDO_HOLD_MS : SINGLE_CLICK_COALESCE_HOLD_MS,
      wasPercentOverwrite,
    );
    if (res.items.length > 0) {
      if (wasPercentOverwrite) {
        onActionFeedback(
          `تم تغيير «${action.title}» من ${effective.percentValue ?? 0}% إلى فات`,
        );
      }
      pushUndoEntry({
        batchId: res.batchId,
        mutationId: res.batchId ? null : (res.items[0]?.mutation_id ?? null),
        priorInputs: [prior],
        appliedInputs: [mutation],
      });
    }
  };

  const applySnapshotEntries = async (
    entries: ReadonlyArray<{ coord: GridCoord; snapshot: ClipboardCellSnapshot }>,
    options: {
      announceFeedback?: boolean;
      actionNameAr?: string;
      clearSelection?: boolean;
      restoreFocus?: boolean;
      emptySkippedMessage?: string;
    } = {},
  ) => {
    if (entries.length === 0) return;
    const focusTarget = effectiveFocusedCell;
    const mutations: CellMutationInput[] = [];
    const priorInputs: CellMutationInput[] = [];
    let skippedIncompatible = 0;

    for (const { coord, snapshot } of entries) {
      const rowMeta = visibleGridRows[coord.row];
      const logDate = weekDates[coord.col];
      if (!rowMeta || !logDate) continue;
      const { action } = rowMeta;
      const display = resolveDisplay(action, logDate);

      if (!display.availability.isActive) {
        continue;
      }
      if (snapshot.kind === 'QADAA_DONE' && !action.is_qadaa_eligible) {
        skippedIncompatible += 1;
        continue;
      }
      if (snapshot.kind === 'PERCENT' && !action.supports_percentage) {
        skippedIncompatible += 1;
        continue;
      }

      priorInputs.push(capturePriorSnapshot(action, logDate));
      mutations.push(
        buildCellMutationForTarget(action, logDate, display, snapshot),
      );
    }

    if (mutations.length === 0) {
      if (skippedIncompatible > 0) {
        onActionFeedback(
          options.emptySkippedMessage ??
            `لم يتم التعديل — تم تخطي ${formatArabicCells(skippedIncompatible)} غير متوافقة`,
        );
      }
      if (options.restoreFocus) {
        restoreFocusToGrid(focusTarget);
      }
      return;
    }

    const shouldAnnounce =
      options.announceFeedback ??
      (mutations.length > 1 ||
        entries.some((e) => e.snapshot.kind === 'DISABLED'));

    const res = await logCellBatch(
      mutations,
      SINGLE_CLICK_COALESCE_HOLD_MS,
      false,
    );
    if (res.items.length > 0) {
      pushUndoEntry({
        batchId: res.batchId,
        mutationId: res.batchId ? null : (res.items[0]?.mutation_id ?? null),
        priorInputs,
        appliedInputs: mutations,
      });
    }

    if (options.clearSelection !== false) {
      clearSelection();
    }
    if (options.restoreFocus) {
      restoreFocusToGrid(focusTarget);
    }

    if (shouldAnnounce || skippedIncompatible > 0) {
      const label = options.actionNameAr
        ? `${options.actionNameAr} (${formatArabicCells(mutations.length)})`
        : `تم تحديث ${formatArabicCells(mutations.length)}`;
      const skipSuffix =
        skippedIncompatible > 0
          ? ` (تم تخطي ${skippedIncompatible} غير متوافقة)`
          : '';
      onActionFeedback(`${label}${skipSuffix}`);
    }
  };

  const applyTargetStateToCoords = async (
    coords: readonly GridCoord[],
    target: ClipboardCellSnapshot,
    options: {
      announceFeedback?: boolean;
      actionNameAr?: string;
      clearSelection?: boolean;
      restoreFocus?: boolean;
    } = {},
  ) => {
    await applySnapshotEntries(
      coords.map((coord) => ({ coord, snapshot: target })),
      options,
    );
  };

  const buildMatrixFromRect = (rect: GridRect): ClipboardMatrix => {
    const cells: ClipboardCellSnapshot[][] = [];
    for (let r = rect.r1; r <= rect.r2; r += 1) {
      const rowSnaps: ClipboardCellSnapshot[] = [];
      const rowMeta = visibleGridRows[r];
      for (let c = rect.c1; c <= rect.c2; c += 1) {
        const logDate = weekDates[c];
        if (!rowMeta || !logDate) {
          rowSnaps.push({ kind: 'EMPTY', percentValue: null });
          continue;
        }
        const display = resolveDisplay(rowMeta.action, logDate);
        rowSnaps.push(snapshotCellFromDisplay(display));
      }
      cells.push(rowSnaps);
    }
    return {
      rows: cells.length,
      cols: cells[0]?.length ?? 0,
      cells,
    };
  };

  const handleFillCommit = (fd: FillDragState) => {
    const entries = getFillTargetEntries(fd);
    if (entries.length === 0) return;
    void applySnapshotEntries(entries, {
      announceFeedback: true,
      actionNameAr: 'تم تعبئة',
      clearSelection: true,
    });
  };

  const handleFillHandleDoubleClick = (rowIndex: number, colIndex: number) => {
    const rowMeta = visibleGridRows[rowIndex];
    if (!rowMeta) return;
    const sourceGroupId = rowMeta.group.id;
    let lastPeriodRow = rowIndex;
    while (
      lastPeriodRow + 1 < visibleGridRows.length &&
      visibleGridRows[lastPeriodRow + 1]?.group.id === sourceGroupId
    ) {
      lastPeriodRow += 1;
    }
    if (lastPeriodRow <= rowIndex) return;

    const sourceRect: GridRect =
      isContiguousMultiSelected &&
      selectedRect !== null &&
      rowIndex === selectedRect.r2 &&
      colIndex === selectedRect.c2
        ? selectedRect
        : { r1: rowIndex, r2: rowIndex, c1: colIndex, c2: colIndex };

    const sourceMatrix = buildMatrixFromRect(sourceRect);
    const entries: Array<{ coord: GridCoord; snapshot: ClipboardCellSnapshot }> =
      [];

    for (let r = sourceRect.r2 + 1; r <= lastPeriodRow; r += 1) {
      const srcRow = (r - sourceRect.r1) % sourceMatrix.rows;
      for (let c = sourceRect.c1; c <= sourceRect.c2; c += 1) {
        const srcCol = c - sourceRect.c1;
        const snapshot = sourceMatrix.cells[srcRow]?.[srcCol];
        if (snapshot) {
          entries.push({ coord: { row: r, col: c }, snapshot });
        }
      }
    }

    if (entries.length === 0) return;
    void applySnapshotEntries(entries, {
      announceFeedback: true,
      actionNameAr: 'تم تعبئة الفترة',
      clearSelection: true,
    });
  };

  const handleCopySelection = (options?: {
    clearSelection?: boolean;
    restoreFocus?: boolean;
    silent?: boolean;
  }) => {
    let rect: GridRect | null = null;
    let matrix: ClipboardMatrix | null = null;

    if (selectedRect && extraCoords.length === 0) {
      rect = selectedRect;
      matrix = buildMatrixFromRect(rect);
    } else if (selectedCoordsList.length > 0) {
      let r1 = Number.POSITIVE_INFINITY;
      let r2 = -1;
      let c1 = Number.POSITIVE_INFINITY;
      let c2 = -1;
      for (const coord of selectedCoordsList) {
        r1 = Math.min(r1, coord.row);
        r2 = Math.max(r2, coord.row);
        c1 = Math.min(c1, coord.col);
        c2 = Math.max(c2, coord.col);
      }
      rect = { r1, r2, c1, c2 };
      const cells: ClipboardCellSnapshot[][] = [];
      for (let r = r1; r <= r2; r += 1) {
        const rowSnaps: ClipboardCellSnapshot[] = [];
        const rowMeta = visibleGridRows[r];
        for (let c = c1; c <= c2; c += 1) {
          const logDate = weekDates[c];
          if (!selectedCoordSet.has(`${r}:${c}`) || !rowMeta || !logDate) {
            rowSnaps.push({ kind: 'EMPTY', percentValue: null });
            continue;
          }
          const display = resolveDisplay(rowMeta.action, logDate);
          rowSnaps.push(snapshotCellFromDisplay(display));
        }
        cells.push(rowSnaps);
      }
      matrix = { rows: cells.length, cols: cells[0]?.length ?? 0, cells };
    } else if (effectiveFocusedCell) {
      rect = {
        r1: effectiveFocusedCell.row,
        r2: effectiveFocusedCell.row,
        c1: effectiveFocusedCell.col,
        c2: effectiveFocusedCell.col,
      };
      matrix = buildMatrixFromRect(rect);
    }

    if (!rect || !matrix) return;

    clipboardRef.current = matrix;
    setHasClipboard(true);
    setCopiedRect(rect);

    if (options?.clearSelection) {
      clearSelection();
    }
    if (options?.restoreFocus) {
      restoreFocusToGrid();
    }

    const tsv = serializeClipboardToTsv(matrix);
    lastWrittenTsvRef.current = tsv;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv).catch(() => {
        // Ignore clipboard permission errors in restricted contexts
      });
    }

    if (!options?.silent) {
      const count =
        selectedCellCount > 0 ? selectedCellCount : matrix.rows * matrix.cols;
      onActionFeedback(`تم نسخ ${formatArabicCells(count)}`);
    }
  };

  const handleCutSelection = async (options?: { restoreFocus?: boolean }) => {
    const coords = getTargetCoords();
    if (coords.length === 0) return;
    handleCopySelection({ clearSelection: false, silent: true });
    await applyTargetStateToCoords(
      coords,
      { kind: 'EMPTY', percentValue: null },
      {
        announceFeedback: true,
        actionNameAr: 'تم قص',
        clearSelection: true,
        restoreFocus: options?.restoreFocus,
      },
    );
  };

  const handlePasteSelection = async (options?: { restoreFocus?: boolean }) => {
    let source = clipboardRef.current;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
      try {
        const osText = await navigator.clipboard.readText();
        const normalizedOs = osText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        const normalizedLast =
          lastWrittenTsvRef.current
            ?.replace(/\r\n/g, '\n')
            .replace(/\r/g, '\n') ?? null;
        if (
          normalizedOs.trim().length > 0 &&
          (!source || normalizedLast === null || normalizedOs !== normalizedLast)
        ) {
          const parsed = parseTsvToClipboard(osText);
          if (parsed) {
            source = parsed;
            clipboardRef.current = parsed;
            lastWrittenTsvRef.current = osText;
            setHasClipboard(true);
          }
        }
      } catch {
        // Ignore clipboard read permission errors and fall back to in-app clipboardRef
      }
    }

    if (!source || source.rows === 0 || source.cols === 0) return;

    const targetRect: GridRect | null =
      selectedRect ??
      (effectiveFocusedCell
        ? {
            r1: effectiveFocusedCell.row,
            r2: effectiveFocusedCell.row,
            c1: effectiveFocusedCell.col,
            c2: effectiveFocusedCell.col,
          }
        : null);
    if (!targetRect) return;

    const targetRows = targetRect.r2 - targetRect.r1 + 1;
    const targetCols = targetRect.c2 - targetRect.c1 + 1;

    const shouldTile =
      (source.rows === 1 && source.cols === 1) ||
      (targetRows >= source.rows &&
        targetCols >= source.cols &&
        targetRows % source.rows === 0 &&
        targetCols % source.cols === 0);

    const anchorSide = visibleGridRows[targetRect.r1]?.side;
    const maxPasteRow =
      oneGlanceMode && anchorSide === 'TIME_BOUND'
        ? Math.max(0, rightRowCount - 1)
        : visibleGridRows.length - 1;

    const endRow = shouldTile
      ? Math.min(maxPasteRow, targetRect.r2)
      : Math.min(maxPasteRow, targetRect.r1 + source.rows - 1);
    const endCol = shouldTile
      ? targetRect.c2
      : Math.min(weekDates.length - 1, targetRect.c1 + source.cols - 1);

    const entries: Array<{ coord: GridCoord; snapshot: ClipboardCellSnapshot }> =
      [];

    for (let r = targetRect.r1; r <= endRow; r += 1) {
      const srcRow = (r - targetRect.r1) % source.rows;
      for (let c = targetRect.c1; c <= endCol; c += 1) {
        const srcCol = (c - targetRect.c1) % source.cols;
        const snap = source.cells[srcRow]?.[srcCol];
        if (snap) {
          entries.push({ coord: { row: r, col: c }, snapshot: snap });
        }
      }
    }

    await applySnapshotEntries(entries, {
      announceFeedback: true,
      actionNameAr: 'تم لصق',
      clearSelection: true,
      restoreFocus: options?.restoreFocus,
      emptySkippedMessage: `تعذر اللصق — تم تخطي ${formatArabicCells(entries.length)} غير متوافقة`,
    });
  };

  const handleFillDownShortcut = async (options?: {
    restoreFocus?: boolean;
  }) => {
    if (visibleGridRows.length === 0 || weekDates.length === 0) return;

    const entries: Array<{ coord: GridCoord; snapshot: ClipboardCellSnapshot }> =
      [];

    if (selectedRect && selectedRect.r2 > selectedRect.r1) {
      const srcRowMeta = visibleGridRows[selectedRect.r1];
      if (!srcRowMeta) return;
      for (let c = selectedRect.c1; c <= selectedRect.c2; c += 1) {
        const logDate = weekDates[c];
        if (!logDate) continue;
        const snap = snapshotCellFromDisplay(
          resolveDisplay(srcRowMeta.action, logDate),
        );
        for (let r = selectedRect.r1 + 1; r <= selectedRect.r2; r += 1) {
          entries.push({ coord: { row: r, col: c }, snapshot: snap });
        }
      }
    } else {
      const targetRow = selectedRect
        ? selectedRect.r1
        : (effectiveFocusedCell?.row ?? 0);
      const c1 = selectedRect
        ? selectedRect.c1
        : (effectiveFocusedCell?.col ?? 0);
      const c2 = selectedRect
        ? selectedRect.c2
        : (effectiveFocusedCell?.col ?? 0);

      if (targetRow <= 0) return;
      if (
        oneGlanceMode &&
        visibleGridRows[targetRow - 1]?.side !== visibleGridRows[targetRow]?.side
      ) {
        return;
      }
      const srcRowMeta = visibleGridRows[targetRow - 1];
      if (!srcRowMeta) return;
      for (let c = c1; c <= c2; c += 1) {
        const logDate = weekDates[c];
        if (!logDate) continue;
        const snap = snapshotCellFromDisplay(
          resolveDisplay(srcRowMeta.action, logDate),
        );
        entries.push({ coord: { row: targetRow, col: c }, snapshot: snap });
      }
    }

    if (entries.length === 0) return;

    const hasAnyVisualChange = entries.some(({ coord, snapshot }) => {
      const targetRowMeta = visibleGridRows[coord.row];
      const targetDate = weekDates[coord.col];
      if (!targetRowMeta || !targetDate) return false;
      const cur = snapshotCellFromDisplay(
        resolveDisplay(targetRowMeta.action, targetDate),
      );
      return (
        cur.kind !== snapshot.kind || cur.percentValue !== snapshot.percentValue
      );
    });

    if (!hasAnyVisualChange) {
      const allSourceEmpty = entries.every((e) => e.snapshot.kind === 'EMPTY');
      onActionFeedback(
        allSourceEmpty
          ? 'تعبئة لأسفل تنسخ الصف العلوي في التحديد — اجعل الصف الأول مسجلاً (مثل تم) ثم حدده مع الصفوف الفارغة تحته'
          : 'جميع الصفوف المحددة مطابقة بالفعل للصف العلوي',
      );
      if (options?.restoreFocus) {
        restoreFocusToGrid();
      }
      return;
    }

    await applySnapshotEntries(entries, {
      announceFeedback: true,
      actionNameAr: 'تم التعبئة للأسفل',
      clearSelection: true,
      restoreFocus: options?.restoreFocus,
    });
  };

  const handleQuickCompletePeriod = async (group: Period, logDate: string) => {
    if (!logDate) return;
    const groupActions = actionsByPeriodId.get(group.id) ?? [];
    const editableEntries: Array<{ action: Action; display: CellDisplayInfo }> =
      [];

    for (const action of groupActions) {
      if (isCellPostArchived(action, logDate, group)) continue;
      const display = resolveDisplay(action, logDate);
      if (display.state === 'DISABLED' || display.state === 'QADAA_DONE') {
        continue;
      }
      editableEntries.push({ action, display });
    }

    clearSelection();

    if (editableEntries.length === 0) {
      onActionFeedback(`لا توجد أعمال قابلة للتحديث في «${group.title}»`);
      return;
    }

    const incompleteEntries = editableEntries.filter(
      (entry) => entry.display.state !== 'DONE',
    );
    const isToggleOff = incompleteEntries.length === 0;
    const targetEntries = isToggleOff ? editableEntries : incompleteEntries;
    const nextSnapshot: ClipboardCellSnapshot = isToggleOff
      ? { kind: 'EMPTY', percentValue: null }
      : { kind: 'DONE', percentValue: null };

    const mutations: CellMutationInput[] = [];
    const priorInputs: CellMutationInput[] = [];
    for (const { action, display } of targetEntries) {
      priorInputs.push(capturePriorSnapshot(action, logDate));
      mutations.push(
        buildCellMutationForTarget(action, logDate, display, nextSnapshot),
      );
    }

    if (mutations.length === 0) return;

    const hasActiveOutbox = mutations.some((m) => {
      const cellKey = makeCellKey(m.action.id, m.logDate);
      return outbox.some(
        (o) =>
          o.cell_key === cellKey &&
          o.attempt_count === 0 &&
          (o.state === 'held' || o.state === 'pending'),
      );
    });
    if (hasActiveOutbox) {
      dismissUndoToast();
    }

    const res = await logCellBatch(
      mutations,
      hasActiveOutbox ? 0 : SINGLE_CLICK_COALESCE_HOLD_MS,
      false,
    );
    if (res.items.length > 0) {
      pushUndoEntry({
        batchId: res.batchId,
        mutationId: res.batchId ? null : (res.items[0]?.mutation_id ?? null),
        priorInputs,
        appliedInputs: mutations,
      });
    }
    onActionFeedback(
      isToggleOff
        ? `تم إلغاء إكمال ${group.title} (${formatArabicCells(mutations.length)})`
        : `تم إكمال ${group.title} (${formatArabicCells(mutations.length)})`,
    );
  };

  const handleMultiCellSpaceToggle = async () => {
    if (selectedCellCount === 0) return;
    const coords = getTargetCoords();
    let hasEditable = false;
    let allDone = true;

    for (const coord of coords) {
      const rowMeta = visibleGridRows[coord.row];
      const logDate = weekDates[coord.col];
      if (!rowMeta || !logDate) continue;
      if (isCellPostArchived(rowMeta.action, logDate, rowMeta.group)) continue;
      hasEditable = true;
      const display = resolveDisplay(rowMeta.action, logDate);
      if (display.state !== 'DONE') {
        allDone = false;
        break;
      }
    }

    if (!hasEditable) return;
    const nextTarget: ClipboardCellSnapshot = allDone
      ? { kind: 'EMPTY', percentValue: null }
      : { kind: 'DONE', percentValue: null };

    await applyTargetStateToCoords(coords, nextTarget, {
      announceFeedback: coords.length > 1,
      actionNameAr: allDone ? 'تم مسح الحالات' : 'تم تحديد تم للكل',
      clearSelection: true,
    });
  };

  return {
    copiedRect,
    setCopiedRect,
    hasClipboard,
    getTargetCoords,
    handleCellPrimaryCycle,
    applySnapshotEntries,
    applyTargetStateToCoords,
    buildMatrixFromRect,
    handleFillCommit,
    handleFillHandleDoubleClick,
    handleCopySelection,
    handleCutSelection,
    handlePasteSelection,
    handleFillDownShortcut,
    handleQuickCompletePeriod,
    handleMultiCellSpaceToggle,
  };
}
