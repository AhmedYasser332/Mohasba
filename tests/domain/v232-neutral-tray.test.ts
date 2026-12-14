import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRAYER_QUIET_WINDOWS,
  computeNeutralTrayState,
  formatNeutralTraySummary,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
} from '@/domain';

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
    id: 'p-dhuhr',
    title: 'صلاة الظهر السرية',
    side: 'TIME_BOUND',
    start_anchor: 'DHUHR',
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: 'ASR',
    end_offset_min: 0,
    end_fixed_hhmm: null,
    sort_order: 1,
    active_from: '2026-01-01',
    archived_at: null,
    ntfy_enabled: true,
    ntfy_mode: 'pre_expiry',
    ntfy_offset_min: 30,
  },
];

const ACTIONS: Action[] = [
  {
    id: 'a-1',
    period_id: 'p-dhuhr',
    bound_time_period_id: null,
    title: 'سنة الظهر القبلية الخاصة',
    sort_order: 1,
    is_mosque_action: false,
    is_qadaa_eligible: true,
    supports_percentage: false,
    include_in_normal_day_preset: true,
    analytics_role: 'standard',
    default_disabled_days: [],
    active_from: '2026-01-01',
    archived_at: null,
  },
  {
    id: 'a-2',
    period_id: 'p-dhuhr',
    bound_time_period_id: null,
    title: 'قراءة حزب قرآن خاص',
    sort_order: 2,
    is_mosque_action: false,
    is_qadaa_eligible: false,
    supports_percentage: true,
    include_in_normal_day_preset: true,
    analytics_role: 'standard',
    default_disabled_days: [],
    active_from: '2026-01-01',
    archived_at: null,
  },
];

describe('v2.3.2 Neutral Anti-Riyaa Tray State & Summary', () => {
  // 2026-12-14 13:00 Cairo (UTC+2 -> 11:00 UTC), safely inside Dhuhr -> Asr
  const duringDhuhrMs = Date.UTC(2026, 11, 14, 11, 0, 0);

  it('returns locked state and base title when signed out', () => {
    const state = computeNeutralTrayState({
      authUnlocked: false,
      periods: PERIODS,
      actions: ACTIONS,
      dailyLogs: [],
      settings: BASE_SETTINGS,
      nowMs: duringDhuhrMs,
    });
    expect(state).toEqual({ state: 'locked', unloggedCount: 0, periodEndMs: null });
    expect(formatNeutralTraySummary(state, duringDhuhrMs)).toBe('جدول المحاسبة');
  });

  it('counts unlogged active actions in current live window with ZERO deed or period title leaks', () => {
    const state = computeNeutralTrayState({
      authUnlocked: true,
      periods: PERIODS,
      actions: ACTIONS,
      dailyLogs: [],
      settings: BASE_SETTINGS,
      nowMs: duringDhuhrMs,
    });
    expect(state.state).toBe('pending');
    expect(state.unloggedCount).toBe(2);
    expect(state.periodEndMs).not.toBeNull();
    expect(state.periodEndMs!).toBeGreaterThan(duringDhuhrMs);

    const summary = formatNeutralTraySummary(state, duringDhuhrMs);
    expect(summary).toContain('جدول المحاسبة — متبقي 2 مهام · باقي ');
    expect(summary.length).toBeLessThanOrEqual(80);
    // Strict anti-riyaa assertion: zero period or deed names
    expect(summary).not.toContain('الظهر');
    expect(summary).not.toContain('سنة');
    expect(summary).not.toContain('قرآن');
    expect(summary).not.toContain('السرية');
  });

  it('transitions to complete once all active window actions are logged', () => {
    const logs: DailyLog[] = [
      {
        action_id: 'a-1',
        log_date: '2026-12-14',
        status: 'DONE',
        percent_value: null,
        availability_override: null,
        target_version_id: null,
        qadaa_resolved_at: null,
        note: 'ملاحظة خاصة جدا',
        note_updated_at: '2026-12-14T11:01:00.000Z',
        row_version: 1,
        last_mutation_id: null,
        last_device_id: null,
        client_updated_at: '2026-12-14T11:01:00.000Z',
        created_at: '2026-12-14T11:01:00.000Z',
        updated_at: '2026-12-14T11:01:00.000Z',
      },
      {
        action_id: 'a-2',
        log_date: '2026-12-14',
        status: 'PERCENT',
        percent_value: 80,
        availability_override: null,
        target_version_id: null,
        qadaa_resolved_at: null,
        note: null,
        note_updated_at: null,
        row_version: 1,
        last_mutation_id: null,
        last_device_id: null,
        client_updated_at: '2026-12-14T11:02:00.000Z',
        created_at: '2026-12-14T11:02:00.000Z',
        updated_at: '2026-12-14T11:02:00.000Z',
      },
    ];
    const state = computeNeutralTrayState({
      authUnlocked: true,
      periods: PERIODS,
      actions: ACTIONS,
      dailyLogs: logs,
      settings: BASE_SETTINGS,
      nowMs: duringDhuhrMs,
    });
    expect(state.state).toBe('complete');
    expect(state.unloggedCount).toBe(0);
    const summary = formatNeutralTraySummary(state, duringDhuhrMs);
    expect(summary).toBe('جدول المحاسبة — الفترة مكتملة');
    expect(summary).not.toContain('ملاحظة');
  });

  it('formats expired periodEndMs gracefully as idle fallback', () => {
    const summary = formatNeutralTraySummary(
      {
        state: 'pending',
        unloggedCount: 3,
        periodEndMs: duringDhuhrMs - 1000,
      },
      duringDhuhrMs,
    );
    expect(summary).toBe('جدول المحاسبة — جاهز');
  });

  it('tracks cross-midnight open window under MIDNIGHT rollover without falling back to idle', () => {
    const midnightSettings: AppSettings = {
      ...BASE_SETTINGS,
      rollover_mode: 'MIDNIGHT',
    };
    const ishaPeriod: Period[] = [
      {
        ...PERIODS[0]!,
        id: 'p-isha',
        title: 'العشاء والقيام',
        start_anchor: 'ISHA',
        end_anchor: 'FAJR',
      },
    ];
    const ishaActions: Action[] = [
      {
        ...ACTIONS[0]!,
        id: 'a-isha',
        period_id: 'p-isha',
        title: 'وتر الليل الخاص',
      },
    ];
    // 2026-12-15 01:30 Cairo (UTC+2 -> 2026-12-14 23:30 UTC): after midnight, before Fajr
    const postMidnightMs = Date.UTC(2026, 11, 14, 23, 30, 0);
    const state = computeNeutralTrayState({
      authUnlocked: true,
      periods: ishaPeriod,
      actions: ishaActions,
      dailyLogs: [],
      settings: midnightSettings,
      nowMs: postMidnightMs,
    });
    expect(state.state).toBe('pending');
    expect(state.unloggedCount).toBe(1);
    const summary = formatNeutralTraySummary(state, postMidnightMs);
    expect(summary).toContain('متبقي 1 مهام');
    expect(summary).not.toContain('وتر');
    expect(summary).not.toContain('العشاء');
  });
});
