import { describe, expect, it } from 'vitest';
import {
  TEMPLATE_CATALOG,
  buildTemplateBundle,
  computeHistorySafeArchiveDate,
  detectNewlyCompletedMilestone,
  get48hCatchUpItems,
  isActionCellExpired,
  planDeferToQadaa,
  planExcuseDay,
  planPeriodDone,
  resolveActionEffectiveBoundPeriodId,
  type Action,
  type DailyLog,
  type Period,
  type PrayerSettingsInput,
  type ResolvedPeriodWindow,
} from '@/domain';

const TEST_SETTINGS: PrayerSettingsInput = {
  rollover_mode: 'FAJR',
  iana_timezone: 'Africa/Cairo',
  latitude: 30.0444,
  longitude: 31.2357,
  calc_method: 'Egyptian',
  asr_madhhab: 'Shafi',
  prayer_offsets: {
    fajr: 0,
    sunrise: 0,
    dhuhr: 0,
    asr: 0,
    maghrib: 0,
    isha: 0,
  },
};

function makePeriod(
  overrides: Partial<Period> & { id: string; title: string },
): Period {
  return {
    side: 'TIME_BOUND',
    start_anchor: 'FIXED_TIME',
    start_offset_min: 0,
    start_fixed_hhmm: '05:00',
    end_anchor: 'FIXED_TIME',
    end_offset_min: 0,
    end_fixed_hhmm: '07:00',
    ntfy_enabled: true,
    ntfy_mode: 'pre_expiry',
    ntfy_offset_min: 15,
    sort_order: 1,
    active_from: '2026-12-01',
    archived_at: null,
    ...overrides,
  };
}

function makeAction(
  overrides: Partial<Action> & { id: string; period_id: string; title: string },
): Action {
  return {
    bound_time_period_id: null,
    bound_time_period_ids: [],
    is_mosque_action: false,
    is_qadaa_eligible: true,
    supports_percentage: false,
    include_in_normal_day_preset: false,
    analytics_role: 'standard',
    default_disabled_days: [],
    disabled_days_schedule: [],
    sort_order: 1,
    active_from: '2026-12-01',
    archived_at: null,
    ...overrides,
  };
}

