import https from 'node:https';
import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { WebPushError } from 'web-push';
import type { RuntimeConfig } from '@/server/config';
import { ServiceError } from '@/server/errors';
import {
  PUSH_SEND_TIMEOUT_MS,
  PUSH_TEST_RATE_LIMIT_POLICY,
  deletePushSubscriptionByEndpoint,
  deleteUserPushSubscriptionById,
  listUserPushSubscriptions,
  sendPushToSubscription,
  sendTestWebPush,
  upsertPushSubscription,
  validatePushEndpointSafe,
  type DnsLookupFn,
} from '@/server/services/web-push-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';

const CONFIG: RuntimeConfig = {
  supabaseUrl: 'https://example.supabase.co',
  supabaseServiceRoleKey: 'service-role-key',
  postgrestDirectMode: false,
  cronSecret: 'cron-secret',
  sessionSecret: 'test-session-secret-0123456789abcdef',
  inviteCode: null,
  appUrl: 'https://mohasba.example',
  ownerUsername: null,
  googleClientId: null,
  googleClientSecret: null,
  vapidPublicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8',
  vapidPrivateKey: 'UUxI4O8-FbRouAevSmBQ6o18hgE4nSG3qwvJTfKc-ls',
  vapidSubject: 'mailto:admin@mohasba.example',
  nodeEnv: 'test',
  isProduction: false,
};

const publicDns: DnsLookupFn = async () => [
  { address: '142.250.190.78', family: 4 },
];

describe('server/services/web-push-service validatePushEndpointSafe', () => {
  it('accepts valid HTTPS push endpoint on default or 443 port resolving to public IP', async () => {
    const r1 = await validatePushEndpointSafe(
      'https://fcm.googleapis.com/fcm/send/token-123',
      publicDns,
    );
    expect(r1).toEqual({
      ok: true,
      url: 'https://fcm.googleapis.com/fcm/send/token-123',
      resolved: [{ address: '142.250.190.78', family: 4 }],
    });

    const r2 = await validatePushEndpointSafe(
      'https://updates.push.services.mozilla.com:443/wpush/v2/abc',
      publicDns,
    );
    expect(r2.ok).toBe(true);
  });

  it('rejects non-HTTPS schemes, non-443 ports, credentials, and IP-literal hostnames', async () => {
    await expect(
      validatePushEndpointSafe('http://fcm.googleapis.com/fcm/send/a', publicDns),
    ).resolves.toMatchObject({ ok: false });

    await expect(
      validatePushEndpointSafe('https://fcm.googleapis.com:8443/fcm/send/a', publicDns),
    ).resolves.toMatchObject({ ok: false });

    await expect(
      validatePushEndpointSafe('https://user:pass@fcm.googleapis.com/fcm/send/a', publicDns),
    ).resolves.toMatchObject({ ok: false });

    await expect(
      validatePushEndpointSafe('https://142.250.190.78/fcm/send/a', publicDns),
    ).resolves.toMatchObject({ ok: false });

    await expect(
      validatePushEndpointSafe('https://[::1]/fcm/send/a', publicDns),
    ).resolves.toMatchObject({ ok: false });

    await expect(
      validatePushEndpointSafe('https://[2606:4700:4700::1111]/fcm/send/a', publicDns),
    ).resolves.toMatchObject({ ok: false });
  });

  it('rejects blocked local/internal hostnames and single-label hosts', async () => {
    for (const url of [
      'https://localhost/push',
      'https://push.local/push',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://redis/push',
    ]) {
      const res = await validatePushEndpointSafe(url, publicDns);
      expect(res.ok).toBe(false);
    }
  });

  it('rejects DNS resolution to loopback, 0.0.0.0/8, RFC1918, IMDS, CGNAT, multicast, ULA, and ::ffff: mapped private IPs', async () => {
    const blockedIps = [
      '127.0.0.1',
      '127.255.0.1',
      '0.0.0.0',
      '0.10.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '100.127.255.254',
      '224.0.0.1',
      '240.0.0.1',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12:3456:789a::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.1',
      '::ffff:7f00:1',
    ];

    for (const ip of blockedIps) {
      const res = await validatePushEndpointSafe(
        'https://rebind.nip.io/push',
        async () => [{ address: ip, family: ip.includes(':') ? 6 : 4 }],
      );
      expect(res.ok, `Expected ${ip} to be rejected`).toBe(false);
    }

    // Also rejects if ANY record in multi-record lookup is private
    const mixed = await validatePushEndpointSafe(
      'https://dual-record.example/push',
      async () => [
        { address: '8.8.8.8', family: 4 },
        { address: '192.168.0.1', family: 4 },
      ],
    );
    expect(mixed.ok).toBe(false);
  });

  it('allows ::ffff: mapped public IPv4', async () => {
    const res = await validatePushEndpointSafe(
      'https://fcm.googleapis.com/fcm/send/mapped-public',
      async () => [{ address: '::ffff:142.250.190.78', family: 6 }],
    );
    expect(res.ok).toBe(true);
  });
});

