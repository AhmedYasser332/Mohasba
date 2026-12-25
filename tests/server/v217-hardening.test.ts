import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getEffectiveCellState,
  resolveCellAvailability,
  resolveImportMerge,
  resolveSyncConflict,
  type Action,
  type Period,
  type SyncMutation,
} from '@/domain';
import { isCellPostArchived } from '@/client/components/views/week-view/week-view-utils';
import { RATE_LIMIT_POLICIES } from '@/server/access/guard';
import type { RuntimeConfig } from '@/server/config';
import { runCronTick } from '@/server/services/cron/cron-runner';
import { processSyncBatch } from '@/server/services/sync-service';

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'service-role-key-placeholder',
    postgrestDirectMode: false,
    cronSecret: 'cron-secret-min-32-chars-0000000001',
    sessionSecret: 'session-secret-min-32-chars-00000001',
    inviteCode: null,
    appUrl: 'https://mohasba.example.com',
    ownerUsername: 'ahmed',
    googleClientId: null,
    googleClientSecret: null,
    vapidPublicKey: null,
    vapidPrivateKey: null,
    vapidSubject: null,
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

function makePeriod(overrides: Partial<Period> = {}): Period {
  return {
    id: '00000000-0000-4000-8000-000000000101',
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
    ntfy_mode: 'post_start',
    ntfy_offset_min: 15,
    active_from: '2026-04-01',
    archived_at: null,
    ...overrides,
  };
}

function makeAction(overrides: Partial<Action> = {}): Action {
  return {
    id: '00000000-0000-4000-8000-000000000201',
    period_id: '00000000-0000-4000-8000-000000000101',
    bound_time_period_id: null,
    bound_time_period_ids: [],
    title: 'صلاة الفجر',
    sort_order: 1,
    default_disabled_days: [],
    disabled_days_schedule: [],
    include_in_normal_day_preset: true,
    is_mosque_action: true,
    is_qadaa_eligible: true,
    supports_percentage: false,
    analytics_role: 'core_jamaah',
    active_from: '2026-03-01',
    archived_at: null,
    ...overrides,
  };
}

function makeMutation(overrides: Partial<SyncMutation> = {}): SyncMutation {
  return {
    mutation_id: '00000000-0000-4000-8000-000000000901',
    parent_mutation_id: null,
    device_id: 'device-1',
    action_id: '00000000-0000-4000-8000-000000000201',
    log_date: '2026-04-05',
    base_row_version: null,
    availability_override: null,
    status: 'DONE',
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at: null,
    client_target_version_id: null,
    note: null,
    note_updated_at: null,
    client_updated_at: '2026-04-05T06:00:00.000Z',
    ...overrides,
  };
}

