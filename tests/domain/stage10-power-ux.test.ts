import { describe, expect, it } from 'vitest';
import {
  applyDisabledDaysScheduleUpdate,
  countExcludedPercentageInPeriod,
  getActionBoundPeriodIds,
  getGoverningWindowForAction,
  planPeriodDone,
  resolveActionEffectiveBoundPeriodId,
  resolveCellAvailability,
  resolveDisabledDaysForDate,
  resolvePeriodWindowsForDay,
  type Action,
  type DailyLog,
  type Period,
  type PrayerSettingsInput,
} from '@/domain';
import {
  buildStarterPack,
  STARTER_PACK_PERIOD_IDS,
} from '@/domain/starter-pack';

const CAIRO_SETTINGS: PrayerSettingsInput = {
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
    client_updated_at: `${logDate}T08:00:00.000Z`,
    ...overrides,
  };
}

describe('Stage 10 Power UX — Domain Rules', () => {
  const pack = buildStarterPack('2026-11-01');
  const periods = pack.periods;
  const periodsById = new Map<string, Period>(periods.map((p) => [p.id, p]));

  describe('Versioned disabled_days_schedule', () => {
    it('preserves historical disabled rules before effective_from and applies new rule on/after effective_from', () => {
      // Legacy rule: disabled on Friday (5)
      const firstUpdate = applyDisabledDaysScheduleUpdate({
        currentDefaultDisabledDays: [5],
        currentSchedule: [],
        nextDisabledDays: [4, 5], // Thu + Fri starting 2026-12-03
        effectiveFrom: '2026-12-03',
        applyFromStart: false,
      });

      expect(firstUpdate.default_disabled_days).toEqual([4, 5]);
      expect(firstUpdate.disabled_days_schedule).toEqual([
        { effective_from: '1970-01-01', disabled_days: [5] },
        { effective_from: '2026-12-03', disabled_days: [4, 5] },
      ]);

      const action: Pick<
        Action,
        'active_from' | 'archived_at' | 'default_disabled_days' | 'disabled_days_schedule'
      > = {
        active_from: '2026-11-01',
        archived_at: null,
        ...firstUpdate,
      };

      // Thursday 2026-11-26 (before 2026-12-03) must remain ENABLED (only Friday was disabled)
      expect(resolveDisabledDaysForDate(action, '2026-11-26')).toEqual([5]);
      expect(resolveCellAvailability(action, null, '2026-11-26').isEnabled).toBe(true);
      // Friday 2026-11-27 (before 2026-12-03) remains DISABLED
      expect(resolveCellAvailability(action, null, '2026-11-27').isEnabled).toBe(false);

      // Thursday 2026-12-03 (on effective_from) becomes DISABLED
      expect(resolveDisabledDaysForDate(action, '2026-12-03')).toEqual([4, 5]);
      expect(resolveCellAvailability(action, null, '2026-12-03').isEnabled).toBe(false);
    });

    it('applyFromStart clears schedule history and applies retroactively', () => {
      const reset = applyDisabledDaysScheduleUpdate({
        currentDefaultDisabledDays: [5],
        currentSchedule: [
          { effective_from: '1970-01-01', disabled_days: [5] },
          { effective_from: '2026-12-03', disabled_days: [4, 5] },
        ],
        nextDisabledDays: [6],
        effectiveFrom: '2026-12-05',
        applyFromStart: true,
      });

      expect(reset.default_disabled_days).toEqual([6]);
      expect(reset.disabled_days_schedule).toEqual([]);
      expect(resolveDisabledDaysForDate(reset, '2026-11-20')).toEqual([6]);
    });
  });

  describe('Multi-period binding placement & governing window', () => {
    const logDate = '2026-12-03';
    const windows = resolvePeriodWindowsForDay(
      logDate,
      periods,
      CAIRO_SETTINGS,
      Date.parse('2026-12-03T10:00:00.000Z'),
      { includeInactive: true },
    );
    const windowLookup = new Map(windows.map((w) => [w.periodId, w]));
    const activeTimePeriods = periods.filter((p) => p.side === 'TIME_BOUND');

    const fajrWin = windowLookup.get(STARTER_PACK_PERIOD_IDS.FAJR)!;
    const morningWin = windowLookup.get(STARTER_PACK_PERIOD_IDS.DHUHA_MORNING)!;
    const dhuhrWin = windowLookup.get(STARTER_PACK_PERIOD_IDS.DHUHR)!;
    const asrWin = windowLookup.get(STARTER_PACK_PERIOD_IDS.ASR)!;

    const multiBoundAction: Action = {
      ...pack.actions.find(
        (a) => a.period_id === STARTER_PACK_PERIOD_IDS.GROUP_DAILY_HABITS,
      )!,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'مذاكرة دروس العلم',
      supports_percentage: false,
      bound_time_period_id: STARTER_PACK_PERIOD_IDS.FAJR,
      bound_time_period_ids: [
        STARTER_PACK_PERIOD_IDS.FAJR,
        STARTER_PACK_PERIOD_IDS.DHUHA_MORNING,
        STARTER_PACK_PERIOD_IDS.DHUHR,
      ],
    };

    it('moves across bound periods as windows progress while unlogged, and sticks in last bound period after expiry', () => {
      expect(getActionBoundPeriodIds(multiBoundAction)).toHaveLength(3);

      // During Fajr -> shows in Fajr
      expect(
        resolveActionEffectiveBoundPeriodId({
          action: multiBoundAction,
          activeTimePeriods,
          windowLookup,
          liveOpenPeriodIds: new Set([STARTER_PACK_PERIOD_IDS.FAJR]),
          log: null,
          isToday: true,
          isPastDay: false,
          nowMs: fajrWin.startInstant + 60_000,
        }),
      ).toBe(STARTER_PACK_PERIOD_IDS.FAJR);

      // During Morning -> moves to Morning
      expect(
        resolveActionEffectiveBoundPeriodId({
          action: multiBoundAction,
          activeTimePeriods,
          windowLookup,
          liveOpenPeriodIds: new Set([STARTER_PACK_PERIOD_IDS.DHUHA_MORNING]),
          log: null,
          isToday: true,
          isPastDay: false,
          nowMs: morningWin.startInstant + 60_000,
        }),
      ).toBe(STARTER_PACK_PERIOD_IDS.DHUHA_MORNING);

      // During Asr (all 3 passed) -> sticks in Dhuhr (last bound period)
      expect(
        resolveActionEffectiveBoundPeriodId({
          action: multiBoundAction,
          activeTimePeriods,
          windowLookup,
          liveOpenPeriodIds: new Set([STARTER_PACK_PERIOD_IDS.ASR]),
          log: null,
          isToday: true,
          isPastDay: false,
          nowMs: asrWin.startInstant + 60_000,
        }),
      ).toBe(STARTER_PACK_PERIOD_IDS.DHUHR);
    });

    it('stops jumping forward once logged early inside an earlier bound window', () => {
      const doneInFajr = makeLog(multiBoundAction.id, logDate, {
        status: 'DONE',
        client_updated_at: new Date(fajrWin.startInstant + 120_000).toISOString(),
      });

      // Even when Morning is now live, action stays pinned to Fajr where it was logged
      expect(
        resolveActionEffectiveBoundPeriodId({
          action: multiBoundAction,
          activeTimePeriods,
          windowLookup,
          liveOpenPeriodIds: new Set([STARTER_PACK_PERIOD_IDS.DHUHA_MORNING]),
          log: doneInFajr,
          isToday: true,
          isPastDay: false,
          nowMs: morningWin.startInstant + 60_000,
        }),
      ).toBe(STARTER_PACK_PERIOD_IDS.FAJR);
    });

    it('uses the last bound period window as the governing expiry window', () => {
      const gov = getGoverningWindowForAction(
        multiBoundAction,
        logDate,
        periodsById,
        periods,
        CAIRO_SETTINGS,
        dhuhrWin.startInstant,
      );
      expect(gov?.periodId).toBe(STARTER_PACK_PERIOD_IDS.DHUHR);
    });
  });

  describe('Group-level planPeriodDone & multi-bound bulk exclusion setting', () => {
    const logDate = '2026-12-03';
    const dailyGroupId = STARTER_PACK_PERIOD_IDS.GROUP_DAILY_HABITS;
    const multiBoundAction: Action = {
      ...pack.actions.find((a) => a.period_id === dailyGroupId)!,
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      title: 'مراجعة يومية مرنة',
      supports_percentage: false,
      default_disabled_days: [],
      bound_time_period_id: STARTER_PACK_PERIOD_IDS.FAJR,
      bound_time_period_ids: [
        STARTER_PACK_PERIOD_IDS.FAJR,
        STARTER_PACK_PERIOD_IDS.DHUHR,
      ],
    };

    const pctGroupAction: Action = {
      ...multiBoundAction,
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      title: 'عمل بنسبة مئوية',
      supports_percentage: true,
      bound_time_period_id: null,
      bound_time_period_ids: [],
    };

    const testActions = [...pack.actions, multiBoundAction, pctGroupAction];

    it('plans DONE for all remaining active actions (including percentage by default) in a DAILY_GROUP and skips percentage only when opted in', () => {
      const defaultPlanned = planPeriodDone({
        periodId: dailyGroupId,
        logDate,
        actions: testActions,
        periods,
        logsByKey: new Map(),
      });
      const defaultIds = defaultPlanned.map((p) => p.action_id);
      expect(defaultIds).toContain(multiBoundAction.id);
      expect(defaultIds).toContain(pctGroupAction.id);

      const excludedPlanned = planPeriodDone({
        periodId: dailyGroupId,
        logDate,
        actions: testActions,
        periods,
        logsByKey: new Map(),
        excludePercentageFromBulkDone: true,
      });
      const excludedIds = excludedPlanned.map((p) => p.action_id);
      expect(excludedIds).toContain(multiBoundAction.id);
      expect(excludedIds).not.toContain(pctGroupAction.id);
    });

    it('countExcludedPercentageInPeriod respects excludeMultiBoundFromBulkDone so multi-bound exclusions are not misattributed to percentage exclusion', () => {
      const multiBoundPctAction: Action = {
        ...multiBoundAction,
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        title: 'ورد متعدد الفترات بنسبة',
        supports_percentage: true,
      };
      const effMap = new Map<string, string | null>([
        [multiBoundPctAction.id, STARTER_PACK_PERIOD_IDS.FAJR],
      ]);

      // When excludeMultiBoundFromBulkDone = true in FAJR (not last bound period),
      // multiBoundPctAction is excluded by multi-bound rule, NOT percentage rule!
      const excludedWhenMultiBoundOff = countExcludedPercentageInPeriod({
        periodId: STARTER_PACK_PERIOD_IDS.FAJR,
        logDate,
        actions: [...testActions, multiBoundPctAction],
        periods,
        logsByKey: new Map(),
        includeBoundActions: true,
        effectiveBoundPeriodByActionId: effMap,
        excludeMultiBoundFromBulkDone: false,
      });
      const excludedWhenMultiBoundOn = countExcludedPercentageInPeriod({
        periodId: STARTER_PACK_PERIOD_IDS.FAJR,
        logDate,
        actions: [...testActions, multiBoundPctAction],
        periods,
        logsByKey: new Map(),
        includeBoundActions: true,
        effectiveBoundPeriodByActionId: effMap,
        excludeMultiBoundFromBulkDone: true,
      });
      expect(excludedWhenMultiBoundOff).toBe(excludedWhenMultiBoundOn + 1);
    });

    it('includes multi-bound action in Fajr Done All by default (exclude=false) and excludes it before last bound when exclude=true', () => {
      const effMap = new Map<string, string | null>([
        [multiBoundAction.id, STARTER_PACK_PERIOD_IDS.FAJR],
      ]);

      const defaultPlan = planPeriodDone({
        periodId: STARTER_PACK_PERIOD_IDS.FAJR,
        logDate,
        actions: testActions,
        periods,
        logsByKey: new Map(),
        includeBoundActions: true,
        effectiveBoundPeriodByActionId: effMap,
        excludeMultiBoundFromBulkDone: false,
      });
      expect(defaultPlan.map((p) => p.action_id)).toContain(multiBoundAction.id);

      const excludedPlan = planPeriodDone({
        periodId: STARTER_PACK_PERIOD_IDS.FAJR,
        logDate,
        actions: testActions,
        periods,
        logsByKey: new Map(),
        includeBoundActions: true,
        effectiveBoundPeriodByActionId: effMap,
        excludeMultiBoundFromBulkDone: true,
      });
      expect(excludedPlan.map((p) => p.action_id)).not.toContain(
        multiBoundAction.id,
      );

      // On last bound period (DHUHR), even with exclude=true it IS included
      const lastPeriodMap = new Map<string, string | null>([
        [multiBoundAction.id, STARTER_PACK_PERIOD_IDS.DHUHR],
      ]);
      const lastPeriodPlan = planPeriodDone({
        periodId: STARTER_PACK_PERIOD_IDS.DHUHR,
        logDate,
        actions: testActions,
        periods,
        logsByKey: new Map(),
        includeBoundActions: true,
        effectiveBoundPeriodByActionId: lastPeriodMap,
        excludeMultiBoundFromBulkDone: true,
      });
      expect(lastPeriodPlan.map((p) => p.action_id)).toContain(
        multiBoundAction.id,
      );
    });
  });
});
