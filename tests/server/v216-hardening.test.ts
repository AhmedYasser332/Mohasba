import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getNewPasswordValidationErrorAr } from '@/domain/auth-rules';
import { hashPassword } from '@/server/access/password';
import type { RuntimeConfig } from '@/server/config';
import { ServiceError } from '@/server/errors';
import { unlinkGoogleAccount } from '@/server/services/auth-service';
import { mergeTemplateIntoWorkspace } from '@/server/services/bootstrap-service';
import {
  MAX_ACTIONS_PER_USER,
  MAX_TARGET_VERSIONS_PER_USER,
  createAction,
} from '@/server/services/crud-service';
import { runCronTick } from '@/server/services/cron/cron-runner';
import { sendTestWebPush } from '@/server/services/web-push-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const PERIOD_ID = '22222222-2222-4222-8222-222222222222';
const ACTION_ID = '33333333-3333-4333-8333-333333333333';

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'service-role-key',
    postgrestDirectMode: false,
    cronSecret: 'cron-secret',
    sessionSecret: 'test-session-secret-0123456789abcdef',
    inviteCode: null,
    appUrl: 'https://mohasba.example',
    ownerUsername: 'owner',
    googleClientId: null,
    googleClientSecret: null,
    vapidPublicKey:
      'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8',
    vapidPrivateKey: 'UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-ls',
    vapidSubject: 'mailto:admin@mohasba.example',
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

