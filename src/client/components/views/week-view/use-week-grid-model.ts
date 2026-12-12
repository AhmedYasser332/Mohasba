'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  SHORTCUT_ACTION_IDS,
  diffDaysIso,
  getHijriDateParts,
  getWeekDates,
  matchesShortcutEvent,
  resolveEffectiveShortcuts,
  resolvePeriodWindowsForDay,
  type Action,
  type ActiveWindowResolution,
  type HijriDateParts,
  type Period,
  type ResolvedPeriodWindow,
  type TargetVersion,
  type AppSettings,
} from '@/domain';
import {
  getFillPreviewRect,
  isVisibleInWeek,
  normalizeRect,
  type FillDragState,
  type GridCoord,
  type GridRect,
  type GridSelection,
  type VisibleGridRow,
} from './week-view-utils';

interface UseWeekGridModelParams {
  settings: AppSettings | null;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  nowMs: number;
  activeWindowResolution: ActiveWindowResolution | null;
  todayIslamicDate: string | null;
  weekAnchorDate: string | null;
  selectedBulkDate: string | null;
  oneGlanceMode: boolean;
  collapsedGroups: Record<string, boolean>;
  focusedCell: GridCoord | null;
  selection: GridSelection | null;
  extraCoords: readonly GridCoord[];
  fillDrag: FillDragState | null;
  isOnline: boolean;
  onSetOneGlanceMode: (enabled: boolean) => void;
  fetchLogsRange: (from: string, to: string) => Promise<unknown>;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
}