function makePushStoreSupabase(initialRows: Array<Record<string, unknown>> = []) {
  const rows = initialRows.map((r) => ({ ...r }));
  let rateLimitState: { failed_attempts: number; locked_until: string | null } | null = null;
  let recordedRateLimitCalls = 0;

  const supabase = {
    from: (table: string) => {
      if (table === 'push_subscriptions') {
        return {
          select: () => {
            const filters: Record<string, unknown> = {};
            const q = {
              eq: (col: string, val: unknown) => {
                filters[col] = val;
                return q;
              },
              order: async () => ({
                data: rows.filter((r) =>
                  Object.entries(filters).every(([k, v]) => r[k] === v),
                ),
                error: null,
              }),
              then: (resolve: (res: { data: unknown[]; error: null }) => void) =>
                resolve({
                  data: rows.filter((r) =>
                    Object.entries(filters).every(([k, v]) => r[k] === v),
                  ),
                  error: null,
                }),
            };
            return q;
          },
          upsert: (payload: Record<string, unknown>) => {
            const idx = rows.findIndex((r) => r.endpoint === payload.endpoint);
            const saved = {
              id: idx >= 0 ? rows[idx]!.id : `sub-${rows.length + 1}`,
              last_used_at: idx >= 0 ? rows[idx]!.last_used_at ?? null : null,
              created_at: idx >= 0 ? rows[idx]!.created_at : '2026-12-01T00:00:00.000Z',
              ...payload,
            };
            if (idx >= 0) {
              rows[idx] = saved;
            } else {
              rows.push(saved);
            }
            return {
              select: () => ({
                single: async () => ({ data: saved, error: null }),
              }),
            };
          },
          update: (patch: Record<string, unknown>) => ({
            eq: async (_col: string, id: unknown) => {
              const target = rows.find((r) => r.id === id);
              if (target) Object.assign(target, patch);
              return { error: null };
            },
          }),
          delete: () => {
            const eqFilters: Record<string, unknown> = {};
            let inFilter: { col: string; vals: unknown[] } | null = null;
            const applyDelete = () => {
              const deleted: Array<Record<string, unknown>> = [];
              for (let i = rows.length - 1; i >= 0; i -= 1) {
                const r = rows[i]!;
                const eqMatch = Object.entries(eqFilters).every(
                  ([k, v]) => r[k] === v,
                );
                const inMatch =
                  !inFilter || inFilter.vals.includes(r[inFilter.col]);
                if (eqMatch && inMatch) {
                  deleted.push(r);
                  rows.splice(i, 1);
                }
              }
              return deleted;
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
              select: () => ({
                maybeSingle: async () => {
                  const deleted = applyDelete();
                  return { data: deleted[0] ?? null, error: null };
                },
              }),
              then: (resolve: (res: { error: null }) => void) => {
                applyDelete();
                resolve({ error: null });
              },
            };
            return q;
          },
        };
      }

      if (table === 'unlock_rate_limits') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: rateLimitState,
                error: null,
              }),
            }),
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    },
    rpc: async (fn: string) => {
      if (fn === 'record_unlock_failure_atomic') {
        recordedRateLimitCalls += 1;
        const nextAttempts = (rateLimitState?.failed_attempts ?? 0) + 1;
        rateLimitState = {
          failed_attempts: nextAttempts,
          locked_until:
            nextAttempts >= PUSH_TEST_RATE_LIMIT_POLICY.maxAttempts
              ? new Date(Date.now() + PUSH_TEST_RATE_LIMIT_POLICY.lockMs).toISOString()
              : null,
        };
        return { data: [rateLimitState], error: null };
      }
      throw new Error(`Unexpected rpc: ${fn}`);
    },
  } as unknown as SupabaseClient;

  return {
    supabase,
    rows,
    setRateLimitState: (s: { failed_attempts: number; locked_until: string | null } | null) => {
      rateLimitState = s;
    },
    getRecordedRateLimitCalls: () => recordedRateLimitCalls,
  };
}

