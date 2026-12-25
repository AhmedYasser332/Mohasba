import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isFeedbackConfigured,
  isTurnstileConfigured,
  isTurnstilePartiallyConfigured,
  loadRuntimeConfig,
  type RuntimeConfig,
} from '@/server/config';
import {
  createServerSupabaseClient,
  rewriteDirectPostgrestInput,
} from '@/server/db/supabase';
import {
  buildSignupQuotaBuckets,
  getRegisterFailureBucketKey,
  reserveRateLimitQuotas,
  type AuthenticatedUser,
} from '@/server/access/guard';
import {
  completeNativeGoogleRegister,
  computePkceS256Challenge,
  sha256HexSync,
} from '@/server/services/oauth/native-oauth-service';
import {
  normalizeRemoteIpForTurnstile,
  verifyTurnstileToken,
} from '@/server/security/turnstile';
import {
  registerRealtimeClient,
  resetRealtimeEventBusForTests,
} from '@/server/services/realtime/event-bus';
import { submitUserFeedback } from '@/server/services/feedback-service';

function makeBaseConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    ...loadRuntimeConfig({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
      APP_URL: 'https://mohasba.medolingo.me',
      NODE_ENV: 'production',
    }),
    ...overrides,
  };
}

function makeTestUser(
  overrides: Partial<AuthenticatedUser> = {},
): AuthenticatedUser {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    username: 'ahmed_tester',
    sessionVersion: 1,
    displayName: 'أحمد',
    isOwner: false,
    hasPassword: true,
    googleLinked: false,
    googleEmail: null,
    ...overrides,
  };
}