export function useWeekGridModel({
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
}: UseWeekGridModelParams) {
  const [loadingWeekRange, setLoadingWeekRange] = useState(false);
  const fetchedRangesRef = useRef<Set<string>>(new Set());
  const appliedDefaultWeekModeRef = useRef(false);

  // Respect settings.default_week_mode on initial mount (Desktop >= 1024px)
  useEffect(() => {
    if (appliedDefaultWeekModeRef.current || !settings) return;
    appliedDefaultWeekModeRef.current = true;
    if (
      settings.default_week_mode === 'one_glance' &&
      !oneGlanceMode &&
      typeof window !== 'undefined' &&
      window.innerWidth >= 1024
    ) {
      onSetOneGlanceMode(true);
    }
  }, [oneGlanceMode, onSetOneGlanceMode, settings]);
  const effectiveAnchor = weekAnchorDate ?? todayIslamicDate;
  const showNormalDayBadge = settings?.show_normal_day_badge !== false;

  const weekDates = useMemo(() => {
    if (!settings || !effectiveAnchor) return [];
    return getWeekDates(effectiveAnchor, settings.week_start_day);
  }, [effectiveAnchor, settings]);

  const effectiveBulkDate = useMemo(() => {
    if (selectedBulkDate && weekDates.includes(selectedBulkDate)) {
      return selectedBulkDate;
    }
    if (todayIslamicDate && weekDates.includes(todayIslamicDate)) {
      return todayIslamicDate;
    }
    return weekDates[0] ?? todayIslamicDate ?? '';
  }, [selectedBulkDate, todayIslamicDate, weekDates]);

  const effectiveShortcuts = useMemo(
    () => resolveEffectiveShortcuts(settings?.keyboard_shortcuts),
    [settings?.keyboard_shortcuts],
  );

  const isCtrlYBoundElsewhere = useMemo(
    () =>
      SHORTCUT_ACTION_IDS.some(
        (id) =>
          id !== 'redo' &&
          matchesShortcutEvent(
            {
              code: 'KeyY',
              ctrlKey: true,
              metaKey: false,
              altKey: false,
              shiftKey: false,
            },
            effectiveShortcuts[id],
          ),
      ),
    [effectiveShortcuts],
  );

  const periodsById = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods],
  );
  const targetVersionsById = useMemo(
    () => new Map(targetVersions.map((v) => [v.id, v])),
    [targetVersions],
  );

  const activeGroups = useMemo(() => {
    if (weekDates.length === 0) {
      return { right: [] as Period[], left: [] as Period[] };
    }
    const right = periods
      .filter((p) => p.side === 'TIME_BOUND' && isVisibleInWeek(p, weekDates))
      .sort((a, b) => a.sort_order - b.sort_order);
    const left = periods
      .filter((p) => p.side === 'DAILY_GROUP' && isVisibleInWeek(p, weekDates))
      .sort((a, b) => a.sort_order - b.sort_order);
    return { right, left };
  }, [periods, weekDates]);

  const actionsByPeriodId = useMemo(() => {
    const map = new Map<string, Action[]>();
    for (const action of [...actions].sort((a, b) => a.sort_order - b.sort_order)) {
      if (!isVisibleInWeek(action, weekDates)) continue;
      const list = map.get(action.period_id) ?? [];
      list.push(action);
      map.set(action.period_id, list);
    }
    return map;
  }, [actions, weekDates]);

  const allStandardGroups = useMemo(
    () => [...activeGroups.right, ...activeGroups.left],
    [activeGroups.left, activeGroups.right],
  );
  const allStandardGroupIds = useMemo(
    () => allStandardGroups.map((g) => g.id),
    [allStandardGroups],
  );
  const standardDndItems = useMemo(() => {
    const list: Action[] = [];
    for (const g of allStandardGroups) {
      list.push(...(actionsByPeriodId.get(g.id) ?? []));
    }
    return list;
  }, [actionsByPeriodId, allStandardGroups]);

  const { visibleGridRows, rowIndexByActionId, rightRowCount } = useMemo(() => {
    const rows: VisibleGridRow[] = [];
    const indexMap = new Map<string, number>();

    for (const group of activeGroups.right) {
      if (!oneGlanceMode && collapsedGroups[group.id]) continue;
      for (const action of actionsByPeriodId.get(group.id) ?? []) {
        const idx = rows.length;
        rows.push({ rowIndex: idx, action, group, side: 'TIME_BOUND' });
        indexMap.set(action.id, idx);
      }
    }

    const rCount = rows.length;

    for (const group of activeGroups.left) {
      if (!oneGlanceMode && collapsedGroups[group.id]) continue;
      for (const action of actionsByPeriodId.get(group.id) ?? []) {
        const idx = rows.length;
        rows.push({ rowIndex: idx, action, group, side: 'DAILY_GROUP' });
        indexMap.set(action.id, idx);
      }
    }

    return {
      visibleGridRows: rows,
      rowIndexByActionId: indexMap,
      rightRowCount: rCount,
    };
  }, [
    actionsByPeriodId,
    activeGroups.left,
    activeGroups.right,
    collapsedGroups,
    oneGlanceMode,
  ]);

  const todayColIdx = useMemo(() => {
    if (!todayIslamicDate) return 0;
    const idx = weekDates.indexOf(todayIslamicDate);
    return idx >= 0 ? idx : 0;
  }, [todayIslamicDate, weekDates]);

  const effectiveFocusedCell = useMemo<GridCoord | null>(() => {
    if (visibleGridRows.length === 0 || weekDates.length === 0) return null;
    if (!focusedCell) return { row: 0, col: todayColIdx };
    return {
      row: Math.min(Math.max(0, focusedCell.row), visibleGridRows.length - 1),
      col: Math.min(Math.max(0, focusedCell.col), weekDates.length - 1),
    };
  }, [focusedCell, todayColIdx, visibleGridRows.length, weekDates.length]);

  const selectedRect = useMemo<GridRect | null>(() => {
    if (!selection || visibleGridRows.length === 0 || weekDates.length === 0) {
      return null;
    }
    const raw = normalizeRect(selection);
    return {
      r1: Math.min(Math.max(0, raw.r1), visibleGridRows.length - 1),
      r2: Math.min(Math.max(0, raw.r2), visibleGridRows.length - 1),
      c1: Math.min(Math.max(0, raw.c1), weekDates.length - 1),
      c2: Math.min(Math.max(0, raw.c2), weekDates.length - 1),
    };
  }, [selection, visibleGridRows.length, weekDates.length]);

  const { selectedCoordSet, selectedCoordsList } = useMemo(() => {
    const set = new Set<string>();
    const list: GridCoord[] = [];
    if (selectedRect) {
      for (let r = selectedRect.r1; r <= selectedRect.r2; r += 1) {
        for (let c = selectedRect.c1; c <= selectedRect.c2; c += 1) {
          const key = `${r}:${c}`;
          if (!set.has(key)) {
            set.add(key);
            list.push({ row: r, col: c });
          }
        }
      }
    }
    for (const coord of extraCoords) {
      if (
        coord.row >= 0 &&
        coord.row < visibleGridRows.length &&
        coord.col >= 0 &&
        coord.col < weekDates.length
      ) {
        const key = `${coord.row}:${coord.col}`;
        if (!set.has(key)) {
          set.add(key);
          list.push(coord);
        }
      }
    }
    return { selectedCoordSet: set, selectedCoordsList: list };
  }, [extraCoords, selectedRect, visibleGridRows.length, weekDates.length]);

  const selectedCellCount = selectedCoordsList.length;
  const isContiguousMultiSelected =
    selectedRect !== null && extraCoords.length === 0 && selectedCellCount >= 2;

  const selectedHasQadaaEligible = useMemo(
    () =>
      selectedCoordsList.some(
        (c) => visibleGridRows[c.row]?.action.is_qadaa_eligible,
      ),
    [selectedCoordsList, visibleGridRows],
  );
  const selectedHasPercentageEligible = useMemo(
    () =>
      selectedCoordsList.some(
        (c) => visibleGridRows[c.row]?.action.supports_percentage,
      ),
    [selectedCoordsList, visibleGridRows],
  );

  const crosshairCoord = useMemo(() => {
    if (!focusedCell || visibleGridRows.length === 0 || weekDates.length === 0) {
      return null;
    }
    const clampedRow = Math.min(
      Math.max(0, focusedCell.row),
      visibleGridRows.length - 1,
    );
    const clampedCol = Math.min(
      Math.max(0, focusedCell.col),
      weekDates.length - 1,
    );
    return {
      row: clampedRow,
      col: clampedCol,
      side: visibleGridRows[clampedRow]?.side,
    };
  }, [focusedCell, visibleGridRows, weekDates.length]);

  const fillPreviewRect = useMemo(() => getFillPreviewRect(fillDrag), [fillDrag]);

  const todayWindowsByPeriodId = useMemo(() => {
    if (!settings || !todayIslamicDate) {
      return new Map<string, ResolvedPeriodWindow>();
    }
    const resolved = resolvePeriodWindowsForDay(
      todayIslamicDate,
      periods as Period[],
      settings,
      nowMs,
    );
    return new Map(resolved.map((w) => [w.periodId, w]));
  }, [nowMs, periods, settings, todayIslamicDate]);

  const livePeriodIds = useMemo(() => {
    const set = new Set<string>();
    for (const w of activeWindowResolution?.activeWindows ?? []) {
      set.add(w.periodId);
    }
    return set;
  }, [activeWindowResolution]);

  const showHijriDate = settings?.show_hijri_date !== false;
  const whiteDaysByIso = useMemo(() => {
    const map = new Map<string, HijriDateParts>();
    if (!showHijriDate) return map;
    for (const iso of weekDates) {
      const parts = getHijriDateParts(iso);
      if (parts?.isWhiteDay) {
        map.set(iso, parts);
      }
    }
    return map;
  }, [showHijriDate, weekDates]);

  useEffect(() => {
    if (!todayIslamicDate || weekDates.length === 0 || !isOnline) return;
    const from = weekDates[0]!;
    const to = weekDates[weekDates.length - 1]!;
    const rangeKey = `${from}..${to}`;
    if (
      diffDaysIso(from, todayIslamicDate) > 80 &&
      !fetchedRangesRef.current.has(rangeKey)
    ) {
      fetchedRangesRef.current.add(rangeKey);
      setLoadingWeekRange(true);
      void fetchLogsRange(from, to)
        .catch(() => {
          fetchedRangesRef.current.delete(rangeKey);
          onActionFeedback?.(
            'تعذر تحميل سجلات هذا الأسبوع القديم — تحقق من الاتصال وأعد المحاولة.',
          );
        })
        .finally(() => {
          setLoadingWeekRange(false);
        });
    }
  }, [fetchLogsRange, isOnline, onActionFeedback, todayIslamicDate, weekDates]);

  return {
    loadingWeekRange,
    effectiveAnchor,
    showNormalDayBadge,
    weekDates,
    effectiveBulkDate,
    effectiveShortcuts,
    isCtrlYBoundElsewhere,
    periodsById,
    targetVersionsById,
    activeGroups,
    actionsByPeriodId,
    allStandardGroupIds,
    standardDndItems,
    visibleGridRows,
    rowIndexByActionId,
    rightRowCount,
    todayColIdx,
    effectiveFocusedCell,
    selectedRect,
    selectedCoordSet,
    selectedCoordsList,
    selectedCellCount,
    isContiguousMultiSelected,
    selectedHasQadaaEligible,
    selectedHasPercentageEligible,
    crosshairCoord,
    fillPreviewRect,
    todayWindowsByPeriodId,
    livePeriodIds,
    whiteDaysByIso,
  };
}

