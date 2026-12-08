'use client';

import { useMemo } from 'react';
import {
  DAILY_WRAPUP_TAB_ID,
  getDailyGroupWrapUpSummary,
  getWeekDates,
  isActionArchivedOnDate,
  isPeriodArchivedOnDate,
  makeCellKey,
  resolveActionEffectiveBoundPeriodId,
  resolvePeriodWindowsForDay,
  type Action,
  type ActiveWindowResolution,
  type AppSettings,
  type Period,
  type ResolvedPeriodWindow,
  type TargetVersion,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import type { LiveOpenEntry } from './now-view-types';

interface UseNowViewModelArgs {
  settings: AppSettings | null;
  periods: Period[];
  actions: Action[];
  targetVersions: TargetVersion[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  nowMs: number;
  activeWindowResolution: ActiveWindowResolution | null;
  todayIslamicDate: string | null;
  selectedDate: string;
  selectedPeriodId: string | null;
  fullDayMode: boolean;
}

export function useNowViewModel({
  settings,
  periods,
  actions,
  targetVersions,
  logsByKey,
  nowMs,
  activeWindowResolution,
  todayIslamicDate,
  selectedDate,
  selectedPeriodId,
  fullDayMode,
}: UseNowViewModelArgs) {
  const periodsById = useMemo(
    () => new Map(periods.map((p) => [p.id, p])),
    [periods],
  );
  const targetVersionsById = useMemo(
    () => new Map(targetVersions.map((v) => [v.id, v])),
    [targetVersions],
  );

  const activeTimePeriods = useMemo(
    () =>
      periods
        .filter(
          (p) =>
            p.side === 'TIME_BOUND' && !isPeriodArchivedOnDate(p, selectedDate),
        )
        .sort((a, b) => a.sort_order - b.sort_order),
    [periods, selectedDate],
  );

  const activeDailyGroups = useMemo(
    () =>
      periods
        .filter(
          (p) =>
            p.side === 'DAILY_GROUP' && !isPeriodArchivedOnDate(p, selectedDate),
        )
        .sort((a, b) => a.sort_order - b.sort_order),
    [periods, selectedDate],
  );

  const dailyWrapUp = useMemo(
    () =>
      getDailyGroupWrapUpSummary({
        actions,
        periods,
        logs: logsByKey,
        dateIso: selectedDate,
      }),
    [actions, logsByKey, periods, selectedDate],
  );

  const liveOpenEntries = useMemo<LiveOpenEntry[]>(() => {
    const primaryWindowDate = activeWindowResolution?.primaryWindow?.islamicDate;
    const isLiveDate =
      selectedDate === todayIslamicDate ||
      (Boolean(primaryWindowDate) && selectedDate === primaryWindowDate);
    if (!activeWindowResolution || !todayIslamicDate || !isLiveDate) return [];
    const allOpen = activeWindowResolution.activeWindows;
    if (allOpen.length === 0) return [];
    const selectedDayMatches = allOpen.filter(
      (w) => w.islamicDate === selectedDate,
    );
    const pool = selectedDayMatches.length > 0 ? selectedDayMatches : allOpen;
    const windowByPeriodId = new Map<string, ResolvedPeriodWindow>();
    for (const w of pool) {
      if (!windowByPeriodId.has(w.periodId)) {
        windowByPeriodId.set(w.periodId, w);
      }
    }
    return activeTimePeriods
      .filter((p) => windowByPeriodId.has(p.id))
      .map((p) => ({ period: p, window: windowByPeriodId.get(p.id)! }));
  }, [
    activeTimePeriods,
    activeWindowResolution,
    selectedDate,
    todayIslamicDate,
  ]);

  const hasMultiLiveTab = liveOpenEntries.length > 1;
  const isMultiLiveView = hasMultiLiveTab && selectedPeriodId === null;
  const isDailyWrapUpView =
    !fullDayMode &&
    selectedPeriodId === DAILY_WRAPUP_TAB_ID &&
    activeDailyGroups.length > 0;

  const activePeriod: Period | null = useMemo(() => {
    const allActive = [...activeTimePeriods, ...activeDailyGroups];
    if (selectedPeriodId) {
      const matched = allActive.find((p) => p.id === selectedPeriodId);
      if (matched) return matched;
    }
    const primaryWindowDate = activeWindowResolution?.primaryWindow?.islamicDate;
    if (
      (selectedDate === todayIslamicDate ||
        (Boolean(primaryWindowDate) && selectedDate === primaryWindowDate)) &&
      activeWindowResolution?.primaryWindow
    ) {
      const liveMatch = activeTimePeriods.find(
        (p) => p.id === activeWindowResolution.primaryWindow?.periodId,
      );
      if (liveMatch) return liveMatch;
    }
    return activeTimePeriods[0] ?? activeDailyGroups[0] ?? null;
  }, [
    activeDailyGroups,
    activeTimePeriods,
    activeWindowResolution,
    selectedDate,
    selectedPeriodId,
    todayIslamicDate,
  ]);

  const weekDates = useMemo(() => {
    if (!settings) return [selectedDate];
    return getWeekDates(selectedDate, settings.week_start_day);
  }, [selectedDate, settings]);

  const dayWindowsByPeriodId = useMemo(() => {
    if (!settings) return new Map<string, ResolvedPeriodWindow>();
    const resolved = resolvePeriodWindowsForDay(
      selectedDate,
      periods,
      settings,
      nowMs,
      { includeInactive: true },
    );
    return new Map(resolved.map((w) => [w.periodId, w]));
  }, [nowMs, periods, selectedDate, settings]);

  const openLivePeriodIds = useMemo(() => {
    const set = new Set<string>();
    if (!activeWindowResolution) return set;
    for (const w of activeWindowResolution.activeWindows) {
      set.add(w.periodId);
    }
    return set;
  }, [activeWindowResolution]);

  const effectiveBoundPeriodByActionId = useMemo(() => {
    const map = new Map<string, string | null>();
    const isToday = Boolean(
      todayIslamicDate && selectedDate === todayIslamicDate,
    );
    const isPastDay = Boolean(
      todayIslamicDate && selectedDate < todayIslamicDate,
    );
    for (const action of actions) {
      if (isActionArchivedOnDate(action, selectedDate)) continue;
      const log = logsByKey.get(makeCellKey(action.id, selectedDate)) ?? null;
      map.set(
        action.id,
        resolveActionEffectiveBoundPeriodId({
          action,
          activeTimePeriods,
          windowLookup: dayWindowsByPeriodId,
          liveOpenPeriodIds: isToday ? openLivePeriodIds : undefined,
          log,
          isToday,
          isPastDay,
          nowMs,
        }),
      );
    }
    return map;
  }, [
    actions,
    activeTimePeriods,
    dayWindowsByPeriodId,
    logsByKey,
    nowMs,
    openLivePeriodIds,
    selectedDate,
    todayIslamicDate,
  ]);

  const orderedTabIds = useMemo<Array<string | null>>(
    () => [
      ...(hasMultiLiveTab ? [null] : []),
      ...activeTimePeriods.map((p) => p.id),
      ...(activeDailyGroups.length > 0 ? [DAILY_WRAPUP_TAB_ID] : []),
      ...activeDailyGroups.map((g) => g.id),
    ],
    [activeDailyGroups, activeTimePeriods, hasMultiLiveTab],
  );

  const isStaleDate = Boolean(
    todayIslamicDate && selectedDate && selectedDate !== todayIslamicDate,
  );

  return {
    periodsById,
    targetVersionsById,
    activeTimePeriods,
    activeDailyGroups,
    dailyWrapUp,
    liveOpenEntries,
    hasMultiLiveTab,
    isMultiLiveView,
    isDailyWrapUpView,
    activePeriod,
    weekDates,
    dayWindowsByPeriodId,
    openLivePeriodIds,
    effectiveBoundPeriodByActionId,
    orderedTabIds,
    isStaleDate,
  };
}
