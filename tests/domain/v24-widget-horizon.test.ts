import { describe, expect, it } from 'vitest';
import {
  ANDROID_COMPACT_WIDGET_DEFAULT_PRIVACY,
  ANDROID_DEFAULT_PREFS,
  DEFAULT_PRAYER_QUIET_WINDOWS,
  WIDGET_ACTION_FLAG_BULK_MOSQUE,
  WIDGET_ACTION_FLAG_BULK_PERIOD,
  WIDGET_ACTION_FLAG_COMPLETION_REQUIRED,
  buildNativeSchedulerSnapshot,
  buildWidgetHorizonSnapshot,
  computeCompletedPeriodKeys,
  computeNextIslamicRolloverMs,
  computeNextWidgetTransitionMs,
  formatAlarmAckKey,
  isPeriodCompletedOfflineInHorizon,
  makeCellKey,
  makePeriodKey,
  normalizeAndroidRuntimePrefs,
  planMosqueDone,
  planPeriodDone,
  resolveActiveWindow,
  resolvePeriodWindowsForDay,
  resolveWidgetStateAtInstant,
  type Action,
  type AlarmRule,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '@/domain';

const FAJR_ID = '11111111-1111-4111-8111-111111111111';
const DHUHR_ID = '22222222-2222-4222-8222-222222222222';
const ASR_ID = '33333333-3333-4333-8333-333333333333';
const DAILY_GROUP_ID = '44444444-4444-4444-8444-444444444444';

const ACT_MOSQUE_STD = 'aaaa0001-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACT_MOSQUE_PCT = 'aaaa0002-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACT_REGULAR = 'aaaa0003-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACT_MULTI_BOUND = 'aaaa0004-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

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
  exclude_multi_bound_from_bulk_done: true,
  exclude_percentage_from_bulk_done: true,
  ntfy_multi_bound_last_only: true,
  tutorial_completed_at: null,
  default_home_view: 'now',
  default_week_mode: 'standard',
  enter_key_mode: 'editor',
  keyboard_shortcuts: {},
  workspace_epoch: 7,
  web_push_enabled: false,
  app_badge_mode: 'current_period',
  last_seen_changelog_version: null,
  prayer_quiet_enabled: false,
  prayer_quiet_windows: DEFAULT_PRAYER_QUIET_WINDOWS,
  quiet_windows: [],
};

