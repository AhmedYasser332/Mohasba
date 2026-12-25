import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { WebPushError } from 'web-push';
import type { RuntimeConfig } from '@/server/config';
import { runCronTick } from '@/server/services/cron/cron-runner';
import type { DnsLookupFn } from '@/server/services/web-push-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const NOW_MS = Date.parse('2026-11-20T20:30:00.000Z'); // 22:30 Africa/Cairo (after 22:00 digest)
const TODAY_UTC = '2026-11-20';

const CONFIG: RuntimeConfig = {
  supabaseUrl: 'https://example.supabase.co',
  supabaseServiceRoleKey: 'service-role-key',
  postgrestDirectMode: false,
  cronSecret: 'cron-secret',
  sessionSecret: 'session-secret',
  inviteCode: null,
  appUrl: 'https://mohasba.example',
  ownerUsername: null,
  googleClientId: null,
  googleClientSecret: null,
  vapidPublicKey: null,
  vapidPrivateKey: null,
  vapidSubject: null,
  nodeEnv: 'test',
  isProduction: false,
};

const VAPID_CONFIG: RuntimeConfig = {
  ...CONFIG,
  vapidPublicKey:
    'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8',
  vapidPrivateKey: 'UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-ls',
  vapidSubject: 'mailto:admin@mohasba.example',
};

const publicDns: DnsLookupFn = async () => [
  { address: '142.250.190.78', family: 4 },
];

function makeSettingsRow(overrides: Record<string, unknown> = {}) {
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
    web_push_enabled: true,
    app_badge_mode: 'current_period',
    users: { id: USER_ID, is_active: true, session_version: 1 },
    ...overrides,
  };
}

interface MockCronOptions {
  periods: Array<Record<string, unknown>>;
  actions: Array<Record<string, unknown>>;
  targetVersions?: Array<Record<string, unknown>>;
  dailyLogs?: Array<Record<string, unknown>>;
  settingsRow?: Record<string, unknown> | null;
  pushSubscriptions?: Array<Record<string, unknown>>;
  lastPrunedDate?: string | null;
  lastBackupDispatch?: { islamic_date: string } | null;
}

