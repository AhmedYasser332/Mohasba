import { generateKeyPairSync } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as realtimeStreamGet } from '@/app/api/realtime/stream/route';
import {
  DELETE as pushTokenDelete,
  POST as pushTokenPost,
} from '@/app/api/auth/native/devices/push-token/route';
import * as configMod from '@/server/config';
import * as supabaseDb from '@/server/db/supabase';
import {
  DEVICE_TOKEN_PREFIX,
  hashDeviceTokenSecret,
} from '@/server/services/auth/device-token-service';
import {
  MAX_STREAMS_PER_USER,
  disconnectUserRealtimeClients,
  getRealtimeStreamStats,
  publishBroadcastRealtimeEvent,
  publishUserRealtimeEvent,
  registerRealtimeClient,
  resetRealtimeEventBusForTests,
} from '@/server/services/realtime/event-bus';
import {
  resetFcmSenderForTests,
  scheduleFcmSyncPing,
  sendFcmAlarmAck,
  sendFcmAnnouncementBroadcast,
} from '@/server/services/realtime/fcm-sender';
import {
  bumpAnnouncementRevision,
  bumpUserWidgetRevision,
  resetWidgetCacheForTests,
} from '@/server/services/widget-cache';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_A = '22222222-2222-4222-8222-222222222222';
const DEVICE_B = '33333333-3333-4333-8333-333333333333';
const RAW_SECRET = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
const VALID_BEARER = `${DEVICE_TOKEN_PREFIX}${DEVICE_A}.${RAW_SECRET}`;

const { privateKey: TEST_RSA_PRIVATE_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function makeConfig(
  overrides: Partial<configMod.RuntimeConfig> = {},
): configMod.RuntimeConfig {
  return {
    supabaseUrl: 'https://test.supabase.co',
    supabaseServiceRoleKey: 'service-role-key',
    postgrestDirectMode: false,
    sessionSecret: 'test-session-secret-with-at-least-32-bytes-len',
    cronSecret: 'test-cron-secret-with-at-least-32-bytes-len',
    inviteCode: null,
    ownerUsername: 'ahmed',
    appUrl: 'https://mohasba.example.com',
    supportUrl: null,
    googleClientId: null,
    googleClientSecret: null,
    vapidPublicKey: null,
    vapidPrivateKey: null,
    vapidSubject: null,
    fcmProjectId: 'mohasba-test-proj',
    fcmClientEmail: 'fcm@mohasba-test-proj.iam.gserviceaccount.com',
    fcmPrivateKey: TEST_RSA_PRIVATE_KEY,
    minClientVersion: '2.2.0',
    nativeExtraCorsOrigins: [],
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

function makeAuthedSupabase() {
  const defaultUser = {
    id: USER_ID,
    username: 'ahmed',
    session_version: 2,
    is_active: true,
    display_name: 'أحمد',
    google_sub: null,
    google_email: null,
    password_hash: 'pbkdf2_sha256$600000$aa$bb',
    last_seen_at: null,
  };
  const defaultDevice = {
    id: DEVICE_A,
    user_id: USER_ID,
    token_hash: hashDeviceTokenSecret(RAW_SECRET),
    session_version: 2,
    client_version: '2.5.0',
    last_used_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    reauth_verified_until: null,
    revoked_at: null,
    users: defaultUser,
  };

  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const clearedDeviceIds: string[] = [];

  const client = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'device_tokens') return { data: defaultDevice, error: null };
            if (table === 'users') return { data: defaultUser, error: null };
            return { data: null, error: null };
          },
        }),
      }),
      update: (patch: Record<string, unknown>) => ({
        eq: (_col: string, val: string) => {
          if (table === 'device_tokens' && patch.fcm_token === null) {
            clearedDeviceIds.push(val);
          }
          return {
            eq: async () => ({ data: null, error: null }),
          };
        },
      }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return {
        data: {
          outcome: 'ok',
          device_token_id: args.p_device_token_id,
          fcm_announcements_enabled:
            args.p_announcements_enabled === null ? false : Boolean(args.p_announcements_enabled),
          updated_at: '2026-12-21T12:00:00.000Z',
        },
        error: null,
      };
    },
  } as unknown as SupabaseClient;

  return { client, rpcCalls, clearedDeviceIds };
}