export function useWeekJumpTodayEffects(params: {
  todayIslamicDate: string | null;
  todayColIdx: number;
  weekDates: readonly string[];
  effectiveFocusedRow: number | undefined;
  pendingJumpTodayFocusRef: React.MutableRefObject<boolean>;
  navigateWeek: (nextAnchor: string) => void;
  restoreFocusToGrid: (coord?: GridCoord | null) => void;
}): void {
  const {
    todayIslamicDate,
    todayColIdx,
    weekDates,
    effectiveFocusedRow,
    pendingJumpTodayFocusRef,
    navigateWeek,
    restoreFocusToGrid,
  } = params;

  useEffect(() => {
    const onJumpToday = () => {
      if (!todayIslamicDate) return;
      if (weekDates.includes(todayIslamicDate)) {
        restoreFocusToGrid({
          row: effectiveFocusedRow ?? 0,
          col: todayColIdx,
        });
      } else {
        pendingJumpTodayFocusRef.current = true;
        navigateWeek(todayIslamicDate);
      }
    };
    window.addEventListener('mohasba:jump-today', onJumpToday);
    return () => window.removeEventListener('mohasba:jump-today', onJumpToday);
  }, [
    effectiveFocusedRow,
    navigateWeek,
    pendingJumpTodayFocusRef,
    restoreFocusToGrid,
    todayColIdx,
    todayIslamicDate,
    weekDates,
  ]);

  useEffect(() => {
    if (!pendingJumpTodayFocusRef.current || !todayIslamicDate) return;
    const idx = weekDates.indexOf(todayIslamicDate);
    if (idx < 0) return;
    pendingJumpTodayFocusRef.current = false;
    restoreFocusToGrid({
      row: effectiveFocusedRow ?? 0,
      col: idx,
    });
  }, [
    effectiveFocusedRow,
    pendingJumpTodayFocusRef,
    restoreFocusToGrid,
    todayIslamicDate,
    weekDates,
  ]);
}