describe('v2.5.2 Config, Direct PostgREST, Turnstile, Atomic Quotas, SSE Cap & Feedback Service', () => {
  afterEach(() => {
    resetRealtimeEventBusForTests();
    vi.restoreAllMocks();
  });

  it('loads v2.5.2 optional config with safe defaults, clamping, and fail-closed helpers', () => {
    const prodCfg = loadRuntimeConfig({
      SUPABASE_URL: 'http://postgrest:3000',
      SUPABASE_SERVICE_ROLE_KEY: 'jwt-key',
      POSTGREST_DIRECT_MODE: 'true',
      APP_URL: 'http://localhost:3000',
      NODE_ENV: 'production',
      TURNSTILE_SITE_KEY: '0x4SITE',
      SIGNUP_VELOCITY_IP_MAX: '99999',
      REALTIME_MAX_GLOBAL_STREAMS: '50',
      GITHUB_FEEDBACK_REPO: 'invalid repo!',
    });

    expect(prodCfg.postgrestDirectMode).toBe(true);
    expect(prodCfg.turnstileHostnames).toEqual([]); // localhost stripped in production
    expect(isTurnstilePartiallyConfigured(prodCfg)).toBe(true);
    expect(isTurnstileConfigured(prodCfg)).toBe(false);
    expect(prodCfg.signupVelocityIpMax).toBe(500);
    expect(prodCfg.realtimeMaxGlobalStreams).toBe(100);
    expect(prodCfg.githubFeedbackRepo).toBeNull();
    expect(isFeedbackConfigured(prodCfg)).toBe(false);
  });

  it('rewrites /rest/v1 URLs cleanly in POSTGREST_DIRECT_MODE and throws TypeError on Request input', async () => {
    const rewrittenStr = rewriteDirectPostgrestInput(
      'http://postgrest:3000/rest/v1/rpc/reserve_rate_limit_quotas_atomic?a=1',
    );
    expect(rewrittenStr.toString()).toBe(
      'http://postgrest:3000/rpc/reserve_rate_limit_quotas_atomic?a=1',
    );

    const rewrittenUrl = rewriteDirectPostgrestInput(
      new URL('http://postgrest:3000/rest/v1/users?select=id'),
    );
    expect(rewrittenUrl.toString()).toBe('http://postgrest:3000/users?select=id');

    expect(() =>
      rewriteDirectPostgrestInput(
        new Request('http://postgrest:3000/rest/v1/users'),
      ),
    ).toThrow(TypeError);

    const capturedUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      capturedUrls.push(String(input));
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      const client = createServerSupabaseClient({
        supabaseUrl: 'http://postgrest:3000',
        supabaseServiceRoleKey: 'jwt-key',
        postgrestDirectMode: true,
      });
      await client.from('system_state').select('id').limit(1);
      expect(capturedUrls[0]).toContain('http://postgrest:3000/system_state');
      expect(capturedUrls[0]).not.toContain('/rest/v1');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('enforces Turnstile fail-closed, NAT-safe 503 on transport & provider errors, and strict action/hostname checks', async () => {
    expect(normalizeRemoteIpForTurnstile('::ffff:198.51.100.7')).toBe(
      '198.51.100.7',
    );
    expect(normalizeRemoteIpForTurnstile('not-an-ip')).toBeNull();

    // Unconfigured -> skipped
    const skipped = await verifyTurnstileToken({
      config: makeBaseConfig(),
      token: undefined,
      remoteIp: '198.51.100.7',
    });
    expect(skipped).toEqual({ ok: true, skipped: true });

    // Partially configured -> fail closed 503
    const partial = await verifyTurnstileToken({
      config: makeBaseConfig({ turnstileSiteKey: '0x4SITE', turnstileSecretKey: null }),
      token: 'tok',
      remoteIp: '198.51.100.7',
    });
    expect(partial.ok).toBe(false);
    if (!partial.ok) {
      expect(partial.status).toBe(503);
      expect(partial.code).toBe('TURNSTILE_MISCONFIGURED');
    }

    const fullCfg = makeBaseConfig({
      turnstileSiteKey: '0x4SITE',
      turnstileSecretKey: '0x4SECRET',
      turnstileHostnames: ['mohasba.medolingo.me'],
    });

    // Missing token -> 400 without touching rate limits
    const missing = await verifyTurnstileToken({
      config: fullCfg,
      token: '   ',
      remoteIp: '198.51.100.7',
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.status).toBe(400);
      expect(missing.kind).toBe('missing');
    }

    // Provider error-code (`internal-error`) -> 503 unavailable (NAT-safe, NOT rejected)
    const providerErr = await verifyTurnstileToken({
      config: fullCfg,
      token: 'tok-123',
      remoteIp: '::ffff:198.51.100.7',
      fetchImpl: (async (_url, init) => {
        const body = String(init?.body ?? '');
        expect(body).toContain('remoteip=198.51.100.7');
        expect(body).not.toContain('idempotency_key');
        return new Response(
          JSON.stringify({ success: false, 'error-codes': ['internal-error'] }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    expect(providerErr.ok).toBe(false);
    if (!providerErr.ok) {
      expect(providerErr.kind).toBe('unavailable');
      expect(providerErr.status).toBe(503);
    }

    // Malformed HTTP 200 `{}` response (missing boolean success) -> 503 unavailable (never 403 / IP lock)
    const malformed = await verifyTurnstileToken({
      config: fullCfg,
      token: 'tok-123',
      remoteIp: '198.51.100.7',
      fetchImpl: (async () =>
        new Response(JSON.stringify({}), { status: 200 })) as typeof fetch,
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.kind).toBe('unavailable');
      expect(malformed.status).toBe(503);
      expect(malformed.code).toBe('TURNSTILE_UNAVAILABLE');
    }

    // Wrong hostname -> 403 rejected
    const badHost = await verifyTurnstileToken({
      config: fullCfg,
      token: 'tok-123',
      remoteIp: '198.51.100.7',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            success: true,
            action: 'register',
            hostname: 'evil.example',
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    expect(badHost.ok).toBe(false);
    if (!badHost.ok) {
      expect(badHost.kind).toBe('rejected');
      expect(badHost.status).toBe(403);
    }

    // Valid token -> ok
    const valid = await verifyTurnstileToken({
      config: fullCfg,
      token: 'tok-good',
      remoteIp: '198.51.100.7',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            success: true,
            action: 'register',
            hostname: 'MOHASBA.MEDOLINGO.ME',
          }),
          { status: 200 },
        )) as typeof fetch,
    });
    expect(valid).toEqual({ ok: true, skipped: false });
  });

  it('isolates Web vs Native signup quota buckets and parses reserveRateLimitQuotas atomically', async () => {
    const cfg = makeBaseConfig();
    expect(getRegisterFailureBucketKey('abc', 'web')).toBe('register:ip:web:abc');
    expect(getRegisterFailureBucketKey('abc', 'native')).toBe(
      'register:ip:native:abc',
    );

    const webBuckets = buildSignupQuotaBuckets({
      config: cfg,
      ipHash: 'abc',
      channel: 'web',
      isOpenMode: true,
    });
    const nativeBuckets = buildSignupQuotaBuckets({
      config: cfg,
      ipHash: 'abc',
      channel: 'native',
      isOpenMode: true,
    });

    expect(webBuckets).toEqual([
      { key: 'signup:ip:web:abc', limit: 15, windowMs: 3_600_000 },
      { key: 'signup:global:open:web', limit: 300, windowMs: 3_600_000 },
    ]);
    expect(nativeBuckets).toEqual([
      { key: 'signup:ip:native:abc', limit: 5, windowMs: 3_600_000 },
      { key: 'signup:global:open:native', limit: 30, windowMs: 3_600_000 },
    ]);

    const mockSupabase = {
      rpc: vi.fn().mockResolvedValueOnce({
        data: [
          {
            allowed: false,
            blocked_bucket: 'signup:ip:native:abc',
            retry_after_ms: 45_200,
          },
        ],
        error: null,
      }),
    } as unknown as SupabaseClient;

    const res = await reserveRateLimitQuotas(mockSupabase, nativeBuckets, 1_700_000_000_000);
    expect(res).toEqual({
      allowed: false,
      blockedBucket: 'signup:ip:native:abc',
      retryAfterSec: 46,
    });
  });

  it('respects configurable maxGlobalStreams in realtime event-bus', () => {
    const c1 = registerRealtimeClient({
      userId: 'u1',
      deviceTokenId: null,
      maxGlobalStreams: 2,
      send: () => {},
      close: () => {},
    });
    const c2 = registerRealtimeClient({
      userId: 'u2',
      deviceTokenId: null,
      maxGlobalStreams: 2,
      send: () => {},
      close: () => {},
    });
    const c3 = registerRealtimeClient({
      userId: 'u3',
      deviceTokenId: null,
      maxGlobalStreams: 2,
      send: () => {},
      close: () => {},
    });
    expect(c1.ok).toBe(true);
    expect(c2.ok).toBe(true);
    expect(c3).toEqual({ ok: false, reason: 'capacity' });
  });

  it('handles Feedback honeypot, maturity gate, credential hard-block, opt-out, and GitHub-only pre-quota check', async () => {
    const nowMs = Date.parse('2026-12-22T12:00:00Z');
    const makeMockSupabase = (opts: {
      createdAt?: string;
      hasLogs?: boolean;
      quotaAllowed?: boolean;
      ghCapAllowed?: boolean;
    }) => {
      let rpcCalls = 0;
      return {
        rpc: vi.fn(async (fn: string, args: { p_buckets?: Array<{ key: string }> }) => {
          rpcCalls += 1;
          if (fn === 'reserve_rate_limit_quotas_atomic') {
            const isGhCap = args.p_buckets?.some(
              (b) => b.key === 'feedback:github:global:d',
            );
            const allowed = isGhCap
              ? (opts.ghCapAllowed ?? true)
              : (opts.quotaAllowed ?? true);
            return {
              data: [
                {
                  allowed,
                  blocked_bucket: allowed ? null : args.p_buckets?.[0]?.key ?? null,
                  retry_after_ms: allowed ? 0 : 120_000,
                },
              ],
              error: null,
            };
          }
          return { data: null, error: null };
        }),
        from: vi.fn((table: string) => {
          if (table === 'users') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { created_at: opts.createdAt ?? '2026-12-22T11:30:00Z' },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === 'daily_logs') {
            return {
              select: () => ({
                eq: () => ({
                  limit: async () => ({
                    data: opts.hasLogs ? [{ action_id: 'a1' }] : [],
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === 'system_state') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      feedback_enabled: true,
                      feedback_github_auto_publish: true,
                    },
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === 'user_feedback_reports') {
            return {
              insert: (row: Record<string, unknown>) => ({
                select: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: 'rpt-test-1',
                      github_issue_number: null,
                      github_issue_url: null,
                      github_delivery_state: row.github_delivery_state ?? 'none',
                      telegram_delivery_state: row.telegram_delivery_state ?? 'pending',
                      github_block_reason: row.github_block_reason ?? null,
                    },
                    error: null,
                  }),
                }),
              }),
              update: () => {
                const chain: Record<string, unknown> = {
                  eq: () => chain,
                  in: () => chain,
                  is: () => chain,
                  or: () => chain,
                  select: () => ({
                    maybeSingle: async () => ({
                      data: { id: 'rpt-test-1' },
                      error: null,
                    }),
                  }),
                  then: (resolve: (v: unknown) => void) =>
                    Promise.resolve({ error: null }).then(resolve),
                };
                return chain;
              },
            };
          }
          return {
            insert: async () => ({ error: null }),
          };
        }),
        getRpcCallCount: () => rpcCalls,
      };
    };

    const fullFeedbackCfg = makeBaseConfig({
      feedbackTelegramBotToken: 'tg-bot-token',
      feedbackTelegramChatId: '12345',
      githubFeedbackToken: 'gh-pat',
      githubFeedbackRepo: 'AhmedYasser332/Mohasba',
    });

    // 1. Honeypot -> 200 silently, zero RPC or fetch calls
    const hpDb = makeMockSupabase({});
    const hpFetch = vi.fn();
    const hpRes = await submitUserFeedback({
      supabase: hpDb as unknown as SupabaseClient,
      config: fullFeedbackCfg,
      user: makeTestUser(),
      ipHash: 'ip1',
      input: {
        category: 'bug',
        title: 'Bot spam title',
        message: 'Bot spam message body here',
        include_tech_info: true,
        publish_public_issue: true,
        website: 'https://spam.bot',
      },
      requestId: 'req-hp',
      nowMs,
      fetchImpl: hpFetch as unknown as typeof fetch,
    });
    expect(hpRes).toMatchObject({
      ok: true,
      status: 200,
      accepted: true,
      issue_number: null,
      issue_url: null,
    });
    expect(hpDb.getRpcCallCount()).toBe(0);
    expect(hpFetch).not.toHaveBeenCalled();

    // 2. Immature account (<24h & 0 logs) -> skips GitHub, still delivers privately to Telegram!
    const newDb = makeMockSupabase({
      createdAt: '2026-12-22T11:50:00Z',
      hasLogs: false,
    });
    const calledUrls: string[] = [];
    const newRes = await submitUserFeedback({
      supabase: newDb as unknown as SupabaseClient,
      config: fullFeedbackCfg,
      user: makeTestUser(),
      ipHash: 'ip1',
      input: {
        category: 'bug',
        title: 'مشكلة في أول يوم',
        message: 'تفاصيل المشكلة للمستخدم الجديد في أول ساعة.',
        include_tech_info: true,
        publish_public_issue: true,
      },
      requestId: 'req-new',
      nowMs,
      fetchImpl: (async (url) => {
        calledUrls.push(String(url));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });
    expect(newRes).toMatchObject({
      ok: true,
      status: 201,
      issue_number: null,
      issue_url: null,
    });
    expect(calledUrls).toHaveLength(1);
    expect(calledUrls[0]).toContain('api.telegram.org');

    // 3. Mature account with pasted mhs_dt_* device token -> blocks public GitHub, sends to Telegram only!
    const leakDb = makeMockSupabase({
      createdAt: '2026-12-01T00:00:00Z',
      hasLogs: true,
    });
    const leakUrls: string[] = [];
    const leakRes = await submitUserFeedback({
      supabase: leakDb as unknown as SupabaseClient,
      config: fullFeedbackCfg,
      user: makeTestUser(),
      ipHash: 'ip1',
      input: {
        category: 'bug',
        title: 'مشكلة توكن',
        message: 'توكن الجهاز mhs_dt_1234567890abcdef1234567890abcdef لا يعمل',
        include_tech_info: false,
        publish_public_issue: true,
      },
      requestId: 'req-leak',
      nowMs,
      fetchImpl: (async (url) => {
        leakUrls.push(String(url));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });
    expect(leakRes.ok).toBe(true);
    expect(leakUrls).toHaveLength(1);
    expect(leakUrls[0]).toContain('api.telegram.org');

    // 4. GitHub-only config with user opt-out -> v2.6.0 saves privately to DB Owner Inbox with zero GitHub calls
    const ghOnlyDb = makeMockSupabase({ createdAt: '2026-12-01T00:00:00Z' });
    const ghOnlyFetch = vi.fn();
    const ghOnlyRes = await submitUserFeedback({
      supabase: ghOnlyDb as unknown as SupabaseClient,
      config: makeBaseConfig({
        githubFeedbackToken: 'gh-pat',
        githubFeedbackRepo: 'AhmedYasser332/Mohasba',
      }),
      user: makeTestUser(),
      ipHash: 'ip1',
      input: {
        category: 'feedback',
        title: 'ملاحظة خاصة فقط',
        message: 'لا أريد نشرها في GitHub العام.',
        include_tech_info: false,
        publish_public_issue: false,
      },
      requestId: 'req-ghonly',
      nowMs,
      fetchImpl: ghOnlyFetch as unknown as typeof fetch,
    });
    expect(ghOnlyRes.ok).toBe(true);
    if (ghOnlyRes.ok) {
      expect(ghOnlyRes.issue_number).toBeNull();
      expect(ghOnlyRes.telegram_delivered).toBe(false);
    }
    expect(ghOnlyFetch).not.toHaveBeenCalled();

    // 5. Mature account -> creates scrubbed public GitHub Issue + sends Telegram alert with issue link
    const okDb = makeMockSupabase({
      createdAt: '2026-12-01T00:00:00Z',
      hasLogs: true,
    });
    const okBodies: Array<{ url: string; body: string }> = [];
    const okRes = await submitUserFeedback({
      supabase: okDb as unknown as SupabaseClient,
      config: fullFeedbackCfg,
      user: makeTestUser(),
      ipHash: 'ip1',
      input: {
        category: 'enhancement',
        title: 'اقتراح تحسين رائع',
        message: 'يرجى إضافة خيار جديد وتواصل عبر ٠١٠١٢٣٤٥٦٧٨ إن لزم.',
        include_tech_info: true,
        publish_public_issue: true,
        tech_info: { app_version: '2.5.2', platform: 'web' },
      },
      requestId: 'req-ok',
      nowMs,
      fetchImpl: (async (url, init) => {
        const u = String(url);
        okBodies.push({ url: u, body: String(init?.body ?? '') });
        if (u.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              number: 99,
              html_url: 'https://github.com/AhmedYasser332/Mohasba/issues/99',
            }),
            { status: 201 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });
    expect(okRes).toMatchObject({
      ok: true,
      status: 201,
      issue_number: 99,
      issue_url: 'https://github.com/AhmedYasser332/Mohasba/issues/99',
    });
    expect(okBodies).toHaveLength(2);
    const ghReq = okBodies.find((b) =>
      b.url.includes('api.github.com/repos/AhmedYasser332/Mohasba/issues'),
    );
    const tgReq = okBodies.find((b) => b.url.includes('api.telegram.org'));
    expect(ghReq).toBeDefined();
    expect(tgReq).toBeDefined();
    expect(ghReq!.body).not.toContain('ahmed_tester');
    expect(ghReq!.body).not.toContain('٠١٠١٢٣٤٥٦٧٨');
    expect(tgReq!.body).toContain('@ahmed_tester');
    expect(tgReq!.body).toContain('issues/99');

    // 6. Daily GitHub cap exhausted -> v2.6.0 still saves to Owner Inbox & skips GitHub API cleanly
    const ghCapDb = makeMockSupabase({
      createdAt: '2026-12-01T00:00:00Z',
      hasLogs: true,
      ghCapAllowed: false,
    });
    const ghCapFetch = vi.fn();
    const ghCapRes = await submitUserFeedback({
      supabase: ghCapDb as unknown as SupabaseClient,
      config: makeBaseConfig({
        githubFeedbackToken: 'gh-pat',
        githubFeedbackRepo: 'AhmedYasser332/Mohasba',
      }),
      user: makeTestUser(),
      ipHash: 'ip1',
      input: {
        category: 'bug',
        title: 'بلاغ عند امتلاء الحد اليومي',
        message: 'يجب أن يُحفظ في صندوق المالك ويتخطى GitHub فقط.',
        include_tech_info: false,
        publish_public_issue: true,
      },
      requestId: 'req-ghcap',
      nowMs,
      fetchImpl: ghCapFetch as unknown as typeof fetch,
    });
    expect(ghCapRes.ok).toBe(true);
    if (ghCapRes.ok) {
      expect(ghCapRes.issue_number).toBeNull();
      expect(ghCapRes.issue_url).toBeNull();
    }
    expect(ghCapFetch).not.toHaveBeenCalled();
  });

  it('prevents unauthenticated fake pending_token DoS on web signup quota in completeNativeGoogleRegister', async () => {
    const verifier = 'verifier_abcdefghijklmnopqrstuvwxyz0123456789_XYZ';
    const challenge = computePkceS256Challenge(verifier);
    const validPending = 'valid_pending_token_1234567890abcdef';
    const validHash = sha256HexSync(validPending);

    const makeOAuthDb = (opts: {
      flowRow?: Record<string, unknown> | null;
      existingUser?: { id: string } | null;
      rpcOutcome?: Record<string, unknown>;
    }) => {
      const quotaCalls: Array<Array<{ key: string }>> = [];
      return {
        quotaCalls,
        supabase: {
          from: (table: string) => {
            if (table === 'unlock_rate_limits') {
              return {
                select: () => ({
                  eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
                }),
                delete: () => ({ eq: async () => ({ error: null }) }),
              };
            }
            if (table === 'system_state') {
              return {
                select: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({
                      data: {
                        registration_mode: 'open',
                        allowed_auth_methods: 'both',
                        env_invite_fallback_disabled: false,
                      },
                      error: null,
                    }),
                  }),
                }),
              };
            }
            if (table === 'oauth_native_flows') {
              return {
                select: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({ data: opts.flowRow ?? null, error: null }),
                  }),
                }),
              };
            }
            if (table === 'users') {
              return {
                select: () => ({
                  eq: () => ({
                    maybeSingle: async () => ({ data: opts.existingUser ?? null, error: null }),
                  }),
                }),
              };
            }
            return { insert: async () => ({ error: null }) };
          },
          rpc: async (fn: string, args: { p_buckets?: Array<{ key: string }> }) => {
            if (fn === 'reserve_rate_limit_quotas_atomic') {
              quotaCalls.push(args.p_buckets ?? []);
              return {
                data: [{ allowed: true, blocked_bucket: null, retry_after_ms: 0 }],
                error: null,
              };
            }
            if (fn === 'complete_oauth_native_register_atomic') {
              return {
                data: opts.rpcOutcome ?? {
                  ok: false,
                  error_code: 'INVALID_OR_EXPIRED_PENDING',
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
        } as unknown as SupabaseClient,
      };
    };

    // 1. Fake unauthenticated pending_token spray in open mode -> ZERO web quota consumed!
    const sprayDb = makeOAuthDb({ flowRow: null });
    const sprayRes = await completeNativeGoogleRegister({
      supabase: sprayDb.supabase,
      config: makeBaseConfig(),
      pendingToken: 'forged_pending_token_999999999999999',
      codeVerifier: verifier,
      inviteCode: '',
      username: 'attacker1',
      ipHash: 'ip-attacker',
      requestId: 'req-spray',
    });
    expect(sprayRes.ok).toBe(false);
    if (!sprayRes.ok) expect(sprayRes.status).toBe(401);
    expect(sprayDb.quotaCalls).toHaveLength(0);

    // 2. Valid PKCE-verified flow with already-taken username -> ZERO web quota consumed!
    const takenDb = makeOAuthDb({
      flowRow: {
        id: 'f1',
        native_code_challenge: challenge,
        status: 'awaiting_invite',
        consumed_at: null,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        complete_attempts: 0,
      },
      existingUser: { id: 'u-existing' },
      rpcOutcome: { ok: false, error_code: 'username_taken', retryable: true, attempts_remaining: 4 },
    });
    const takenRes = await completeNativeGoogleRegister({
      supabase: takenDb.supabase,
      config: makeBaseConfig(),
      pendingToken: validPending,
      codeVerifier: verifier,
      inviteCode: '',
      username: 'already_taken',
      ipHash: 'ip-user',
      requestId: 'req-taken',
    });
    expect(takenRes.ok).toBe(false);
    if (!takenRes.ok) expect(takenRes.status).toBe(409);
    expect(takenDb.quotaCalls).toHaveLength(0);

    // 3. Valid PKCE-verified flow with free username -> reserves web channel quota BEFORE RPC!
    const okFlowDb = makeOAuthDb({
      flowRow: {
        id: 'f2',
        pending_token_hash: validHash,
        native_code_challenge: challenge,
        status: 'awaiting_invite',
        consumed_at: null,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
        complete_attempts: 0,
      },
      existingUser: null,
      rpcOutcome: { ok: false, error_code: 'user_limit_reached' },
    });
    await completeNativeGoogleRegister({
      supabase: okFlowDb.supabase,
      config: makeBaseConfig(),
      pendingToken: validPending,
      codeVerifier: verifier,
      inviteCode: '',
      username: 'fresh_user',
      ipHash: 'ip-user',
      requestId: 'req-ok-flow',
    });
    expect(okFlowDb.quotaCalls).toHaveLength(1);
    expect(okFlowDb.quotaCalls[0]!.map((b) => b.key)).toEqual([
      'signup:ip:web:ip-user',
      'signup:global:open:web',
    ]);
  });
});
