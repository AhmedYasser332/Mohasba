import { describe, expect, it } from 'vitest';
import {
  getOrderedPeriodIdsForDate,
  resolveNowSwipeNavigation,
} from '@/client/utils/now-swipe';
import { DAILY_WRAPUP_TAB_ID } from '@/domain';
import { buildStarterPack } from '@/domain/starter-pack';

describe('resolveNowSwipeNavigation (RTL book swipe across periods & days)', () => {
  const { periods } = buildStarterPack('2026-11-01');
  const timeIds = periods
    .filter((p) => p.side === 'TIME_BOUND')
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((p) => p.id);
  const dailyIds = periods
    .filter((p) => p.side === 'DAILY_GROUP')
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((p) => p.id);
  const allTabIds = [...timeIds, DAILY_WRAPUP_TAB_ID, ...dailyIds];

  it('orders DAILY_WRAPUP_TAB_ID between TIME_BOUND periods and DAILY_GROUP tabs when daily groups exist', () => {
    expect(getOrderedPeriodIdsForDate(periods, '2026-11-29')).toEqual(
      allTabIds,
    );

    const timeOnly = periods.filter((p) => p.side === 'TIME_BOUND');
    expect(getOrderedPeriodIdsForDate(timeOnly, '2026-11-29')).toEqual(timeIds);
  });

  it('moves forward from last TIME_BOUND period directly to DAILY_WRAPUP_TAB_ID and then to first DAILY_GROUP', () => {
    const toWrapUp = resolveNowSwipeNavigation({
      selectedDate: '2026-11-29',
      currentTabId: timeIds[timeIds.length - 1]!,
      orderedTabIds: allTabIds,
      periods,
      direction: 'next',
      fullDayMode: false,
    });

    expect(toWrapUp).toEqual({
      date: '2026-11-29',
      periodId: DAILY_WRAPUP_TAB_ID,
      crossedDay: false,
    });

    const toFirstDaily = resolveNowSwipeNavigation({
      selectedDate: '2026-11-29',
      currentTabId: DAILY_WRAPUP_TAB_ID,
      orderedTabIds: allTabIds,
      periods,
      direction: 'next',
      fullDayMode: false,
    });

    expect(toFirstDaily).toEqual({
      date: '2026-11-29',
      periodId: dailyIds[0],
      crossedDay: false,
    });
  });

  it('moves backward from DAILY_WRAPUP_TAB_ID to last TIME_BOUND period', () => {
    const res = resolveNowSwipeNavigation({
      selectedDate: '2026-11-29',
      currentTabId: DAILY_WRAPUP_TAB_ID,
      orderedTabIds: allTabIds,
      periods,
      direction: 'prev',
      fullDayMode: false,
    });

    expect(res).toEqual({
      date: '2026-11-29',
      periodId: timeIds[timeIds.length - 1],
      crossedDay: false,
    });
  });

  it('crosses from last tab to tomorrow first tab on next swipe', () => {
    const res = resolveNowSwipeNavigation({
      selectedDate: '2026-11-29',
      currentTabId: dailyIds[dailyIds.length - 1]!,
      orderedTabIds: allTabIds,
      periods,
      direction: 'next',
      fullDayMode: false,
    });

    expect(res).toEqual({
      date: '2026-11-30',
      periodId: timeIds[0],
      crossedDay: true,
    });
  });

  it('crosses from first tab to yesterday last tab on prev swipe', () => {
    const res = resolveNowSwipeNavigation({
      selectedDate: '2026-11-29',
      currentTabId: timeIds[0]!,
      orderedTabIds: allTabIds,
      periods,
      direction: 'prev',
      fullDayMode: false,
    });

    expect(res).toEqual({
      date: '2026-11-28',
      periodId: dailyIds[dailyIds.length - 1],
      crossedDay: true,
    });
  });

  it('switches directly between days in Full-Day mode', () => {
    expect(
      resolveNowSwipeNavigation({
        selectedDate: '2026-11-29',
        currentTabId: null,
        orderedTabIds: allTabIds,
        periods,
        direction: 'next',
        fullDayMode: true,
      }),
    ).toEqual({
      date: '2026-11-30',
      periodId: null,
      crossedDay: true,
    });

    expect(
      resolveNowSwipeNavigation({
        selectedDate: '2026-11-29',
        currentTabId: null,
        orderedTabIds: allTabIds,
        periods,
        direction: 'prev',
        fullDayMode: true,
      }),
    ).toEqual({
      date: '2026-11-28',
      periodId: null,
      crossedDay: true,
    });
  });
});