describe('v2.1.6 Hardening — Password Rules, Rate Limits, Entity Caps & Cron N+1', () => {
  it('getNewPasswordValidationErrorAr distinguishes <8 length from common weak passwords', () => {
    const shortErr = getNewPasswordValidationErrorAr('abc1234');
    expect(shortErr).toContain('8 أحرف');

    const weakErr = getNewPasswordValidationErrorAr('12345678');
    expect(weakErr).toContain('شائعة');

    expect(getNewPasswordValidationErrorAr('StrongPass!2026')).toBeNull();
  });

  it('unlinkGoogleAccount returns 429 + Retry-After when locked or when failing attempt locks bucket', async () => {
    const futureLock = new Date(Date.now() + 90_000).toISOString();
    const lockedSupabase = {
      from: (table: string) => {
        if (table === 'unlock_rate_limits') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    failed_attempts: 5,
                    locked_until: futureLock,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    const lockedRes = await unlinkGoogleAccount({
      supabase: lockedSupabase,
      config: makeConfig(),
      user: {
        id: USER_ID,
        username: 'ahmed',
        displayName: 'أحمد',
        sessionVersion: 1,
        isOwner: false,
        hasPassword: true,
        googleLinked: true,
        googleEmail: 'ahmed@example.com',
      },
      currentPassword: 'SomePassword1!',
      requestId: 'req-unlink-locked',
    });

    expect(lockedRes.ok).toBe(false);
    if (!lockedRes.ok) {
      expect(lockedRes.status).toBe(429);
      expect(lockedRes.code).toBe('RATE_LIMITED');
      expect(Number(lockedRes.headers?.['Retry-After'])).toBeGreaterThan(0);
    }

    // Wrong password on the threshold attempt returns 429 + Retry-After immediately
    const storedHash = await hashPassword('CorrectPass!2026');
    const thresholdSupabase = {
      from: (table: string) => {
        if (table === 'unlock_rate_limits') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: null,
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'users') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: USER_ID,
                    username: 'ahmed',
                    display_name: 'أحمد',
                    password_hash: storedHash,
                    google_sub: 'sub-1',
                    google_email: 'ahmed@example.com',
                    is_active: true,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          insert: async () => ({ error: null }),
        };
      },
      rpc: async (fn: string) => {
        if (fn === 'record_unlock_failure_atomic') {
          return {
            data: {
              failed_attempts: 5,
              locked_until: new Date(Date.now() + 300_000).toISOString(),
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;

    const thresholdRes = await unlinkGoogleAccount({
      supabase: thresholdSupabase,
      config: makeConfig(),
      user: {
        id: USER_ID,
        username: 'ahmed',
        displayName: 'أحمد',
        sessionVersion: 1,
        isOwner: false,
        hasPassword: true,
        googleLinked: true,
        googleEmail: 'ahmed@example.com',
      },
      currentPassword: 'WrongPassword!1',
      requestId: 'req-unlink-threshold',
    });

    expect(thresholdRes.ok).toBe(false);
    if (!thresholdRes.ok) {
      expect(thresholdRes.status).toBe(429);
      expect(thresholdRes.code).toBe('RATE_LIMITED');
      expect(Number(thresholdRes.headers?.['Retry-After'])).toBeGreaterThan(250);
    }
  });

  it('sendTestWebPush attaches Retry-After header to ServiceError on 429', async () => {
    const lockedSupabase = {
      from: (table: string) => {
        if (table === 'unlock_rate_limits') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    failed_attempts: 3,
                    locked_until: new Date(Date.now() + 45_000).toISOString(),
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    let caught: unknown;
    try {
      await sendTestWebPush({
        config: makeConfig(),
        supabase: lockedSupabase,
        userId: USER_ID,
        sessionVersion: 1,
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ServiceError);
    const se = caught as ServiceError;
    expect(se.status).toBe(429);
    expect(se.code).toBe('RATE_LIMITED');
    const retryHeader = (se.headers as Record<string, string> | undefined)?.[
      'Retry-After'
    ];
    expect(Number(retryHeader)).toBeGreaterThan(0);
  });

  it('mergeTemplateIntoWorkspace rejects when merging would exceed MAX_ACTIONS_PER_USER', async () => {
    const existingActions = Array.from(
      { length: MAX_ACTIONS_PER_USER },
      (_, idx) => ({
        id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        user_id: USER_ID,
        period_id: PERIOD_ID,
        bound_time_period_id: null,
        bound_time_period_ids: [],
        title: `عمل مخصص ${idx + 1}`,
        sort_order: idx + 1,
        is_mosque_action: false,
        is_qadaa_eligible: false,
        supports_percentage: false,
        include_in_normal_day_preset: false,
        analytics_role: 'standard',
        default_disabled_days: [],
        disabled_days_schedule: [],
        active_from: '2026-11-01',
        archived_at: null,
      }),
    );

    const supabase = {
      from: (table: string) => {
        if (table === 'app_settings') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    user_id: USER_ID,
                    onboarding_completed: true,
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
                    ntfy_master_enabled: false,
                    digest_enabled: false,
                    digest_hhmm: '22:00',
                    backup_reminder_enabled: false,
                    workspace_epoch: 1,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'periods') {
          const q = {
            select: () => q,
            eq: () => q,
            order: () => q,
            then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
              resolve({ data: [], error: null }),
          };
          return q;
        }
        if (table === 'actions') {
          const q = {
            select: () => q,
            eq: () => q,
            order: () => q,
            then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
              resolve({ data: existingActions, error: null }),
          };
          return q;
        }
        if (table === 'target_versions') {
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
      rpc: vi.fn(),
    } as unknown as SupabaseClient;

    await expect(
      mergeTemplateIntoWorkspace({
        supabase,
        userId: USER_ID,
        level: 'level_1',
        activeFromIso: '2026-11-20',
        requestId: 'req-merge-cap',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'ENTITY_LIMIT_REACHED',
    });
  });

  it('createAction with initial_target rejects before inserting action when MAX_TARGET_VERSIONS_PER_USER is reached', async () => {
    const insertedTables: string[] = [];
    const supabase = {
      from: (table: string) => {
        if (table === 'app_settings') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    user_id: USER_ID,
                    onboarding_completed: true,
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
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'actions') {
          return {
            select: () => ({
              eq: async () => ({ count: 10, error: null }),
            }),
            insert: () => {
              insertedTables.push('actions');
              return {
                select: () => ({
                  single: async () => ({ data: null, error: null }),
                }),
              };
            },
          };
        }
        if (table === 'periods') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: PERIOD_ID, side: 'TIME_BOUND' },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'target_versions') {
          return {
            select: () => ({
              eq: async () => ({
                count: MAX_TARGET_VERSIONS_PER_USER,
                error: null,
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    await expect(
      createAction({
        supabase,
        userId: USER_ID,
        input: {
          period_id: PERIOD_ID,
          bound_time_period_id: null,
          title: 'ورد جديد',
          sort_order: 1,
          is_mosque_action: false,
          is_qadaa_eligible: false,
          supports_percentage: false,
          include_in_normal_day_preset: false,
          analytics_role: 'standard',
          default_disabled_days: [],
          active_from: '2026-11-20',
          initial_target: {
            effective_from: '2026-11-20',
            target_label: 'صفحتان',
            target_value: 2,
            target_unit: 'صفحة',
            direction: 'level_up',
          },
        },
        requestId: 'req-create-tv-cap',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'ENTITY_LIMIT_REACHED',
    });

    expect(insertedTables).toEqual([]);
  });

  it('runCronTick skips actions, daily_logs, and target_versions completely when no period reminder or digest is due', async () => {
    // 10:00 Cairo (08:00 UTC): well after Fajr, well before 22:00 digest, and period has ntfy_enabled=false
    const idleNowMs = Date.parse('2026-11-20T08:00:00.000Z');
    const queriedTables: string[] = [];

    const settingsRow = {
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
      last_pruned_date: '2026-11-20',
      ntfy_topic_url: null,
      ntfy_access_token: null,
      web_push_enabled: true,
      app_badge_mode: 'current_period',
      users: { id: USER_ID, is_active: true, session_version: 1 },
    };

    const supabase = {
      from: (table: string) => {
        queriedTables.push(table);
        if (table === 'system_state') {
          const q = {
            select: () => q,
            eq: () => q,
            maybeSingle: async () => ({
              data: { last_pruned_date: '2026-11-20' },
              error: null,
            }),
            upsert: async () => ({ error: null }),
          };
          return q;
        }
        if (table === 'push_subscriptions') {
          const q = {
            select: () => q,
            eq: () => q,
            order: () => q,
            range: async () => ({
              data: [
                {
                  id: 'sub-1',
                  user_id: USER_ID,
                  endpoint: 'https://push.example/1',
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
          let isNtfyQuery = false;
          const q = {
            select: () => q,
            eq: () => q,
            not: () => {
              isNtfyQuery = true;
              return q;
            },
            or: () => q,
            order: () => q,
            range: async () => ({
              data: isNtfyQuery ? [] : [settingsRow],
              error: null,
            }),
            in: async () => ({ data: [settingsRow], error: null }),
          };
          return q;
        }
        if (table === 'periods') {
          const q = {
            select: () => q,
            in: () => q,
            order: () => q,
            range: async () => ({
              data: [
                {
                  id: PERIOD_ID,
                  user_id: USER_ID,
                  title: 'الفجر',
                  side: 'TIME_BOUND',
                  sort_order: 1,
                  start_anchor: 'FAJR',
                  start_offset_min: 0,
                  end_anchor: 'SUNRISE',
                  end_offset_min: 0,
                  ntfy_enabled: false,
                  ntfy_mode: 'pre_end',
                  active_from: '2026-11-01',
                  archived_at: null,
                },
              ],
              error: null,
            }),
          };
          return q;
        }
        if (
          table === 'actions' ||
          table === 'daily_logs' ||
          table === 'target_versions'
        ) {
          throw new Error(`Should NOT have queried ${table} on an idle tick!`);
        }
        return {
          insert: async () => ({ error: null }),
        };
      },
      rpc: async (fn: string) => {
        if (fn === 'claim_cron_lease_atomic') return { data: true, error: null };
        if (fn === 'release_cron_lease_atomic') return { data: null, error: null };
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;

    const result = await runCronTick(makeConfig(), supabase, {
      now: idleNowMs,
      requestId: 'req-cron-idle',
    });

    expect(result.ok).toBe(true);
    expect(result.users_evaluated).toBe(1);
    expect(result.dispatched_count).toBe(0);
    expect(queriedTables).not.toContain('actions');
    expect(queriedTables).not.toContain('daily_logs');
    expect(queriedTables).not.toContain('target_versions');
  });

  it('runCronTick open_qadaa badge query includes availability_override partial index predicate', async () => {
    const digestNowMs = Date.parse('2026-11-20T20:30:00.000Z'); // 22:30 Cairo (digest due)
    const dailyLogsFilters: Array<[string, string, unknown]> = [];

    const settingsRow = {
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
      ntfy_master_enabled: false,
      quiet_start_hhmm: null,
      quiet_end_hhmm: null,
      digest_enabled: true,
      digest_hhmm: '22:00',
      backup_reminder_enabled: false,
      onboarding_completed: true,
      last_pruned_date: '2026-11-20',
      ntfy_topic_url: null,
      ntfy_access_token: null,
      web_push_enabled: true,
      app_badge_mode: 'open_qadaa',
      users: { id: USER_ID, is_active: true, session_version: 1 },
    };

    const supabase = {
      from: (table: string) => {
        if (table === 'system_state') {
          const q = {
            select: () => q,
            eq: () => q,
            maybeSingle: async () => ({
              data: { last_pruned_date: '2026-11-20' },
              error: null,
            }),
            upsert: async () => ({ error: null }),
          };
          return q;
        }
        if (table === 'push_subscriptions') {
          const q = {
            select: () => q,
            eq: () => q,
            order: () => q,
            range: async () => ({
              data: [
                {
                  id: 'sub-1',
                  user_id: USER_ID,
                  endpoint: 'https://push.example/1',
                  p256dh: 'p256dh',
                  auth: 'auth',
                  device_label: 'Phone',
                  session_version: 1,
                  failure_count: 0,
                },
              ],
              error: null,
            }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
          return q;
        }
        if (table === 'app_settings') {
          let isNtfyQuery = false;
          const q = {
            select: () => q,
            eq: () => q,
            not: () => {
              isNtfyQuery = true;
              return q;
            },
            or: () => q,
            order: () => q,
            range: async () => ({
              data: isNtfyQuery ? [] : [settingsRow],
              error: null,
            }),
            in: async () => ({ data: [settingsRow], error: null }),
          };
          return q;
        }
        if (table === 'periods') {
          const q = {
            select: () => q,
            in: () => q,
            order: () => q,
            range: async () => ({
              data: [
                {
                  id: PERIOD_ID,
                  user_id: USER_ID,
                  title: 'ورد يومي',
                  side: 'DAILY_GROUP',
                  sort_order: 1,
                  start_anchor: null,
                  start_offset_min: 0,
                  end_anchor: null,
                  end_offset_min: 0,
                  ntfy_enabled: false,
                  ntfy_mode: null,
                  active_from: '2026-11-01',
                  archived_at: null,
                },
              ],
              error: null,
            }),
          };
          return q;
        }
        if (table === 'actions') {
          const q = {
            select: () => q,
            eq: () => q,
            order: async () => ({
              data: [
                {
                  id: ACTION_ID,
                  user_id: USER_ID,
                  period_id: PERIOD_ID,
                  bound_time_period_id: null,
                  bound_time_period_ids: [],
                  title: 'ورد القرآن',
                  sort_order: 1,
                  is_mosque_action: false,
                  is_qadaa_eligible: true,
                  supports_percentage: false,
                  include_in_normal_day_preset: true,
                  analytics_role: 'core_habit',
                  default_disabled_days: [],
                  disabled_days_schedule: [],
                  active_from: '2026-11-01',
                  archived_at: null,
                },
              ],
              error: null,
            }),
          };
          return q;
        }
        if (table === 'target_versions') {
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          };
        }
        if (table === 'daily_logs') {
          const q = {
            select: () => q,
            eq: () => q,
            is: () => q,
            in: () => q,
            gte: () => q,
            lte: () => q,
            order: () => q,
            limit: () => q,
            filter: (col: string, op: string, val: unknown) => {
              dailyLogsFilters.push([col, op, val]);
              return q;
            },
            or: () => q,
            then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
              resolve({ data: [], error: null }),
          };
          return q;
        }
        if (table === 'reminder_dispatches') {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({ data: { id: 'claim-1' }, error: null }),
              }),
            }),
            update: () => ({ eq: async () => ({ error: null }) }),
          };
        }
        return {
          insert: async () => ({ error: null }),
        };
      },
      rpc: async (fn: string) => {
        if (fn === 'claim_cron_lease_atomic') return { data: true, error: null };
        if (fn === 'release_cron_lease_atomic') return { data: null, error: null };
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;

    await runCronTick(makeConfig(), supabase, {
      now: digestNowMs,
      dnsLookupImpl: async () => [{ address: '142.250.190.78', family: 4 }],
      sendNotificationImpl: async () => ({
        statusCode: 201,
        body: '',
        headers: {},
      }),
      requestId: 'req-cron-qadaa-idx',
    });

    expect(dailyLogsFilters).toContainEqual([
      'availability_override',
      'isdistinct',
      'DISABLED',
    ]);
  });
});