describe('v2.5 Real-Time SSE Event Bus & /api/realtime/stream', () => {
  afterEach(() => {
    resetRealtimeEventBusForTests();
    resetWidgetCacheForTests();
    resetFcmSenderForTests();
    vi.restoreAllMocks();
  });

  it('evicts oldest per-user stream past cap 8 and disconnects streams immediately on revocation', () => {
    const closedIds: number[] = [];
    for (let i = 0; i < MAX_STREAMS_PER_USER + 2; i += 1) {
      const reg = registerRealtimeClient({
        userId: USER_ID,
        deviceTokenId: i === 0 ? DEVICE_A : DEVICE_B,
        send: () => {},
        close: () => {
          closedIds.push(i);
        },
      });
      expect(reg.ok).toBe(true);
    }
    expect(getRealtimeStreamStats().totalStreams).toBe(MAX_STREAMS_PER_USER);
    expect(closedIds).toEqual([0, 1]);

    const disconnected = disconnectUserRealtimeClients(USER_ID, DEVICE_B);
    expect(disconnected).toBe(MAX_STREAMS_PER_USER);
    expect(getRealtimeStreamStats().totalStreams).toBe(0);
  });

  it('emits zero-DB-hit ready frame, delivers sync & announcement frames, and tears down cleanly on abort', async () => {
    resetWidgetCacheForTests({ bootId: 'boot1234' });
    const rev = bumpUserWidgetRevision(USER_ID);
    const annRev = bumpAnnouncementRevision();

    const config = makeConfig();
    const { client } = makeAuthedSupabase();
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(config);
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(client);

    const abortController = new AbortController();
    const req = new Request('https://mohasba.example.com/api/realtime/stream', {
      method: 'GET',
      headers: {
        authorization: `Bearer ${VALID_BEARER}`,
        'x-mohasba-client-version': '2.5.0',
      },
      signal: abortController.signal,
    });

    const res = await realtimeStreamGet(req);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-accel-buffering')).toBe('no');

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    const firstChunk = await reader.read();
    const readyText = decoder.decode(firstChunk.value);
    expect(readyText).toContain('event: ready');
    expect(readyText).toContain(`"rev":${rev}`);
    expect(readyText).toContain(`"announcementRev":${annRev}`);
    expect(readyText).toContain('"bootId":"boot1234"');

    publishUserRealtimeEvent(USER_ID, {
      kind: 'sync',
      rev: rev + 1,
      sourceId: 'tab-other',
      ts: 123456,
    });
    const secondChunk = await reader.read();
    expect(decoder.decode(secondChunk.value)).toContain('event: sync');

    publishBroadcastRealtimeEvent({
      kind: 'announcement',
      announcementRev: annRev + 1,
      announcementId: 'ann-1',
      ts: 123457,
    });
    const thirdChunk = await reader.read();
    expect(decoder.decode(thirdChunk.value)).toContain('event: announcement');

    abortController.abort();
    await reader.cancel();
    expect(getRealtimeStreamStats().totalStreams).toBe(0);
  });

  it('registers & clears device push tokens via register_device_push_token_atomic preserving announcements opt-out when omitted', async () => {
    const config = makeConfig();
    const { client, rpcCalls, clearedDeviceIds } = makeAuthedSupabase();
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(config);
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(client);

    const postRes = await pushTokenPost(
      new Request('https://mohasba.example.com/api/auth/native/devices/push-token', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'content-type': 'application/json',
          'x-mohasba-client-version': '2.5.0',
        },
        body: JSON.stringify({ fcm_token: 'fcm_tok_abc123' }),
      }),
    );
    expect(postRes.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]?.fn).toBe('register_device_push_token_atomic');
    expect(rpcCalls[0]?.args.p_announcements_enabled).toBeNull();

    const delRes = await pushTokenDelete(
      new Request('https://mohasba.example.com/api/auth/native/devices/push-token', {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'x-mohasba-client-version': '2.5.0',
        },
      }),
    );
    expect(delRes.status).toBe(200);
    expect(clearedDeviceIds).toContain(DEVICE_A);
  });
});

