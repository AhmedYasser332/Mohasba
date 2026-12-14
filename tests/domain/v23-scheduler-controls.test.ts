import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRAYER_QUIET_WINDOWS,
  buildNativeSchedulerSnapshot,
  computeCompletedPeriodKeys,
  computeTrayPeriodWindows,
  normalizeAlarmRuleDefaults,
  normalizeClientAlarmRuleDefaults,
  type Action,
  type AlarmRule,
  type AppSettings,
  type DailyLog,
  type Period,
} from '@/domain';

const FAJR_PERIOD_ID = '11111111-1111-4111-8111-111111111111';
const DHUHR_PERIOD_ID = '22222222-2222-4222-8222-222222222222';
const ACTION_FAJR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACTION_DHUHR_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const BASE_SETTINGS: AppSettings = {
  id: 1,
  rollover_mode: 'FAJR',
  iana_timezone: 'Africa/Cairo',
  city_name: 'Cairo',
  latitude: 30.0444,
  longitude: 31.2357,
  calc_method: 'Egyptian',
  asr_madhhab: 'Shafi',
  prayer_offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
  week_start_day: 6,
  ntfy_master_enabled: false,
  quiet_start_hhmm: null,
  quiet_end_hhmm: null,
  digest_enabled: false,
  digest_hhmm: '22:00',
  backup_reminder_enabled: false,
  onboarding_completed: true,
  last_pruned_date: null,
  show_catchup_banner: true,
  show_normal_day_badge: true,
  show_hijri_date: true,
  exclude_multi_bound_from_bulk_done: false,
  exclude_percentage_from_bulk_done: false,
  ntfy_multi_bound_last_only: false,
  tutorial_completed_at: null,
  default_home_view: 'now',
  default_week_mode: 'standard',
  enter_key_mode: 'editor',
  keyboard_shortcuts: {},
  workspace_epoch: 1,
  web_push_enabled: false,
  app_badge_mode: 'current_period',
  last_seen_changelog_version: null,
  prayer_quiet_enabled: false,
  prayer_quiet_windows: DEFAULT_PRAYER_QUIET_WINDOWS,
  quiet_windows: [],
};

const PERIODS: Period[] = [
  {
    id: FAJR_PERIOD_ID,
    title: 'الفجر',
    side: 'TIME_BOUND',
    sort_order: 1,
    start_anchor: 'FAJR',
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: 'SUNRISE',
    end_offset_min: 0,
    end_fixed_hhmm: null,
    ntfy_enabled: true,
    ntfy_mode: 'pre_expiry',
    ntfy_offset_min: 20,
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: DHUHR_PERIOD_ID,
    title: 'الظهر',
    side: 'TIME_BOUND',
    sort_order: 2,
    start_anchor: 'DHUHR',
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: 'ASR',
    end_offset_min: 0,
    end_fixed_hhmm: null,
    ntfy_enabled: false,
    ntfy_mode: null,
    ntfy_offset_min: 20,
    active_from: '2026-01-01',
    archived_at: null,
  },
];

const ACTIONS: Action[] = [
  {
    id: ACTION_FAJR_ID,
    period_id: FAJR_PERIOD_ID,
    bound_time_period_id: null,
    bound_time_period_ids: [],
    title: 'صلاة الفجر',
    sort_order: 1,
    is_mosque_action: true,
    is_qadaa_eligible: true,
    supports_percentage: false,
    include_in_normal_day_preset: true,
    analytics_role: 'core_jamaah',
    default_disabled_days: [],
    disabled_days_schedule: [],
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: ACTION_DHUHR_ID,
    period_id: DHUHR_PERIOD_ID,
    bound_time_period_id: null,
    bound_time_period_ids: [],
    title: 'صلاة الظهر',
    sort_order: 1,
    is_mosque_action: true,
    is_qadaa_eligible: true,
    supports_percentage: false,
    include_in_normal_day_preset: true,
    analytics_role: 'core_jamaah',
    default_disabled_days: [],
    disabled_days_schedule: [],
    active_from: '2026-01-01',
    archived_at: null,
  },
];

