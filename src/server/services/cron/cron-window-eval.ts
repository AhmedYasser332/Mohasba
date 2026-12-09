import {
  DAILY_WRAPUP_TAB_ID,
  countUnloggedDailyGroupActions,
} from '@/domain/daily-wrapup';
import {
  getActionBoundPeriodIds,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '@/domain/lifecycle';
import type { ResolvedPeriodWindow } from '@/domain/prayer-engine';
import { get48hCatchUpItems } from '@/domain/qadaa';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '@/domain/types';

export function hasUnloggedItemForDueWindow(params: {
  window: ResolvedPeriodWindow;
  windows3Day: ResolvedPeriodWindow[];
  periods: Period[];
  periodsById: ReadonlyMap<string, Period>;
  actions: Action[];
  logsByKey: ReadonlyMap<string, DailyLog>;
  settings: AppSettings;
}): boolean {
  const {
    window: w,
    windows3Day,
    periods,
    periodsById,
    actions,
    logsByKey,
    settings,
  } = params;

  const windowsForDate = new Map(
    windows3Day
      .filter((win) => win.islamicDate === w.islamicDate)
      .map((win) => [win.periodId, win]),
  );
  const sortedActiveTimePeriodIds = periods
    .filter(
      (p) => p.side === 'TIME_BOUND' && isPeriodActiveOnDate(p, w.islamicDate),
    )
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((p) => p.id);

  return actions.some((action) => {
    const parentPeriod = periodsById.get(action.period_id);
    if (!parentPeriod || !isPeriodActiveOnDate(parentPeriod, w.islamicDate)) {
      return false;
    }
    let belongsToPeriod = action.period_id === w.periodId;
    if (!belongsToPeriod) {
      const boundIds = getActionBoundPeriodIds(action).filter((id) =>
        sortedActiveTimePeriodIds.includes(id),
      );
      if (boundIds.includes(w.periodId)) {
        if (settings.ntfy_multi_bound_last_only && boundIds.length >= 2) {
          const orderedBounds = sortedActiveTimePeriodIds.filter((id) =>
            boundIds.includes(id),
          );
          let lastBoundId = orderedBounds[orderedBounds.length - 1];
          let latestEnd = -Infinity;
          for (const bid of orderedBounds) {
            const win = windowsForDate.get(bid);
            if (win && win.endInstant >= latestEnd) {
              latestEnd = win.endInstant;
              lastBoundId = bid;
            }
          }
          belongsToPeriod = lastBoundId === w.periodId;
        } else {
          belongsToPeriod = true;
        }
      }
    }
    if (!belongsToPeriod) return false;
    if (!isActionActiveOnDate(action, w.islamicDate)) return false;
    const log = logsByKey.get(makeCellKey(action.id, w.islamicDate));
    if (log?.status != null) return false;
    const avail = resolveCellAvailability(action, log, w.islamicDate);
    return avail.isActive && avail.isEnabled;
  });
}

export function buildNightlyDigestNotification(params: {
  actions: Action[];
  periods: Period[];
  targetVersions: TargetVersion[];
  logs: DailyLog[];
  settings: AppSettings;
  todayIslamicDate: string;
  nowMs: number;
}): { body: string; relativeUrl: string } | null {
  const {
    actions,
    periods,
    targetVersions,
    logs,
    settings,
    todayIslamicDate,
    nowMs,
  } = params;

  const catchUp = get48hCatchUpItems({
    actions,
    periods,
    targetVersions,
    logs,
    settings,
    now: nowMs,
  });
  const todayCatchUpActionIds = new Set(
    catchUp
      .filter((item) => item.logDate === todayIslamicDate)
      .map((item) => item.action.id),
  );
  const unloggedDailyCount = countUnloggedDailyGroupActions({
    actions,
    periods,
    logs,
    dateIso: todayIslamicDate,
    excludeActionIds: todayCatchUpActionIds,
  });

  if (catchUp.length === 0 && unloggedDailyCount === 0) {
    return null;
  }

  if (unloggedDailyCount > 0 && catchUp.length > 0) {
    return {
      body: `متبقي ${unloggedDailyCount} أعمال يومية مرنة اليوم و ${catchUp.length} عناصر استدراك — راجع ختام اليوم.`,
      relativeUrl: `/?view=now&period=${encodeURIComponent(DAILY_WRAPUP_TAB_ID)}&date=${encodeURIComponent(todayIslamicDate)}`,
    };
  }
  if (unloggedDailyCount > 0) {
    return {
      body: `متبقي ${unloggedDailyCount} أعمال يومية مرنة غير مسجّلة اليوم — افتح ختام اليوم لإتمامها.`,
      relativeUrl: `/?view=now&period=${encodeURIComponent(DAILY_WRAPUP_TAB_ID)}&date=${encodeURIComponent(todayIslamicDate)}`,
    };
  }
  return {
    body: `يوجد ${catchUp.length} عناصر منتهية غير مسجّلة في آخر 48 ساعة — راجع الاستدراك متى تيسر.`,
    relativeUrl: '/?view=qadaa&tab=catchup',
  };
}
