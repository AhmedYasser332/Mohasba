import {
  DAILY_WRAPUP_TAB_ID,
  addDaysIso,
  isPeriodArchivedOnDate,
  type Period,
} from '@/domain';

export type SwipeDirection = 'next' | 'prev';

export interface NowSwipeTarget {
  date: string;
  periodId: string | null;
  crossedDay: boolean;
}

export function getOrderedPeriodIdsForDate(
  periods: readonly Period[],
  isoDate: string,
): string[] {
  const timeBound = periods
    .filter((p) => p.side === 'TIME_BOUND' && !isPeriodArchivedOnDate(p, isoDate))
    .sort((a, b) => a.sort_order - b.sort_order);
  const dailyGroups = periods
    .filter(
      (p) => p.side === 'DAILY_GROUP' && !isPeriodArchivedOnDate(p, isoDate),
    )
    .sort((a, b) => a.sort_order - b.sort_order);
  return [
    ...timeBound.map((p) => p.id),
    ...(dailyGroups.length > 0 ? [DAILY_WRAPUP_TAB_ID] : []),
    ...dailyGroups.map((g) => g.id),
  ];
}

/**
 * Resolves horizontal swipe navigation in NowView (Arabic RTL book direction):
 * - `next` (swipe right →): next tab, or at the last tab crosses to tomorrow's FIRST tab.
 * - `prev` (swipe left ←): previous tab, or at the first tab crosses to yesterday's LAST tab.
 * - In Full-Day mode, crosses directly between days.
 */
export function resolveNowSwipeNavigation(params: {
  selectedDate: string;
  currentTabId: string | null;
  orderedTabIds: readonly (string | null)[];
  periods: readonly Period[];
  direction: SwipeDirection;
  fullDayMode: boolean;
}): NowSwipeTarget | null {
  const {
    selectedDate,
    currentTabId,
    orderedTabIds,
    periods,
    direction,
    fullDayMode,
  } = params;

  if (fullDayMode) {
    return {
      date: addDaysIso(selectedDate, direction === 'next' ? 1 : -1),
      periodId: null,
      crossedDay: true,
    };
  }

  if (orderedTabIds.length === 0) return null;

  const foundIndex = orderedTabIds.indexOf(currentTabId);
  const currentIndex = foundIndex >= 0 ? foundIndex : 0;

  if (direction === 'next') {
    if (currentIndex < orderedTabIds.length - 1) {
      return {
        date: selectedDate,
        periodId: orderedTabIds[currentIndex + 1] ?? null,
        crossedDay: false,
      };
    }
    const nextDate = addDaysIso(selectedDate, 1);
    const nextDayPeriods = getOrderedPeriodIdsForDate(periods, nextDate);
    return {
      date: nextDate,
      periodId: nextDayPeriods[0] ?? null,
      crossedDay: true,
    };
  }

  // direction === 'prev'
  if (currentIndex > 0) {
    return {
      date: selectedDate,
      periodId: orderedTabIds[currentIndex - 1] ?? null,
      crossedDay: false,
    };
  }
  const prevDate = addDaysIso(selectedDate, -1);
  const prevDayPeriods = getOrderedPeriodIdsForDate(periods, prevDate);
  return {
    date: prevDate,
    periodId: prevDayPeriods[prevDayPeriods.length - 1] ?? null,
    crossedDay: true,
  };
}
