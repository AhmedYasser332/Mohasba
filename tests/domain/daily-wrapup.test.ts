import { describe, expect, it } from 'vitest';
import {
  DAILY_WRAPUP_TAB_ID,
  countUnloggedDailyGroupActions,
  getDailyGroupWrapUpSummary,
} from '@/domain/daily-wrapup';
import { getIsoDayOfWeek } from '@/domain/prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
} from '@/domain/types';

function makePeriod(overrides: Partial<Period> & { id: string; title: string }): Period {
  return {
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
    active_from: '2026-11-01',
    archived_at: null,
    ...overrides,
  };
}

function makeAction(
  overrides: Partial<Action> & { id: string; period_id: string; title: string },
): Action {
  return {
    bound_time_period_id: null,
    sort_order: 1,
    is_mosque_action: false,
    is_qadaa_eligible: false,
    supports_percentage: false,
    include_in_normal_day_preset: false,
    analytics_role: 'standard',
    default_disabled_days: [],
    active_from: '2026-11-01',
    archived_at: null,
    ...overrides,
  };
}

function makeLog(
  actionId: string,
  logDate: string,
  overrides: Partial<DailyLog> = {},
): DailyLog {
  return {
    action_id: actionId,
    log_date: logDate,
    availability_override: null,
    status: 'DONE',
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at: null,
    target_version_id: null,
    note: null,
    note_updated_at: null,
    row_version: 1,
    last_mutation_id: null,
    last_device_id: null,
    client_updated_at: '2026-11-20T20:00:00.000Z',
    ...overrides,
  };
}

