import { describe, expect, it } from 'vitest';
import {
  detectNewlyCompletedMilestone,
  isDayCompletedForDate,
  isPeriodCompletedForDate,
  isWeekCompletedForDates,
  type CompletionLogRecord,
} from '@/domain/completion';
import { makeCellKey, type Action, type Period } from '@/domain/types';

function makePeriod(id: string, title: string, sortOrder: number): Period {
  return {
    id,
    title,
    side: 'TIME_BOUND',
    sort_order: sortOrder,
    start_anchor: 'FAJR',
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: 'SUNRISE',
    end_offset_min: 0,
    end_fixed_hhmm: null,
    ntfy_enabled: false,
    ntfy_mode: null,
    ntfy_offset_min: 15,
    active_from: '2026-11-01',
    archived_at: null,
  };
}

function makeAction(
  id: string,
  periodId: string,
  title: string,
  overrides: Partial<Action> = {},
): Action {
  return {
    id,
    period_id: periodId,
    bound_time_period_id: null,
    title,
    sort_order: 1,
    is_mosque_action: false,
    is_qadaa_eligible: false,
    supports_percentage: false,
    include_in_normal_day_preset: true,
    analytics_role: 'standard',
    default_disabled_days: [],
    active_from: '2026-11-01',
    archived_at: null,
    ...overrides,
  };
}

function logMap(
  entries: CompletionLogRecord[],
): Map<string, CompletionLogRecord> {
  return new Map(entries.map((l) => [makeCellKey(l.action_id, l.log_date), l]));
}

