import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import {
  MAX_SYNC_BATCH_BYTES,
  OutboxEngine,
  measureUtf8JsonBytes,
} from '@/client/sync/outbox-engine';
import {
  packImportLogChunks,
  runChunkedBackupImport,
} from '@/client/sync/import-runner';
import type { Action } from '@/domain/types';
import type { AuthenticatedUser } from '@/server/access/guard';
import { hashPassword } from '@/server/access/password';
import type { RuntimeConfig } from '@/server/config';
import { ServiceError } from '@/server/errors';
import {
  clearDnsCachesForTests,
  resolveAndValidatePublicHost,
} from '@/server/security/ssrf';
import {
  changeUserPassword,
  deleteOwnUserAccount,
  regenerateUserRecoveryCodes,
} from '@/server/services/auth-service';
import {
  MAX_PERIODS_PER_USER,
  deleteAction,
  deletePeriod,
} from '@/server/services/crud-service';
import { processImportChunk } from '@/server/services/export-import-service';
import { runCronTick } from '@/server/services/cron/cron-runner';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACTION_ID = '22222222-2222-4222-8222-222222222222';
const PERIOD_ID = '33333333-3333-4333-8333-333333333333';

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'service-role-key-placeholder',
    postgrestDirectMode: false,
    cronSecret: 'cron-secret-min-32-chars-0000000001',
    sessionSecret: 'session-secret-min-32-chars-00000001',
    inviteCode: null,
    appUrl: 'https://mohasba.example.com',
    ownerUsername: null,
    googleClientId: 'google-client-id',
    googleClientSecret: 'google-client-secret',
    vapidPublicKey: null,
    vapidPrivateKey: null,
    vapidSubject: null,
    nodeEnv: 'production',
    isProduction: true,
    ...overrides,
  };
}

function makeDualAuthUser(): AuthenticatedUser {
  return {
    id: USER_ID,
    username: 'dualuser',
    sessionVersion: 2,
    displayName: 'Dual User',
    isOwner: false,
    hasPassword: true,
    googleLinked: true,
    googleEmail: 'dual@example.com',
  };
}

