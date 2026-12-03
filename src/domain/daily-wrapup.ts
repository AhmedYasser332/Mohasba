import {
  getActionBoundPeriodIds,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from './lifecycle';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
} from './types';

export const DAILY_WRAPUP_TAB_ID = '__daily_wrapup__' as const;

export type DailyGroupLogsInput =
  | readonly DailyLog[]
  | ReadonlyMap<string, DailyLog>;

export interface DailyGroupWrapUpItem {
  action: Action;
  log: DailyLog | null;
  isLogged: boolean;
  isBoundToTimePeriod: boolean;
}

export interface DailyGroupWrapUpGroup {
  period: Period;
  items: DailyGroupWrapUpItem[];
  loggedCount: number;
  remainingCount: number;
  totalCount: number;
}

export interface DailyGroupWrapUpSummary {
  dateIso: string;
  groups: DailyGroupWrapUpGroup[];
  loggedCount: number;
  remainingCount: number;
  totalCount: number;
  unboundRemainingCount: number;
  isAllLogged: boolean;
}

function toLogsMap(logs: DailyGroupLogsInput): ReadonlyMap<string, DailyLog> {
  if ('get' in logs && typeof logs.get === 'function') {
    return logs;
  }
  const map = new Map<string, DailyLog>();
  for (const log of logs as readonly DailyLog[]) {
    map.set(makeCellKey(log.action_id, log.log_date), log);
  }
  return map;
}

/**
 * Summarizes all active `DAILY_GROUP` periods and their enabled actions for `dateIso`.
 * Ordered by period `sort_order`, then action `sort_order`.
 */
export function getDailyGroupWrapUpSummary(params: {
  actions: readonly Action[];
  periods: readonly Period[];
  logs: DailyGroupLogsInput;
  dateIso: string;
}): DailyGroupWrapUpSummary {
  const { actions, periods, logs, dateIso } = params;
  const logsByKey = toLogsMap(logs);

  const activeTimePeriodIdSet = new Set(
    periods
      .filter(
        (period) =>
          period.side === 'TIME_BOUND' && isPeriodActiveOnDate(period, dateIso),
      )
      .map((period) => period.id),
  );

  const activeDailyPeriods = periods
    .filter(
      (period) =>
        period.side === 'DAILY_GROUP' && isPeriodActiveOnDate(period, dateIso),
    )
    .sort(
      (a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title),
    );

  const activeActionsByPeriodId = new Map<string, Action[]>();
  for (const action of actions) {
    if (!isActionActiveOnDate(action, dateIso)) continue;
    const list = activeActionsByPeriodId.get(action.period_id);
    if (list) {
      list.push(action);
    } else {
      activeActionsByPeriodId.set(action.period_id, [action]);
    }
  }

  const groups: DailyGroupWrapUpGroup[] = [];
  let totalLogged = 0;
  let totalRemaining = 0;
  let totalCount = 0;
  let unboundRemainingCount = 0;

  for (const period of activeDailyPeriods) {
    const candidates = (activeActionsByPeriodId.get(period.id) ?? []).sort(
      (a, b) => a.sort_order - b.sort_order || a.title.localeCompare(b.title),
    );

    const items: DailyGroupWrapUpItem[] = [];
    let groupLogged = 0;
    let groupRemaining = 0;

    for (const action of candidates) {
      const log = logsByKey.get(makeCellKey(action.id, dateIso)) ?? null;
      const availability = resolveCellAvailability(action, log, dateIso);
      if (!availability.isActive || !availability.isEnabled) {
        continue;
      }

      const isLogged = log?.status != null;
      const isBoundToTimePeriod = getActionBoundPeriodIds(action).some((pid) =>
        activeTimePeriodIdSet.has(pid),
      );

      items.push({
        action,
        log,
        isLogged,
        isBoundToTimePeriod,
      });

      if (isLogged) {
        groupLogged += 1;
      } else {
        groupRemaining += 1;
        if (!isBoundToTimePeriod) {
          unboundRemainingCount += 1;
        }
      }
    }

    if (items.length === 0) {
      continue;
    }

    totalLogged += groupLogged;
    totalRemaining += groupRemaining;
    totalCount += items.length;

    groups.push({
      period,
      items,
      loggedCount: groupLogged,
      remainingCount: groupRemaining,
      totalCount: items.length,
    });
  }

  return {
    dateIso,
    groups,
    loggedCount: totalLogged,
    remainingCount: totalRemaining,
    totalCount,
    unboundRemainingCount,
    isAllLogged: totalCount > 0 && totalRemaining === 0,
  };
}

/**
 * Counts unlogged enabled actions across active `DAILY_GROUP` periods on `dateIso`.
 * Defaults to counting all unlogged `DAILY_GROUP` actions (`unboundOnly = false`) so
 * nothing in daily groups gets missed; set `unboundOnly = true` to count only unbound items,
 * and pass `excludeActionIds` to avoid double-counting items already surfaced in catch-up.
 */
export function countUnloggedDailyGroupActions(params: {
  actions: readonly Action[];
  periods: readonly Period[];
  logs: DailyGroupLogsInput;
  dateIso: string;
  unboundOnly?: boolean;
  excludeActionIds?: ReadonlySet<string>;
}): number {
  const summary = getDailyGroupWrapUpSummary(params);
  let count = 0;
  for (const group of summary.groups) {
    for (const item of group.items) {
      if (item.isLogged) continue;
      if (params.unboundOnly && item.isBoundToTimePeriod) continue;
      if (params.excludeActionIds?.has(item.action.id)) continue;
      count += 1;
    }
  }
  return count;
}
