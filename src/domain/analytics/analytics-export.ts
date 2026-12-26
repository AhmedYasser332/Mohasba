import {
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '../lifecycle';
import { addDaysIso, diffDaysIso } from '../prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '../types';
import { scoreLoggedCell } from '../analytics';
import { getWeekStartIso } from './analytics-muhasabah';

export type ExportLayoutMode =
  | 'one_glance_plus_summary'
  | 'one_glance_only'
  | 'summary_only';

export const MAX_ONE_GLANCE_WEEKS = 12;

export type ExportOneGlanceCellKind =
  | 'DONE'
  | 'DONE_MOSQUE'
  | 'PERCENT'
  | 'QADAA'
  | 'MISSED'
  | 'DISABLED'
  | 'UNLOGGED';

export interface ExportOneGlanceCell {
  isoDate: string;
  kind: ExportOneGlanceCellKind;
  percentValue: number | null;
}

export interface ExportOneGlanceRow {
  actionId: string;
  periodId: string;
  actionTitle: string;
  cells: ExportOneGlanceCell[];
  weeklyRate: number | null;
}

export interface ExportOneGlancePeriodBlock {
  periodId: string;
  periodTitle: string;
  side: Period['side'];
  rows: ExportOneGlanceRow[];
  weeklyRate: number | null;
}

export interface ExportOneGlanceWeekPage {
  weekStartIso: string;
  weekEndIso: string;
  dates: string[];
  timeBoundPeriods: ExportOneGlancePeriodBlock[];
  dailyGroupPeriods: ExportOneGlancePeriodBlock[];
  weekOverallRate: number | null;
}

export interface ExportOneGlanceResult {
  fromIso: string;
  toIso: string;
  displayedFromIso: string;
  displayedToIso: string;
  totalWeeksInRange: number;
  truncatedWeeksCount: number;
  pages: ExportOneGlanceWeekPage[];
}

export interface ExportFilterConfig {
  hiddenPeriodIds: readonly string[];
  hiddenActionIds: readonly string[];
  includeNotes: boolean;
  includeDailyTable: boolean;
  includeQadaa: boolean;
  includeUserName: boolean;
}

export interface ExportActionReportRow {
  actionId: string;
  periodId: string;
  periodTitle: string;
  actionTitle: string;
  loggedCount: number;
  doneCount: number;
  qadaaCount: number;
  percentCount: number;
  missedCount: number;
  weightedRate: number | null;
}

export interface ExportPeriodReportSummary {
  periodId: string;
  periodTitle: string;
  side: Period['side'];
  loggedCount: number;
  weightedRate: number | null;
  actions: ExportActionReportRow[];
}

export interface ExportDailyReportRow {
  isoDate: string;
  loggedCount: number;
  doneCount: number;
  percentCount: number;
  qadaaCount: number;
  missedCount: number;
  weightedRate: number | null;
}

export interface ExportNoteRow {
  isoDate: string;
  periodTitle: string;
  actionTitle: string;
  note: string;
}

export interface FilteredExportReport {
  fromIso: string;
  toIso: string;
  daysCount: number;
  overallRate: number | null;
  totalLogged: number;
  totalDone: number;
  totalQadaa: number;
  totalMissed: number;
  openQadaaInSubset: number;
  periods: ExportPeriodReportSummary[];
  dailyRows: ExportDailyReportRow[];
  notes: ExportNoteRow[];
}

/**
 * Returns ALL periods and actions that were active on at least one day in [fromIso..toIso]
 * (INCLUDING archived periods/actions!) so historical Export Previews always let the user
 * see and hide archived private deeds before sharing with a mentor.
 */
export function listActiveEntitiesInRange(params: {
  periods: readonly Period[];
  actions: readonly Action[];
  fromIso: string;
  toIso: string;
}): { periods: Period[]; actions: Action[] } {
  const { periods, actions, fromIso, toIso } = params;
  const activePeriods = periods.filter((p) => {
    const startsOk = p.active_from <= toIso;
    const endsOk = p.archived_at === null || p.archived_at >= fromIso;
    return startsOk && endsOk;
  });
  const activePeriodIds = new Set(activePeriods.map((p) => p.id));

  const activeActions = actions.filter((a) => {
    if (!activePeriodIds.has(a.period_id)) return false;
    const startsOk = a.active_from <= toIso;
    const endsOk = a.archived_at === null || a.archived_at >= fromIso;
    return startsOk && endsOk;
  });

  return { periods: activePeriods, actions: activeActions };
}

/**
 * Strictly excludes hidden periods/actions BEFORE computing every single metric,
 * overall rate, daily score, Qadaa count, and note row so ZERO indirect trace
 * of hidden private deeds leaks into shared mentor PDFs or CSVs.
 */
export function computeFilteredExportReport(params: {
  periods: readonly Period[];
  actions: readonly Action[];
  logs: readonly DailyLog[];
  fromIso: string;
  toIso: string;
  filter: ExportFilterConfig;
}): FilteredExportReport {
  const { periods, actions, logs, fromIso, toIso, filter } = params;
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  const validRange = isoRe.test(fromIso) && isoRe.test(toIso) && fromIso <= toIso;
  if (!validRange) {
    return {
      fromIso,
      toIso,
      daysCount: 0,
      overallRate: null,
      totalLogged: 0,
      totalDone: 0,
      totalQadaa: 0,
      totalMissed: 0,
      openQadaaInSubset: 0,
      periods: [],
      dailyRows: [],
      notes: [],
    };
  }

  const rawSpan = diffDaysIso(fromIso, toIso) + 1;
  const spanDays = Math.max(1, Math.min(366, rawSpan));
  const effectiveToIso =
    rawSpan > 366 ? addDaysIso(fromIso, spanDays - 1) : toIso;

  const hiddenPeriods = new Set(filter.hiddenPeriodIds);
  const hiddenActions = new Set(filter.hiddenActionIds);

  const rangeEntities = listActiveEntitiesInRange({
    periods,
    actions,
    fromIso,
    toIso: effectiveToIso,
  });

  const visiblePeriods = rangeEntities.periods.filter(
    (p) => !hiddenPeriods.has(p.id),
  );
  const visiblePeriodIds = new Set(visiblePeriods.map((p) => p.id));
  const visibleActions = rangeEntities.actions.filter(
    (a) => visiblePeriodIds.has(a.period_id) && !hiddenActions.has(a.id),
  );
  const visibleActionIds = new Set(visibleActions.map((a) => a.id));

  const logsByKey = new Map<string, DailyLog>();
  for (const log of logs) {
    if (!visibleActionIds.has(log.action_id)) continue;
    logsByKey.set(makeCellKey(log.action_id, log.log_date), log);
  }

  const dates: string[] = [];
  for (let i = 0; i < spanDays; i += 1) {
    dates.push(addDaysIso(fromIso, i));
  }

  const dailyBuckets = new Map<
    string,
    {
      score: number;
      logged: number;
      done: number;
      percent: number;
      qadaa: number;
      missed: number;
    }
  >();
  for (const d of dates) {
    dailyBuckets.set(d, {
      score: 0,
      logged: 0,
      done: 0,
      percent: 0,
      qadaa: 0,
      missed: 0,
    });
  }

  let overallScore = 0;
  let totalLogged = 0;
  let totalDone = 0;
  let totalQadaa = 0;
  let totalMissed = 0;
  const notes: ExportNoteRow[] = [];
  const periodSummaries: ExportPeriodReportSummary[] = [];

  for (const period of visiblePeriods) {
    const pActions = visibleActions.filter((a) => a.period_id === period.id);
    if (pActions.length === 0) continue;

    let pScore = 0;
    let pLogged = 0;
    const actionRows: ExportActionReportRow[] = [];

    for (const action of pActions) {
      let aScore = 0;
      let aLogged = 0;
      let aDone = 0;
      let aQadaa = 0;
      let aPct = 0;
      let aMissed = 0;

      for (const d of dates) {
        if (!isPeriodActiveOnDate(period, d)) continue;
        if (!isActionActiveOnDate(action, d)) continue;
        const log = logsByKey.get(makeCellKey(action.id, d));
        const avail = resolveCellAvailability(action, log, d);
        if (!avail.isEnabled) continue;

        if (filter.includeNotes && log?.note && log.note.trim().length > 0) {
          notes.push({
            isoDate: d,
            periodTitle: period.title,
            actionTitle: action.title,
            note: log.note.trim(),
          });
        }

        const cellScore = scoreLoggedCell(log);
        if (cellScore === null) continue;

        aScore += cellScore;
        aLogged += 1;
        pScore += cellScore;
        pLogged += 1;
        overallScore += cellScore;
        totalLogged += 1;

        const db = dailyBuckets.get(d)!;
        db.score += cellScore;
        db.logged += 1;

        if (log?.status === 'DONE') {
          aDone += 1;
          totalDone += 1;
          db.done += 1;
        } else if (log?.status === 'QADAA_DONE') {
          aQadaa += 1;
          totalQadaa += 1;
          db.qadaa += 1;
        } else if (log?.status === 'PERCENT') {
          aPct += 1;
          db.percent += 1;
        } else if (log?.status === 'MISSED') {
          aMissed += 1;
          totalMissed += 1;
          db.missed += 1;
        }
      }

      actionRows.push({
        actionId: action.id,
        periodId: period.id,
        periodTitle: period.title,
        actionTitle: action.title,
        loggedCount: aLogged,
        doneCount: aDone,
        qadaaCount: aQadaa,
        percentCount: aPct,
        missedCount: aMissed,
        weightedRate: aLogged > 0 ? aScore / aLogged : null,
      });
    }

    periodSummaries.push({
      periodId: period.id,
      periodTitle: period.title,
      side: period.side,
      loggedCount: pLogged,
      weightedRate: pLogged > 0 ? pScore / pLogged : null,
      actions: actionRows,
    });
  }

  // Open Qadaa count strictly within visible Qadaa-eligible actions (deduped via logsByKey)
  let openQadaaInSubset = 0;
  if (filter.includeQadaa) {
    const qadaaEligibleVisible = new Set(
      visibleActions.filter((a) => a.is_qadaa_eligible).map((a) => a.id),
    );
    for (const log of logsByKey.values()) {
      if (!qadaaEligibleVisible.has(log.action_id)) continue;
      if (
        log.status === 'MISSED' &&
        !log.qadaa_dismissed_at &&
        log.log_date <= effectiveToIso
      ) {
        openQadaaInSubset += 1;
      }
    }
  }

  const dailyRows: ExportDailyReportRow[] = filter.includeDailyTable
    ? dates.map((isoDate) => {
        const b = dailyBuckets.get(isoDate)!;
        return {
          isoDate,
          loggedCount: b.logged,
          doneCount: b.done,
          percentCount: b.percent,
          qadaaCount: b.qadaa,
          missedCount: b.missed,
          weightedRate: b.logged > 0 ? b.score / b.logged : null,
        };
      })
    : [];

  notes.sort((a, b) => b.isoDate.localeCompare(a.isoDate));

  return {
    fromIso,
    toIso: effectiveToIso,
    daysCount: spanDays,
    overallRate: totalLogged > 0 ? overallScore / totalLogged : null,
    totalLogged,
    totalDone,
    totalQadaa,
    totalMissed,
    openQadaaInSubset,
    periods: periodSummaries,
    dailyRows,
    notes,
  };
}

/**
 * Escapes a single RFC-4180 CSV cell. Applies Excel formula-injection neutralization
 * (`=`, `+`, `-`, `@`, `\t`, `\r` prefixed with `'`) ONLY to text cells so signed
 * numeric values (e.g. `-4%`) remain clean numbers/labels.
 */
export function escapeCsvCell(value: string | number, isTextCell: boolean): string {
  let str = String(value);
  if (isTextCell && /^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates an Excel-compatible UTF-8 BOM CSV strictly from the filtered report subset.
 */
export function buildFilteredExportCsv(
  report: FilteredExportReport,
  options?: {
    userName?: string | null;
    includeNotes?: boolean;
    includeDailyTable?: boolean;
    includeQadaa?: boolean;
  },
): string {
  const lines: string[] = [];
  const headerPrefix = options?.userName
    ? `ملخص المحاسبة — ${options.userName}`
    : 'ملخص المحاسبة';
  lines.push(
    [
      escapeCsvCell(headerPrefix, true),
      escapeCsvCell(report.fromIso, false),
      escapeCsvCell(report.toIso, false),
      escapeCsvCell(
        report.overallRate !== null
          ? `${Math.round(report.overallRate * 100)}%`
          : '-',
        false,
      ),
      ...(options?.includeQadaa
        ? [escapeCsvCell(`رصيد القضاء المفتوح: ${report.openQadaaInSubset}`, true)]
        : []),
    ].join(','),
  );
  lines.push('');
  lines.push(
    ['الفترة', 'العمل', 'النسبة المرجحة', 'تم', 'قضاء', 'نسبة', 'فات', 'المسجّل']
      .map((h) => escapeCsvCell(h, true))
      .join(','),
  );

  for (const period of report.periods) {
    for (const row of period.actions) {
      lines.push(
        [
          escapeCsvCell(row.periodTitle, true),
          escapeCsvCell(row.actionTitle, true),
          escapeCsvCell(
            row.weightedRate !== null
              ? `${Math.round(row.weightedRate * 100)}%`
              : '-',
            false,
          ),
          escapeCsvCell(row.doneCount, false),
          escapeCsvCell(row.qadaaCount, false),
          escapeCsvCell(row.percentCount, false),
          escapeCsvCell(row.missedCount, false),
          escapeCsvCell(row.loggedCount, false),
        ].join(','),
      );
    }
  }

  const loggedDailyRows = report.dailyRows.filter((d) => d.loggedCount > 0);
  if (options?.includeDailyTable && loggedDailyRows.length > 0) {
    lines.push('');
    lines.push(
      ['التاريخ', 'النسبة المرجحة', 'تم', 'نسبة', 'قضاء', 'فات', 'المسجّل']
        .map((h) => escapeCsvCell(h, true))
        .join(','),
    );
    for (const d of loggedDailyRows) {
      lines.push(
        [
          escapeCsvCell(d.isoDate, false),
          escapeCsvCell(
            d.weightedRate !== null ? `${Math.round(d.weightedRate * 100)}%` : '-',
            false,
          ),
          escapeCsvCell(d.doneCount, false),
          escapeCsvCell(d.percentCount, false),
          escapeCsvCell(d.qadaaCount, false),
          escapeCsvCell(d.missedCount, false),
          escapeCsvCell(d.loggedCount, false),
        ].join(','),
      );
    }
  }

  if (options?.includeNotes && report.notes.length > 0) {
    lines.push('');
    lines.push(
      ['التاريخ', 'الفترة', 'العمل', 'الملاحظة']
        .map((h) => escapeCsvCell(h, true))
        .join(','),
    );
    for (const n of report.notes) {
      lines.push(
        [
          escapeCsvCell(n.isoDate, false),
          escapeCsvCell(n.periodTitle, true),
          escapeCsvCell(n.actionTitle, true),
          escapeCsvCell(n.note, true),
        ].join(','),
      );
    }
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/**
 * Builds week-aligned One-Glance matrix pages strictly from the visible (non-hidden)
 * periods & actions, omitting empty periods per week page to guarantee zero indirect trace
 * of private deeds. Ranges exceeding MAX_ONE_GLANCE_WEEKS keep the most recent 12 weeks.
 */
export function computeWeeklyOneGlancePages(params: {
  periods: readonly Period[];
  actions: readonly Action[];
  logs: readonly DailyLog[];
  targetVersions?: readonly TargetVersion[];
  fromIso: string;
  toIso: string;
  weekStartDay: number;
  filter: Pick<ExportFilterConfig, 'hiddenPeriodIds' | 'hiddenActionIds'>;
}): ExportOneGlanceResult {
  const {
    periods,
    actions,
    logs,
    fromIso,
    toIso,
    weekStartDay,
    filter,
  } = params;
  const isoRe = /^\d{4}-\d{2}-\d{2}$/;
  if (!isoRe.test(fromIso) || !isoRe.test(toIso) || fromIso > toIso) {
    return {
      fromIso,
      toIso,
      displayedFromIso: fromIso,
      displayedToIso: toIso,
      totalWeeksInRange: 0,
      truncatedWeeksCount: 0,
      pages: [],
    };
  }

  const rawSpan = diffDaysIso(fromIso, toIso) + 1;
  const spanDays = Math.max(1, Math.min(366, rawSpan));
  const effectiveToIso =
    rawSpan > 366 ? addDaysIso(fromIso, spanDays - 1) : toIso;

  const hiddenPeriods = new Set(filter.hiddenPeriodIds);
  const hiddenActions = new Set(filter.hiddenActionIds);

  const visiblePeriods = periods
    .filter((p) => !hiddenPeriods.has(p.id))
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order);
  const visiblePeriodIds = new Set(visiblePeriods.map((p) => p.id));

  const visibleActions = actions
    .filter((a) => visiblePeriodIds.has(a.period_id) && !hiddenActions.has(a.id))
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order);
  const visibleActionIds = new Set(visibleActions.map((a) => a.id));

  const logsByKey = new Map<string, DailyLog>();
  for (const log of logs) {
    if (!visibleActionIds.has(log.action_id)) continue;
    logsByKey.set(makeCellKey(log.action_id, log.log_date), log);
  }

  const weekSlices: Array<{
    weekStartIso: string;
    weekEndIso: string;
    dates: string[];
  }> = [];

  if (spanDays <= 7) {
    const dates: string[] = [];
    for (let i = 0; i < spanDays; i += 1) {
      dates.push(addDaysIso(fromIso, i));
    }
    weekSlices.push({
      weekStartIso: fromIso,
      weekEndIso: effectiveToIso,
      dates,
    });
  } else {
    let cursorWeekStart = getWeekStartIso(fromIso, weekStartDay);
    while (cursorWeekStart <= effectiveToIso) {
      const dates: string[] = [];
      for (let i = 0; i < 7; i += 1) {
        const d = addDaysIso(cursorWeekStart, i);
        if (d >= fromIso && d <= effectiveToIso) {
          dates.push(d);
        }
      }
      if (dates.length > 0) {
        weekSlices.push({
          weekStartIso: dates[0]!,
          weekEndIso: dates[dates.length - 1]!,
          dates,
        });
      }
      cursorWeekStart = addDaysIso(cursorWeekStart, 7);
    }
  }

  const totalWeeksInRange = weekSlices.length;
  const truncatedWeeksCount = Math.max(
    0,
    totalWeeksInRange - MAX_ONE_GLANCE_WEEKS,
  );
  const keptSlices =
    truncatedWeeksCount > 0
      ? weekSlices.slice(-MAX_ONE_GLANCE_WEEKS)
      : weekSlices;

  const actionsByPeriod = new Map<string, Action[]>();
  for (const action of visibleActions) {
    const arr = actionsByPeriod.get(action.period_id) ?? [];
    arr.push(action);
    actionsByPeriod.set(action.period_id, arr);
  }

  const pages: ExportOneGlanceWeekPage[] = keptSlices.map((slice) => {
    const timeBoundPeriods: ExportOneGlancePeriodBlock[] = [];
    const dailyGroupPeriods: ExportOneGlancePeriodBlock[] = [];
    let weekScoreSum = 0;
    let weekLoggedCount = 0;

    for (const period of visiblePeriods) {
      const periodActiveInWeek = slice.dates.some((d) =>
        isPeriodActiveOnDate(period, d),
      );
      if (!periodActiveInWeek) continue;

      const candidateActions = actionsByPeriod.get(period.id) ?? [];
      const rows: ExportOneGlanceRow[] = [];
      let periodScoreSum = 0;
      let periodLoggedCount = 0;

      for (const action of candidateActions) {
        const actionActiveInWeek = slice.dates.some(
          (d) =>
            isPeriodActiveOnDate(period, d) && isActionActiveOnDate(action, d),
        );
        if (!actionActiveInWeek) continue;

        let rowScoreSum = 0;
        let rowLoggedCount = 0;
        const cells: ExportOneGlanceCell[] = slice.dates.map((d) => {
          const activeOnDay =
            isPeriodActiveOnDate(period, d) && isActionActiveOnDate(action, d);
          if (!activeOnDay) {
            return { isoDate: d, kind: 'DISABLED', percentValue: null };
          }
          const log = logsByKey.get(makeCellKey(action.id, d));
          const availability = resolveCellAvailability(action, log, d, period);
          if (!availability.isEnabled) {
            return { isoDate: d, kind: 'DISABLED', percentValue: null };
          }
          if (!log || log.status === null) {
            return { isoDate: d, kind: 'UNLOGGED', percentValue: null };
          }

          const score = scoreLoggedCell(log);
          if (score !== null) {
            rowScoreSum += score;
            rowLoggedCount += 1;
            periodScoreSum += score;
            periodLoggedCount += 1;
            weekScoreSum += score;
            weekLoggedCount += 1;
          }

          if (log.status === 'DONE') {
            return {
              isoDate: d,
              kind: action.is_mosque_action ? 'DONE_MOSQUE' : 'DONE',
              percentValue: null,
            };
          }
          if (log.status === 'PERCENT') {
            return {
              isoDate: d,
              kind: 'PERCENT',
              percentValue:
                typeof log.percent_value === 'number'
                  ? Math.round(log.percent_value)
                  : 0,
            };
          }
          if (log.status === 'QADAA_DONE') {
            return { isoDate: d, kind: 'QADAA', percentValue: null };
          }
          return { isoDate: d, kind: 'MISSED', percentValue: null };
        });

        rows.push({
          actionId: action.id,
          periodId: period.id,
          actionTitle: action.title,
          cells,
          weeklyRate: rowLoggedCount > 0 ? rowScoreSum / rowLoggedCount : null,
        });
      }

      // Drop periods with zero visible active actions in this week page (zero indirect trace)
      if (rows.length === 0) continue;

      const block: ExportOneGlancePeriodBlock = {
        periodId: period.id,
        periodTitle: period.title,
        side: period.side,
        rows,
        weeklyRate:
          periodLoggedCount > 0 ? periodScoreSum / periodLoggedCount : null,
      };
      if (period.side === 'TIME_BOUND') {
        timeBoundPeriods.push(block);
      } else {
        dailyGroupPeriods.push(block);
      }
    }

    return {
      weekStartIso: slice.weekStartIso,
      weekEndIso: slice.weekEndIso,
      dates: slice.dates,
      timeBoundPeriods,
      dailyGroupPeriods,
      weekOverallRate:
        weekLoggedCount > 0 ? weekScoreSum / weekLoggedCount : null,
    };
  });

  return {
    fromIso,
    toIso: effectiveToIso,
    displayedFromIso: keptSlices[0]?.weekStartIso ?? fromIso,
    displayedToIso:
      keptSlices[keptSlices.length - 1]?.weekEndIso ?? effectiveToIso,
    totalWeeksInRange,
    truncatedWeeksCount,
    pages,
  };
}