describe('domain/completion milestone detector', () => {
  const p1 = makePeriod('p1', 'الفجر', 1);
  const p2 = makePeriod('p2', 'الظهر', 2);
  const a1 = makeAction('a1', 'p1', 'صلاة الفجر');
  const a2 = makeAction('a2', 'p1', 'أذكار الفجر');
  const a3 = makeAction('a3', 'p2', 'صلاة الظهر');
  const periods = [p1, p2];
  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const actions = [a1, a2, a3];
  const weekDates = [
    '2026-11-21',
    '2026-11-22',
    '2026-11-23',
    '2026-11-24',
    '2026-11-25',
    '2026-11-26',
    '2026-11-27',
  ];

  it('returns action tier when a single action becomes DONE without completing the period', () => {
    const prev = logMap([]);
    const next = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
    ]);

    const res = detectNewlyCompletedMilestone({
      mutatedCells: [{ actionId: 'a1', logDate: '2026-11-21' }],
      weekDates,
      actions,
      periods,
      prevLogsByKey: prev,
      nextLogsByKey: next,
    });

    expect(res).toEqual({ tier: 'action' });
  });

  it('returns period tier when final enabled action in a period completes (including QADAA_DONE)', () => {
    const prev = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
    ]);
    const next = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
      {
        action_id: 'a2',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'QADAA_DONE',
      },
    ]);

    const res = detectNewlyCompletedMilestone({
      mutatedCells: [{ actionId: 'a2', logDate: '2026-11-21' }],
      weekDates,
      actions,
      periods,
      prevLogsByKey: prev,
      nextLogsByKey: next,
    });

    expect(res).toEqual({
      tier: 'period',
      dedupeKey: 'period:p1:2026-11-21',
      periodTitle: 'الفجر',
      logDate: '2026-11-21',
    });
  });

  it('returns day tier (superseding period) when final enabled action of the day completes', () => {
    const prev = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
      {
        action_id: 'a2',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
    ]);
    const next = logMap([
      ...prev.values(),
      {
        action_id: 'a3',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
    ]);

    const res = detectNewlyCompletedMilestone({
      mutatedCells: [{ actionId: 'a3', logDate: '2026-11-21' }],
      weekDates,
      actions,
      periods,
      prevLogsByKey: prev,
      nextLogsByKey: next,
    });

    expect(res).toEqual({
      tier: 'day',
      dedupeKey: 'day:2026-11-21',
      logDate: '2026-11-21',
    });
  });

  it('returns week tier (superseding day & period) when all 7 days are complete', () => {
    const prevEntries: CompletionLogRecord[] = [];
    for (const d of weekDates) {
      for (const a of actions) {
        if (d === '2026-11-27' && a.id === 'a3') continue;
        prevEntries.push({
          action_id: a.id,
          log_date: d,
          availability_override: null,
          status: 'DONE',
        });
      }
    }
    const prev = logMap(prevEntries);
    const next = logMap([
      ...prevEntries,
      {
        action_id: 'a3',
        log_date: '2026-11-27',
        availability_override: null,
        status: 'DONE',
      },
    ]);

    const res = detectNewlyCompletedMilestone({
      mutatedCells: [{ actionId: 'a3', logDate: '2026-11-27' }],
      weekDates,
      actions,
      periods,
      prevLogsByKey: prev,
      nextLogsByKey: next,
    });

    expect(res).toEqual({
      tier: 'week',
      dedupeKey: 'week:2026-11-21',
    });
    expect(
      isWeekCompletedForDates({
        weekDates,
        actions,
        periodsById,
        logsByKey: next,
      }),
    ).toBe(true);
  });

  it('ignores DISABLED cells and archived actions when evaluating period/day completion', () => {
    const archived = makeAction('a-arch', 'p1', 'عمل مؤرشف', {
      archived_at: '2026-11-15',
    });
    const logs = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
      {
        action_id: 'a2',
        log_date: '2026-11-21',
        availability_override: 'DISABLED',
        status: null,
      },
      {
        action_id: 'a3',
        log_date: '2026-11-21',
        availability_override: 'DISABLED',
        status: null,
      },
    ]);

    expect(
      isPeriodCompletedForDate({
        periodId: 'p1',
        logDate: '2026-11-21',
        actions: [...actions, archived],
        periodsById,
        logsByKey: logs,
      }),
    ).toBe(true);
    expect(
      isDayCompletedForDate({
        logDate: '2026-11-21',
        actions: [...actions, archived],
        periodsById,
        logsByKey: logs,
      }),
    ).toBe(true);
  });

  it('ignores actions/periods whose active_from is after logDate when evaluating period, day, and week completion', () => {
    const midWeekAction = makeAction('a-mid', 'p1', 'عمل مضاف منتصف الأسبوع', {
      active_from: '2026-11-25',
    });
    const logs = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
      {
        action_id: 'a2',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
      {
        action_id: 'a3',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
    ]);

    expect(
      isPeriodCompletedForDate({
        periodId: 'p1',
        logDate: '2026-11-21',
        actions: [...actions, midWeekAction],
        periodsById,
        logsByKey: logs,
      }),
    ).toBe(true);
    expect(
      isDayCompletedForDate({
        logDate: '2026-11-21',
        actions: [...actions, midWeekAction],
        periodsById,
        logsByKey: logs,
      }),
    ).toBe(true);
  });

  it('returns null when status changes to MISSED or stays DONE without a new completion transition', () => {
    const alreadyDone = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'DONE',
      },
    ]);
    expect(
      detectNewlyCompletedMilestone({
        mutatedCells: [{ actionId: 'a1', logDate: '2026-11-21' }],
        weekDates,
        actions,
        periods,
        prevLogsByKey: alreadyDone,
        nextLogsByKey: alreadyDone,
      }),
    ).toBeNull();

    const missed = logMap([
      {
        action_id: 'a1',
        log_date: '2026-11-21',
        availability_override: null,
        status: 'MISSED',
      },
    ]);
    expect(
      detectNewlyCompletedMilestone({
        mutatedCells: [{ actionId: 'a1', logDate: '2026-11-21' }],
        weekDates,
        actions,
        periods,
        prevLogsByKey: logMap([]),
        nextLogsByKey: missed,
      }),
    ).toBeNull();
  });
});
