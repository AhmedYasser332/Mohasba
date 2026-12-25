import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from '@/domain/changelog';
import type { SyncMutation } from '@/domain/types';
import type { AuthenticatedUser } from '@/server/access/guard';
import type { RuntimeConfig } from '@/server/config';
import { normalizeAppSettingsRow } from '@/server/db/normalizers';
import { ServiceError } from '@/server/errors';
import {
  getBootstrap,
  resetWorkspaceForOnboarding,
} from '@/server/services/bootstrap-service';
import { SettingsPatchSchema } from '@/server/services/crud-service';
import { processImportChunk } from '@/server/services/export-import-service';
import { processSyncBatch } from '@/server/services/sync-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const ACTION_ID = '33333333-3333-4333-8333-333333333333';
const PERIOD_ID = '44444444-4444-4444-8444-444444444444';
const MUT_ID = '55555555-5555-4555-8555-555555555555';

function makeMutation(overrides: Partial<SyncMutation> = {}): SyncMutation {
  return {
    mutation_id: MUT_ID,
    device_id: DEVICE_ID,
    parent_mutation_id: null,
    action_id: ACTION_ID,
    log_date: '2026-12-04',
    base_row_version: null,
    availability_override: null,
    status: 'DONE',
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at: null,
    client_target_version_id: null,
    note: null,
    note_updated_at: null,
    client_updated_at: '2026-12-04T08:00:00.000Z',
    ...overrides,
  };
}

function makeRawSettingsRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 1,
    user_id: USER_ID,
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
    workspace_epoch: 1,
    web_push_enabled: true,
    app_badge_mode: 'current_period',
    last_seen_changelog_version: '2.0.0',
    ...overrides,
  };
}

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
    vapidPublicKey: 'vapid-pub',
    vapidPrivateKey: 'vapid-priv',
    vapidSubject: 'mailto:admin@example.com',
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