describe('server/services/web-push-service subscriptions & delivery', () => {
  it('enforces max 10 subscriptions per user only for new endpoints, allowing re-upsert of existing endpoint at cap', async () => {
    const initial = Array.from({ length: 10 }, (_, idx) => ({
      id: `sub-${idx + 1}`,
      user_id: USER_ID,
      endpoint: `https://fcm.googleapis.com/fcm/send/dev-${idx + 1}`,
      p256dh: 'p256dh-key-0123456789',
      auth: 'auth-key-1234',
      device_label: `Device ${idx + 1}`,
      session_version: 1,
      failure_count: 3,
      last_used_at: null,
      created_at: '2026-12-01T00:00:00.000Z',
    }));
    const { supabase, rows } = makePushStoreSupabase(initial);

    // 11th distinct endpoint fails with 409
    await expect(
      upsertPushSubscription({
        supabase,
        userId: USER_ID,
        sessionVersion: 2,
        input: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/dev-11',
          keys: { p256dh: 'p256dh-key-0123456789', auth: 'auth-key-1234' },
        },
        dnsLookupImpl: publicDns,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'PUSH_SUBSCRIPTION_LIMIT_REACHED' });

    // Re-upserting existing endpoint at cap succeeds and resets failure_count + updates session_version
    const updated = await upsertPushSubscription({
      supabase,
      userId: USER_ID,
      sessionVersion: 2,
      input: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/dev-1',
        keys: { p256dh: 'p256dh-new-0123456789', auth: 'auth-new-1234' },
        device_label: '',
      },
      dnsLookupImpl: publicDns,
    });
    expect(updated.failure_count).toBe(0);
    expect(updated.device_label).toBe('جهاز غير مسمى');
    expect(rows.find((r) => r.id === 'sub-1')?.session_version).toBe(2);
  });

  it('reassigns endpoint ownership across users on shared browser upsert', async () => {
    const OTHER_USER = '22222222-2222-4222-8222-222222222222';
    const { supabase, rows } = makePushStoreSupabase([
      {
        id: 'sub-shared',
        user_id: OTHER_USER,
        endpoint: 'https://fcm.googleapis.com/fcm/send/shared-browser',
        p256dh: 'old-p256dh-key',
        auth: 'old-auth-key',
        device_label: 'Old User',
        session_version: 5,
        failure_count: 4,
        last_used_at: null,
        created_at: '2026-12-01T00:00:00.000Z',
      },
    ]);

    await upsertPushSubscription({
      supabase,
      userId: USER_ID,
      sessionVersion: 1,
      input: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/shared-browser',
        keys: { p256dh: 'new-p256dh-key-123', auth: 'new-auth-123' },
        device_label: 'Chrome Desktop',
      },
      dnsLookupImpl: publicDns,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.user_id).toBe(USER_ID);
    expect(rows[0]?.session_version).toBe(1);
    expect(rows[0]?.failure_count).toBe(0);
  });

  it('lists and deletes subscriptions by endpoint or id (with 404 on missing id)', async () => {
    const { supabase } = makePushStoreSupabase([
      {
        id: '00000000-0000-4000-8000-000000000001',
        user_id: USER_ID,
        endpoint: 'https://fcm.googleapis.com/fcm/send/e1',
        p256dh: 'k1',
        auth: 'a1',
        device_label: 'Phone',
        session_version: 1,
        failure_count: 0,
        last_used_at: null,
        created_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        user_id: USER_ID,
        endpoint: 'https://fcm.googleapis.com/fcm/send/e2',
        p256dh: 'k2',
        auth: 'a2',
        device_label: 'Laptop',
        session_version: 1,
        failure_count: 0,
        last_used_at: null,
        created_at: '2026-12-02T00:00:00.000Z',
      },
    ]);

    const list1 = await listUserPushSubscriptions({ supabase, userId: USER_ID });
    expect(list1).toHaveLength(2);

    await deletePushSubscriptionByEndpoint({
      supabase,
      userId: USER_ID,
      endpoint: 'https://fcm.googleapis.com/fcm/send/e1',
    });
    expect(await listUserPushSubscriptions({ supabase, userId: USER_ID })).toHaveLength(1);

    await deleteUserPushSubscriptionById({
      supabase,
      userId: USER_ID,
      subscriptionId: '00000000-0000-4000-8000-000000000002',
    });
    expect(await listUserPushSubscriptions({ supabase, userId: USER_ID })).toHaveLength(0);

    await expect(
      deleteUserPushSubscriptionById({
        supabase,
        userId: USER_ID,
        subscriptionId: '00000000-0000-4000-8000-000000000002',
      }),
    ).rejects.toBeInstanceOf(ServiceError);
  });

  it('sendPushToSubscription enforces SSRF at send-time, passes 5000ms timeout, and classifies 404/410 as gone', async () => {
    let called = false;
    const blockedRes = await sendPushToSubscription({
      config: CONFIG,
      subscription: {
        endpoint: 'https://rebind.example/push',
        p256dh: 'p256dh',
        auth: 'auth',
      },
      payload: { title: 'Test', body: 'Body' },
      dnsLookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      sendNotificationImpl: async () => {
        called = true;
        return { statusCode: 201, body: '', headers: {} };
      },
    });
    expect(called).toBe(false);
    expect(blockedRes.ok).toBe(false);

    let capturedTimeout: number | undefined;
    const okRes = await sendPushToSubscription({
      config: CONFIG,
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/ok',
        p256dh: 'p256dh',
        auth: 'auth',
      },
      payload: { title: 'Test', body: 'Body', badgeCount: 3 },
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (_sub, _payload, opts) => {
        capturedTimeout = opts?.timeout;
        return { statusCode: 201, body: '', headers: {} };
      },
    });
    expect(okRes).toEqual({ ok: true, statusCode: 201, gone: false });
    expect(capturedTimeout).toBe(PUSH_SEND_TIMEOUT_MS);

    // Verifies pinned https.Agent prevents DNS-rebinding TOCTOU while keeping hostname for TLS SNI
    let capturedAgent: https.Agent | undefined;
    let capturedEndpoint: string | undefined;
    let dnsCallCount = 0;
    const countingPublicDns: DnsLookupFn = async () => {
      dnsCallCount += 1;
      return [{ address: '142.250.190.78', family: 4 }];
    };

    const pinnedRes = await sendPushToSubscription({
      config: CONFIG,
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/pinned-agent',
        p256dh: 'p256dh',
        auth: 'auth',
      },
      payload: { title: 'Test', body: 'Body' },
      dnsLookupImpl: countingPublicDns,
      sendNotificationImpl: async (sub, _payload, opts) => {
        capturedEndpoint = sub.endpoint;
        capturedAgent = opts?.agent;
        expect(capturedAgent).toBeInstanceOf(https.Agent);

        const lookupFn = (
          capturedAgent as https.Agent & {
            options?: {
              lookup?: (
                hostname: string,
                options: { all?: boolean; family?: number },
                cb: (
                  err: NodeJS.ErrnoException | null,
                  address: unknown,
                  family?: number,
                ) => void,
              ) => void;
            };
          }
        ).options?.lookup;
        expect(typeof lookupFn).toBe('function');

        await new Promise<void>((resolve, reject) => {
          lookupFn!('fcm.googleapis.com', { all: true }, (err, addresses) => {
            if (err) return reject(err);
            expect(addresses).toEqual([
              { address: '142.250.190.78', family: 4 },
            ]);
            resolve();
          });
        });

        await new Promise<void>((resolve, reject) => {
          lookupFn!('fcm.googleapis.com', {}, (err, address, family) => {
            if (err) return reject(err);
            expect(address).toBe('142.250.190.78');
            expect(family).toBe(4);
            resolve();
          });
        });

        await new Promise<void>((resolve) => {
          lookupFn!('evil-rebind.internal', {}, (err) => {
            expect(err).toBeTruthy();
            expect(err?.code).toBe('ENOTFOUND');
            resolve();
          });
        });

        return { statusCode: 201, body: '', headers: {} };
      },
    });
    expect(pinnedRes).toEqual({ ok: true, statusCode: 201, gone: false });
    expect(capturedEndpoint).toBe(
      'https://fcm.googleapis.com/fcm/send/pinned-agent',
    );
    expect(dnsCallCount).toBe(1);
    const destroySpy = vi.spyOn(https.Agent.prototype, 'destroy');
    await sendPushToSubscription({
      config: CONFIG,
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/destroy-check',
        p256dh: 'p256dh',
        auth: 'auth',
      },
      payload: { title: 'Test', body: 'Body' },
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async () => ({ statusCode: 201, body: '', headers: {} }),
    });
    expect(destroySpy).toHaveBeenCalledTimes(1);
    destroySpy.mockRestore();

    const goneRes = await sendPushToSubscription({
      config: CONFIG,
      subscription: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/gone',
        p256dh: 'p256dh',
        auth: 'auth',
      },
      payload: { title: 'Test', body: 'Body' },
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async () => {
        throw new WebPushError(
          'Gone',
          410,
          {},
          'Gone',
          'https://fcm.googleapis.com/fcm/send/gone',
        );
      },
    });
    expect(goneRes.ok).toBe(false);
    expect(goneRes.statusCode).toBe(410);
    expect(goneRes.gone).toBe(true);
  });

  it('sendTestWebPush rate-limits, prunes 410, updates success/failure counts, and ignores stale sessions', async () => {
    const nowMs = Date.parse('2026-12-04T10:00:00.000Z');
    const { supabase, rows, setRateLimitState, getRecordedRateLimitCalls } =
      makePushStoreSupabase([
        {
          id: 'sub-ok',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/ok',
          p256dh: 'k1',
          auth: 'a1',
          device_label: 'Phone',
          session_version: 2,
          failure_count: 3,
          last_used_at: null,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'sub-gone',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/gone',
          p256dh: 'k2',
          auth: 'a2',
          device_label: 'Old Tab',
          session_version: 2,
          failure_count: 0,
          last_used_at: null,
          created_at: '2026-12-01T00:00:00.000Z',
        },
        {
          id: 'sub-stale-session',
          user_id: USER_ID,
          endpoint: 'https://fcm.googleapis.com/fcm/send/stale',
          p256dh: 'k3',
          auth: 'a3',
          device_label: 'Signed Out Device',
          session_version: 1,
          failure_count: 0,
          last_used_at: null,
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ]);

    const res = await sendTestWebPush({
      config: CONFIG,
      supabase,
      userId: USER_ID,
      sessionVersion: 2,
      nowMs,
      dnsLookupImpl: publicDns,
      sendNotificationImpl: async (sub) => {
        if (sub.endpoint.endsWith('/gone')) {
          throw new WebPushError('Gone', 410, {}, 'Gone', sub.endpoint);
        }
        return { statusCode: 201, body: '', headers: {} };
      },
    });

    expect(res).toEqual({ sent: 1, failed: 1, pruned: 1 });
    expect(getRecordedRateLimitCalls()).toBe(1);
    expect(rows.find((r) => r.id === 'sub-gone')).toBeUndefined();
    expect(rows.find((r) => r.id === 'sub-ok')?.failure_count).toBe(0);
    expect(rows.find((r) => r.id === 'sub-ok')?.last_used_at).toBe(
      '2026-12-04T10:00:00.000Z',
    );
    expect(rows.find((r) => r.id === 'sub-stale-session')).toBeDefined();

    // Locked rate limit bucket -> 429 RATE_LIMITED
    setRateLimitState({
      failed_attempts: 5,
      locked_until: new Date(nowMs + 60_000).toISOString(),
    });
    await expect(
      sendTestWebPush({
        config: CONFIG,
        supabase,
        userId: USER_ID,
        sessionVersion: 2,
        nowMs,
        dnsLookupImpl: publicDns,
      }),
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });
});