describe('v2.1.7 Hardening — Nightly Cron Prefetch & Parent Period Parity', () => {
  it('skips actions/daily_logs/target_versions queries and 23505 inserts when nightly_digest was already prefetched', async () => {
    const queriedTables: string[] = [];
    let insertCount = 0;

    // 2026-05-10 23:00 Africa/Cairo (20:00Z): well inside nightly_digest window (22:00..Fajr)
    const nowMs = Date.parse('2026-05-10T20:00:00.000Z');
    const userId = '00000000-0000-4000-8000-0000000000aa';

    const settingsRow = {
      id: 1,
      user_id: userId,
      rollover_mode: 'FAJR',
      city_name: 'Cairo',
      iana_timezone: 'Africa/Cairo',
      latitude: 30.0444,
      longitude: 31.2357,
      calc_method: 'Egyptian',
      asr_madhhab: 'Shafi',
      prayer_offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
      week_start_day: 6,
      ntfy_master_enabled: true,
      ntfy_topic_url: 'https://ntfy.sh/mohasba-test-topic-v217',
      ntfy_access_token: null,
      quiet_start_hhmm: null,
      quiet_end_hhmm: null,
      digest_enabled: true,
      digest_hhmm: '22:00',
      backup_reminder_enabled: false,
      onboarding_completed: true,
      last_pruned_date: '2026-05-10',
      workspace_epoch: 1,
      web_push_enabled: true,
      app_badge_mode: 'off',
      users: { id: userId, is_active: true, session_version: 1 },
    };

    const supabase = {
      from: (table: string) => {
        queriedTables.push(table);
        if (table === 'system_state') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { last_pruned_date: '2026-05-10' },
                  error: null,
                }),
              }),
            }),
            upsert: async () => ({ error: null }),
          };
        }
        if (table === 'push_subscriptions') {
          const q = {
            select: () => q,
            eq: () => q,
            order: () => q,
            range: async () => ({
              data: [
                {
                  id: 'sub-v217',
                  user_id: userId,
                  endpoint: 'https://fcm.googleapis.com/fcm/send/v217',
                  p256dh: 'p256dh',
                  auth: 'auth',
                  device_label: 'Phone',
                  session_version: 1,
                  failure_count: 0,
                },
              ],
              error: null,
            }),
          };
          return q;
        }
        if (table === 'app_settings') {
          const q = {
            select: () => q,
            eq: () => q,
            in: async () => ({ data: [settingsRow], error: null }),
          };
          return q;
        }
        if (table === 'periods') {
          const q = {
            select: () => q,
            in: () => q,
            eq: () => q,
            order: () => q,
            range: async () => ({
              data: [
                {
                  ...makePeriod({ ntfy_enabled: false, ntfy_mode: null }),
                  user_id: userId,
                },
              ],
              error: null,
            }),
          };
          return q;
        }
        if (table === 'reminder_dispatches') {
          const q = {
            select: () => q,
            in: () => q,
            eq: () => q,
            gte: () => q,
            order: () => q,
            range: async () => ({
              data: [
                {
                  user_id: userId,
                  period_id: null,
                  islamic_date: '2026-05-10',
                  reminder_kind: 'nightly_digest',
                },
              ],
              error: null,
            }),
            insert: () => {
              insertCount += 1;
              return {
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: { code: '23505', message: 'duplicate' },
                  }),
                }),
              };
            },
          };
          return q;
        }
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({ data: [], error: null }),
            }),
          }),
          insert: async () => ({ error: null }),
        };
      },
      rpc: async (fn: string) => {
        if (fn === 'claim_cron_lease_atomic') {
          return { data: { acquired: true }, error: null };
        }
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;

    const summary = await runCronTick(
      {
        ...makeConfig(),
        vapidPublicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8',
        vapidPrivateKey: 'UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-ls',
        vapidSubject: 'mailto:admin@mohasba.example',
      },
      supabase,
      {
        now: nowMs,
        requestId: 'req-v217-nightly-skip',
      },
    );

    expect(summary.users_evaluated).toBe(1);
    expect(summary.dispatched_count).toBe(0);
    expect(summary.skipped_count).toBe(1);
    expect(insertCount).toBe(0);
    expect(queriedTables).not.toContain('actions');
    expect(queriedTables).not.toContain('daily_logs');
    expect(queriedTables).not.toContain('target_versions');
  });

  it('locks cells as INACTIVE when parentPeriod is archived or not yet active across domain, WeekView, and live sync', () => {
    const archivedPeriod = makePeriod({
      active_from: '2026-04-01',
      archived_at: '2026-04-03',
    });
    const action = makeAction({
      period_id: archivedPeriod.id,
      active_from: '2026-03-01',
      archived_at: null,
    });

    // Before parentPeriod.active_from
    expect(
      resolveCellAvailability(action, undefined, '2026-03-31', archivedPeriod)
        .isActive,
    ).toBe(false);
    expect(
      getEffectiveCellState(action, undefined, '2026-03-31', false, archivedPeriod),
    ).toBe('INACTIVE');
    expect(isCellPostArchived(action, '2026-03-31', archivedPeriod)).toBe(true);

    // After parentPeriod.archived_at
    expect(
      resolveCellAvailability(action, undefined, '2026-04-04', archivedPeriod)
        .isActive,
    ).toBe(false);
    expect(
      getEffectiveCellState(action, undefined, '2026-04-04', false, archivedPeriod),
    ).toBe('INACTIVE');
    expect(isCellPostArchived(action, '2026-04-04', archivedPeriod)).toBe(true);

    // Inside active range
    expect(
      resolveCellAvailability(action, undefined, '2026-04-02', archivedPeriod)
        .isActive,
    ).toBe(true);
    expect(isCellPostArchived(action, '2026-04-02', archivedPeriod)).toBe(false);

    // Live sync rejects dates outside parentPeriod bounds
    const beforePeriodRes = resolveSyncConflict({
      serverRow: null,
      mutation: makeMutation({ log_date: '2026-03-31' }),
      action,
      parentPeriod: archivedPeriod,
      targetVersions: [],
      serverNow: '2026-04-05T06:00:00.000Z',
    });
    expect(beforePeriodRes.kind).toBe('rejected');
    if (beforePeriodRes.kind === 'rejected') {
      expect(beforePeriodRes.code).toBe('LOG_DATE_BEFORE_PERIOD_ACTIVE_FROM');
    }

    const afterPeriodRes = resolveSyncConflict({
      serverRow: null,
      mutation: makeMutation({ log_date: '2026-04-04' }),
      action,
      parentPeriod: archivedPeriod,
      targetVersions: [],
      serverNow: '2026-04-05T06:00:00.000Z',
    });
    expect(afterPeriodRes.kind).toBe('rejected');
    if (afterPeriodRes.kind === 'rejected') {
      expect(afterPeriodRes.code).toBe('LOG_DATE_AFTER_PERIOD_ARCHIVED_AT');
    }

    // Legacy backup import remains backward-compatible
    const legacyImportRes = resolveImportMerge({
      existingRow: null,
      importedRow: {
        action_id: action.id,
        log_date: '2026-02-15',
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        target_version_id: null,
        note: null,
        note_updated_at: null,
        client_updated_at: '2026-02-15T06:00:00.000Z',
      },
      action,
      targetVersions: [],
      serverNow: '2026-04-05T06:00:00.000Z',
    });
    expect(legacyImportRes.kind).toBe('merge');
  });

  it('rejects live sync mutations in processSyncBatch when parent period is archived', async () => {
    const period = makePeriod({
      active_from: '2026-04-01',
      archived_at: '2026-04-03',
    });
    const action = makeAction({
      period_id: period.id,
      active_from: '2026-03-01',
      archived_at: null,
    });
    let committedItemsCount = 0;

    const supabase = {
      from: (table: string) => {
        const makeQ = (rows: unknown[]) => {
          const q = {
            select: () => q,
            eq: () => q,
            in: () => q,
            insert: async () => ({ error: null }),
            single: async () => ({
              data: table === 'app_settings' ? { workspace_epoch: 1 } : null,
              error: null,
            }),
            then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
              resolve({ data: rows, error: null }),
          };
          return q;
        };
        if (table === 'actions') return makeQ([action]);
        if (table === 'periods') {
          return makeQ([
            {
              id: period.id,
              active_from: period.active_from,
              archived_at: period.archived_at,
            },
          ]);
        }
        return makeQ([]);
      },
      rpc: async (fn: string, args?: Record<string, unknown>) => {
        if (fn === 'commit_sync_batch') {
          const items = Array.isArray(args?.p_items) ? args.p_items : [];
          committedItemsCount += items.length;
        }
        return { data: [], error: null };
      },
    } as unknown as SupabaseClient;

    const res = await processSyncBatch({
      supabase,
      userId: '00000000-0000-4000-8000-0000000000aa',
      deviceId: 'device-1',
      mutations: [makeMutation({ log_date: '2026-04-04' })],
      expectedWorkspaceEpoch: 1,
      requestId: 'req-v217-sync-period-archived',
    });

    expect(committedItemsCount).toBe(0);
    expect(res.results).toHaveLength(1);
    expect(res.results[0]?.outcome).toBe('rejected');
    expect(res.results[0]?.error).toContain('period archived_at');
  });

  it('gives importUser generous headroom for multi-chunk Arabic backups while keeping actions off the 600-req bucket', () => {
    expect(RATE_LIMIT_POLICIES.importUser.maxAttempts).toBe(30);
    expect(RATE_LIMIT_POLICIES.importUser.maxAttempts).toBeLessThan(
      RATE_LIMIT_POLICIES.importContinueUser.maxAttempts,
    );
  });
});
