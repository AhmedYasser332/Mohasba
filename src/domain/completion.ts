import {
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

export type CompletionLogRecord = Pick<
  DailyLog,
  'action_id' | 'log_date' | 'availability_override' | 'status'
>;

function isLogCompleted(log: CompletionLogRecord | undefined): boolean {
  return log?.status === 'DONE' || log?.status === 'QADAA_DONE';
}

function getActiveEnabledActionsForPeriodOnDate(
  periodId: string,
  logDate: string,
  actions: readonly Action[],
  periodsById: ReadonlyMap<string, Period>,
  logsByKey: ReadonlyMap<string, CompletionLogRecord>,
): Action[] {
  const period = periodsById.get(periodId);
  if (!period || !isPeriodActiveOnDate(period, logDate)) return [];

  const result: Action[] = [];
  for (const action of actions) {
    if (action.period_id !== periodId) continue;
    if (!isActionActiveOnDate(action, logDate)) continue;
    const log = logsByKey.get(makeCellKey(action.id, logDate));
    const avail = resolveCellAvailability(action, log, logDate);
    if (!avail.isEnabled) continue;
    result.push(action);
  }
  return result;
}

export function isPeriodCompletedForDate(params: {
  periodId: string;
  logDate: string;
  actions: readonly Action[];
  periodsById: ReadonlyMap<string, Period>;
  logsByKey: ReadonlyMap<string, CompletionLogRecord>;
}): boolean {
  const enabled = getActiveEnabledActionsForPeriodOnDate(
    params.periodId,
    params.logDate,
    params.actions,
    params.periodsById,
    params.logsByKey,
  );
  if (enabled.length === 0) return false;
  return enabled.every((action) =>
    isLogCompleted(params.logsByKey.get(makeCellKey(action.id, params.logDate))),
  );
}

export function isDayCompletedForDate(params: {
  logDate: string;
  actions: readonly Action[];
  periodsById: ReadonlyMap<string, Period>;
  logsByKey: ReadonlyMap<string, CompletionLogRecord>;
}): boolean {
  let enabledCount = 0;
  for (const action of params.actions) {
    if (!isActionActiveOnDate(action, params.logDate)) continue;
    const period = params.periodsById.get(action.period_id);
    if (!period || !isPeriodActiveOnDate(period, params.logDate)) continue;
    const log = params.logsByKey.get(makeCellKey(action.id, params.logDate));
    const avail = resolveCellAvailability(action, log, params.logDate);
    if (!avail.isEnabled) continue;
    enabledCount += 1;
    if (!isLogCompleted(log)) return false;
  }
  return enabledCount > 0;
}

export function isWeekCompletedForDates(params: {
  weekDates: readonly string[];
  actions: readonly Action[];
  periodsById: ReadonlyMap<string, Period>;
  logsByKey: ReadonlyMap<string, CompletionLogRecord>;
}): boolean {
  if (params.weekDates.length === 0) return false;
  let totalEnabled = 0;
  for (const d of params.weekDates) {
    for (const action of params.actions) {
      if (!isActionActiveOnDate(action, d)) continue;
      const period = params.periodsById.get(action.period_id);
      if (!period || !isPeriodActiveOnDate(period, d)) continue;
      const log = params.logsByKey.get(makeCellKey(action.id, d));
      const avail = resolveCellAvailability(action, log, d);
      if (!avail.isEnabled) continue;
      totalEnabled += 1;
      if (!isLogCompleted(log)) return false;
    }
  }
  return totalEnabled > 0;
}

export interface CompletionMilestoneEvent {
  tier: 'week' | 'day' | 'period' | 'action';
  dedupeKey?: string;
  periodTitle?: string;
  logDate?: string;
}

/**
 * Pure transition detector: returns the single highest newly-crossed milestone
 * (`week` > `day` > `period` > `action`) caused by applying `nextLogs` over `prevLogsByKey`.
 */
export function detectNewlyCompletedMilestone(params: {
  mutatedCells: readonly { actionId: string; logDate: string }[];
  weekDates: readonly string[];
  actions: readonly Action[];
  periods: readonly Period[];
  prevLogsByKey: ReadonlyMap<string, CompletionLogRecord>;
  nextLogsByKey: ReadonlyMap<string, CompletionLogRecord>;
}): CompletionMilestoneEvent | null {
  const { mutatedCells, weekDates, actions, periods, prevLogsByKey, nextLogsByKey } =
    params;
  if (mutatedCells.length === 0) return null;

  let anyNewlyDone = false;
  const touchedDates = new Set<string>();
  const touchedPeriodDatePairs = new Map<string, { periodId: string; logDate: string }>();
  const actionsById = new Map(actions.map((a) => [a.id, a]));
  const periodsById = new Map(periods.map((p) => [p.id, p]));

  for (const cell of mutatedCells) {
    const key = makeCellKey(cell.actionId, cell.logDate);
    const wasDone = isLogCompleted(prevLogsByKey.get(key));
    const isNowDone = isLogCompleted(nextLogsByKey.get(key));
    if (!wasDone && isNowDone) {
      anyNewlyDone = true;
      touchedDates.add(cell.logDate);
      const act = actionsById.get(cell.actionId);
      if (act) {
        touchedPeriodDatePairs.set(`${act.period_id}:${cell.logDate}`, {
          periodId: act.period_id,
          logDate: cell.logDate,
        });
      }
    }
  }

  if (!anyNewlyDone) return null;

  // Highest tier: Week Complete
  if (
    weekDates.length >= 7 &&
    Array.from(touchedDates).some((d) => weekDates.includes(d))
  ) {
    const wasWeekDone = isWeekCompletedForDates({
      weekDates,
      actions,
      periodsById,
      logsByKey: prevLogsByKey,
    });
    const isWeekDone = isWeekCompletedForDates({
      weekDates,
      actions,
      periodsById,
      logsByKey: nextLogsByKey,
    });
    if (!wasWeekDone && isWeekDone) {
      return {
        tier: 'week',
        dedupeKey: `week:${weekDates[0]}`,
      };
    }
  }

  // Tier 3: Day Complete
  for (const logDate of touchedDates) {
    const wasDayDone = isDayCompletedForDate({
      logDate,
      actions,
      periodsById,
      logsByKey: prevLogsByKey,
    });
    const isDayDone = isDayCompletedForDate({
      logDate,
      actions,
      periodsById,
      logsByKey: nextLogsByKey,
    });
    if (!wasDayDone && isDayDone) {
      return {
        tier: 'day',
        dedupeKey: `day:${logDate}`,
        logDate,
      };
    }
  }

  // Tier 2: Period Complete (suppress fanfare for trivial 1-item periods, NEW-11)
  for (const pair of touchedPeriodDatePairs.values()) {
    const enabledInPeriod = getActiveEnabledActionsForPeriodOnDate(
      pair.periodId,
      pair.logDate,
      actions,
      periodsById,
      nextLogsByKey,
    );
    if (enabledInPeriod.length < 2) {
      continue;
    }
    const wasPeriodDone = isPeriodCompletedForDate({
      periodId: pair.periodId,
      logDate: pair.logDate,
      actions,
      periodsById,
      logsByKey: prevLogsByKey,
    });
    const isPeriodDone = isPeriodCompletedForDate({
      periodId: pair.periodId,
      logDate: pair.logDate,
      actions,
      periodsById,
      logsByKey: nextLogsByKey,
    });
    if (!wasPeriodDone && isPeriodDone) {
      const period = periodsById.get(pair.periodId);
      return {
        tier: 'period',
        dedupeKey: `period:${pair.periodId}:${pair.logDate}`,
        periodTitle: period?.title,
        logDate: pair.logDate,
      };
    }
  }

  // Tier 1: Individual Action Done
  return { tier: 'action' };
}