describe('v2.3 Scheduler Controls, Device Filtering & Positive Completed Period Keys', () => {
  it('enforces normalizeAlarmRuleDefaults for target_devices, max_snoozes, and follow_up_check_min', () => {
    const gentle = normalizeAlarmRuleDefaults({
      id: '55555555-5555-4555-8555-555555555555',
      title: 'تذكير لطيف',
      anchor_type: 'fixed_time',
      fixed_hhmm: '10:00',
      alert_style: 'gentle',
      follow_up_check_min: 10,
    });
    expect(gentle.target_devices).toBe('all');
    expect(gentle.max_snoozes).toBe(3);
    expect(gentle.follow_up_check_min).toBeNull();

    const alarmUnlimited = normalizeAlarmRuleDefaults({
      id: '66666666-6666-4666-8666-666666666666',
      title: 'منبه الفجر',
      anchor_type: 'prayer',
      prayer_anchor: 'FAJR',
      alert_style: 'alarm',
      target_devices: 'desktop',
      max_snoozes: null,
      follow_up_check_min: 15,
    });
    expect(alarmUnlimited.target_devices).toBe('desktop');
    expect(alarmUnlimited.max_snoozes).toBeNull();
    expect(alarmUnlimited.follow_up_check_min).toBe(15);
  });

  it('filters rules by deviceClass without re-enabling legacy period reminders for mobile-only period rules', () => {
    const nowMs = Date.parse('2026-12-13T01:00:00.000Z');
    const rules: AlarmRule[] = [
      normalizeAlarmRuleDefaults({
        id: '77777777-7777-4777-8777-777777777777',
        title: 'منبه الفجر موبايل فقط',
        anchor_type: 'period',
        period_id: FAJR_PERIOD_ID,
        period_edge: 'start',
        alert_style: 'alarm',
        target_devices: 'mobile',
        max_snoozes: 2,
        follow_up_check_min: 5,
      }),
      normalizeAlarmRuleDefaults({
        id: '88888888-8888-4888-8888-888888888888',
        title: 'تذكير الظهر ديسكتوب فقط',
        anchor_type: 'fixed_time',
        fixed_hhmm: '13:00',
        alert_style: 'alarm',
        target_devices: 'desktop',
        max_snoozes: 1,
        follow_up_check_min: 10,
      }),
    ];

    const desktopSnap = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 2,
      deviceClass: 'desktop',
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: [],
      dailyLogs: [],
      alarmRules: rules,
    });

    expect(
      desktopSnap.alarms.some((a) => a.ruleId === '77777777-7777-4777-8777-777777777777'),
    ).toBe(false);
    // Legacy period reminder for FAJR must stay suppressed even on desktop
    expect(
      desktopSnap.alarms.some(
        (a) => a.source === 'period_legacy' && a.periodId === FAJR_PERIOD_ID,
      ),
    ).toBe(false);
    const desktopEvent = desktopSnap.alarms.find(
      (a) => a.ruleId === '88888888-8888-4888-8888-888888888888',
    );
    expect(desktopEvent).toBeDefined();
    expect(desktopEvent?.targetDevices).toBe('desktop');
    expect(desktopEvent?.maxSnoozes).toBe(1);
    expect(desktopEvent?.followUpCheckMin).toBe(10);

    const mobileSnap = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 2,
      deviceClass: 'mobile',
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: [],
      dailyLogs: [],
      alarmRules: rules,
    });
    expect(
      mobileSnap.alarms.some((a) => a.ruleId === '77777777-7777-4777-8777-777777777777'),
    ).toBe(true);
    expect(
      mobileSnap.alarms.some((a) => a.ruleId === '88888888-8888-4888-8888-888888888888'),
    ).toBe(false);
  });

  it('computes explicit positive completedPeriodKeys and sorted Tray period windows', () => {
    const nowMs = Date.parse('2026-12-13T10:00:00.000Z');
    const dailyLogs: DailyLog[] = [
      {
        action_id: ACTION_FAJR_ID,
        log_date: '2026-12-13',
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        target_version_id: null,
        note: null,
        note_updated_at: null,
        client_updated_at: '2026-12-13T04:00:00.000Z',
        row_version: 1,
        last_mutation_id: null,
        last_device_id: null,
      },
    ];

    const completed = computeCompletedPeriodKeys({
      nowMs,
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: [],
      dailyLogs,
    });

    expect(completed).toContain(`2026-12-13:${FAJR_PERIOD_ID}`);
    expect(completed).not.toContain(`2026-12-13:${DHUHR_PERIOD_ID}`);

    const trayWindows = computeTrayPeriodWindows({
      nowMs,
      settings: BASE_SETTINGS,
      periods: PERIODS,
    });
    expect(trayWindows.length).toBeGreaterThanOrEqual(3);
    expect(trayWindows.every((w) => w.endInstantMs > nowMs)).toBe(true);
    for (let i = 1; i < trayWindows.length; i++) {
      expect(trayWindows[i]!.startInstantMs).toBeGreaterThanOrEqual(
        trayWindows[i - 1]!.startInstantMs,
      );
    }
  });

  it('hydrates pre-v2.3 IDB alarm rules lacking v2.3 columns without dropping desktop rules', () => {
    const legacyCachedRule = {
      id: '99999999-9999-4999-8999-999999999999',
      title: 'منبه قديم من v2.2',
      enabled: true,
      anchor_type: 'fixed_time',
      prayer_anchor: null,
      period_id: null,
      period_edge: null,
      offset_min: 0,
      fixed_hhmm: '13:00',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      alert_style: 'alarm',
      snooze_min: 5,
      sound_id: 'water_drop',
      only_if_unlogged: false,
      bypass_sleep_quiet: false,
      respect_prayer_quiet: true,
      sort_order: 0,
    } as unknown as AlarmRule;

    const hydrated = normalizeClientAlarmRuleDefaults(legacyCachedRule);
    expect(hydrated.target_devices).toBe('all');
    expect(hydrated.max_snoozes).toBe(3);
    expect(hydrated.follow_up_check_min).toBeNull();

    // Even raw un-hydrated rule passed directly to buildNativeSchedulerSnapshot must not drop on desktop
    const snap = buildNativeSchedulerSnapshot({
      nowMs: Date.parse('2026-12-13T01:00:00.000Z'),
      horizonDays: 2,
      deviceClass: 'desktop',
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: [],
      dailyLogs: [],
      alarmRules: [legacyCachedRule],
    });
    const ev = snap.alarms.find(
      (a) => a.ruleId === '99999999-9999-4999-8999-999999999999',
    );
    expect(ev).toBeDefined();
    expect(ev?.targetDevices).toBe('all');
    expect(ev?.maxSnoozes).toBe(3);
    expect(ev?.followUpCheckMin).toBeNull();
  });

  it('includes active cross-midnight windows under MIDNIGHT rollover in computeTrayPeriodWindows and nightly_digest completion sentinel', () => {
    const midnightSettings: AppSettings = {
      ...BASE_SETTINGS,
      rollover_mode: 'MIDNIGHT',
    };
    const ishaPeriod: Period = {
      id: '33333333-3333-4333-8333-333333333333',
      title: 'العشاء وقيام الليل',
      side: 'TIME_BOUND',
      sort_order: 5,
      start_anchor: 'ISHA',
      start_offset_min: 0,
      start_fixed_hhmm: null,
      end_anchor: 'FAJR',
      end_offset_min: 0,
      end_fixed_hhmm: null,
      ntfy_enabled: false,
      ntfy_mode: null,
      ntfy_offset_min: 20,
      active_from: '2026-01-01',
      archived_at: null,
    };
    // 01:00 Cairo time (23:00Z previous UTC day) -> civil date is 2026-12-14, yesterday's Isha->Fajr window is active
    const nowMs = Date.parse('2026-12-13T23:00:00.000Z');
    const windows = computeTrayPeriodWindows({
      nowMs,
      settings: midnightSettings,
      periods: [ishaPeriod],
    });
    const activeCrossMidnight = windows.find(
      (w) =>
        w.periodId === ishaPeriod.id &&
        w.startInstantMs <= nowMs &&
        w.endInstantMs > nowMs,
    );
    expect(activeCrossMidnight).toBeDefined();
    expect(activeCrossMidnight?.islamicDate).toBe('2026-12-13');

    // When all actions for 2026-12-13 are logged, completedPeriodKeys emits __nightly_digest__ sentinel
    const allLogged: DailyLog[] = [
      {
        action_id: ACTION_FAJR_ID,
        log_date: '2026-12-13',
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        target_version_id: null,
        note: null,
        note_updated_at: null,
        client_updated_at: '2026-12-13T04:00:00.000Z',
        row_version: 1,
        last_mutation_id: null,
        last_device_id: null,
      },
      {
        action_id: ACTION_DHUHR_ID,
        log_date: '2026-12-13',
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        target_version_id: null,
        note: null,
        note_updated_at: null,
        client_updated_at: '2026-12-13T11:00:00.000Z',
        row_version: 1,
        last_mutation_id: null,
        last_device_id: null,
      },
    ];
    // When all active actions (including 48h catch-up window) are logged, __nightly_digest__ IS marked complete
    const activeTodayPeriods = PERIODS.map((p) => ({
      ...p,
      active_from: '2026-12-13',
    }));
    const activeTodayActions = ACTIONS.map((a) => ({
      ...a,
      active_from: '2026-12-13',
    }));
    const completed = computeCompletedPeriodKeys({
      nowMs: Date.parse('2026-12-13T14:00:00.000Z'),
      settings: BASE_SETTINGS,
      periods: activeTodayPeriods,
      actions: activeTodayActions,
      targetVersions: [],
      dailyLogs: allLogged,
    });
    expect(completed).toContain('2026-12-13:__nightly_digest__');

    // If yesterday (2026-12-12) has expired unlogged 48h catch-up items, today's __nightly_digest__ must NOT be marked complete
    const completedWithCatchUp = computeCompletedPeriodKeys({
      nowMs: Date.parse('2026-12-13T14:00:00.000Z'),
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: [],
      dailyLogs: allLogged,
    });
    expect(completedWithCatchUp).not.toContain('2026-12-13:__nightly_digest__');
    // At 07:00 UTC (09:00 Cairo) when digest_enabled=true (22:00) and today's DHUHR is still upcoming & unlogged,
    // __nightly_digest__ MUST NOT be prematurely marked complete before 22:00!
    const morningCompleted = computeCompletedPeriodKeys({
      nowMs: Date.parse('2026-12-13T07:00:00.000Z'),
      settings: { ...BASE_SETTINGS, digest_enabled: true, digest_hhmm: '22:00' },
      periods: activeTodayPeriods,
      actions: activeTodayActions,
      targetVersions: [],
      dailyLogs: allLogged.filter((l) => l.action_id === ACTION_FAJR_ID),
    });
    expect(morningCompleted).not.toContain('2026-12-13:__nightly_digest__');
  });
});