describe('v2.1.5 Hardening Regression Suite', () => {
  afterEach(() => {
    clearDnsCachesForTests();
  });

  it('prevents Google re-auth from bypassing current_password on password-enabled accounts (ATO fix)', async () => {
    const config = makeConfig();
    const user = makeDualAuthUser();
    const realHash = await hashPassword('VictimRealPassword!99');

    const mockSupabase = {
      from: (table: string) => {
        if (table === 'unlock_rate_limits') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
            upsert: async () => ({ error: null }),
            delete: () => ({
              eq: async () => ({ error: null }),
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
                    username: 'dualuser',
                    display_name: 'Dual User',
                    password_hash: realHash,
                    google_sub: 'google-sub-123',
                    google_email: 'dual@example.com',
                    session_version: 2,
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
    } as unknown as SupabaseClient;

    // 1. changeUserPassword MUST reject missing current_password even with allowGoogleReauthBypass: true
    const pwRes = await changeUserPassword({
      supabase: mockSupabase,
      config,
      user,
      currentPassword: undefined,
      newPassword: 'AttackerNewPassword!1',
      allowGoogleReauthBypass: true,
      requestId: 'req-ato-1',
    });
    expect(pwRes.ok).toBe(false);
    if (!pwRes.ok) {
      expect(pwRes.status).toBe(400);
      expect(pwRes.code).toBe('CURRENT_PASSWORD_REQUIRED');
    }

    // 2. regenerateUserRecoveryCodes MUST reject missing current_password even with allowGoogleReauthBypass: true
    const recRes = await regenerateUserRecoveryCodes({
      supabase: mockSupabase,
      user,
      currentPassword: undefined,
      allowGoogleReauthBypass: true,
      requestId: 'req-ato-2',
    });
    expect(recRes.ok).toBe(false);
    if (!recRes.ok) {
      expect(recRes.status).toBe(400);
      expect(recRes.code).toBe('CURRENT_PASSWORD_REQUIRED');
    }

    // 3. deleteOwnUserAccount MUST reject missing current_password even with allowGoogleReauthBypass: true
    const delRes = await deleteOwnUserAccount({
      supabase: mockSupabase,
      user,
      currentPassword: undefined,
      confirmUsername: 'dualuser',
      allowGoogleReauthBypass: true,
    });
    expect(delRes.ok).toBe(false);
    if (!delRes.ok) {
      expect(delRes.status).toBe(400);
      expect(delRes.code).toBe('CURRENT_PASSWORD_REQUIRED');
    }
  });

  it('passes workspace_epoch through deleteAction and deletePeriod responses', async () => {
    const mockSupabase = {
      from: (table: string) => {
        if (table === 'audit_logs') {
          return { insert: async () => ({ error: null }) };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
      rpc: async (fn: string) => {
        if (fn === 'delete_action_atomic') {
          return {
            data: {
              outcome: 'deleted',
              deleted_logs_count: 7,
              title: 'قراءة القرآن',
              period_id: PERIOD_ID,
              workspace_epoch: 12,
            },
            error: null,
          };
        }
        if (fn === 'delete_period_atomic') {
          return {
            data: {
              outcome: 'deleted',
              deleted_actions_count: 2,
              deleted_logs_count: 14,
              unbound_actions_count: 0,
              title: 'الفجر',
              side: 'TIME_BOUND',
              workspace_epoch: 13,
            },
            error: null,
          };
        }
        throw new Error(`Unexpected rpc: ${fn}`);
      },
    } as unknown as SupabaseClient;

    const actionRes = await deleteAction({
      supabase: mockSupabase,
      userId: USER_ID,
      id: ACTION_ID,
      force: true,
      requestId: 'req-del-a',
    });
    expect(actionRes.workspace_epoch).toBe(12);

    const periodRes = await deletePeriod({
      supabase: mockSupabase,
      userId: USER_ID,
      id: PERIOD_ID,
      force: true,
      requestId: 'req-del-p',
    });
    expect(periodRes.workspace_epoch).toBe(13);
  });

  it('fails closed with 503 CRON_LEASE_UNAVAILABLE when claim_cron_lease_atomic errors', async () => {
    const mockSupabase = {
      rpc: async () => ({
        data: null,
        error: { message: 'connection timeout' },
      }),
    } as unknown as SupabaseClient;

    await expect(
      runCronTick(makeConfig(), mockSupabase, { requestId: 'req-cron-fail' }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ServiceError);
      const se = err as ServiceError;
      expect(se.status).toBe(503);
      expect(se.code).toBe('CRON_LEASE_UNAVAILABLE');
      return true;
    });
  });

  it('enforces cumulative entity caps and uses atomic upsert_import_daily_logs_atomic in processImportChunk', async () => {
    // Part A: Cumulative period limit check across chunks (49 existing + 2 incoming = 51 > 50)
    const existing49 = Array.from({ length: MAX_PERIODS_PER_USER - 1 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    }));
    const capSupabase = {
      from: (table: string) => {
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          maybeSingle: async () => ({ data: null, error: null }),
          then: (resolve: (v: unknown) => void) => {
            if (table === 'periods') {
              return resolve({ data: existing49, error: null });
            }
            return resolve({ data: [], error: null });
          },
        };
        return chain;
      },
      rpc: async () => ({ data: null, error: null }),
    } as unknown as SupabaseClient;

    await expect(
      processImportChunk({
        supabase: capSupabase,
        userId: USER_ID,
        requestId: 'req-cap-1',
        input: {
          schema_version: 1,
          remap_mode: 'none',
          periods: [
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
              title: 'فترة 1',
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
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
              title: 'فترة 2',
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
              ntfy_offset_min: 20,
              active_from: '2026-01-01',
              archived_at: null,
            },
          ],
        },
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ServiceError);
      expect((err as ServiceError).status).toBe(409);
      expect((err as ServiceError).code).toBe('ENTITY_LIMIT_REACHED');
      return true;
    });

    // Part B: Daily logs import MUST use upsert_import_daily_logs_atomic with expected_row_version
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const logsSupabase = {
      from: (table: string) => {
        if (table === 'daily_logs') {
          throw new Error('Must NOT call direct unlocked daily_logs.upsert()');
        }
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: () => chain,
          insert: async () => ({ error: null }),
          single: async () => ({ data: { workspace_epoch: 1 }, error: null }),
          then: (resolve: (v: unknown) => void) => {
            if (table === 'actions') {
              return resolve({
                data: [
                  {
                    id: ACTION_ID,
                    user_id: USER_ID,
                    period_id: PERIOD_ID,
                    bound_time_period_id: null,
                    bound_time_period_ids: [],
                    title: 'ورد القرآن',
                    sort_order: 0,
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
                ],
                error: null,
              });
            }
            return resolve({ data: [], error: null });
          },
        };
        return chain;
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        if (fn === 'fetch_daily_logs_by_cells') {
          return { data: [], error: null };
        }
        if (fn === 'upsert_import_daily_logs_atomic') {
          return { data: { written_count: 1, skipped_concurrent: 0 }, error: null };
        }
        throw new Error(`Unexpected rpc: ${fn}`);
      },
    } as unknown as SupabaseClient;

    const importRes = await processImportChunk({
      supabase: logsSupabase,
      userId: USER_ID,
      requestId: 'req-atomic-logs',
      input: {
        schema_version: 1,
        remap_mode: 'none',
        daily_logs: [
          {
            action_id: ACTION_ID,
            log_date: '2026-12-08',
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
            target_version_id: null,
            note: 'ملاحظة عربية طويلة للتجربة',
            note_updated_at: '2026-12-08T08:00:00.000Z',
            client_updated_at: '2026-12-08T08:00:00.000Z',
          },
        ],
      },
    });
    expect(importRes.ok).toBe(true);
    const writeCall = rpcCalls.find((c) => c.fn === 'upsert_import_daily_logs_atomic');
    expect(writeCall).toBeDefined();
    const rows = writeCall?.args.p_rows as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.expected_row_version).toBeNull();
  });

  it('bounds OutboxEngine sync batches by UTF-8 bytes and splits adaptively on HTTP 413', async () => {
    const dbName = `mohasba-v215-utf8-${Date.now()}`;
    const sentBatches: Array<{ count: number; bytes: number }> = [];
    let forceOne413 = true;

    const fetchMock = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const rawBody = String(init?.body ?? '');
      const bytes = new TextEncoder().encode(rawBody).byteLength;
      const parsed = JSON.parse(rawBody) as {
        mutations: Array<{ mutation_id: string; action_id: string; log_date: string }>;
      };
      sentBatches.push({ count: parsed.mutations.length, bytes });

      // Simulate server returning 413 on the very first multi-item batch to test adaptive shrink
      if (forceOne413 && parsed.mutations.length > 1) {
        forceOne413 = false;
        return new Response(
          JSON.stringify({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Too large' } }),
          { status: 413, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response(
        JSON.stringify({
          server_now: '2026-12-08T10:00:00.000Z',
          results: parsed.mutations.map((m) => ({
            mutation_id: m.mutation_id,
            outcome: 'applied',
            resolved_row: {
              action_id: m.action_id,
              log_date: m.log_date,
              availability_override: null,
              status: 'DONE',
              percent_value: null,
              qadaa_resolved_at: null,
              qadaa_dismissed_at: null,
              target_version_id: null,
              note: 'note',
              note_updated_at: '2026-12-08T10:00:00.000Z',
              client_updated_at: '2026-12-08T10:00:00.000Z',
              row_version: 1,
              last_mutation_id: m.mutation_id,
              last_device_id: null,
            },
          })),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    const engine = new OutboxEngine({
      dbName,
      fetchFn: fetchMock,
      isOnlineFn: () => true,
      nowFn: () => Date.parse('2026-12-08T10:00:00.000Z'),
    });

    await engine.setCurrentUser({
      id: USER_ID,
      username: 'utf8tester',
      display_name: null,
      is_owner: false,
      has_password: true,
      google_linked: false,
      google_email: null,
    });

    const action: Action = {
      id: ACTION_ID,
      period_id: PERIOD_ID,
      bound_time_period_id: null,
      bound_time_period_ids: [],
      title: 'ورد',
      sort_order: 0,
      is_mosque_action: false,
      is_qadaa_eligible: false,
      supports_percentage: false,
      include_in_normal_day_preset: true,
      analytics_role: 'standard',
      default_disabled_days: [],
      disabled_days_schedule: [],
      active_from: '2026-01-01',
      archived_at: null,
    };

    // 60 Arabic-heavy mutations (~3.8 KiB UTF-8 each => ~228 KiB total > 180 KiB budget!)
    const arabicNote = 'أ'.repeat(1800);
    expect(measureUtf8JsonBytes({ note: arabicNote })).toBeGreaterThan(3600);

    const inputs = Array.from({ length: 60 }, (_, idx) => ({
      action,
      logDate: `2026-${String(Math.floor(idx / 28) + 1).padStart(2, '0')}-${String((idx % 28) + 1).padStart(2, '0')}`,
      status: 'DONE' as const,
      note: arabicNote,
      note_updated_at: '2026-12-08T10:00:00.000Z',
    }));

    await engine.enqueueCellMutations(inputs, { holdMs: 0 });
    const flushRes = await engine.flushOutbox({ releaseAllHolds: true });

    expect(flushRes.ok).toBe(true);
    expect(flushRes.appliedCount).toBe(60);
    expect(flushRes.remainingActiveCount).toBe(0);
    // Every single batch sent MUST respect MAX_SYNC_BATCH_BYTES
    for (const sent of sentBatches) {
      expect(sent.bytes).toBeLessThanOrEqual(MAX_SYNC_BATCH_BYTES);
    }
    // And adaptive 413 shrink caused multiple smaller batches to succeed
    expect(sentBatches.length).toBeGreaterThanOrEqual(3);
  });

  it('blocks private literal IPs immediately and validates public literal IPs without libuv dns.lookup', async () => {
    const priv = await resolveAndValidatePublicHost('169.254.169.254');
    expect(priv.ok).toBe(false);

    const loopback = await resolveAndValidatePublicHost('127.0.0.1');
    expect(loopback.ok).toBe(false);

    const pub = await resolveAndValidatePublicHost('1.1.1.1');
    expect(pub.ok).toBe(true);
    if (pub.ok) {
      expect(pub.resolved).toEqual([{ address: '1.1.1.1', family: 4 }]);
    }
  });

  it('verifies migration 0012 fixes v_keep_id BIGINT, row_version BIGINT, resets v_loop, and enforces SECURITY INVOKER + service_role-only grants', () => {
    const sqlPath = path.join(
      process.cwd(),
      'supabase',
      'migrations',
      '0012_v215_audit_trim_and_import_logs_atomic.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('v_keep_id     BIGINT;');
    expect(sql).not.toContain('v_keep_id     UUID;');
    expect(sql).toContain('v_expected_version  BIGINT;');
    expect(sql).toContain('v_existing_version  BIGINT;');
    expect(sql).toContain('v_loop := 0;');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.upsert_import_daily_logs_atomic');
    expect(sql).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.trim_audit_logs_if_needed');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.upsert_import_daily_logs_atomic');

    // Also verify deploy/crontab.example has zero unescaped `%` in active cron lines (crontab(5) hazard)
    const crontabPath = path.join(process.cwd(), 'deploy', 'crontab.example');
    const cronLines = fs
      .readFileSync(crontabPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0 && !l.trim().startsWith('#'));
    for (const line of cronLines) {
      expect(line).not.toMatch(/(^|[^\\])%/);
    }
  });

  it('shared runChunkedBackupImport separates Chunk 1, packs Arabic logs by UTF-8 bytes, splits on 413, and backs off on 429', async () => {
    const arabicNote = 'ب'.repeat(1800); // ~3.6 KiB UTF-8
    const logs = Array.from({ length: 120 }, (_, i) => ({
      action_id: ACTION_ID,
      log_date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
      availability_override: null,
      status: 'DONE' as const,
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
      target_version_id: null,
      note: arabicNote,
      note_updated_at: '2026-12-08T10:00:00.000Z',
      client_updated_at: '2026-12-08T10:00:00.000Z',
    }));

    const packed = packImportLogChunks(logs);
    expect(packed.length).toBeGreaterThanOrEqual(2);

    const calls: Array<{
      hasLogs: boolean;
      logCount: number;
      bump: boolean;
    }> = [];
    const sleptMs: number[] = [];
    let simulate413Once = true;
    let simulate429Once = true;

    const result = await runChunkedBackupImport({
      snapshot: {
        schema_version: 1,
        settings: {} as never,
        periods: [],
        actions: [],
        target_versions: [],
        daily_logs: logs as never,
      },
      sleepImpl: async (ms) => {
        sleptMs.push(ms);
      },
      importBackupChunk: async (payload, options) => {
        const chunkLogs = Array.isArray(payload.daily_logs)
          ? payload.daily_logs
          : [];
        calls.push({
          hasLogs: chunkLogs.length > 0,
          logCount: chunkLogs.length,
          bump: Boolean(options?.bumpWorkspaceEpoch),
        });
        if (chunkLogs.length > 1 && simulate413Once) {
          simulate413Once = false;
          return {
            ok: false,
            errorCode: 'PAYLOAD_TOO_LARGE',
            errorMessage: 'Too large',
          };
        }
        if (chunkLogs.length > 0 && simulate429Once) {
          simulate429Once = false;
          return {
            ok: false,
            errorCode: 'RATE_LIMITED',
            errorMessage: 'Slow down',
            retryAfterSec: 3,
          };
        }
        return {
          ok: true,
          data: { ok: true, remap_mode: 'none', workspace_epoch: 5 },
        };
      },
    });

    expect(result.ok).toBe(true);
    // Chunk 1 strictly contains zero daily_logs
    expect(calls[0]?.hasLogs).toBe(false);
    expect(calls[0]?.bump).toBe(false);
    // Final successful chunk bumps workspace_epoch
    expect(calls[calls.length - 1]?.bump).toBe(true);
    // Backed off on 429 using Retry-After (3s -> 3000ms)
    expect(sleptMs).toEqual([3000]);
  });
});