describe('Atomic workspace_epoch in sync-service', () => {
  it('throws 409 WORKSPACE_EPOCH_MISMATCH up-front BEFORE prepareCommitBatch even when all queued actions were wiped', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const mockSupabase = {
      from: (table: string) => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          in: () => builder,
          single: async () => {
            if (table === 'app_settings') {
              return { data: { workspace_epoch: 3 }, error: null };
            }
            return { data: null, error: null };
          },
          then: (resolve: (v: unknown) => void) =>
            resolve({ data: [], error: null }),
        };
        return builder;
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        return { data: [], error: null };
      },
    } as unknown as SupabaseClient;

    await expect(
      processSyncBatch({
        supabase: mockSupabase,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        mutations: [makeMutation()],
        expectedWorkspaceEpoch: 2,
        requestId: 'req-sync-1',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ServiceError);
      const se = err as ServiceError;
      expect(se.status).toBe(409);
      expect(se.code).toBe('WORKSPACE_EPOCH_MISMATCH');
      expect(se.details).toEqual({ server_workspace_epoch: 3 });
      return true;
    });

    // Never even called commit_sync_batch
    expect(rpcCalls).toHaveLength(0);
  });

  it('passes p_expected_workspace_epoch to BOTH initial and race_conflict retry RPCs and handles atomic mismatch cleanly', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    let commitCallCount = 0;

    const actionRow = {
      id: ACTION_ID,
      user_id: USER_ID,
      period_id: PERIOD_ID,
      bound_time_period_id: null,
      bound_time_period_ids: [],
      title: 'صلاة الفجر',
      sort_order: 0,
      is_mosque_action: true,
      is_qadaa_eligible: true,
      supports_percentage: false,
      include_in_normal_day_preset: true,
      analytics_role: 'core_jamaah',
      default_disabled_days: [],
      disabled_days_schedule: [],
      active_from: '2026-01-01',
      archived_at: null,
    };

    const mockSupabase = {
      from: (table: string) => {
        const builder = {
          select: () => builder,
          insert: () => builder,
          eq: () => builder,
          in: () => builder,
          single: async () => ({
            data: table === 'app_settings' ? { workspace_epoch: 2 } : null,
            error: null,
          }),
          then: (resolve: (v: unknown) => void) => {
            if (table === 'actions') {
              return resolve({ data: [actionRow], error: null });
            }
            return resolve({ data: [], error: null });
          },
        };
        return builder;
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (fn === 'commit_sync_batch') {
          commitCallCount += 1;
          if (commitCallCount === 1) {
            return {
              data: [
                {
                  mutation_id: MUT_ID,
                  outcome: 'race_conflict',
                  resolved_row: null,
                },
              ],
              error: null,
            };
          }
          // Concurrent reset happened before retry pass!
          return {
            data: {
              workspace_epoch_mismatch: true,
              server_workspace_epoch: 3,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;

    await expect(
      processSyncBatch({
        supabase: mockSupabase,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        mutations: [makeMutation()],
        expectedWorkspaceEpoch: 2,
        requestId: 'req-sync-2',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ServiceError);
      const se = err as ServiceError;
      expect(se.status).toBe(409);
      expect(se.code).toBe('WORKSPACE_EPOCH_MISMATCH');
      expect(se.details).toEqual({ server_workspace_epoch: 3 });
      return true;
    });

    const commitRpcCalls = rpcCalls.filter((c) => c.fn === 'commit_sync_batch');
    expect(commitRpcCalls).toHaveLength(2);
    expect(commitRpcCalls[0]?.args.p_expected_workspace_epoch).toBe(2);
    expect(commitRpcCalls[1]?.args.p_expected_workspace_epoch).toBe(2);
    expect(
      rpcCalls.filter((c) => c.fn === 'fetch_daily_logs_by_cells'),
    ).toHaveLength(2);
  });

  it('checks expectedWorkspaceEpoch via commit_sync_batch even when commitItems.length === 0 and rejectedSummaries.length > 0 (TOCTOU concurrent reset)', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const mockSupabase = {
      from: (table: string) => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          in: () => builder,
          single: async () => {
            // Up-front read happened BEFORE concurrent reset_workspace_atomic
            if (table === 'app_settings') {
              return { data: { workspace_epoch: 2 }, error: null };
            }
            return { data: null, error: null };
          },
          // Concurrent reset already wiped actions before bulk actions read
          then: (resolve: (v: unknown) => void) =>
            resolve({ data: [], error: null }),
        };
        return builder;
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (fn === 'commit_sync_batch') {
          return {
            data: {
              workspace_epoch_mismatch: true,
              server_workspace_epoch: 3,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;

    await expect(
      processSyncBatch({
        supabase: mockSupabase,
        userId: USER_ID,
        deviceId: DEVICE_ID,
        mutations: [makeMutation()],
        expectedWorkspaceEpoch: 2,
        requestId: 'req-sync-toctou',
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ServiceError);
      const se = err as ServiceError;
      expect(se.status).toBe(409);
      expect(se.code).toBe('WORKSPACE_EPOCH_MISMATCH');
      expect(se.details).toEqual({ server_workspace_epoch: 3 });
      return true;
    });

    const commitRpcCalls = rpcCalls.filter((c) => c.fn === 'commit_sync_batch');
    expect(commitRpcCalls).toHaveLength(1);
    expect(commitRpcCalls[0]?.fn).toBe('commit_sync_batch');
    expect(commitRpcCalls[0]?.args).toEqual({
      p_user_id: USER_ID,
      p_items: [],
      p_expected_workspace_epoch: 2,
    });
  });
});

describe('workspace_epoch across Reset, Import, Bootstrap & Normalizers', () => {
  it('resetWorkspaceForOnboarding returns settings with incremented workspace_epoch', async () => {
    let epoch = 1;
    const mockSupabase = {
      rpc: async (fn: string) => {
        if (fn === 'reset_workspace_atomic') {
          epoch += 1;
          return { data: { workspace_epoch: epoch }, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        const builder = {
          select: () => builder,
          insert: () => builder,
          eq: () => builder,
          single: async () => ({
            data:
              table === 'app_settings'
                ? makeRawSettingsRow({
                    onboarding_completed: false,
                    workspace_epoch: epoch,
                  })
                : null,
            error: null,
          }),
          then: (resolve: (v: unknown) => void) =>
            resolve({ data: null, error: null }),
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    const res = await resetWorkspaceForOnboarding({
      supabase: mockSupabase,
      userId: USER_ID,
      requestId: 'req-rst-ws',
    });
    expect(res.ok).toBe(true);
    expect(res.settings.workspace_epoch).toBe(2);
    expect(res.settings.onboarding_completed).toBe(false);
  });

  it('processImportChunk calls increment_workspace_epoch_atomic ONLY when bump_workspace_epoch is true and always returns workspace_epoch', async () => {
    let currentEpoch = 4;
    let bumpCalls = 0;

    const mockSupabase = {
      rpc: async (fn: string) => {
        if (fn === 'increment_workspace_epoch_atomic') {
          bumpCalls += 1;
          currentEpoch += 1;
          return { data: currentEpoch, error: null };
        }
        return { data: null, error: null };
      },
      from: (table: string) => {
        const builder = {
          select: () => builder,
          insert: () => builder,
          update: () => builder,
          eq: () => builder,
          single: async () => ({
            data:
              table === 'app_settings'
                ? { workspace_epoch: currentEpoch }
                : null,
            error: null,
          }),
          then: (resolve: (v: unknown) => void) =>
            resolve({ data: null, error: null }),
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    const chunk1 = await processImportChunk({
      supabase: mockSupabase,
      userId: USER_ID,
      input: { schema_version: 1, bump_workspace_epoch: true },
      requestId: 'req-imp-1',
    });
    expect(chunk1.workspace_epoch).toBe(5);
    expect(bumpCalls).toBe(1);

    const chunk2 = await processImportChunk({
      supabase: mockSupabase,
      userId: USER_ID,
      input: { schema_version: 1 },
      requestId: 'req-imp-2',
    });
    expect(chunk2.workspace_epoch).toBe(5);
    expect(bumpCalls).toBe(1);
  });

  it('getBootstrap returns app_version, enriched user, web_push_configured, and throttles last_seen_at (>15 min)', async () => {
    let lastSeenAt: string | null = null;
    let lastSeenUpdates = 0;

    const mockSupabase = {
      from: (table: string) => {
        let isUpdate = false;
        const builder = {
          select: () => builder,
          update: (val: Record<string, unknown>) => {
            isUpdate = true;
            if (table === 'users' && val.last_seen_at) {
              lastSeenUpdates += 1;
              lastSeenAt = String(val.last_seen_at);
            }
            return builder;
          },
          eq: () => builder,
          gte: () => builder,
          is: () => builder,
          or: () => builder,
          gt: () => builder,
          order: () => builder,
          limit: () => builder,
          single: async () => ({
            data:
              table === 'app_settings'
                ? makeRawSettingsRow({ workspace_epoch: 3 })
                : null,
            error: null,
          }),
          maybeSingle: async () => ({
            data: table === 'users' ? { last_seen_at: lastSeenAt } : null,
            error: null,
          }),
          then: (resolve: (v: unknown) => void) =>
            resolve({ data: isUpdate ? null : [], error: null }),
        };
        return builder;
      },
    } as unknown as SupabaseClient;

    const user: AuthenticatedUser = {
      id: USER_ID,
      username: 'ahmed',
      sessionVersion: 1,
      displayName: 'أحمد',
      isOwner: true,
      hasPassword: true,
      googleLinked: true,
      googleEmail: 'ahmed@example.com',
    };

    const first = await getBootstrap({
      supabase: mockSupabase,
      config: makeConfig(),
      user,
    });
    expect(first.app_version).toBe(APP_VERSION);
    expect(first.web_push_configured).toBe(true);
    expect(first.user).toEqual({
      id: USER_ID,
      username: 'ahmed',
      display_name: 'أحمد',
      is_owner: true,
      has_password: true,
      google_linked: true,
      google_email: 'ahmed@example.com',
      birth_year: null,
      gender: null,
      telegram_handle: null,
      whatsapp_phone: null,
      profile_onboarding_completed: true,
    });
    expect(first.settings.workspace_epoch).toBe(3);
    expect(lastSeenUpdates).toBe(1);

    // Immediate second bootstrap within 15 minutes skips last_seen_at write
    const second = await getBootstrap({
      supabase: mockSupabase,
      config: makeConfig({ vapidPublicKey: null }),
      user,
    });
    expect(second.web_push_configured).toBe(false);
    expect(lastSeenUpdates).toBe(1);
  });

  it('normalizes new v2.1 AppSettings defaults and validates SettingsPatchSchema fields', () => {
    const normalized = normalizeAppSettingsRow(
      makeRawSettingsRow({
        workspace_epoch: undefined,
        web_push_enabled: undefined,
        app_badge_mode: 'invalid_mode',
        last_seen_changelog_version: undefined,
      }),
    );
    expect(normalized.workspace_epoch).toBe(1);
    expect(normalized.web_push_enabled).toBe(true);
    expect(normalized.app_badge_mode).toBe('current_period');
    expect(normalized.last_seen_changelog_version).toBeNull();

    const parsed = SettingsPatchSchema.safeParse({
      web_push_enabled: false,
      app_badge_mode: 'open_qadaa',
      last_seen_changelog_version: '2.1.0',
    });
    expect(parsed.success).toBe(true);
  });
});
