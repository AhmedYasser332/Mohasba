import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RuntimeConfig } from '@/server/config';
import { runCronTick } from '@/server/services/ntfy-dispatcher';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const NOW_MS = Date.parse('2026-11-20T20:30:00.000Z'); // 22:30 Africa/Cairo (after 22:00 digest)
const TODAY_UTC = '2026-11-20';

const CONFIG: RuntimeConfig = {
  supabaseUrl: 'https://example.supabase.co',
  supabaseServiceRoleKey: 'service-role-key',
  cronSecret: 'cron-secret',
  sessionSecret: 'session-secret',
  inviteCode: null,
  appUrl: 'https://mohasba.example',
  nodeEnv: 'test',
  isProduction: false,
};

function makeSettingsRow() {
  return {
    user_id: USER_ID,
    rollover_mode: 'FAJR',
    iana_timezone: 'Africa/Cairo',
    city_name: 'Cairo',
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
    week_start_day: 6,
    ntfy_master_enabled: true,
    quiet_start_hhmm: null,
    quiet_end_hhmm: null,
    digest_enabled: true,
    digest_hhmm: '22:00',
    backup_reminder_enabled: false,
    onboarding_completed: true,
    last_pruned_date: TODAY_UTC,
    ntfy_topic_url: 'https://ntfy.sh/mohasba-test-digest',
    ntfy_access_token: null,
  };
}

function makeCronSupabase(fixtures: {
  periods: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  targetVersions?: Array<Record<string, unknown>>;
  dailyLogs?: Array<Record<string, unknown>>;
}): SupabaseClient {
  const settingsRow = makeSettingsRow();

  return {
    from: (table: string) => {
      if (table === 'system_state') {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({
            data: { last_pruned_date: TODAY_UTC },
            error: null,
          }),
        };
        return q;
      }

      if (table === 'app_settings') {
        const q = {
          select: () => q,
          eq: () => q,
          not: () => q,
          or: async () => ({ data: [settingsRow], error: null }),
        };
        return q;
      }

      if (table === 'periods') {
        const q = {
          select: () => q,
          eq: () => q,
          order: async () => ({ data: fixtures.periods, error: null }),
        };
        return q;
      }

      if (table === 'actions') {
        const q = {
          select: () => q,
          eq: () => q,
          order: async () => ({ data: fixtures.actions, error: null }),
        };
        return q;
      }

      if (table === 'target_versions') {
        const q = {
          select: () => q,
          eq: async () => ({
            data: fixtures.targetVersions ?? [],
            error: null,
          }),
        };
        return q;
      }

      if (table === 'daily_logs') {
        const q = {
          select: () => q,
          eq: () => q,
          gte: () => q,
          lte: async () => ({ data: fixtures.dailyLogs ?? [], error: null }),
        };
        return q;
      }

      if (table === 'reminder_dispatches') {
        const insertQ = {
          select: () => insertQ,
          single: async () => ({ data: { id: 'claim-digest-1' }, error: null }),
        };
        const updateQ = {
          eq: () => updateQ,
          then: (resolve: (val: { error: null }) => void) =>
            resolve({ error: null }),
        };
        return {
          insert: () => insertQ,
          update: () => updateQ,
        };
      }

      if (table === 'audit_logs') {
        return {
          insert: async () => ({ error: null }),
        };
      }

      throw new Error(`Unexpected table access in mock: ${table}`);
    },
  } as unknown as SupabaseClient;
}

const FAJR_PERIOD = {
  id: '00000000-0000-4000-8000-000000000010',
  title: 'الفجر',
  side: 'TIME_BOUND',
  sort_order: 1,
  start_anchor: 'FAJR',
  start_offset_min: 0,
  start_fixed_hhmm: null,
  end_anchor: 'SUNRISE',
  end_offset_min: 0,
  end_fixed_hhmm: null,
  ntfy_enabled: false,
  ntfy_mode: null,
  ntfy_offset_min: 25,
  active_from: '2026-11-01',
  archived_at: null,
};

const DAILY_GROUP_PERIOD = {
  id: '00000000-0000-4000-8000-000000000020',
  title: 'أوراد يومية',
  side: 'DAILY_GROUP',
  sort_order: 2,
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
};

const FAJR_ACTION = {
  id: '20000000-0000-4000-8000-000000000010',
  period_id: FAJR_PERIOD.id,
  bound_time_period_id: null,
  title: 'صلاة الفجر',
  sort_order: 1,
  is_mosque_action: true,
  is_qadaa_eligible: true,
  supports_percentage: false,
  include_in_normal_day_preset: true,
  analytics_role: 'core_jamaah',
  default_disabled_days: [],
  active_from: '2026-11-01',
  archived_at: null,
};

