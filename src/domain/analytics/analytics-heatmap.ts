import {
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '../lifecycle';
import { addDaysIso } from '../prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
} from '../types';
import { scoreLoggedCell } from '../analytics';

export type HeatmapScope =
  | { kind: 'all' }
  | { kind: 'period'; periodId: string }
  | { kind: 'action'; actionId: string };

export interface HeatmapDayCell {
  isoDate: string;
  /** 0 = no logged activity, 1 = <50%, 2 = 50-74%, 3 = 75-89%, 4 = >=90% */
  level: 0 | 1 | 2 | 3 | 4;
  rate: number | null;
  loggedCount: number;
  doneCount: number;
  qadaaCount: number;
  missedCount: number;
  disabledCount: number;
  eligibleCount: number;
  isFullyExcused: boolean;
}

export interface ActivityHeatmapResult {
  fromIso: string;
  toIso: string;
  days: HeatmapDayCell[];
  loggedDaysCount: number;
  averageRate: number | null;
}

function rateToLevel(rate: number | null): 0 | 1 | 2 | 3 | 4 {
  if (rate === null) return 0;
  const pct = rate * 100;
  if (pct >= 90) return 4;
  if (pct >= 75) return 3;
  if (pct >= 50) return 2;
  return 1;
}

/**
 * Computes a calm 30-90+ day activity intensity matrix respecting availability overrides,
 * disabled days, and period/action active_from..archived_at bounds.
 */
export function computeActivityHeatmap(params: {
  periods: readonly Period[];
  actions: readonly Action[];
  logs: readonly DailyLog[];
  todayIso: string;
  daysCount: number;
  scope?: HeatmapScope;
}): ActivityHeatmapResult {
  const {
    periods,
    actions,
    logs,
    todayIso,
    daysCount,
    scope = { kind: 'all' },
  } = params;

  const safeDays = Math.max(7, Math.min(366, Math.trunc(daysCount)));
  const fromIso = addDaysIso(todayIso, -(safeDays - 1));
  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const logsByKey = new Map(
    logs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
  );

  const scopedActions = actions.filter((a) => {
    if (scope.kind === 'period') return a.period_id === scope.periodId;
    if (scope.kind === 'action') return a.id === scope.actionId;
    return true;
  });

  const days: HeatmapDayCell[] = [];
  let totalScoreSum = 0;
  let totalLoggedSum = 0;
  let loggedDaysCount = 0;

  for (let i = 0; i < safeDays; i += 1) {
    const isoDate = addDaysIso(fromIso, i);
    let score = 0;
    let loggedCount = 0;
    let doneCount = 0;
    let qadaaCount = 0;
    let missedCount = 0;
    let disabledCount = 0;
    let eligibleCount = 0;

    for (const action of scopedActions) {
      const period = periodsById.get(action.period_id);
      if (period && !isPeriodActiveOnDate(period, isoDate)) continue;
      if (!isActionActiveOnDate(action, isoDate)) continue;

      const log = logsByKey.get(makeCellKey(action.id, isoDate));
      const avail = resolveCellAvailability(action, log, isoDate);
      if (!avail.isEnabled) {
        disabledCount += 1;
        continue;
      }
      eligibleCount += 1;

      const cellScore = scoreLoggedCell(log);
      if (cellScore === null) continue;

      score += cellScore;
      loggedCount += 1;
      if (log?.status === 'DONE') doneCount += 1;
      else if (log?.status === 'QADAA_DONE') qadaaCount += 1;
      else if (log?.status === 'MISSED') missedCount += 1;
    }

    const rate = loggedCount > 0 ? score / loggedCount : null;
    if (loggedCount > 0) {
      totalScoreSum += score;
      totalLoggedSum += loggedCount;
      loggedDaysCount += 1;
    }

    days.push({
      isoDate,
      level: rateToLevel(rate),
      rate,
      loggedCount,
      doneCount,
      qadaaCount,
      missedCount,
      disabledCount,
      eligibleCount,
      isFullyExcused: eligibleCount === 0 && disabledCount > 0,
    });
  }

  return {
    fromIso,
    toIso: todayIso,
    days,
    loggedDaysCount,
    averageRate: totalLoggedSum > 0 ? totalScoreSum / totalLoggedSum : null,
  };
}
