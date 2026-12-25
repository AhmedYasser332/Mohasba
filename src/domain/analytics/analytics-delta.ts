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

export interface WindowDeltaSummary {
  currentRate: number | null;
  previousRate: number | null;
  /** Signed percentage-point delta (e.g. +0.06 = +6pp), null if either window has 0 logged cells. */
  deltaRate: number | null;
  currentLogged: number;
  previousLogged: number;
}

export interface AnalyticsDeltaResult {
  windowDays: number;
  overall: WindowDeltaSummary;
  timeBound: WindowDeltaSummary;
  dailyGroup: WindowDeltaSummary;
  byPeriodId: Record<string, WindowDeltaSummary>;
}

interface RawBucket {
  score: number;
  logged: number;
}

function summarizeBucketPair(cur: RawBucket, prev: RawBucket): WindowDeltaSummary {
  const currentRate = cur.logged > 0 ? cur.score / cur.logged : null;
  const previousRate = prev.logged > 0 ? prev.score / prev.logged : null;
  const deltaRate =
    currentRate !== null && previousRate !== null
      ? currentRate - previousRate
      : null;
  return {
    currentRate,
    previousRate,
    deltaRate,
    currentLogged: cur.logged,
    previousLogged: prev.logged,
  };
}

function accumulateWindow(params: {
  periodsById: ReadonlyMap<string, Period>;
  actions: readonly Action[];
  logsByKey: ReadonlyMap<string, DailyLog>;
  startIso: string;
  windowDays: number;
}): {
  overall: RawBucket;
  timeBound: RawBucket;
  dailyGroup: RawBucket;
  byPeriodId: Map<string, RawBucket>;
} {
  const { periodsById, actions, logsByKey, startIso, windowDays } = params;
  const overall: RawBucket = { score: 0, logged: 0 };
  const timeBound: RawBucket = { score: 0, logged: 0 };
  const dailyGroup: RawBucket = { score: 0, logged: 0 };
  const byPeriodId = new Map<string, RawBucket>();

  const dates: string[] = [];
  for (let i = 0; i < windowDays; i += 1) {
    dates.push(addDaysIso(startIso, i));
  }

  for (const action of actions) {
    const period = periodsById.get(action.period_id);
    if (!period) continue;
    let periodBucket = byPeriodId.get(period.id);
    if (!periodBucket) {
      periodBucket = { score: 0, logged: 0 };
      byPeriodId.set(period.id, periodBucket);
    }

    for (const isoDate of dates) {
      if (!isPeriodActiveOnDate(period, isoDate)) continue;
      if (!isActionActiveOnDate(action, isoDate)) continue;
      const log = logsByKey.get(makeCellKey(action.id, isoDate));
      const avail = resolveCellAvailability(action, log, isoDate);
      if (!avail.isEnabled) continue;

      const cellScore = scoreLoggedCell(log);
      if (cellScore === null) continue;

      overall.score += cellScore;
      overall.logged += 1;
      periodBucket.score += cellScore;
      periodBucket.logged += 1;
      if (period.side === 'TIME_BOUND') {
        timeBound.score += cellScore;
        timeBound.logged += 1;
      } else {
        dailyGroup.score += cellScore;
        dailyGroup.logged += 1;
      }
    }
  }

  return { overall, timeBound, dailyGroup, byPeriodId };
}

/**
 * Computes exact period-over-period delta comparing:
 *   Current:  [todayIso - windowDays + 1 .. todayIso]
 *   Previous: [todayIso - 2 * windowDays + 1 .. todayIso - windowDays]
 * Caller should fetch logs covering [todayIso - 2 * windowDays + 1 .. todayIso].
 */
export function computeAnalyticsDelta(params: {
  periods: readonly Period[];
  actions: readonly Action[];
  logs: readonly DailyLog[];
  todayIso: string;
  windowDays: number;
}): AnalyticsDeltaResult {
  const { periods, actions, logs, todayIso, windowDays } = params;
  const safeWindow = Math.max(1, Math.min(180, Math.trunc(windowDays)));
  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const logsByKey = new Map(
    logs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
  );

  const curStart = addDaysIso(todayIso, -(safeWindow - 1));
  const prevStart = addDaysIso(todayIso, -(2 * safeWindow - 1));

  const cur = accumulateWindow({
    periodsById,
    actions,
    logsByKey,
    startIso: curStart,
    windowDays: safeWindow,
  });
  const prev = accumulateWindow({
    periodsById,
    actions,
    logsByKey,
    startIso: prevStart,
    windowDays: safeWindow,
  });

  const byPeriodId: Record<string, WindowDeltaSummary> = {};
  for (const period of periods) {
    const c = cur.byPeriodId.get(period.id) ?? { score: 0, logged: 0 };
    const p = prev.byPeriodId.get(period.id) ?? { score: 0, logged: 0 };
    byPeriodId[period.id] = summarizeBucketPair(c, p);
  }

  return {
    windowDays: safeWindow,
    overall: summarizeBucketPair(cur.overall, prev.overall),
    timeBound: summarizeBucketPair(cur.timeBound, prev.timeBound),
    dailyGroup: summarizeBucketPair(cur.dailyGroup, prev.dailyGroup),
    byPeriodId,
  };
}