function makeCronSupabase(fixtures: MockCronOptions) {
  const settingsRow =
    fixtures.settingsRow === undefined ? makeSettingsRow() : fixtures.settingsRow;
  const pushSubs = (fixtures.pushSubscriptions ?? []).map((s) => ({ ...s }));
  const systemStateUpserts: Array<Record<string, unknown>> = [];
  const prunedTables: string[] = [];
  const claimedDispatches: Array<Record<string, unknown>> = [];
  const dispatchUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];

  const supabase = {
    from: (table: string) => {
      if (table === 'system_state') {
        const q = {
          select: () => q,
          eq: () => q,
          maybeSingle: async () => ({
            data: {
              last_pruned_date:
                fixtures.lastPrunedDate === undefined
                  ? TODAY_UTC
                  : fixtures.lastPrunedDate,
            },
            error: null,
          }),
          upsert: async (payload: Record<string, unknown>) => {
            systemStateUpserts.push(payload);
            return { error: null };
          },
        };
        return q;
      }

      if (table === 'app_settings') {
        let filteredByNtfyNotNull = false;
        let inUserIds: string[] | null = null;
        const q = {
          select: () => q,
          eq: () => q,
          not: (col: string, op: string, val: unknown) => {
            if (col === 'ntfy_topic_url' && op === 'is' && val === null) {
              filteredByNtfyNotNull = true;
            }
            return q;
          },
          in: async (_col: string, vals: string[]) => {
            inUserIds = vals;
            if (!settingsRow) return { data: [], error: null };
            const matches = inUserIds.includes(String(settingsRow.user_id));
            return { data: matches ? [settingsRow] : [], error: null };
          },
          or: async () => {
            if (!settingsRow) return { data: [], error: null };
            if (filteredByNtfyNotNull && !settingsRow.ntfy_topic_url) {
              return { data: [], error: null };
            }
            return { data: [settingsRow], error: null };
          },
        };
        return q;
      }

      if (table === 'push_subscriptions') {
        return {
          select: async () => ({ data: pushSubs, error: null }),
          update: (patch: Record<string, unknown>) => ({
            eq: async (_col: string, id: unknown) => {
              const target = pushSubs.find((s) => s.id === id);
              if (target) Object.assign(target, patch);
              return { error: null };
            },
          }),
          delete: () => {
            const eqFilters: Record<string, unknown> = {};
            let inFilter: { col: string; vals: unknown[] } | null = null;
            const applyDelete = () => {
              for (let i = pushSubs.length - 1; i >= 0; i -= 1) {
                const s = pushSubs[i]!;
                const eqMatch = Object.entries(eqFilters).every(
                  ([k, v]) => s[k] === v,
                );
                const inMatch =
                  !inFilter || inFilter.vals.includes(s[inFilter.col]);
                if (eqMatch && inMatch) {
                  pushSubs.splice(i, 1);
                }
              }
            };
            const q = {
              eq: (col: string, val: unknown) => {
                eqFilters[col] = val;
                return q;
              },
              in: (col: string, vals: unknown[]) => {
                inFilter = { col, vals };
                return q;
              },
              then: (resolve: (res: { error: null }) => void) => {
                applyDelete();
                resolve({ error: null });
              },
            };
            return q;
          },
        };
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
        let statusFilter: string | null = null;
        let minDate: string | null = null;
        let maxDate: string | null = null;
        let lteDate: string | null = null;
        let actionIdsFilter: Set<string> | null = null;
        let limitN: number | null = null;
        const filterLogs = () => {
          const rows = (fixtures.dailyLogs ?? []).filter((l) => {
            if (statusFilter && l.status !== statusFilter) return false;
            if (statusFilter === 'MISSED' && l.qadaa_dismissed_at != null) {
              return false;
            }
            if (actionIdsFilter && !actionIdsFilter.has(String(l.action_id))) {
              return false;
            }
            const d = String(l.log_date);
            if (minDate && d < minDate) return false;
            if (maxDate && d > maxDate) return false;
            if (lteDate && d > lteDate) return false;
            return true;
          });
          return limitN !== null ? rows.slice(0, limitN) : rows;
        };
        const q = {
          select: () => q,
          eq: (col: string, val: unknown) => {
            if (col === 'status') statusFilter = String(val);
            return q;
          },
          is: () => q,
          in: (col: string, vals: unknown[]) => {
            if (col === 'action_id') {
              actionIdsFilter = new Set(vals.map((v) => String(v)));
            }
            return q;
          },
          or: () => q,
          order: () => q,
          limit: (n: number) => {
            limitN = n;
            return q;
          },
          gte: (_col: string, val: string) => {
            minDate = val;
            return q;
          },
          lte: (_col: string, val: string) => {
            maxDate = val;
            lteDate = val;
            return q;
          },
          then: (
            resolve: (res: {
              data: Array<Record<string, unknown>>;
              error: null;
            }) => void,
          ) => resolve({ data: filterLogs(), error: null }),
        };
        return q;
      }

      if (table === 'reminder_dispatches') {
        const selectQ = {
          select: () => selectQ,
          eq: () => selectQ,
          order: () => selectQ,
          limit: () => selectQ,
          maybeSingle: async () => ({
            data: fixtures.lastBackupDispatch ?? null,
            error: null,
          }),
        };
        const insertQ = {
          select: () => insertQ,
          single: async () => ({
            data: { id: `claim-${claimedDispatches.length}` },
            error: null,
          }),
        };
        let currentPatch: Record<string, unknown> = {};
        let targetId = '';
        const updateQ = {
          eq: (col: string, val: unknown) => {
            if (col === 'id') targetId = String(val);
            return updateQ;
          },
          then: (resolve: (val: { error: null }) => void) => {
            dispatchUpdates.push({ id: targetId, patch: currentPatch });
            resolve({ error: null });
          },
        };
        return {
          select: () => selectQ,
          insert: (payload: Record<string, unknown>) => {
            claimedDispatches.push(payload);
            return insertQ;
          },
          update: (patch: Record<string, unknown>) => {
            currentPatch = patch;
            return updateQ;
          },
          delete: () => ({
            lt: async () => {
              prunedTables.push('reminder_dispatches');
              return { error: null };
            },
          }),
        };
      }

      if (
        table === 'applied_mutations' ||
        table === 'password_reset_tokens' ||
        table === 'user_notifications'
      ) {
        return {
          delete: () => ({
            lt: async () => {
              prunedTables.push(table);
              return { error: null };
            },
          }),
        };
      }

      if (table === 'unlock_rate_limits') {
        return {
          delete: () => ({
            lt: () => ({
              or: async () => {
                prunedTables.push('unlock_rate_limits');
                return { error: null };
              },
            }),
          }),
        };
      }

      if (table === 'audit_logs') {
        return {
          insert: async () => ({ error: null }),
        };
      }

      throw new Error(`Unexpected table access in mock: ${table}`);
    },
    rpc: async (fn: string) => {
      if (fn === 'claim_cron_lease_atomic') {
        return { data: { acquired: true }, error: null };
      }
      if (fn === 'release_cron_lease_atomic') {
        return { data: { released: true }, error: null };
      }
      if (fn === 'trim_audit_logs_if_needed') {
        prunedTables.push('trim_audit_logs_if_needed');
        return { data: { deleted_count: 0 }, error: null };
      }
      throw new Error(`Unexpected rpc: ${fn}`);
    },
  } as unknown as SupabaseClient;

  return {
    supabase,
    pushSubs,
    systemStateUpserts,
    prunedTables,
    claimedDispatches,
    dispatchUpdates,
  };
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

