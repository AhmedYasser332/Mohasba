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
} from '../types';
import { scoreLoggedCell } from '../analytics';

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