describe('domain/daily-wrapup', () => {
  const dateIso = '2026-11-20';
  const weekday = getIsoDayOfWeek(dateIso);

  const timePeriod = makePeriod({
    id: '00000000-0000-4000-8000-000000000001',
    title: 'الفجر',
    side: 'TIME_BOUND',
    sort_order: 0,
    start_anchor: 'FAJR',
    end_anchor: 'SUNRISE',
  });
  const groupB = makePeriod({
    id: '00000000-0000-4000-8000-000000000002',
    title: 'أوراد يومية',
    side: 'DAILY_GROUP',
    sort_order: 20,
  });
  const groupA = makePeriod({
    id: '00000000-0000-4000-8000-000000000003',
    title: 'القرآن والعلم',
    side: 'DAILY_GROUP',
    sort_order: 10,
  });
  const archivedGroup = makePeriod({
    id: '00000000-0000-4000-8000-000000000004',
    title: 'مجموعة مؤرشفة',
    side: 'DAILY_GROUP',
    sort_order: 5,
    archived_at: '2026-11-10',
  });
  const futureGroup = makePeriod({
    id: '00000000-0000-4000-8000-000000000005',
    title: 'مجموعة مستقبلية',
    side: 'DAILY_GROUP',
    sort_order: 6,
    active_from: '2026-11-25',
  });

  const actionTime = makeAction({
    id: '10000000-0000-4000-8000-000000000001',
    period_id: timePeriod.id,
    title: 'صلاة الفجر',
    sort_order: 1,
  });
  const actionA2 = makeAction({
    id: '10000000-0000-4000-8000-000000000002',
    period_id: groupA.id,
    title: 'حفظ ومراجعة',
    sort_order: 20,
    bound_time_period_id: timePeriod.id,
  });
  const actionA1 = makeAction({
    id: '10000000-0000-4000-8000-000000000003',
    period_id: groupA.id,
    title: 'ورد التلاوة',
    sort_order: 10,
    supports_percentage: true,
  });
  const actionB1 = makeAction({
    id: '10000000-0000-4000-8000-000000000004',
    period_id: groupB.id,
    title: 'الاستغفار',
    sort_order: 1,
  });
  const actionDisabledWeekday = makeAction({
    id: '10000000-0000-4000-8000-000000000005',
    period_id: groupB.id,
    title: 'درس أسبوعي',
    sort_order: 2,
    default_disabled_days: [weekday],
  });
  const actionOverrideEnabled = makeAction({
    id: '10000000-0000-4000-8000-000000000006',
    period_id: groupB.id,
    title: 'صيام تطوع',
    sort_order: 3,
    default_disabled_days: [weekday],
  });
  const actionArchived = makeAction({
    id: '10000000-0000-4000-8000-000000000007',
    period_id: groupA.id,
    title: 'عمل مؤرشف',
    sort_order: 30,
    archived_at: '2026-11-15',
  });
  const actionArchivedGroup = makeAction({
    id: '10000000-0000-4000-8000-000000000008',
    period_id: archivedGroup.id,
    title: 'عمل في مجموعة مؤرشفة',
    sort_order: 1,
  });

  const periods = [timePeriod, groupB, groupA, archivedGroup, futureGroup];
  const actions = [
    actionTime,
    actionA2,
    actionA1,
    actionB1,
    actionDisabledWeekday,
    actionOverrideEnabled,
    actionArchived,
    actionArchivedGroup,
  ];

  it('exposes canonical DAILY_WRAPUP_TAB_ID', () => {
    expect(DAILY_WRAPUP_TAB_ID).toBe('__daily_wrapup__');
  });

  it('summarizes active DAILY_GROUP periods ordered by sort_order, excluding TIME_BOUND, archived, and disabled items', () => {
    const logs: DailyLog[] = [
      makeLog(actionA1.id, dateIso, { status: 'PERCENT', percent_value: 60 }),
      makeLog(actionOverrideEnabled.id, dateIso, {
        availability_override: 'ENABLED',
        status: null,
      }),
      makeLog(actionB1.id, dateIso, {
        availability_override: 'DISABLED',
        status: null,
      }),
    ];

    const summary = getDailyGroupWrapUpSummary({
      actions,
      periods,
      logs,
      dateIso,
    });

    expect(summary.dateIso).toBe(dateIso);
    expect(summary.groups.map((g) => g.period.id)).toEqual([groupA.id, groupB.id]);

    expect(summary.groups[0]?.items.map((i) => i.action.id)).toEqual([
      actionA1.id,
      actionA2.id,
    ]);
    expect(summary.groups[0]?.loggedCount).toBe(1);
    expect(summary.groups[0]?.remainingCount).toBe(1);
    expect(summary.groups[0]?.totalCount).toBe(2);

    // actionB1 was disabled by availability_override; actionDisabledWeekday disabled by weekday;
    // only actionOverrideEnabled remains enabled in groupB
    expect(summary.groups[1]?.items.map((i) => i.action.id)).toEqual([
      actionOverrideEnabled.id,
    ]);
    expect(summary.groups[1]?.loggedCount).toBe(0);
    expect(summary.groups[1]?.remainingCount).toBe(1);
    expect(summary.groups[1]?.totalCount).toBe(1);

    expect(summary.totalCount).toBe(3);
    expect(summary.loggedCount).toBe(1);
    expect(summary.remainingCount).toBe(2);
    // actionA2 is bound to timePeriod, actionOverrideEnabled is unbound
    expect(summary.unboundRemainingCount).toBe(1);
    expect(summary.isAllLogged).toBe(false);

    expect(
      countUnloggedDailyGroupActions({ actions, periods, logs, dateIso }),
    ).toBe(2);
    expect(
      countUnloggedDailyGroupActions({
        actions,
        periods,
        logs,
        dateIso,
        unboundOnly: true,
      }),
    ).toBe(1);
    expect(
      countUnloggedDailyGroupActions({
        actions,
        periods,
        logs,
        dateIso,
        excludeActionIds: new Set([actionA2.id]),
      }),
    ).toBe(1);
  });

  it('supports ReadonlyMap logs input and sets isAllLogged when every enabled item is logged', () => {
    const logsMap = new Map<string, DailyLog>([
      [makeCellKey(actionA1.id, dateIso), makeLog(actionA1.id, dateIso, { status: 'DONE' })],
      [makeCellKey(actionA2.id, dateIso), makeLog(actionA2.id, dateIso, { status: 'MISSED' })],
      [makeCellKey(actionB1.id, dateIso), makeLog(actionB1.id, dateIso, { status: 'QADAA_DONE' })],
    ]);

    const summary = getDailyGroupWrapUpSummary({
      actions,
      periods,
      logs: logsMap,
      dateIso,
    });

    expect(summary.totalCount).toBe(3);
    expect(summary.loggedCount).toBe(3);
    expect(summary.remainingCount).toBe(0);
    expect(summary.unboundRemainingCount).toBe(0);
    expect(summary.isAllLogged).toBe(true);
    expect(
      countUnloggedDailyGroupActions({
        actions,
        periods,
        logs: logsMap,
        dateIso,
      }),
    ).toBe(0);
  });
});