describe('server/services/cron-runner nightly_digest (Web Push)', () => {
  const defaultPushSub = {
    id: 'sub-digest-1',
    user_id: USER_ID,
    endpoint: 'https://fcm.googleapis.com/fcm/send/digest-dev',
    p256dh: 'p256dh-key',
    auth: 'auth-key',
    device_label: 'Phone',
    session_version: 1,
    failure_count: 0,
  };

  it('dispatches nightly_digest linking to daily wrap-up when only unlogged daily-group actions exist today', async () => {
    const sent: Array<{ body: string; url: string }> = [];

    const { supabase } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      pushSubscriptions: [defaultPushSub],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (_sub, rawPayload) => {
        const parsed = JSON.parse(String(rawPayload)) as { body: string; url: string };
        sent.push(parsed);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'متبقي 1 أعمال يومية مرنة غير مسجّلة اليوم — افتح ختام اليوم لإتمامها.',
    );
    expect(sent[0]?.url).toBe(
      '/?view=now&period=__daily_wrapup__&date=2026-11-20',
    );
  });

  it('dispatches combined nightly_digest linking to daily wrap-up when both unlogged daily-group actions and 48h catch-up exist', async () => {
    const sent: Array<{ body: string; url: string }> = [];

    const { supabase } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      pushSubscriptions: [defaultPushSub],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (_sub, rawPayload) => {
        const parsed = JSON.parse(String(rawPayload)) as { body: string; url: string };
        sent.push(parsed);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'متبقي 1 أعمال يومية مرنة اليوم و 1 عناصر استدراك — راجع ختام اليوم.',
    );
    expect(sent[0]?.url).toBe(
      '/?view=now&period=__daily_wrapup__&date=2026-11-20',
    );
  });

  it('preserves existing catch-up copy and link when only 48h catch-up items exist', async () => {
    const sent: Array<{ body: string; url: string }> = [];

    const { supabase } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      pushSubscriptions: [defaultPushSub],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-20'),
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (_sub, rawPayload) => {
        const parsed = JSON.parse(String(rawPayload)) as { body: string; url: string };
        sent.push(parsed);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'يوجد 1 عناصر منتهية غير مسجّلة في آخر 48 ساعة — راجع الاستدراك متى تيسر.',
    );
    expect(sent[0]?.url).toBe('/?view=qadaa&tab=catchup');
  });

  it('does not double-count a bound DAILY_GROUP action whose governing prayer period already expired today', async () => {
    const sent: Array<{ body: string; url: string }> = [];

    const boundExpiredDailyAction = {
      ...DAILY_ACTION,
      id: '20000000-0000-4000-8000-000000000021',
      bound_time_period_id: FAJR_PERIOD.id,
      title: 'أذكار الصباح',
    };

    const { supabase } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, boundExpiredDailyAction],
      pushSubscriptions: [defaultPushSub],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
        makeDoneLog(boundExpiredDailyAction.id, '2026-11-18'),
        makeDoneLog(boundExpiredDailyAction.id, '2026-11-19'),
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (_sub, rawPayload) => {
        const parsed = JSON.parse(String(rawPayload)) as { body: string; url: string };
        sent.push(parsed);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe(
      'يوجد 1 عناصر منتهية غير مسجّلة في آخر 48 ساعة — راجع الاستدراك متى تيسر.',
    );
    expect(sent[0]?.url).toBe('/?view=qadaa&tab=catchup');
  });

  it('skips nightly_digest when neither catch-up nor unlogged daily-group actions remain', async () => {
    const sent: unknown[] = [];

    const { supabase } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      pushSubscriptions: [defaultPushSub],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-18'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-19'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-20'),
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async () => {
        sent.push(true);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(0);
    expect(sent).toHaveLength(0);
  });
});

describe('server/services/ntfy-dispatcher v2.1 multi-channel & prune', () => {
  it('stamps system_state.last_cron_tick_at on every tick and prunes password_reset_tokens + user_notifications daily', async () => {
    const { supabase, systemStateUpserts, prunedTables } = makeCronSupabase({
      periods: [],
      actions: [],
      settingsRow: null,
      lastPrunedDate: '2026-11-19',
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
    });

    expect(summary.pruned).toBe(true);
    expect(systemStateUpserts.length).toBeGreaterThanOrEqual(1);
    expect(systemStateUpserts[0]?.last_cron_tick_at).toBe(
      new Date(NOW_MS).toISOString(),
    );
    expect(prunedTables).toContain('password_reset_tokens');
    expect(prunedTables).toContain('user_notifications');
    expect(prunedTables).toContain('applied_mutations');
    expect(prunedTables).toContain('reminder_dispatches');
    expect(prunedTables).toContain('unlock_rate_limits');
    expect(prunedTables).toContain('trim_audit_logs_if_needed');
  });

  it('delivers nightly_digest and backup_nudge to Web-Push-only user (ntfy_topic_url=null, ntfy_master_enabled=false)', async () => {
    const sentPushes: Array<{ endpoint: string; payload: Record<string, unknown> }> = [];

    const { supabase, dispatchUpdates } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
      ],
      settingsRow: makeSettingsRow({
        ntfy_topic_url: null,
        ntfy_master_enabled: false,
        backup_reminder_enabled: true,
        web_push_enabled: true,
        app_badge_mode: 'today_remaining',
      }),
      pushSubscriptions: [
        {
          id: 'sub-1',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/push-only',
          p256dh: 'p256dh-key',
          auth: 'auth-key',
          device_label: 'Android',
          session_version: 1,
          failure_count: 2,
        },
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (sub, rawPayload) => {
        sentPushes.push({
          endpoint: sub.endpoint,
          payload: JSON.parse(String(rawPayload)) as Record<string, unknown>,
        });
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    // Both backup_nudge AND nightly_digest sent via Web Push!
    expect(summary.dispatched_count).toBe(2);
    expect(sentPushes).toHaveLength(2);
    expect(sentPushes.every((p) => p.payload.badgeCount === 1)).toBe(true);
    expect(dispatchUpdates.every((u) => u.patch.dispatch_status === 'sent')).toBe(true);
  });

  it('filters & prunes stale session_version push subscriptions BEFORE eligibility or tryClaimDispatch (zero ghost claims)', async () => {
    const { supabase, pushSubs, claimedDispatches } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      settingsRow: makeSettingsRow({
        ntfy_topic_url: null,
        ntfy_master_enabled: false,
        backup_reminder_enabled: true,
        users: { id: USER_ID, is_active: true, session_version: 3 },
      }),
      pushSubscriptions: [
        {
          id: 'sub-old',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/stale-dev',
          p256dh: 'p256dh',
          auth: 'auth',
          device_label: 'Old Browser',
          session_version: 2,
          failure_count: 0,
        },
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async () => {
        throw new Error('Should not send to stale session subscription');
      },
    });

    expect(summary.dispatched_count).toBe(0);
    expect(claimedDispatches).toHaveLength(0);
    expect(pushSubs).toHaveLength(0);
  });

  it('marks dispatch sent on partial multi-channel success, deletes 410 endpoints, and increments/auto-prunes non-gone errors', async () => {
    const { supabase, pushSubs, dispatchUpdates } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-18'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-19'),
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
      ],
      settingsRow: makeSettingsRow({
        ntfy_topic_url: 'https://ntfy.sh/mohasba-test-digest',
        ntfy_master_enabled: true,
        web_push_enabled: true,
        app_badge_mode: 'off',
      }),
      pushSubscriptions: [
        {
          id: 'sub-gone',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/gone',
          p256dh: 'k1',
          auth: 'a1',
          device_label: 'Gone',
          session_version: 1,
          failure_count: 0,
        },
        {
          id: 'sub-flaky',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/flaky',
          p256dh: 'k2',
          auth: 'a2',
          device_label: 'Flaky',
          session_version: 1,
          failure_count: 9,
        },
        {
          id: 'sub-good',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/good',
          p256dh: 'k3',
          auth: 'a3',
          device_label: 'Good',
          session_version: 1,
          failure_count: 4,
        },
      ],
    });

    const sentPayloads: Array<Record<string, unknown>> = [];
    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      fetchImpl: async () => new Response('ntfy down', { status: 500 }),
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (sub, rawPayload) => {
        if (sub.endpoint.endsWith('/gone')) {
          throw new WebPushError('Gone', 410, {}, 'Gone', sub.endpoint);
        }
        if (sub.endpoint.endsWith('/flaky')) {
          throw new WebPushError('Bad Gateway', 502, {}, 'Bad Gateway', sub.endpoint);
        }
        sentPayloads.push(JSON.parse(String(rawPayload)) as Record<string, unknown>);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(1);
    expect(dispatchUpdates[0]?.patch.dispatch_status).toBe('sent');
    // badgeCount omitted when app_badge_mode === 'off'
    expect(sentPayloads[0]?.badgeCount).toBeUndefined();
    // sub-gone deleted (410), sub-flaky auto-pruned (failure_count reached 10), sub-good reset to 0
    expect(pushSubs.map((s) => s.id)).toEqual(['sub-good']);
    expect(pushSubs[0]?.failure_count).toBe(0);
    expect(pushSubs[0]?.last_used_at).toBe(new Date(NOW_MS).toISOString());
  });

  it('uses dedicated open_qadaa query (not 4-day window) when app_badge_mode is open_qadaa on backup_nudge', async () => {
    const sentPayloads: Array<Record<string, unknown>> = [];
    const { supabase } = makeCronSupabase({
      periods: [FAJR_PERIOD, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, DAILY_ACTION],
      dailyLogs: [
        // Old MISSED Fajr log outside the 4-day window!
        {
          action_id: FAJR_ACTION.id,
          log_date: '2026-11-05',
          availability_override: null,
          status: 'MISSED',
          percent_value: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
          target_version_id: null,
          note: null,
          note_updated_at: null,
          row_version: 1,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: '2026-11-05T12:00:00.000Z',
        },
      ],
      settingsRow: makeSettingsRow({
        ntfy_topic_url: null,
        ntfy_master_enabled: false,
        digest_enabled: false,
        backup_reminder_enabled: true,
        web_push_enabled: true,
        app_badge_mode: 'open_qadaa',
      }),
      pushSubscriptions: [
        {
          id: 'sub-qadaa',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/qadaa',
          p256dh: 'k1',
          auth: 'a1',
          device_label: 'Phone',
          session_version: 1,
          failure_count: 0,
        },
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (_sub, rawPayload) => {
        sentPayloads.push(JSON.parse(String(rawPayload)) as Record<string, unknown>);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sentPayloads[0]?.badgeCount).toBe(1);
  });

  it('delivers active period reminder to Web-Push-only user with current_period badgeCount', async () => {
    const ishaPeriod = {
      id: '00000000-0000-4000-8000-000000000030',
      title: 'العشاء',
      side: 'TIME_BOUND',
      sort_order: 3,
      start_anchor: 'ISHA',
      start_offset_min: 0,
      start_fixed_hhmm: null,
      end_anchor: 'FIXED_TIME',
      end_offset_min: 0,
      end_fixed_hhmm: '23:59',
      ntfy_enabled: true,
      ntfy_mode: 'post_start',
      ntfy_offset_min: 10,
      active_from: '2026-11-01',
      archived_at: null,
    };
    const ishaAction = {
      id: '20000000-0000-4000-8000-000000000030',
      period_id: ishaPeriod.id,
      bound_time_period_id: null,
      title: 'صلاة العشاء',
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

    const sentPayloads: Array<Record<string, unknown>> = [];
    const { supabase } = makeCronSupabase({
      periods: [FAJR_PERIOD, ishaPeriod, DAILY_GROUP_PERIOD],
      actions: [FAJR_ACTION, ishaAction, DAILY_ACTION],
      dailyLogs: [
        makeDoneLog(FAJR_ACTION.id, '2026-11-20'),
        makeDoneLog(DAILY_ACTION.id, '2026-11-20'),
      ],
      settingsRow: makeSettingsRow({
        ntfy_topic_url: null,
        ntfy_master_enabled: false,
        digest_enabled: false,
        backup_reminder_enabled: false,
        web_push_enabled: true,
        app_badge_mode: 'current_period',
      }),
      pushSubscriptions: [
        {
          id: 'sub-period',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/period',
          p256dh: 'k1',
          auth: 'a1',
          device_label: 'Phone',
          session_version: 1,
          failure_count: 0,
        },
      ],
    });

    const summary = await runCronTick(VAPID_CONFIG, supabase, {
      now: NOW_MS,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (_sub, rawPayload) => {
        sentPayloads.push(JSON.parse(String(rawPayload)) as Record<string, unknown>);
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(summary.dispatched_count).toBe(1);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]?.title).toContain('العشاء');
    expect(sentPayloads[0]?.badgeCount).toBe(1);
  });
});
