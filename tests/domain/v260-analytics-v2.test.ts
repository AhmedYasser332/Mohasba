import { describe, expect, it } from 'vitest';
import {
  buildFilteredExportCsv,
  computeActivityHeatmap,
  computeAnalyticsDelta,
  computeFilteredExportReport,
  computeWeeklyMuhasabah,
  computeWeeklyOneGlancePages,
  escapeCsvCell,
  getWeekStartIso,
  listActiveEntitiesInRange,
  MAX_ONE_GLANCE_WEEKS,
  type Action,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '@/domain';

const P_FAJR: Period = {
  id: 'p-fajr',
  title: 'الفجر',
  side: 'TIME_BOUND',
  sort_order: 0,
  start_anchor: 'FAJR',
  start_offset_min: 0,
  start_fixed_hhmm: null,
  end_anchor: 'SUNRISE',
  end_offset_min: 0,
  end_fixed_hhmm: null,
  ntfy_enabled: false,
  ntfy_mode: null,
  ntfy_offset_min: 25,
  active_from: '2026-01-01',
  archived_at: null,
};

const P_DAILY: Period = {
  id: 'p-daily',
  title: 'أوراد يومية',
  side: 'DAILY_GROUP',
  sort_order: 1,
  start_anchor: null,
  start_offset_min: 0,
  start_fixed_hhmm: null,
  end_anchor: null,
  end_offset_min: 0,
  end_fixed_hhmm: null,
  ntfy_enabled: false,
  ntfy_mode: null,
  ntfy_offset_min: 25,
  active_from: '2026-01-01',
  archived_at: null,
};

const A_FAJR: Action = {
  id: 'a-fajr',
  period_id: 'p-fajr',
  bound_time_period_id: null,
  title: 'صلاة الفجر',
  sort_order: 0,
  is_mosque_action: true,
  is_qadaa_eligible: true,
  supports_percentage: false,
  include_in_normal_day_preset: true,
  analytics_role: 'core_jamaah',
  default_disabled_days: [],
  active_from: '2026-01-01',
  archived_at: null,
};

const A_PRIVATE: Action = {
  id: 'a-private',
  period_id: 'p-daily',
  bound_time_period_id: null,
  title: 'مجاهدة خاصة',
  sort_order: 0,
  is_mosque_action: false,
  is_qadaa_eligible: true,
  supports_percentage: false,
  include_in_normal_day_preset: false,
  analytics_role: 'standard',
  default_disabled_days: [],
  active_from: '2026-01-01',
  archived_at: '2026-12-10',
};

function makeLog(
  actionId: string,
  logDate: string,
  status: DailyLog['status'],
  extra?: Partial<DailyLog>,
): DailyLog {
  return {
    action_id: actionId,
    log_date: logDate,
    availability_override: null,
    status,
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at: null,
    target_version_id: null,
    note: null,
    note_updated_at: null,
    row_version: 1,
    last_mutation_id: null,
    last_device_id: null,
    client_updated_at: '2026-12-20T12:00:00Z',
    ...extra,
  };
}

describe('v2.6.0 Analytics v2 pure domain', () => {
  it('computes WoW delta comparing current vs previous window accurately', () => {
    const logs: DailyLog[] = [
      // Previous 7d: 2026-12-08..14 -> 50% (1 DONE, 1 MISSED)
      makeLog('a-fajr', '2026-12-09', 'DONE'),
      makeLog('a-fajr', '2026-12-10', 'MISSED'),
      // Current 7d: 2026-12-15..21 -> 100% (2 DONE)
      makeLog('a-fajr', '2026-12-16', 'DONE'),
      makeLog('a-fajr', '2026-12-17', 'DONE'),
    ];
    const delta = computeAnalyticsDelta({
      periods: [P_FAJR],
      actions: [A_FAJR],
      logs,
      todayIso: '2026-12-21',
      windowDays: 7,
    });
    expect(delta.overall.currentRate).toBe(1);
    expect(delta.overall.previousRate).toBe(0.5);
    expect(delta.overall.deltaRate).toBeCloseTo(0.5, 5);
    expect(delta.byPeriodId['p-fajr']?.deltaRate).toBeCloseTo(0.5, 5);
  });

  it('computes 30d activity heatmap with scope filtering and excused days', () => {
    const logs: DailyLog[] = [
      makeLog('a-fajr', '2026-12-20', 'DONE'),
      makeLog('a-fajr', '2026-12-21', null, { availability_override: 'DISABLED' }),
    ];
    const hm = computeActivityHeatmap({
      periods: [P_FAJR],
      actions: [A_FAJR],
      logs,
      todayIso: '2026-12-21',
      daysCount: 30,
      scope: { kind: 'action', actionId: 'a-fajr' },
    });
    expect(hm.days).toHaveLength(30);
    const d20 = hm.days.find((d) => d.isoDate === '2026-12-20');
    const d21 = hm.days.find((d) => d.isoDate === '2026-12-21');
    expect(d20?.level).toBe(4);
    expect(d21?.isFullyExcused).toBe(true);
    expect(d21?.level).toBe(0);
    expect(hm.averageRate).toBe(1);
  });

  it('strictly hides private actions (including archived ones) from export totals & CSV', () => {
    const logs: DailyLog[] = [
      makeLog('a-fajr', '2026-12-05', 'DONE', { note: 'ملاحظة فجر' }),
      makeLog('a-private', '2026-12-05', 'MISSED', { note: 'ملاحظة سرية' }),
    ];
    // Archived private deed active during Dec 1..20 MUST appear in range entity list
    const entities = listActiveEntitiesInRange({
      periods: [P_FAJR, P_DAILY],
      actions: [A_FAJR, A_PRIVATE],
      fromIso: '2026-12-01',
      toIso: '2026-12-20',
    });
    expect(entities.actions.map((a) => a.id)).toContain('a-private');

    // Hiding a-private MUST produce the exact same report as if a-private never existed
    const filtered = computeFilteredExportReport({
      periods: [P_FAJR, P_DAILY],
      actions: [A_FAJR, A_PRIVATE],
      logs,
      fromIso: '2026-12-01',
      toIso: '2026-12-20',
      filter: {
        hiddenPeriodIds: [],
        hiddenActionIds: ['a-private'],
        includeNotes: true,
        includeDailyTable: true,
        includeQadaa: true,
        includeUserName: false,
      },
    });
    const baselineWithoutPrivate = computeFilteredExportReport({
      periods: [P_FAJR],
      actions: [A_FAJR],
      logs: [logs[0]!],
      fromIso: '2026-12-01',
      toIso: '2026-12-20',
      filter: {
        hiddenPeriodIds: [],
        hiddenActionIds: [],
        includeNotes: true,
        includeDailyTable: true,
        includeQadaa: true,
        includeUserName: false,
      },
    });

    expect(filtered).toEqual(baselineWithoutPrivate);
    expect(filtered.overallRate).toBe(1);
    expect(filtered.openQadaaInSubset).toBe(0);
    expect(filtered.notes).toHaveLength(1);

    const csv = buildFilteredExportCsv(filtered, { includeNotes: true });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).not.toContain('مجاهدة خاصة');
    expect(csv).not.toContain('ملاحظة سرية');
  });

  it('neutralizes CSV formulas on text cells ONLY without mangling negative numbers', () => {
    expect(escapeCsvCell('=CMD|calc', true)).toBe("'=CMD|calc");
    expect(escapeCsvCell('+123', true)).toBe("'+123");
    expect(escapeCsvCell('-4%', false)).toBe('-4%');
    expect(escapeCsvCell(-12, false)).toBe('-12');
  });

  it('computes Weekly Muhasabah with historical Qadaa opening/closing balances and week-aligned suggestions', () => {
    const weekStart = getWeekStartIso('2026-12-20', 6); // Saturday 2026-12-19
    expect(weekStart).toBe('2026-12-19');

    const logs: DailyLog[] = [
      // Prior debt opened Dec 10 and cleared during the week on Dec 20
      makeLog('a-fajr', '2026-12-10', 'QADAA_DONE', {
        qadaa_resolved_at: '2026-12-20T08:00:00Z',
      }),
      // New miss inside the week
      makeLog('a-fajr', '2026-12-21', 'MISSED'),
      makeLog('a-fajr', '2026-12-19', 'DONE', { note: 'الحمد لله' }),
    ];
    const tvs: TargetVersion[] = [];

    const muhasabah = computeWeeklyMuhasabah({
      periods: [P_FAJR],
      actions: [A_FAJR],
      targetVersions: tvs,
      logs,
      weekStartIso: weekStart,
      todayIso: '2026-12-22',
      weekStartDay: 6,
    });

    expect(muhasabah.isCurrentWeek).toBe(true);
    expect(muhasabah.qadaaMovement.openingBalance).toBe(1);
    expect(muhasabah.qadaaMovement.addedInWeek).toBe(1);
    expect(muhasabah.qadaaMovement.clearedInWeek).toBe(1);
    expect(muhasabah.qadaaMovement.closingBalance).toBe(1);
    expect(muhasabah.weekNotes).toHaveLength(1);
  });

  it('computes week-aligned One-Glance pages with per-week empty-period omission and 12-week most-recent cap', () => {
    const logs: DailyLog[] = [
      makeLog('a-fajr', '2026-12-19', 'DONE'),
      makeLog('a-private', '2026-12-19', 'MISSED'),
      makeLog('a-fajr', '2026-12-26', 'PERCENT', { percent_value: 75 }),
    ];

    // 4 aligned weeks (Sat Nov 28 -> Sat Dec 26) with hidden private deed
    const og = computeWeeklyOneGlancePages({
      periods: [P_FAJR, P_DAILY],
      actions: [A_FAJR, A_PRIVATE],
      logs,
      fromIso: '2026-11-28',
      toIso: '2026-12-25',
      weekStartDay: 6,
      filter: {
        hiddenPeriodIds: [],
        hiddenActionIds: ['a-private'],
      },
    });
    expect(og.pages).toHaveLength(4);
    expect(og.truncatedWeeksCount).toBe(0);
    // P_DAILY only had a-private -> MUST be omitted from every week page (zero indirect trace)
    for (const p of og.pages) {
      expect(p.dailyGroupPeriods).toHaveLength(0);
      expect(p.timeBoundPeriods).toHaveLength(1);
    }
    const dec19Cell = og.pages[3]?.timeBoundPeriods[0]?.rows[0]?.cells.find(
      (c) => c.isoDate === '2026-12-19',
    );
    expect(dec19Cell?.kind).toBe('DONE_MOSQUE');

    // >12 weeks keeps the MOST RECENT 12 weeks and records truncatedWeeksCount
    const longOg = computeWeeklyOneGlancePages({
      periods: [P_FAJR],
      actions: [A_FAJR],
      logs,
      fromIso: '2026-08-01',
      toIso: '2026-12-26',
      weekStartDay: 6,
      filter: { hiddenPeriodIds: [], hiddenActionIds: [] },
    });
    expect(longOg.pages).toHaveLength(MAX_ONE_GLANCE_WEEKS);
    expect(longOg.truncatedWeeksCount).toBeGreaterThan(0);
    expect(longOg.displayedToIso).toBe('2026-12-26');
  });
});