const DAILY_ACTION = {
  id: '20000000-0000-4000-8000-000000000020',
  period_id: DAILY_GROUP_PERIOD.id,
  bound_time_period_id: null,
  title: 'ورد القرآن',
  sort_order: 1,
  is_mosque_action: false,
  is_qadaa_eligible: false,
  supports_percentage: false,
  include_in_normal_day_preset: true,
  analytics_role: 'core_habit',
  default_disabled_days: [],
  active_from: '2026-11-01',
  archived_at: null,
};

function makeDoneLog(actionId: string, logDate: string) {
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
    client_updated_at: '2026-11-20T12:00:00.000Z',
  };
}

describe('server/services/ntfy-dispatcher nightly_digest', () => {
  it('dispatches nightly_digest linking to daily wrap-up when only unlogged daily-group actions exist today', async () => {
    const sent: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      sent.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      });
      return new Response('ok', { status: 200 });
    };

    const supabase = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
      ],
    });

    const summary = await runCronTick(CONFIG, supabase, {
      now: NOW_MS,
      fetchImpl: fetchMock,
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'متبقي 1 أعمال يومية مرنة غير مسجّلة اليوم — افتح ختام اليوم لإتمامها.',
    );
    expect(sent[0]?.headers.Click).toBe(
      'https://mohasba.example/?view=now&period=__daily_wrapup__&date=2026-11-20',
    );
  });

  it('dispatches combined nightly_digest linking to daily wrap-up when both unlogged daily-group actions and 48h catch-up exist', async () => {
    const sent: Array<{ headers: Record<string, string>; body: string }> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      sent.push({
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      });
      return new Response('ok', { status: 200 });
    };

    // Fajr on 2026-11-20 is expired at 22:30 Cairo time and unlogged -> 1 catchUp item
    // Plus DAILY_ACTION is unlogged on 2026-11-20 -> 1 unlogged daily item
    const supabase = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
      ],
    });

    const summary = await runCronTick(CONFIG, supabase, {
      now: NOW_MS,
      fetchImpl: fetchMock,
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'متبقي 1 أعمال يومية مرنة اليوم و 1 عناصر استدراك — راجع ختام اليوم.',
    );
    expect(sent[0]?.headers.Click).toBe(
      'https://mohasba.example/?view=now&period=__daily_wrapup__&date=2026-11-20',
    );
  });

  it('preserves existing catch-up copy and link when only 48h catch-up items exist', async () => {
    const sent: Array<{ headers: Record<string, string>; body: string }> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      sent.push({
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      });
      return new Response('ok', { status: 200 });
    };

    const supabase = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-20'),
      ],
    });

    const summary = await runCronTick(CONFIG, supabase, {
      now: NOW_MS,
      fetchImpl: fetchMock,
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'يوجد 1 عناصر منتهية غير مسجّلة في آخر 48 ساعة — راجع الاستدراك متى تيسر.',
    );
    expect(sent[0]?.headers.Click).toBe(
      'https://mohasba.example/?view=qadaa&tab=catchup',
    );
  });

  it('does not double-count a bound DAILY_GROUP action whose governing prayer period already expired today', async () => {
    const sent: Array<{ headers: Record<string, string>; body: string }> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      sent.push({
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ''),
      });
      return new Response('ok', { status: 200 });
    };

    const boundExpiredDailyAction = {
      ...DAILY_ACTION,
      id: '20000000-0000-4000-8000-000000000021',
      bound_time_period_id: FAJR_PERIOD.id,
      title: 'أذكار الصباح',
    };

    // Fajr is done on 2026-11-20; boundExpiredDailyAction (bound to Fajr) is unlogged today
    // so it appears in 48h catchUp (1 item) and must NOT also be counted as unloggedDailyCount.
    const supabase = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, boundExpiredDailyAction],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
        makeDoneLog(boundExpiredDailyAction.id, '2026-11-18'),
        makeDoneLog(boundExpiredDailyAction.id, '2026-11-19'),
      ],
    });

    const summary = await runCronTick(CONFIG, supabase, {
      now: NOW_MS,
      fetchImpl: fetchMock,
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'يوجد 1 عناصر منتهية غير مسجّلة في آخر 48 ساعة — راجع الاستدراك متى تيسر.',
    );
    expect(sent[0]?.headers.Click).toBe(
      'https://mohasba.example/?view=qadaa&tab=catchup',
    );
  });

  it('skips nightly_digest when neither catch-up nor unlogged daily-group actions remain', async () => {
    const sent: unknown[] = [];
    const fetchMock: typeof fetch = async () => {
      sent.push(true);
      return new Response('ok', { status: 200 });
    };

    const supabase = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-20'),
      ],
    });

    const summary = await runCronTick(CONFIG, supabase, {
      now: NOW_MS,
      fetchImpl: fetchMock,
    });

    expect(summary.dispatched_count).toBe(0);
    expect(sent).toHaveLength(0);
  });
});