function makeLog(overrides: Partial<DailyLog> & { action_id: string; log_date: string }): DailyLog {
  return {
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
    client_updated_at: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('Batch D Domain Hardening (v2.1.3)', () => {
  it('exposes calm level_0 starter pack as first catalog entry with ~11 deeds', () => {
    expect(TEMPLATE_CATALOG[0]?.id).toBe('level_0');
    const pack = buildTemplateBundle('level_0', '2026-12-01');
    expect(pack.periods.length).toBeGreaterThanOrEqual(5);
    expect(pack.actions.length).toBeGreaterThanOrEqual(9);
    expect(pack.actions.length).toBeLessThanOrEqual(14);
  });

  it('suppresses Day-1 pre-signup expired flags in isActionCellExpired, get48hCatchUpItems, and planDeferToQadaa (NEW-02)', () => {
    const fajr = makePeriod({
      id: 'p-fajr',
      title: 'الفجر',
      start_fixed_hhmm: '05:00',
      end_fixed_hhmm: '06:30',
    });
    const asr = makePeriod({
      id: 'p-asr',
      title: 'العصر',
      start_fixed_hhmm: '15:00',
      end_fixed_hhmm: '17:00',
      sort_order: 2,
    });
    // User signed up at 14:00 Cairo (12:00 UTC) on 2026-12-01
    const signupIso = '2026-12-01T12:00:00.000Z';
    const fajrAction = makeAction({
      id: 'a-fajr',
      period_id: 'p-fajr',
      title: 'صلاة الفجر',
      active_from: '2026-12-01',
      created_at: signupIso,
    });
    const asrAction = makeAction({
      id: 'a-asr',
      period_id: 'p-asr',
      title: 'صلاة العصر',
      active_from: '2026-12-01',
      created_at: signupIso,
    });
    // Current time: 18:00 Cairo (16:00 UTC) on 2026-12-01
    const nowMs = Date.parse('2026-12-01T16:00:00.000Z');
    const periods = [fajr, asr];
    const periodsById = new Map(periods.map((p) => [p.id, p]));
    const actions = [fajrAction, asrAction];

    // Fajr ended at 06:30 Cairo BEFORE signup (14:00 Cairo) -> NOT expired on Day 1!
    expect(
      isActionCellExpired(
        fajrAction,
        '2026-12-01',
        periodsById,
        periods,
        TEST_SETTINGS,
        nowMs,
      ),
    ).toBe(false);

    // Asr ended at 17:00 Cairo AFTER signup (14:00 Cairo) -> IS expired!
    expect(
      isActionCellExpired(
        asrAction,
        '2026-12-01',
        periodsById,
        periods,
        TEST_SETTINGS,
        nowMs,
      ),
    ).toBe(true);

    // Both get48hCatchUpItems and planDeferToQadaa include ONLY Asr, never pre-signup Fajr
    const catchUp = get48hCatchUpItems({
      actions,
      periods,
      targetVersions: [],
      logs: [],
      settings: TEST_SETTINGS,
      now: nowMs,
    });
    expect(catchUp.map((i) => i.action.id)).toEqual(['a-asr']);

    const deferred = planDeferToQadaa({
      logDate: '2026-12-01',
      actions,
      periods,
      settings: TEST_SETTINGS,
      logsByKey: new Map(),
      now: nowMs,
    });
    expect(deferred.map((m) => m.action_id)).toEqual(['a-asr']);
  });

  it('prefers the latest-ending open bound period when multiple bound periods overlap simultaneously (UX-P2-01)', () => {
    const pEarly = makePeriod({ id: 'p-early', title: 'مبكّر', sort_order: 1 });
    const pLate = makePeriod({ id: 'p-late', title: 'متأخر', sort_order: 2 });
    const dailyGroup = makePeriod({
      id: 'p-daily',
      title: 'يومي',
      side: 'DAILY_GROUP',
      start_anchor: null,
      start_fixed_hhmm: null,
      end_anchor: null,
      end_fixed_hhmm: null,
      sort_order: 10,
    });
    const boundAction = makeAction({
      id: 'a-bound',
      period_id: 'p-daily',
      bound_time_period_ids: ['p-early', 'p-late'],
      title: 'ورد متعدد',
    });

    const wEarly: ResolvedPeriodWindow = {
      periodId: 'p-early',
      period: pEarly,
      islamicDate: '2026-12-01',
      startInstant: Date.parse('2026-12-01T08:00:00Z'),
      endInstant: Date.parse('2026-12-01T10:00:00Z'),
      isOpen: true,
      isExpired: false,
      isPreExpiry: false,
      elapsedRatio: 0.5,
      remainingMinutes: 60,
    };
    const wLate: ResolvedPeriodWindow = {
      periodId: 'p-late',
      period: pLate,
      islamicDate: '2026-12-01',
      startInstant: Date.parse('2026-12-01T08:30:00Z'),
      endInstant: Date.parse('2026-12-01T12:00:00Z'),
      isOpen: true,
      isExpired: false,
      isPreExpiry: false,
      elapsedRatio: 0.25,
      remainingMinutes: 180,
    };
    const lookup = new Map<string, ResolvedPeriodWindow>([
      ['p-early', wEarly],
      ['p-late', wLate],
    ]);

    const resolved = resolveActionEffectiveBoundPeriodId({
      action: boundAction,
      activeTimePeriods: [pEarly, pLate, dailyGroup],
      windowLookup: lookup,
      liveOpenPeriodIds: new Set(['p-early', 'p-late']),
      log: undefined,
      isToday: true,
      isPastDay: false,
      nowMs: Date.parse('2026-12-01T09:00:00Z'),
    });
    expect(resolved).toBe('p-late');

    // Once logged while both periods are simultaneously open, it MUST stay in p-late (no teleporting to p-early!)
    const resolvedLogged = resolveActionEffectiveBoundPeriodId({
      action: boundAction,
      activeTimePeriods: [pEarly, pLate, dailyGroup],
      windowLookup: lookup,
      liveOpenPeriodIds: new Set(['p-early', 'p-late']),
      log: makeLog({
        action_id: 'a-bound',
        log_date: '2026-12-01',
        status: 'DONE',
        client_updated_at: '2026-12-01T09:05:00.000Z',
      }),
      isToday: true,
      isPastDay: false,
      nowMs: Date.parse('2026-12-01T09:06:00Z'),
    });
    expect(resolvedLogged).toBe('p-late');
  });

  it('includes supports_percentage actions by default in planPeriodDone and skips them when excludePercentageFromBulkDone is true (v2.3.1)', () => {
    const p1 = makePeriod({ id: 'p1', title: 'الضحى' });
    const aNormal = makeAction({
      id: 'a1',
      period_id: 'p1',
      title: 'ركعتان',
      supports_percentage: false,
    });
    const aPct = makeAction({
      id: 'a2',
      period_id: 'p1',
      title: 'قراءة',
      supports_percentage: true,
    });
    const defaultPlanned = planPeriodDone({
      periodId: 'p1',
      logDate: '2026-12-01',
      actions: [aNormal, aPct],
      periods: [p1],
      logsByKey: new Map(),
    });
    expect(defaultPlanned.map((m) => m.action_id)).toEqual(['a1', 'a2']);
    expect(defaultPlanned[1]?.status).toBe('DONE');
    expect(defaultPlanned[1]?.percent_value).toBeNull();

    const excludedPlanned = planPeriodDone({
      periodId: 'p1',
      logDate: '2026-12-01',
      actions: [aNormal, aPct],
      periods: [p1],
      logsByKey: new Map(),
      excludePercentageFromBulkDone: true,
    });
    expect(excludedPlanned.map((m) => m.action_id)).toEqual(['a1']);
  });

  it('plans compassionate excuse-day mutations only for unlogged active enabled cells (M-13)', () => {
    const p1 = makePeriod({ id: 'p1', title: 'الفجر' });
    const a1 = makeAction({ id: 'a1', period_id: 'p1', title: 'عمل 1' });
    const a2 = makeAction({ id: 'a2', period_id: 'p1', title: 'عمل 2' });
    const a3 = makeAction({
      id: 'a3',
      period_id: 'p1',
      title: 'عمل 3 معطل',
      default_disabled_days: [2], // 2026-12-01 is Tuesday (ISO 2)
    });
    const logsByKey = new Map<string, DailyLog>([
      ['a1::2026-12-01', makeLog({ action_id: 'a1', log_date: '2026-12-01', status: 'DONE' })],
      [
        'a4::2026-12-01',
        makeLog({ action_id: 'a4', log_date: '2026-12-01', status: 'MISSED' }),
      ],
    ]);
    const a4 = makeAction({ id: 'a4', period_id: 'p1', title: 'عمل 4 فائت' });
    const planned = planExcuseDay({
      logDate: '2026-12-01',
      actions: [a1, a2, a3, a4],
      periods: [p1],
      logsByKey,
    });
    // Preserves already-logged DONE and MISSED cells when onlyUnlogged=true (default)
    expect(planned.map((m) => m.action_id)).toEqual(['a2']);
    expect(planned[0]?.availability_override).toBe('DISABLED');
    expect(planned[0]?.status).toBeNull();

    // When includeMissed=true, excuses BOTH empty and MISSED cells while preserving DONE
    const plannedWithMissed = planExcuseDay({
      logDate: '2026-12-01',
      actions: [a1, a2, a3, a4],
      periods: [p1],
      logsByKey,
      includeMissed: true,
    });
    expect(plannedWithMissed.map((m) => m.action_id)).toEqual(['a2', 'a4']);
    expect(plannedWithMissed.every((m) => m.availability_override === 'DISABLED' && m.status === null)).toBe(true);
  });

  it('computes history-safe archive date honoring archived_at >= active_from (M-13)', () => {
    expect(computeHistorySafeArchiveDate('2026-11-20', '2026-12-01')).toBe(
      '2026-11-30',
    );
    expect(computeHistorySafeArchiveDate('2026-12-01', '2026-12-01')).toBe(
      '2026-12-01',
    );
  });

  it('suppresses period-tier celebration fanfare for 1-item periods (NEW-11)', () => {
    const p1 = makePeriod({ id: 'p1', title: 'فترة واحدة' });
    const p2 = makePeriod({ id: 'p2', title: 'فترة ثانية', sort_order: 2 });
    const a1 = makeAction({ id: 'a1', period_id: 'p1', title: 'عمل وحيد' });
    const a2 = makeAction({ id: 'a2', period_id: 'p2', title: 'عمل آخر' });
    const res = detectNewlyCompletedMilestone({
      mutatedCells: [{ actionId: 'a1', logDate: '2026-12-01' }],
      weekDates: ['2026-12-01'],
      actions: [a1, a2],
      periods: [p1, p2],
      prevLogsByKey: new Map(),
      nextLogsByKey: new Map([
        [
          'a1::2026-12-01',
          {
            action_id: 'a1',
            log_date: '2026-12-01',
            availability_override: null,
            status: 'DONE',
          },
        ],
      ]),
    });
    expect(res).toEqual({ tier: 'action' });
  });
});
