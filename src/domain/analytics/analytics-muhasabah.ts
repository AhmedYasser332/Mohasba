import {
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '../lifecycle';
import { addDaysIso, parseIsoDateParts } from '../prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '../types';
import {
  evaluateAdaptingTargetForAction,
  scoreLoggedCell,
} from '../analytics';

export interface MuhasabahActionHighlight {
  action: Action;
  period: Period | null;
  rate: number;
  loggedCount: number;
  doneCount: number;
  missedCount: number;
}

export interface TargetEvolutionSuggestion {
  action: Action;
  period: Period | null;
  direction: 'level_up' | 'step_down';
  trailing14dRate: number;
  trailing14dLoggedCount: number;
  reasonAr: string;
}

export interface MuhasabahNoteEntry {
  actionId: string;
  actionTitle: string;
  periodTitle: string;
  logDate: string;
  status: DailyLog['status'];
  percentValue: number | null;
  note: string;
}

export interface WeeklyMuhasabahSummary {
  weekStartIso: string;
  weekEndIso: string;
  isCurrentWeek: boolean;
  overallRate: number | null;
  previousWeekRate: number | null;
  deltaRate: number | null;
  totalLoggedCells: number;
  strongestActions: MuhasabahActionHighlight[];
  weakestActions: MuhasabahActionHighlight[];
  qadaaMovement: {
    openingBalance: number;
    addedInWeek: number;
    clearedInWeek: number;
    closingBalance: number;
    netDelta: number;
  };
  suggestions: TargetEvolutionSuggestion[];
  weekNotes: MuhasabahNoteEntry[];
}

/**
 * Computes the ISO start date (YYYY-MM-DD) of the week containing `isoDate`
 * aligned to the user's `weekStartDay` (0=Sun .. 6=Sat).
 */
export function getWeekStartIso(isoDate: string, weekStartDay: number): string {
  const { year, month, day } = parseIsoDateParts(isoDate);
  const utcDow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const normalizedStart = ((weekStartDay % 7) + 7) % 7;
  const diff = (utcDow - normalizedStart + 7) % 7;
  return addDaysIso(isoDate, -diff);
}

function getIsoDateFromTimestamp(ts: string | null | undefined): string | null {
  if (!ts) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(ts);
  return m?.[1] ?? null;
}

/**
 * Computes the complete Weekly Muhasabah summary for ANY week in history
 * (unlimited backward navigation). Anchors trailing-14d target suggestions to `weekEndIso`
 * and uses full historical Qadaa context for accurate opening/closing Qadaa balances.
 */
export function computeWeeklyMuhasabah(params: {
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  logs: readonly DailyLog[];
  weekStartIso: string;
  todayIso: string;
  weekStartDay: number;
}): WeeklyMuhasabahSummary {
  const {
    periods,
    actions,
    targetVersions,
    logs,
    weekStartIso,
    todayIso,
    weekStartDay,
  } = params;

  const weekEndIso = addDaysIso(weekStartIso, 6);
  const currentWeekStart = getWeekStartIso(todayIso, weekStartDay);
  const isCurrentWeek = weekStartIso === currentWeekStart;

  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const actionsById = new Map(actions.map((a) => [a.id, a]));
  const logsByKey = new Map(
    logs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
  );

  const weekDates: string[] = [];
  const prevWeekDates: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    weekDates.push(addDaysIso(weekStartIso, i));
    prevWeekDates.push(addDaysIso(weekStartIso, i - 7));
  }

  let weekScore = 0;
  let weekLogged = 0;
  let prevScore = 0;
  let prevLogged = 0;

  const perActionStats: MuhasabahActionHighlight[] = [];
  const weekNotes: MuhasabahNoteEntry[] = [];

  for (const action of actions) {
    const period = periodsById.get(action.period_id) ?? null;
    let aScore = 0;
    let aLogged = 0;
    let aDone = 0;
    let aMissed = 0;

    for (const d of weekDates) {
      if (period && !isPeriodActiveOnDate(period, d)) continue;
      if (!isActionActiveOnDate(action, d)) continue;
      const log = logsByKey.get(makeCellKey(action.id, d));
      const avail = resolveCellAvailability(action, log, d);
      if (!avail.isEnabled) continue;

      if (log?.note && log.note.trim().length > 0) {
        weekNotes.push({
          actionId: action.id,
          actionTitle: action.title,
          periodTitle: period?.title ?? '',
          logDate: d,
          status: log.status,
          percentValue: log.percent_value,
          note: log.note.trim(),
        });
      }

      const s = scoreLoggedCell(log);
      if (s === null) continue;
      aScore += s;
      aLogged += 1;
      weekScore += s;
      weekLogged += 1;
      if (log?.status === 'DONE') aDone += 1;
      if (log?.status === 'MISSED') aMissed += 1;
    }

    for (const d of prevWeekDates) {
      if (period && !isPeriodActiveOnDate(period, d)) continue;
      if (!isActionActiveOnDate(action, d)) continue;
      const log = logsByKey.get(makeCellKey(action.id, d));
      const avail = resolveCellAvailability(action, log, d);
      if (!avail.isEnabled) continue;
      const s = scoreLoggedCell(log);
      if (s === null) continue;
      prevScore += s;
      prevLogged += 1;
    }

    if (aLogged > 0) {
      perActionStats.push({
        action,
        period,
        rate: aScore / aLogged,
        loggedCount: aLogged,
        doneCount: aDone,
        missedCount: aMissed,
      });
    }
  }

  // Prefer actions with >= 2 logged days when ranking strongest/weakest
  const qualified = perActionStats.filter((x) => x.loggedCount >= 2);
  const rankingPool = qualified.length > 0 ? qualified : perActionStats;

  const strongestActions = [...rankingPool]
    .sort((a, b) => b.rate - a.rate || b.loggedCount - a.loggedCount)
    .slice(0, 3);

  const weakestActions = [...rankingPool]
    .filter((x) => x.rate < 0.85)
    .sort((a, b) => a.rate - b.rate || b.missedCount - a.missedCount)
    .slice(0, 3);

  // Qadaa movement over [weekStartIso..weekEndIso] using all supplied historical Qadaa logs
  let openingBalance = 0;
  let addedInWeek = 0;
  let clearedInWeek = 0;

  for (const log of logs) {
    const action = actionsById.get(log.action_id);
    if (!action || !action.is_qadaa_eligible) continue;
    const resolvedIso = getIsoDateFromTimestamp(log.qadaa_resolved_at);
    const dismissedIso = getIsoDateFromTimestamp(log.qadaa_dismissed_at);

    const isMissedOrWasMissed =
      log.status === 'MISSED' || log.status === 'QADAA_DONE';
    if (!isMissedOrWasMissed) continue;

    // Was this debt open strictly before weekStartIso?
    if (log.log_date < weekStartIso) {
      const resolvedBeforeWeek =
        (resolvedIso !== null && resolvedIso < weekStartIso) ||
        (dismissedIso !== null && dismissedIso < weekStartIso);
      if (!resolvedBeforeWeek) {
        openingBalance += 1;
      }
    } else if (log.log_date >= weekStartIso && log.log_date <= weekEndIso) {
      addedInWeek += 1;
    }

    if (
      log.status === 'QADAA_DONE' &&
      resolvedIso !== null &&
      resolvedIso >= weekStartIso &&
      resolvedIso <= weekEndIso
    ) {
      clearedInWeek += 1;
    }
  }

  const closingBalance = Math.max(0, openingBalance + addedInWeek - clearedInWeek);

  // Rule-based Target Evolution Suggestions anchored to weekEndIso (NOT todayIso)
  const anchorEnd = weekEndIso <= todayIso ? weekEndIso : todayIso;
  const trailing14Dates: string[] = [];
  for (let i = 13; i >= 0; i -= 1) {
    trailing14Dates.push(addDaysIso(anchorEnd, -i));
  }

  const suggestions: TargetEvolutionSuggestion[] = [];
  for (const action of actions) {
    const period = periodsById.get(action.period_id) ?? null;
    if (period && !isPeriodActiveOnDate(period, anchorEnd)) continue;
    if (!isActionActiveOnDate(action, anchorEnd)) continue;

    const adapting = evaluateAdaptingTargetForAction({
      action,
      parentPeriod: period,
      targetVersions,
      logsByKey,
      todayIso: anchorEnd,
    });

    let t14Score = 0;
    let t14Logged = 0;
    for (const d of trailing14Dates) {
      if (period && !isPeriodActiveOnDate(period, d)) continue;
      if (!isActionActiveOnDate(action, d)) continue;
      const log = logsByKey.get(makeCellKey(action.id, d));
      const avail = resolveCellAvailability(action, log, d);
      if (!avail.isEnabled) continue;
      const s = scoreLoggedCell(log);
      if (s === null) continue;
      t14Score += s;
      t14Logged += 1;
    }

    if (t14Logged >= 10 && t14Score / t14Logged >= 0.9) {
      const rate = t14Score / t14Logged;
      suggestions.push({
        action,
        period,
        direction: 'level_up',
        trailing14dRate: rate,
        trailing14dLoggedCount: t14Logged,
        reasonAr: `التزام ممتاز (${Math.round(rate * 100)}٪ خلال ${t14Logged} يوماً) — يمكنك رفع الهدف بخطوة متدرجة.`,
      });
    } else if (!adapting && t14Logged >= 7 && t14Score / t14Logged < 0.5) {
      const rate = t14Score / t14Logged;
      suggestions.push({
        action,
        period,
        direction: 'step_down',
        trailing14dRate: rate,
        trailing14dLoggedCount: t14Logged,
        reasonAr: `الالتزام منخفض (${Math.round(rate * 100)}٪ خلال ${t14Logged} يوماً) — تخفيف الهدف مؤقتاً يساعد على استعادة الثبات.`,
      });
    }
  }

  suggestions.sort(
    (a, b) =>
      (a.direction === 'step_down' ? 0 : 1) -
        (b.direction === 'step_down' ? 0 : 1) ||
      a.trailing14dRate - b.trailing14dRate,
  );

  weekNotes.sort((a, b) => b.logDate.localeCompare(a.logDate));

  const overallRate = weekLogged > 0 ? weekScore / weekLogged : null;
  const previousWeekRate = prevLogged > 0 ? prevScore / prevLogged : null;
  const deltaRate =
    overallRate !== null && previousWeekRate !== null
      ? overallRate - previousWeekRate
      : null;

  return {
    weekStartIso,
    weekEndIso,
    isCurrentWeek,
    overallRate,
    previousWeekRate,
    deltaRate,
    totalLoggedCells: weekLogged,
    strongestActions,
    weakestActions,
    qadaaMovement: {
      openingBalance,
      addedInWeek,
      clearedInWeek,
      closingBalance,
      netDelta: addedInWeek - clearedInWeek,
    },
    suggestions: suggestions.slice(0, 6),
    weekNotes,
  };
}
