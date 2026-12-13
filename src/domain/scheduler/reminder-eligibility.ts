import {
  DAILY_WRAPUP_TAB_ID,
  countUnloggedDailyGroupActions,
} from '../daily-wrapup';
import {
  getActionBoundPeriodIds,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '../lifecycle';
import type { ResolvedPeriodWindow } from '../prayer-engine';
import { get48hCatchUpItems } from '../qadaa';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '../types';

/**
 * Single source of truth for period-reminder unlogged eligibility, shared by BOTH
 * server cron (`cron-window-eval.ts`) and offline native scheduler (`snapshot-builder.ts`).
 */
export function hasUnloggedItemForDueWindow(params: {
  window: ResolvedPeriodWindow;
  windowsForDate: ReadonlyMap<string, ResolvedPeriodWindow>;
  periods: readonly Period[];
  periodsById: ReadonlyMap<string, Period>;
  actions: readonly Action[];
  logsByKey: ReadonlyMap<string, DailyLog>;
  settings: Pick<AppSettings, 'ntfy_multi_bound_last_only'>;
}): boolean {
  const {
    window: w,
    windowsForDate,
    periods,
    periodsById,
    actions,
    logsByKey,
    settings,
  } = params;

  const targetPeriod = periodsById.get(w.periodId);
  if (!targetPeriod || !isPeriodActiveOnDate(targetPeriod, w.islamicDate)) {
    return false;
  }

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

    const log = logsByKey.get(makeCellKey(action.id, w.islamicDate)) ?? null;
    if (log?.status != null) return false;

    const avail = resolveCellAvailability(action, log, w.islamicDate);
    return avail.isActive && avail.isEnabled;
  });
}

export function hasAnyUnloggedActiveActionForDay(params: {
  islamicDate: string;
  periodsById: ReadonlyMap<string, Period>;
  actions: readonly Action[];
  logsByKey: ReadonlyMap<string, DailyLog>;
}): boolean {
  const { islamicDate, periodsById, actions, logsByKey } = params;
  for (const action of actions) {
    const parentPeriod = periodsById.get(action.period_id);
    if (!parentPeriod || !isPeriodActiveOnDate(parentPeriod, islamicDate)) {
      continue;
    }
    if (!isActionActiveOnDate(action, islamicDate)) {
      continue;
    }
    const log = logsByKey.get(makeCellKey(action.id, islamicDate)) ?? null;
    const avail = resolveCellAvailability(action, log, islamicDate);
    if (!avail.isActive || !avail.isEnabled) {
      continue;
    }
    if (log?.status == null) {
      return true;
    }
  }
  return false;
}

/**
 * Single source of truth for Nightly Digest eligibility, body text, and deep link,
 * shared by BOTH server cron (`cron-window-eval.ts`) and offline native scheduler.
 */
export function buildNightlyDigestNotificationDomain(params: {
  actions: readonly Action[];
  periods: readonly Period[];
  targetVersions: readonly TargetVersion[];
  logs: readonly DailyLog[];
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