describe('v2.5 Pure-Node FCM HTTP v1 Sender', () => {
  afterEach(() => {
    resetFcmSenderForTests();
    vi.useRealTimers();
  });

  it('coalesces sync pings with intersection excludeDeviceTokenId, retries 401 once, and prunes only UNREGISTERED tokens', async () => {
    vi.useFakeTimers();
    const config = makeConfig();
    const prunedTokens: Array<{ id: string; fcmToken: string }> = [];
    const sentFcmBodies: Array<Record<string, unknown>> = [];
    let oauthCalls = 0;
    let fcmCalls = 0;

    const supabase = {
      from: (table: string) => {
        if (table === 'device_tokens') {
          return {
            select: () => ({
              eq: () => ({
                is: () => ({
                  gt: () => ({
                    not: async () => ({
                      data: [
                        { id: DEVICE_A, fcm_token: 'tok-a' },
                        { id: DEVICE_B, fcm_token: 'tok-b-dead' },
                      ],
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
            update: () => ({
              eq: (_c1: string, id: string) => ({
                eq: async (_c2: string, fcmToken: string) => {
                  prunedTokens.push({ id, fcmToken });
                  return { error: null };
                },
              }),
            }),
          };
        }
        return {};
      },
    } as unknown as SupabaseClient;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com')) {
        oauthCalls += 1;
        return new Response(
          JSON.stringify({ access_token: `access-${oauthCalls}` }),
          { status: 200 },
        );
      }
      fcmCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      if (fcmCalls === 1) {
        // Trigger 1-shot 401 token refresh retry
        return new Response('unauthorized', { status: 401 });
      }
      sentFcmBodies.push(body);
      const token = (body.message as { token?: string })?.token;
      if (token === 'tok-b-dead') {
        return new Response(
          JSON.stringify({ error: { status: 'NOT_FOUND', message: 'UNREGISTERED' } }),
          { status: 404 },
        );
      }
      return new Response(JSON.stringify({ name: 'projects/p/messages/1' }), {
        status: 200,
      });
    };

    // Event 1 from DEVICE_A, Event 2 from Web (null) within 2s -> intersection becomes null (both devices pinged!)
    scheduleFcmSyncPing(supabase, config, USER_ID, {
      rev: 10,
      sourceDeviceTokenId: DEVICE_A,
      debounceMs: 50,
      fetchImpl: mockFetch,
    });
    scheduleFcmSyncPing(supabase, config, USER_ID, {
      rev: 11,
      sourceDeviceTokenId: null,
      debounceMs: 50,
      fetchImpl: mockFetch,
    });

    await vi.advanceTimersByTimeAsync(100);

    expect(oauthCalls).toBeGreaterThanOrEqual(2);
    expect(sentFcmBodies.length).toBeGreaterThanOrEqual(2);
    const firstMsg = sentFcmBodies[0]?.message as {
      data: Record<string, string>;
      android: { priority: string; collapse_key: string; ttl: string };
    };
    expect(firstMsg.data.kind).toBe('sync');
    expect(firstMsg.data.rev).toBe('11');
    expect(firstMsg.android.collapse_key).toBe('mohasba_sync');
    expect(firstMsg.android.priority).toBe('high');
    expect(prunedTokens).toEqual([{ id: DEVICE_B, fcmToken: 'tok-b-dead' }]);
  });

  it('sends immediate alarm_ack excluding sourceDeviceTokenId and paginated announcement broadcast', async () => {
    const config = makeConfig();
    const sentTokens: string[] = [];

    const supabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            is: () => ({
              gt: () => ({
                not: async () => ({
                  data: [
                    { id: DEVICE_A, fcm_token: 'tok-a' },
                    { id: DEVICE_B, fcm_token: 'tok-b' },
                  ],
                  error: null,
                }),
              }),
            }),
            eq: () => ({
              is: () => ({
                gt: () => ({
                  not: () => ({
                    order: () => ({
                      range: async () => ({
                        data: [{ id: DEVICE_B, fcm_token: 'tok-b' }],
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const mockFetch: typeof fetch = async (input, init) => {
      if (String(input).includes('oauth2.googleapis.com')) {
        return new Response(JSON.stringify({ access_token: 'tok-ok' }), {
          status: 200,
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        message: { token: string };
      };
      sentTokens.push(body.message.token);
      return new Response(JSON.stringify({ name: 'ok' }), { status: 200 });
    };

    const ackSent = await sendFcmAlarmAck(supabase, config, USER_ID, {
      alarmKey: 'period:p1:2026-12-21',
      action: 'dismissed',
      excludeDeviceTokenId: DEVICE_A,
      fetchImpl: mockFetch,
    });
    expect(ackSent).toBe(1);
    expect(sentTokens).toEqual(['tok-b']);

    const annSent = await sendFcmAnnouncementBroadcast(supabase, config, {
      announcementId: 'ann-1',
      title: 'تحديث جديد',
      body: 'وصلت المزامنة الفورية',
      fetchImpl: mockFetch,
    });
    expect(annSent).toBe(1);
    expect(sentTokens).toEqual(['tok-b', 'tok-b']);
  });
});