const PERIODS: Period[] = [
  {
    id: FAJR_ID,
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
    ntfy_offset_min: 15,
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: DHUHR_ID,
    title: 'الظهر',
    side: 'TIME_BOUND',
    sort_order: 2,
    start_anchor: 'DHUHR',
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: 'ASR',
    end_offset_min: 0,
    end_fixed_hhmm: null,
    ntfy_enabled: true,
    ntfy_mode: 'pre_expiry',
    ntfy_offset_min: 15,
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: ASR_ID,
    title: 'العصر',
    side: 'TIME_BOUND',
    sort_order: 3,
    start_anchor: 'ASR',
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: 'MAGHRIB',
    end_offset_min: 0,
    end_fixed_hhmm: null,
    ntfy_enabled: true,
    ntfy_mode: 'pre_expiry',
    ntfy_offset_min: 15,
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: DAILY_GROUP_ID,
    title: 'أوراد يومية',
    side: 'DAILY_GROUP',
    sort_order: 10,
    start_anchor: null,
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: null,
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
    id: ACT_MOSQUE_STD,
    period_id: DHUHR_ID,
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
  {
    id: ACT_MOSQUE_PCT,
    period_id: DHUHR_ID,
    bound_time_period_id: null,
    bound_time_period_ids: [],
    title: 'قراءة القرآن بالمسجد',
    sort_order: 2,
    is_mosque_action: true,
    is_qadaa_eligible: false,
    supports_percentage: true,
    include_in_normal_day_preset: true,
    analytics_role: 'standard',
    default_disabled_days: [],
    disabled_days_schedule: [],
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: ACT_REGULAR,
    period_id: DHUHR_ID,
    bound_time_period_id: null,
    bound_time_period_ids: [],
    title: 'أذكار بعد الظهر',
    sort_order: 3,
    is_mosque_action: false,
    is_qadaa_eligible: false,
    supports_percentage: false,
    include_in_normal_day_preset: true,
    analytics_role: 'standard',
    default_disabled_days: [],
    disabled_days_schedule: [],
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: ACT_MULTI_BOUND,
    period_id: DAILY_GROUP_ID,
    bound_time_period_id: DHUHR_ID,
    bound_time_period_ids: [DHUHR_ID, ASR_ID],
    title: 'ورد التلاوة المرن',
    sort_order: 4,
    is_mosque_action: false,
    is_qadaa_eligible: false,
    supports_percentage: false,
    include_in_normal_day_preset: true,
    analytics_role: 'standard',
    default_disabled_days: [],
    disabled_days_schedule: [],
    active_from: '2026-01-01',
    archived_at: null,
  },
];

const TARGET_VERSIONS: TargetVersion[] = [
  {
    id: 'tttt0001-tttt-4ttt-8ttt-tttttttttttt',
    action_id: ACT_MOSQUE_PCT,
    target_label: '10 صفحات',
    target_value: 10,
    target_unit: 'صفحات',
    direction: 'level_up',
    effective_from: '2026-01-01',
    created_at: '2026-01-01T00:00:00Z',
  },
];

describe('v2.4 Pure Domain WidgetHorizonSnapshot & Android Prefs', () => {
  it('matches planMosqueDone, planPeriodDone, and computeCompletedPeriodKeys bitmasks 1:1', () => {
    // 2026-06-15 11:00 UTC = 14:00 Cairo (inside Dhuhr window)
    const nowMs = Date.parse('2026-06-15T11:00:00Z');
    const horizon = buildWidgetHorizonSnapshot({
      nowMs,
      horizonDays: 14,
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: TARGET_VERSIONS,
      dailyLogs: [],
    });

    expect(horizon.version).toBe(2);
    expect(horizon.workspaceEpoch).toBe(7);
    expect(horizon.actionsCatalog).toHaveLength(ACTIONS.length);

    const state = resolveWidgetStateAtInstant(horizon, nowMs);
    expect(state.activeWindow?.periodId).toBe(DHUHR_ID);
    expect(state.nextWindow?.periodId).toBe(ASR_ID);
    expect(state.nextTransitionMs).toBe(state.activeWindow!.endInstantMs);

    const dayWindows = resolvePeriodWindowsForDay(
      state.activeWindow!.islamicDate,
      PERIODS,
      BASE_SETTINGS,
      nowMs,
    );
    const windowLookup = new Map(dayWindows.map((w) => [w.periodId, w]));
    const emptyLogs = new Map<string, DailyLog>();

    // Parity with planMosqueDone (excludes supports_percentage!)
    const plannedMosqueIds = planMosqueDone({
      periodId: DHUHR_ID,
      logDate: state.activeWindow!.islamicDate,
      actions: ACTIONS,
      periods: PERIODS,
      logsByKey: emptyLogs,
    }).map((m) => m.action_id);
    expect(state.remainingBulkMosqueActionIds).toEqual(plannedMosqueIds);
    expect(state.remainingBulkMosqueActionIds).toEqual([ACT_MOSQUE_STD]);

    // Parity with planPeriodDone (respects exclude_percentage + exclude_multi_bound!)
    const plannedDhuhrIds = planPeriodDone({
      periodId: DHUHR_ID,
      logDate: state.activeWindow!.islamicDate,
      actions: ACTIONS,
      periods: PERIODS,
      logsByKey: emptyLogs,
      includeBoundActions: true,
      excludeMultiBoundFromBulkDone: BASE_SETTINGS.exclude_multi_bound_from_bulk_done,
      excludePercentageFromBulkDone: BASE_SETTINGS.exclude_percentage_from_bulk_done,
      windowLookup,
    }).map((m) => m.action_id);
    expect(state.remainingBulkPeriodActionIds).toEqual(plannedDhuhrIds);
    // ACT_MOSQUE_PCT excluded by exclude_percentage, ACT_MULTI_BOUND excluded in Dhuhr because Asr is its last bound!
    expect(state.remainingBulkPeriodActionIds).toEqual([
      ACT_MOSQUE_STD,
      ACT_REGULAR,
    ]);

    // In Asr (last bound period), ACT_MULTI_BOUND gets COMPLETION_REQUIRED & BULK_PERIOD bits!
    const asrWindow = horizon.windows.find(
      (w) =>
        w.periodId === ASR_ID &&
        w.islamicDate === state.activeWindow!.islamicDate,
    );
    expect(asrWindow).toBeDefined();
    const multiIdx = horizon.actionsCatalog.findIndex(
      (a) => a.actionId === ACT_MULTI_BOUND,
    );
    const asrEntry = asrWindow!.actions.find(([idx]) => idx === multiIdx);
    expect(asrEntry).toBeDefined();
    expect(asrEntry![1] & WIDGET_ACTION_FLAG_COMPLETION_REQUIRED).toBeTruthy();
    expect(asrEntry![1] & WIDGET_ACTION_FLAG_BULK_PERIOD).toBeTruthy();
    expect(asrEntry![1] & WIDGET_ACTION_FLAG_BULK_MOSQUE).toBe(0);

    // Offline period completion flips to true once pending queue overlays all required deeds
    expect(state.isActivePeriodCompletedOffline).toBe(false);
    const pendingDone = [ACT_MOSQUE_STD, ACT_MOSQUE_PCT, ACT_REGULAR].map(
      (actionId) => ({
        actionId,
        logDate: state.activeWindow!.islamicDate,
        status: 'DONE' as const,
        percentValue: null,
        updatedAtMs: nowMs + 1000,
      }),
    );
    const resolvedAfterPending = resolveWidgetStateAtInstant(
      horizon,
      nowMs,
      pendingDone,
    );
    expect(resolvedAfterPending.isActivePeriodCompletedOffline).toBe(true);
    expect(
      isPeriodCompletedOfflineInHorizon(
        horizon,
        state.activeWindow!.periodKey,
        pendingDone,
      ),
    ).toBe(true);

    // Matches computeCompletedPeriodKeys when all Dhuhr logs exist in dailyLogs
    const fullLogs: DailyLog[] = pendingDone.map((p) => ({
      action_id: p.actionId,
      log_date: p.logDate,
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
      client_updated_at: new Date(nowMs).toISOString(),
      updated_at: new Date(nowMs).toISOString(),
    }));
    const completedKeys = computeCompletedPeriodKeys({
      nowMs,
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: TARGET_VERSIONS,
      dailyLogs: fullLogs,
    });
    expect(completedKeys).toContain(
      makePeriodKey(state.activeWindow!.islamicDate, DHUHR_ID),
    );
  });

  it('keeps compact indexed 30-deed x 6-period x 14-day WidgetHorizonSnapshot well under 64 KiB raw', () => {
    const nowMs = Date.parse('2026-06-15T11:00:00Z');
    const sixPeriods: Period[] = [
      { ...PERIODS[0]!, id: '10000001-0000-4000-8000-000000000001', title: 'الفجر', sort_order: 1, start_anchor: 'FAJR', end_anchor: 'SUNRISE' },
      { ...PERIODS[0]!, id: '10000002-0000-4000-8000-000000000002', title: 'الصباح', sort_order: 2, start_anchor: 'SUNRISE', end_anchor: 'DHUHR' },
      { ...PERIODS[0]!, id: '10000003-0000-4000-8000-000000000003', title: 'الظهر', sort_order: 3, start_anchor: 'DHUHR', end_anchor: 'ASR' },
      { ...PERIODS[0]!, id: '10000004-0000-4000-8000-000000000004', title: 'العصر', sort_order: 4, start_anchor: 'ASR', end_anchor: 'MAGHRIB' },
      { ...PERIODS[0]!, id: '10000005-0000-4000-8000-000000000005', title: 'المغرب', sort_order: 5, start_anchor: 'MAGHRIB', end_anchor: 'ISHA' },
      { ...PERIODS[0]!, id: '10000006-0000-4000-8000-000000000006', title: 'العشاء', sort_order: 6, start_anchor: 'ISHA', end_anchor: 'FAJR' },
    ];
    const thirtyActions: Action[] = Array.from({ length: 30 }, (_, idx) => {
      const period = sixPeriods[idx % sixPeriods.length]!;
      return {
        ...ACTIONS[0]!,
        id: `20000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        period_id: period.id,
        title: `عمل يومي رقم ${idx + 1}`,
        sort_order: idx + 1,
        is_mosque_action: idx % 3 === 0,
        supports_percentage: idx % 5 === 0,
      };
    });

    const horizon = buildWidgetHorizonSnapshot({
      nowMs,
      horizonDays: 14,
      settings: BASE_SETTINGS,
      periods: sixPeriods,
      actions: thirtyActions,
      targetVersions: [],
      dailyLogs: [],
    });

    const rawBytes = Buffer.byteLength(JSON.stringify(horizon), 'utf8');
    expect(horizon.windows.length).toBeGreaterThanOrEqual(80);
    expect(rawBytes).toBeLessThan(48 * 1024);
    expect(rawBytes).toBeLessThan(64 * 1024);
  });

  it('guarantees identical alarmKey & periodKey across desktop and mobile device classes + snooze-scoped ack keys', () => {
    const nowMs = Date.parse('2026-06-15T00:00:00Z');
    const rule: AlarmRule = {
      id: '99999999-9999-4999-8999-999999999999',
      title: 'تنبيه الظهر',
      enabled: true,
      anchor_type: 'period',
      prayer_anchor: null,
      period_id: DHUHR_ID,
      period_edge: 'start',
      offset_min: 10,
      fixed_hhmm: null,
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      alert_style: 'alarm',
      snooze_min: 5,
      sound_id: 'water_drop',
      only_if_unlogged: true,
      bypass_sleep_quiet: false,
      respect_prayer_quiet: false,
      target_devices: 'all',
      max_snoozes: 3,
      follow_up_check_min: 10,
      sort_order: 1,
    };

    const desktopSnap = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 3,
      deviceClass: 'desktop',
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: TARGET_VERSIONS,
      dailyLogs: [],
      alarmRules: [rule],
    });
    const mobileSnap = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 3,
      deviceClass: 'mobile',
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: TARGET_VERSIONS,
      dailyLogs: [],
      alarmRules: [rule],
    });

    expect(mobileSnap.alarms.map((a) => a.alarmKey)).toEqual(
      desktopSnap.alarms.map((a) => a.alarmKey),
    );
    expect(mobileSnap.alarms.map((a) => a.periodKey)).toEqual(
      desktopSnap.alarms.map((a) => a.periodKey),
    );
    const customAlarm = mobileSnap.alarms.find((a) => a.ruleId === rule.id);
    expect(customAlarm).toBeDefined();
    expect(customAlarm!.periodKey).toBe(
      makePeriodKey(customAlarm!.islamicDate, DHUHR_ID),
    );

    expect(formatAlarmAckKey(customAlarm!.alarmKey, 0)).toBe(
      customAlarm!.alarmKey,
    );
    expect(formatAlarmAckKey(customAlarm!.alarmKey, 1)).toBe(
      `${customAlarm!.alarmKey}|snooze:1`,
    );
    expect(formatAlarmAckKey(customAlarm!.alarmKey, 2)).toBe(
      `${customAlarm!.alarmKey}|snooze:2`,
    );
  });

  it('normalizes AndroidRuntimePrefs resiliently with confirmed defaults', () => {
    expect(ANDROID_DEFAULT_PREFS.autoSilenceSec).toBe(120);
    expect(ANDROID_DEFAULT_PREFS.gentleVolumeRampEnabled).toBe(true);
    expect(ANDROID_DEFAULT_PREFS.desktopPriorityDelaySec).toBe(15);
    expect(ANDROID_COMPACT_WIDGET_DEFAULT_PRIVACY).toBe(true);

    const recovered = normalizeAndroidRuntimePrefs({
      autoSilenceSec: 999,
      desktopPriorityDelaySec: 30,
      alarmVolume: 4.5,
      gentleVolumeRampEnabled: false,
      mutedUntilMs: -50,
    });
    expect(recovered.autoSilenceSec).toBe(120);
    expect(recovered.desktopPriorityDelaySec).toBe(30);
    expect(recovered.alarmVolume).toBe(1);
    expect(recovered.gentleVolumeRampEnabled).toBe(false);
    expect(recovered.mutedUntilMs).toBeNull();
    expect(recovered.hapticsEnabled).toBe(true);
  });

  it('preserves cell metadata in logsByCell and filters out logs outside the horizon window', () => {
    const nowMs = Date.parse('2026-06-15T11:00:00Z');
    const oldLog: DailyLog = {
      action_id: ACT_MOSQUE_STD,
      log_date: '2026-03-01',
      availability_override: null,
      status: 'DONE',
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
      target_version_id: null,
      note: 'old note',
      note_updated_at: '2026-03-01T12:00:00Z',
      row_version: 2,
      last_mutation_id: null,
      last_device_id: null,
      client_updated_at: '2026-03-01T12:00:00Z',
      updated_at: '2026-03-01T12:00:00Z',
    };
    const todayLog: DailyLog = {
      action_id: ACT_MOSQUE_STD,
      log_date: '2026-06-15',
      availability_override: null,
      status: null,
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
      target_version_id: null,
      note: 'صليت بخشوع',
      note_updated_at: '2026-06-15T10:30:00Z',
      row_version: 4,
      last_mutation_id: null,
      last_device_id: null,
      client_updated_at: '2026-06-15T10:30:00Z',
      updated_at: '2026-06-15T10:30:00Z',
    };

    const horizon = buildWidgetHorizonSnapshot({
      nowMs,
      horizonDays: 14,
      settings: BASE_SETTINGS,
      periods: PERIODS,
      actions: ACTIONS,
      targetVersions: TARGET_VERSIONS,
      dailyLogs: [oldLog, todayLog],
    });

    expect(horizon.logsByCell[makeCellKey(ACT_MOSQUE_STD, '2026-03-01')]).toBeUndefined();
    const cell = horizon.logsByCell[makeCellKey(ACT_MOSQUE_STD, '2026-06-15')];
    expect(cell).toBeDefined();
    expect(cell!.rowVersion).toBe(4);
    expect(cell!.note).toBe('صليت بخشوع');
    expect(cell!.noteUpdatedAt).toBe('2026-06-15T10:30:00Z');
  });

  it('prunes unreferenced archived actions from actionsCatalog and caps transition at MIDNIGHT Islamic rollover without sub-second drift', () => {
    const midnightSettings: AppSettings = {
      ...BASE_SETTINGS,
      rollover_mode: 'MIDNIGHT',
    };
    const archivedAction: Action = {
      ...ACTIONS[0]!,
      id: 'aaaa9999-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      title: 'عمل مؤرشف قديم',
      sort_order: 0,
      active_from: '2025-01-01',
      archived_at: '2025-06-01',
    };

    // 2026-06-15 20:59:59.500 UTC = 23:59:59.500 Cairo (500ms before local MIDNIGHT rollover, no period boundary at 00:00)
    const beforeMidnightMs = Date.parse('2026-06-15T20:59:59.500Z');
    const exactMidnightMs = Date.parse('2026-06-15T21:00:00.000Z');

    const horizon = buildWidgetHorizonSnapshot({
      nowMs: beforeMidnightMs,
      horizonDays: 3,
      settings: midnightSettings,
      periods: PERIODS,
      actions: [archivedAction, ...ACTIONS],
      targetVersions: TARGET_VERSIONS,
      dailyLogs: [],
    });

    // Archived action referenced in 0 windows MUST be pruned from actionsCatalog
    expect(
      horizon.actionsCatalog.some((a) => a.actionId === archivedAction.id),
    ).toBe(false);
    expect(horizon.actionsCatalog).toHaveLength(ACTIONS.length);

    // Exact rollover instant and exact sub-second transition (minLeadMs = 0 default)
    const nextRolloverMs = computeNextIslamicRolloverMs(
      midnightSettings,
      beforeMidnightMs,
    );
    expect(nextRolloverMs).toBe(exactMidnightMs);

    const serverTransitionMs = computeNextWidgetTransitionMs(
      horizon,
      beforeMidnightMs,
      { nextRolloverMs },
    );
    expect(serverTransitionMs).toBe(exactMidnightMs);

    // Offline Kotlin WidgetStateResolver path (no nextRolloverMs option) ALSO resolves exact midnight rollover!
    const offlineState = resolveWidgetStateAtInstant(horizon, beforeMidnightMs);
    expect(offlineState.nextTransitionMs).toBe(exactMidnightMs);
  });

  it('matches resolveActiveWindow() primaryWindow precedence 1:1 on overlapping same-day and cross-midnight periods', () => {
    const MORNING_LONG_ID = '55555555-5555-4555-8555-555555555555';
    const DUHA_SHORT_ID = '66666666-6666-4666-8666-666666666666';
    const ISHA_OVERNIGHT_ID = '77777777-7777-4777-8777-777777777777';
    const QIYAM_TODAY_ID = '88888888-8888-4888-8888-888888888888';

    const overlapPeriods: Period[] = [
      {
        id: MORNING_LONG_ID,
        title: 'الصباح الطويل',
        side: 'TIME_BOUND',
        sort_order: 1,
        start_anchor: 'FIXED_TIME',
        start_offset_min: 0,
        start_fixed_hhmm: '05:00',
        end_anchor: 'FIXED_TIME',
        end_offset_min: 0,
        end_fixed_hhmm: '12:00',
        ntfy_enabled: false,
        ntfy_mode: null,
        ntfy_offset_min: 15,
        active_from: '2026-01-01',
        archived_at: null,
      },
      {
        id: DUHA_SHORT_ID,
        title: 'الضحى القصير',
        side: 'TIME_BOUND',
        sort_order: 2,
        start_anchor: 'FIXED_TIME',
        start_offset_min: 0,
        start_fixed_hhmm: '05:30',
        end_anchor: 'FIXED_TIME',
        end_offset_min: 0,
        end_fixed_hhmm: '11:30',
        ntfy_enabled: false,
        ntfy_mode: null,
        ntfy_offset_min: 15,
        active_from: '2026-01-01',
        archived_at: null,
      },
      {
        id: ISHA_OVERNIGHT_ID,
        title: 'العشاء الممتد',
        side: 'TIME_BOUND',
        sort_order: 3,
        start_anchor: 'FIXED_TIME',
        start_offset_min: 0,
        start_fixed_hhmm: '20:00',
        end_anchor: 'FIXED_TIME',
        end_offset_min: 0,
        end_fixed_hhmm: '04:30',
        ntfy_enabled: false,
        ntfy_mode: null,
        ntfy_offset_min: 15,
        active_from: '2026-01-01',
        archived_at: null,
      },
      {
        id: QIYAM_TODAY_ID,
        title: 'قيام الليل',
        side: 'TIME_BOUND',
        sort_order: 4,
        start_anchor: 'FIXED_TIME',
        start_offset_min: 0,
        start_fixed_hhmm: '02:00',
        end_anchor: 'FIXED_TIME',
        end_offset_min: 0,
        end_fixed_hhmm: '04:00',
        ntfy_enabled: false,
        ntfy_mode: null,
        ntfy_offset_min: 15,
        active_from: '2026-01-01',
        archived_at: null,
      },
    ];

    const midnightSettings: AppSettings = {
      ...BASE_SETTINGS,
      rollover_mode: 'MIDNIGHT',
    };

    // Case 1: Same-day overlap at 08:00 Cairo (05:00 UTC) -> DUHA_SHORT_ID ends earlier (11:30 < 12:00)
    const morningNowMs = Date.parse('2026-06-15T05:00:00Z');
    const morningHorizon = buildWidgetHorizonSnapshot({
      nowMs: morningNowMs,
      horizonDays: 3,
      settings: midnightSettings,
      periods: overlapPeriods,
      actions: [],
      targetVersions: [],
      dailyLogs: [],
    });
    const morningAuth = resolveActiveWindow(
      morningNowMs,
      overlapPeriods,
      midnightSettings,
    );
    const morningWidget = resolveWidgetStateAtInstant(
      morningHorizon,
      morningNowMs,
    );
    expect(morningAuth.primaryWindow?.periodId).toBe(DUHA_SHORT_ID);
    expect(morningWidget.activeWindow?.periodId).toBe(
      morningAuth.primaryWindow?.periodId,
    );

    // Case 2: Cross-midnight overlap at 02:30 Cairo (2026-06-15 23:30 UTC = 2026-06-16 02:30 Cairo)
    // Yesterday's Isha (2026-06-15, 20:00->04:30) overlaps Today's Qiyam (2026-06-16, 02:00->04:00)
    const nightNowMs = Date.parse('2026-06-15T23:30:00Z');
    const nightHorizon = buildWidgetHorizonSnapshot({
      nowMs: nightNowMs,
      horizonDays: 3,
      settings: midnightSettings,
      periods: overlapPeriods,
      actions: [],
      targetVersions: [],
      dailyLogs: [],
    });
    const nightAuth = resolveActiveWindow(
      nightNowMs,
      overlapPeriods,
      midnightSettings,
    );
    const nightWidget = resolveWidgetStateAtInstant(nightHorizon, nightNowMs);
    expect(nightAuth.primaryWindow?.periodId).toBe(QIYAM_TODAY_ID);
    expect(nightWidget.activeWindow?.periodId).toBe(
      nightAuth.primaryWindow?.periodId,
    );
    expect(nightWidget.activeWindow?.islamicDate).toBe(
      nightAuth.primaryWindow?.islamicDate,
    );

    // Case 3: Negative start_offset_min pre-Fajr period (FAJR - 30m) under FAJR rollover
    // At Fajr(D+1) - 15m, Islamic date is still D -> resolveActiveWindow prefers Isha(D) over Pre-Fajr(D+1)
    const ISHA_FAJR_ID = '99999999-9999-4999-8999-999999999999';
    const PRE_FAJR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const fajrOverlapPeriods: Period[] = [
      {
        id: ISHA_FAJR_ID,
        title: 'العشاء حتى الفجر',
        side: 'TIME_BOUND',
        sort_order: 1,
        start_anchor: 'ISHA',
        start_offset_min: 0,
        start_fixed_hhmm: null,
        end_anchor: 'FAJR',
        end_offset_min: 0,
        end_fixed_hhmm: null,
        ntfy_enabled: false,
        ntfy_mode: null,
        ntfy_offset_min: 15,
        active_from: '2026-01-01',
        archived_at: null,
      },
      {
        id: PRE_FAJR_ID,
        title: 'قبل الفجر',
        side: 'TIME_BOUND',
        sort_order: 2,
        start_anchor: 'FAJR',
        start_offset_min: -30,
        start_fixed_hhmm: null,
        end_anchor: 'SUNRISE',
        end_offset_min: 0,
        end_fixed_hhmm: null,
        ntfy_enabled: false,
        ntfy_mode: null,
        ntfy_offset_min: 15,
        active_from: '2026-01-01',
        archived_at: null,
      },
    ];
    const nextDayRolloverMs = computeNextIslamicRolloverMs(
      BASE_SETTINGS,
      Date.parse('2026-06-15T18:00:00Z'),
    );
    const preFajrInstantMs = nextDayRolloverMs - 15 * 60_000;
    const preFajrHorizon = buildWidgetHorizonSnapshot({
      nowMs: preFajrInstantMs,
      horizonDays: 3,
      settings: BASE_SETTINGS,
      periods: fajrOverlapPeriods,
      actions: [],
      targetVersions: [],
      dailyLogs: [],
    });
    const preFajrAuth = resolveActiveWindow(
      preFajrInstantMs,
      fajrOverlapPeriods,
      BASE_SETTINGS,
    );
    const preFajrWidget = resolveWidgetStateAtInstant(
      preFajrHorizon,
      preFajrInstantMs,
    );
    expect(preFajrAuth.primaryWindow?.periodId).toBe(ISHA_FAJR_ID);
    expect(preFajrWidget.activeWindow?.periodId).toBe(
      preFajrAuth.primaryWindow?.periodId,
    );
    expect(preFajrWidget.activeWindow?.islamicDate).toBe(
      preFajrAuth.primaryWindow?.islamicDate,
    );
  });
});
