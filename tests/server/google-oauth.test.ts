import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as googleCompletePost } from '@/app/api/auth/google/complete/route';
import { POST as googleLinkStartPost } from '@/app/api/auth/google/link-start/route';
import { GET as googlePendingGet } from '@/app/api/auth/google/pending/route';
import { GET as googleStartGet } from '@/app/api/auth/google/start/route';
import { POST as logoutPost } from '@/app/api/logout/route';
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
} from '@/server/access/guard';
import { hashPassword } from '@/server/access/password';
import type { RuntimeConfig } from '@/server/config';
import * as supabaseDb from '@/server/db/supabase';
import {
  GOOGLE_PENDING_COOKIE_NAME,
  GOOGLE_STATE_COOKIE_NAME,
  buildGoogleAuthorizeUrl,
  exchangeGoogleCodeForProfile,
  generatePkcePair,
  getGoogleRedirectUri,
  handleGoogleCallback,
  signGooglePendingCookie,
  signGoogleStateCookie,
  verifyGooglePendingCookie,
  verifyGoogleStateCookie,
} from '@/server/services/google-oauth';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'service-role-key-placeholder',
    postgrestDirectMode: false,
    cronSecret: 'cron-secret-min-32-chars-0000000001',
    sessionSecret: 'session-secret-min-32-chars-00000001',
    inviteCode: 'ENV_INVITE',
    appUrl: 'https://mohasba.example.com',
    ownerUsername: null,
    googleClientId: 'test-google-client-id',
    googleClientSecret: 'test-google-client-secret',
    vapidPublicKey: null,
    vapidPrivateKey: null,
    vapidSubject: null,
    nodeEnv: 'production',
    isProduction: true,
    ...overrides,
  };
}

function getSetCookies(res: Response): string[] {
  const hdrs = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof hdrs.getSetCookie === 'function') {
    return hdrs.getSetCookie();
  }
  const single = res.headers.get('set-cookie');
  return single ? [single] : [];
}

function makeGoogleFetchMock(params: {
  tokenStatus?: number;
  userinfoStatus?: number;
  userinfoBody?: Record<string, unknown>;
}) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? init.body : undefined,
    });
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(
        JSON.stringify({ access_token: 'mock-access-token' }),
        {
          status: params.tokenStatus ?? 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    if (url.includes('openidconnect.googleapis.com/v1/userinfo')) {
      return new Response(
        JSON.stringify(
          params.userinfoBody ?? {
            sub: 'google-sub-abc',
            email: 'ahmed@example.com',
            email_verified: true,
            name: 'Ahmed Yasser',
          },
        ),
        {
          status: params.userinfoStatus ?? 200,
          headers: { 'content-type': 'application/json' },
        },
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  return { fetchImpl, calls };
}

function makeCallbackMockSupabase(params: {
  users?: Array<Record<string, unknown>>;
  systemState?: Record<string, unknown>;
} = {}) {
  const users = [...(params.users ?? [])];
  const notifications: Array<Record<string, unknown>> = [];
  const systemState = {
    id: 1,
    registration_mode: 'invite_only',
    allowed_auth_methods: 'both',
    max_users: null,
    env_invite_fallback_disabled: false,
    ...(params.systemState ?? {}),
  };

  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    let op = 'select';
    let payload: Record<string, unknown> | undefined;

    const execute = async () => {
      if (table === 'audit_logs') return { data: null, error: null };
      if (table === 'user_notifications' && op === 'insert') {
        notifications.push(payload ?? {});
        return { data: payload, error: null };
      }
      if (table === 'system_state' && op === 'select') {
        return { data: systemState, error: null };
      }
      if (table === 'users') {
        const match =
          users.find((u) => {
            for (const [k, v] of Object.entries(filters)) {
              if (String(u[k] ?? '') !== String(v ?? '')) return false;
            }
            return true;
          }) ?? null;

        if (op === 'select') {
          return { data: match, error: null };
        }
        if (op === 'update' && match) {
          Object.assign(match, payload ?? {});
          return { data: match, error: null };
        }
      }
      return { data: null, error: null };
    };

    const builder = {
      select: () => builder,
      insert: (v: Record<string, unknown>) => {
        op = 'insert';
        payload = v;
        return builder;
      },
      update: (v: Record<string, unknown>) => {
        op = 'update';
        payload = v;
        return builder;
      },
      eq: (col: string, val: unknown) => {
        filters[col] = val;
        return builder;
      },
      maybeSingle: () => execute(),
      then: (
        resolve: (v: unknown) => void,
        reject?: (e: unknown) => void,
      ) => execute().then(resolve, reject),
    };
    return builder;
  };

  return {
    supabase: { from } as unknown as SupabaseClient,
    users,
    notifications,
  };
}

describe('Google OAuth 2.0 + PKCE helpers', () => {
  it('derives redirect_uri strictly from config.appUrl and round-trips signed state & pending cookies', async () => {
    const config = makeConfig({ appUrl: 'https://mohasba.example.com/' });
    expect(getGoogleRedirectUri(config)).toBe(
      'https://mohasba.example.com/api/auth/google/callback',
    );

    const { codeVerifier, codeChallenge } = await generatePkcePair();
    expect(codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(codeChallenge.length).toBeGreaterThanOrEqual(43);

    const authUrl = new URL(
      buildGoogleAuthorizeUrl({ config, state: 'state-123', codeChallenge }),
    );
    expect(authUrl.searchParams.get('redirect_uri')).toBe(
      'https://mohasba.example.com/api/auth/google/callback',
    );
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');

    const now = 1_800_000_000_000;
    const exp = Math.floor(now / 1000) + 600;
    const stateCookie = await signGoogleStateCookie(config, {
      state: 'state-123',
      codeVerifier,
      intent: 'link',
      expectedUserId: USER_ID,
      expectedSessionVersion: 2,
      inviteCode: null,
      exp,
    });
    const verifiedState = await verifyGoogleStateCookie(
      stateCookie,
      config,
      now + 1000,
    );
    expect(verifiedState?.intent).toBe('link');
    expect(verifiedState?.expectedUserId).toBe(USER_ID);
    expect(
      await verifyGoogleStateCookie(stateCookie, config, now + 700_000),
    ).toBeNull();
    // Cross-purpose rejection: state cookie cannot verify as pending cookie
    expect(
      await verifyGooglePendingCookie(stateCookie, config, now + 1000),
    ).toBeNull();

    const pendingCookie = await signGooglePendingCookie(config, {
      googleSub: 'sub-1',
      email: 'ahmed@example.com',
      suggestedDisplayName: 'Ahmed',
      inviteCode: 'CODE1',
      exp,
    });
    const verifiedPending = await verifyGooglePendingCookie(
      pendingCookie,
      config,
      now + 1000,
    );
    expect(verifiedPending?.googleSub).toBe('sub-1');
    expect(verifiedPending?.inviteCode).toBe('CODE1');
  });

  it('rejects unverified Google email strictly (email_verified !== true)', async () => {
    const config = makeConfig();
    const { fetchImpl } = makeGoogleFetchMock({
      userinfoBody: {
        sub: 'sub-unverified',
        email: 'unverified@example.com',
        email_verified: false,
      },
    });
    const res = await exchangeGoogleCodeForProfile({
      config,
      code: 'auth-code',
      codeVerifier: 'verifier-123',
      fetchImpl,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errorCode).toBe('google_email_unverified');
    }
  });
});

describe('Google OAuth callback security invariants', () => {
  it('redirects intent=link errors to APP_URL settings account (never req.url localhost or /?auth_error) and ALWAYS clears mohasba_google_state', async () => {
    const config = makeConfig({ appUrl: 'https://mohasba.example.com' });
    const exp = Math.floor(Date.now() / 1000) + 600;
    const stateToken = await signGoogleStateCookie(config, {
      state: 'expected-state',
      codeVerifier: 'verifier-123',
      intent: 'link',
      expectedUserId: USER_ID,
      expectedSessionVersion: 1,
      inviteCode: null,
      exp,
    });

    // Simulate Docker/Caddy reverse proxy where req.url is http://localhost:3000
    const reqCancelled = new Request(
      'http://localhost:3000/api/auth/google/callback?error=access_denied&state=expected-state',
      {
        headers: {
          cookie: `${GOOGLE_STATE_COOKIE_NAME}=${encodeURIComponent(stateToken)}`,
        },
      },
    );

    const { supabase } = makeCallbackMockSupabase();
    const res = await handleGoogleCallback({
      req: reqCancelled,
      requestId: 'req-cb-1',
      config,
      supabase,
    });

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(
      'https://mohasba.example.com/?view=settings&section=account&google_error=google_cancelled',
    );
    const cookies = getSetCookies(res);
    expect(
      cookies.some(
        (c) =>
          c.includes(`${GOOGLE_STATE_COOKIE_NAME}=;`) && c.includes('Max-Age=0'),
      ),
    ).toBe(true);
  });

  it('rejects link callback when session belongs to another user (link CSRF defense) and links cleanly when session + session_version match', async () => {
    const config = makeConfig();
    const exp = Math.floor(Date.now() / 1000) + 600;
    const stateToken = await signGoogleStateCookie(config, {
      state: 'link-state-1',
      codeVerifier: 'verifier-123',
      intent: 'link',
      expectedUserId: USER_ID,
      expectedSessionVersion: 2,
      inviteCode: null,
      exp,
    });
    const wrongSession = await createSessionToken(config, {
      id: OTHER_USER_ID,
      sessionVersion: 2,
    });
    const { fetchImpl } = makeGoogleFetchMock({});
    const mock = makeCallbackMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          session_version: 2,
          is_active: true,
          google_sub: null,
          google_email: null,
        },
      ],
    });

    // Wrong session cookie -> rejected with session_mismatch
    const mismatchReq = new Request(
      'http://localhost:3000/api/auth/google/callback?state=link-state-1&code=code-1',
      {
        headers: {
          cookie: `${GOOGLE_STATE_COOKIE_NAME}=${encodeURIComponent(stateToken)}; ${SESSION_COOKIE_NAME}=${encodeURIComponent(wrongSession)}`,
        },
      },
    );
    const mismatchRes = await handleGoogleCallback({
      req: mismatchReq,
      requestId: 'req-cb-2',
      config,
      supabase: mock.supabase,
      fetchImpl,
    });
    expect(mismatchRes.status).toBe(302);
    expect(mismatchRes.headers.get('location')).toBe(
      'https://mohasba.example.com/?view=settings&section=account&google_error=session_mismatch',
    );
    expect(mock.users[0]?.google_sub).toBeNull();

    // Matching session + matching DB session_version -> linked cleanly
    const validSession = await createSessionToken(config, {
      id: USER_ID,
      sessionVersion: 2,
    });
    const validReq = new Request(
      'http://localhost:3000/api/auth/google/callback?state=link-state-1&code=code-2',
      {
        headers: {
          cookie: `${GOOGLE_STATE_COOKIE_NAME}=${encodeURIComponent(stateToken)}; ${SESSION_COOKIE_NAME}=${encodeURIComponent(validSession)}`,
        },
      },
    );
    const okRes = await handleGoogleCallback({
      req: validReq,
      requestId: 'req-cb-3',
      config,
      supabase: mock.supabase,
      fetchImpl,
    });
    expect(okRes.status).toBe(302);
    expect(okRes.headers.get('location')).toBe(
      'https://mohasba.example.com/?view=settings&section=account&google_linked=1',
    );
    expect(mock.users[0]?.google_sub).toBe('google-sub-abc');
    expect(mock.users[0]?.google_email).toBe('ahmed@example.com');
    expect(mock.notifications.length).toBe(1);
  });

  it('sets mohasba_google_pending for new Google users and mohasba_session for existing Google users', async () => {
    const config = makeConfig();
    const exp = Math.floor(Date.now() / 1000) + 600;
    const stateToken = await signGoogleStateCookie(config, {
      state: 'login-state-1',
      codeVerifier: 'verifier-123',
      intent: 'login',
      expectedUserId: null,
      expectedSessionVersion: null,
      inviteCode: 'INV_123',
      exp,
    });
    const { fetchImpl } = makeGoogleFetchMock({});

    // 1. New user -> sets pending cookie and redirects /?google_signup=1
    const newMock = makeCallbackMockSupabase({ users: [] });
    const newRes = await handleGoogleCallback({
      req: new Request(
        'http://localhost:3000/api/auth/google/callback?state=login-state-1&code=code-new',
        {
          headers: {
            cookie: `${GOOGLE_STATE_COOKIE_NAME}=${encodeURIComponent(stateToken)}`,
          },
        },
      ),
      requestId: 'req-cb-4',
      config,
      supabase: newMock.supabase,
      fetchImpl,
    });
    expect(newRes.status).toBe(302);
    expect(newRes.headers.get('location')).toBe(
      'https://mohasba.example.com/?google_signup=1',
    );
    const newCookies = getSetCookies(newRes);
    expect(
      newCookies.some((c) => c.startsWith(`${GOOGLE_PENDING_COOKIE_NAME}=`)),
    ).toBe(true);
    expect(
      newCookies.some(
        (c) =>
          c.includes(`${GOOGLE_STATE_COOKIE_NAME}=;`) && c.includes('Max-Age=0'),
      ),
    ).toBe(true);

    // 2. Existing active user -> issues session cookie and redirects /
    const existingMock = makeCallbackMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          session_version: 3,
          is_active: true,
          google_sub: 'google-sub-abc',
          google_email: 'old@example.com',
        },
      ],
    });
    const existingRes = await handleGoogleCallback({
      req: new Request(
        'http://localhost:3000/api/auth/google/callback?state=login-state-1&code=code-existing',
        {
          headers: {
            cookie: `${GOOGLE_STATE_COOKIE_NAME}=${encodeURIComponent(stateToken)}`,
          },
        },
      ),
      requestId: 'req-cb-5',
      config,
      supabase: existingMock.supabase,
      fetchImpl,
    });
    expect(existingRes.status).toBe(302);
    expect(existingRes.headers.get('location')).toBe(
      'https://mohasba.example.com/?google_login=1',
    );
    const existingCookies = getSetCookies(existingRes);
    expect(
      existingCookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=v2.`)),
    ).toBe(true);
  });
});

describe('Google OAuth & Logout route-level contracts', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    vi.restoreAllMocks();
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
  });

  function setTestRouteEnv(): RuntimeConfig {
    const cfg = makeConfig({
      appUrl: 'https://mohasba.example.com',
      isProduction: false,
      nodeEnv: 'test',
    });
    process.env.SUPABASE_URL = cfg.supabaseUrl;
    process.env.SUPABASE_SERVICE_ROLE_KEY = cfg.supabaseServiceRoleKey;
    process.env.SESSION_SECRET = cfg.sessionSecret ?? '';
    process.env.INVITE_CODE = cfg.inviteCode ?? '';
    process.env.APP_URL = cfg.appUrl ?? '';
    process.env.GOOGLE_CLIENT_ID = cfg.googleClientId ?? '';
    process.env.GOOGLE_CLIENT_SECRET = cfg.googleClientSecret ?? '';
    return cfg;
  }

  it('GET /api/auth/google/start sets login-only state cookie and redirects to Google with APP_URL redirect_uri', async () => {
    const cfg = setTestRouteEnv();
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      {} as unknown as SupabaseClient,
    );

    const res = await googleStartGet(
      new Request('http://localhost:3000/api/auth/google/start?invite=MYCODE'),
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('location') ?? '');
    expect(location.origin).toBe('https://accounts.google.com');
    expect(location.searchParams.get('redirect_uri')).toBe(
      'https://mohasba.example.com/api/auth/google/callback',
    );
    const stateCookie = getSetCookies(res).find((c) =>
      c.startsWith(`${GOOGLE_STATE_COOKIE_NAME}=`),
    );
    expect(stateCookie).toBeDefined();
    expect(stateCookie).toContain('HttpOnly');
    expect(stateCookie).toContain('SameSite=Lax');
    expect(stateCookie).toContain('Path=/api/auth/google');

    const rawVal = decodeURIComponent(
      (stateCookie ?? '').split(';')[0]!.split('=')[1]!,
    );
    const verified = await verifyGoogleStateCookie(rawVal, cfg);
    expect(verified?.intent).toBe('login');
    expect(verified?.inviteCode).toBe('MYCODE');
  });

  it('POST /api/auth/google/link-start requires CSRF + auth + valid current_password and binds expectedUserId + expectedSessionVersion', async () => {
    const cfg = setTestRouteEnv();
    const sessionToken = await createSessionToken(cfg, {
      id: USER_ID,
      sessionVersion: 3,
    });
    const realHash = await hashPassword('CorrectPass123!');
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
        if (table === 'audit_logs') {
          return { insert: async () => ({ error: null }) };
        }
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  id: USER_ID,
                  username: 'ahmed',
                  session_version: 3,
                  is_active: true,
                  display_name: 'أحمد',
                  google_sub: null,
                  google_email: null,
                  password_hash: realHash,
                },
                error: null,
              }),
            }),
          }),
        };
      },
      rpc: async () => ({ data: { now_locked: false, attempts: 1 }, error: null }),
    } as unknown as SupabaseClient;
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      mockSupabase,
    );

    // 1. Missing Origin/Sec-Fetch-Site -> 403 CSRF_REJECTED
    const csrfBlocked = await googleLinkStartPost(
      new Request('http://localhost:3000/api/auth/google/link-start', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
        },
        body: JSON.stringify({ current_password: 'CorrectPass123!' }),
      }),
    );
    expect(csrfBlocked.status).toBe(403);

    // 2. Passwordless link-start attempt (stolen session cookie ATO vector) -> 400/415 rejected
    const noPwRes = await googleLinkStartPost(
      new Request('http://localhost:3000/api/auth/google/link-start', {
        method: 'POST',
        headers: {
          origin: 'https://mohasba.example.com',
          'content-type': 'application/json',
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
        },
        body: JSON.stringify({}),
      }),
    );
    expect(noPwRes.status).toBe(400);

    // 3. Wrong current_password -> 401 INVALID_CURRENT_PASSWORD
    const wrongPwRes = await googleLinkStartPost(
      new Request('http://localhost:3000/api/auth/google/link-start', {
        method: 'POST',
        headers: {
          origin: 'https://mohasba.example.com',
          'content-type': 'application/json',
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
        },
        body: JSON.stringify({ current_password: 'WrongPassword!' }),
      }),
    );
    expect(wrongPwRes.status).toBe(401);

    // 4. Valid Origin + authed + valid current_password -> 200 { authorize_url } + intent=link cookie
    const okRes = await googleLinkStartPost(
      new Request('http://localhost:3000/api/auth/google/link-start', {
        method: 'POST',
        headers: {
          origin: 'https://mohasba.example.com',
          'content-type': 'application/json',
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
        },
        body: JSON.stringify({ current_password: 'CorrectPass123!' }),
      }),
    );
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as { authorize_url: string };
    expect(body.authorize_url).toContain('accounts.google.com');

    const stateCookie = getSetCookies(okRes).find((c) =>
      c.startsWith(`${GOOGLE_STATE_COOKIE_NAME}=`),
    );
    const rawVal = decodeURIComponent(
      (stateCookie ?? '').split(';')[0]!.split('=')[1]!,
    );
    const verified = await verifyGoogleStateCookie(rawVal, cfg);
    expect(verified?.intent).toBe('link');
    expect(verified?.expectedUserId).toBe(USER_ID);
    expect(verified?.expectedSessionVersion).toBe(3);
  });

  it('GET /api/auth/google/pending & POST /api/auth/google/complete preserve pending cookie on retryable errors and clear on success', async () => {
    const cfg = setTestRouteEnv();
    const exp = Math.floor(Date.now() / 1000) + 600;
    const pendingToken = await signGooglePendingCookie(cfg, {
      googleSub: 'google-sub-complete',
      email: 'Yasser.Ahmed@example.com',
      suggestedDisplayName: 'ياسر أحمد',
      inviteCode: 'ENV_INVITE',
      exp,
    });

    let rpcOutcome: 'username_taken' | 'created' = 'username_taken';
    const mockSupabase = {
      from: (table: string) => {
        const builder = {
          select: (_cols?: string, opts?: { head?: boolean }) => {
            if (table === 'invite_codes' && opts?.head) {
              return Promise.resolve({ data: null, count: 0, error: null });
            }
            return builder;
          },
          insert: () => builder,
          delete: () => builder,
          eq: () => builder,
          maybeSingle: async () => {
            if (table === 'system_state') {
              return {
                data: {
                  id: 1,
                  registration_mode: 'invite_only',
                  allowed_auth_methods: 'both',
                  max_users: null,
                  env_invite_fallback_disabled: false,
                },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (resolve: (v: unknown) => void) =>
            resolve({ data: null, error: null }),
        };
        return builder;
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'reserve_rate_limit_quotas_atomic') {
          return {
            data: [{ allowed: true, blocked_bucket: null, retry_after_ms: 0 }],
            error: null,
          };
        }
        if (fn === 'record_unlock_failure_atomic') {
          return { data: [{ failed_attempts: 1, locked_until: null }], error: null };
        }
        if (fn === 'create_user_with_settings_atomic_v2') {
          if (rpcOutcome === 'username_taken') {
            return { data: { outcome: 'username_taken' }, error: null };
          }
          return {
            data: {
              outcome: 'created',
              user: {
                id: USER_ID,
                username: args.p_username,
                display_name: args.p_display_name,
                session_version: 1,
              },
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    } as unknown as SupabaseClient;
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      mockSupabase,
    );

    // 1. GET /pending returns profile details
    const pendRes = await googlePendingGet(
      new Request('http://localhost:3000/api/auth/google/pending', {
        headers: {
          cookie: `${GOOGLE_PENDING_COOKIE_NAME}=${encodeURIComponent(pendingToken)}`,
        },
      }),
    );
    expect(pendRes.status).toBe(200);
    const pendJson = (await pendRes.json()) as {
      email: string;
      suggested_display_name: string;
      suggested_username: string;
      invite_code: string;
    };
    expect(pendJson).toEqual({
      email: 'Yasser.Ahmed@example.com',
      suggested_display_name: 'ياسر أحمد',
      suggested_username: 'yasserahmed',
      invite_code: 'ENV_INVITE',
    });

    // 2. Retryable error (username_taken) MUST NOT clear pending cookie
    const takenRes = await googleCompletePost(
      new Request('http://localhost:3000/api/auth/google/complete', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://mohasba.example.com',
          cookie: `${GOOGLE_PENDING_COOKIE_NAME}=${encodeURIComponent(pendingToken)}`,
        },
        body: JSON.stringify({ username: 'taken_user' }),
      }),
    );
    expect(takenRes.status).toBe(409);
    expect(
      getSetCookies(takenRes).some((c) =>
        c.includes(`${GOOGLE_PENDING_COOKIE_NAME}=`),
      ),
    ).toBe(false);

    // 3. Success clears pending cookie AND sets mohasba_session
    rpcOutcome = 'created';
    const createdRes = await googleCompletePost(
      new Request('http://localhost:3000/api/auth/google/complete', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://mohasba.example.com',
          cookie: `${GOOGLE_PENDING_COOKIE_NAME}=${encodeURIComponent(pendingToken)}`,
        },
        body: JSON.stringify({ username: 'yasser_ok' }),
      }),
    );
    expect(createdRes.status).toBe(201);
    const createdCookies = getSetCookies(createdRes);
    expect(
      createdCookies.some(
        (c) =>
          c.includes(`${GOOGLE_PENDING_COOKIE_NAME}=;`) &&
          c.includes('Max-Age=0'),
      ),
    ).toBe(true);
    expect(
      createdCookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=v2.`)),
    ).toBe(true);
  });

  it('POST /api/logout deletes matching push_endpoint and clears session + google state + google pending cookies', async () => {
    const cfg = setTestRouteEnv();
    const sessionToken = await createSessionToken(cfg, {
      id: USER_ID,
      sessionVersion: 1,
    });
    const deletedPushFilters: Array<Record<string, unknown>> = [];

    const mockSupabase = {
      from: (table: string) => {
        const filters: Record<string, unknown> = {};
        let op = 'select';
        const builder = {
          select: () => {
            op = 'select';
            return builder;
          },
          insert: () => {
            op = 'insert';
            return builder;
          },
          delete: () => {
            op = 'delete';
            return builder;
          },
          eq: (col: string, val: unknown) => {
            filters[col] = val;
            return builder;
          },
          in: (col: string, vals: unknown[]) => {
            filters[`in:${col}`] = vals;
            return builder;
          },
          maybeSingle: async () => {
            if (table === 'users' && filters.id === USER_ID) {
              return {
                data: { id: USER_ID, is_active: true, session_version: 1 },
                error: null,
              };
            }
            return { data: null, error: null };
          },
          then: (resolve: (v: unknown) => void) => {
            if (table === 'push_subscriptions' && op === 'delete') {
              deletedPushFilters.push({ ...filters });
            }
            return resolve({ data: null, error: null });
          },
        };
        return builder;
      },
    } as unknown as SupabaseClient;
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(
      mockSupabase,
    );

    const res = await logoutPost(
      new Request('http://localhost:3000/api/logout', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://mohasba.example.com',
          cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`,
        },
        body: JSON.stringify({
          push_endpoint: 'https://PUSH.EXAMPLE.COM:443/sub/device-1',
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(deletedPushFilters).toEqual([
      {
        user_id: USER_ID,
        'in:endpoint': [
          'https://PUSH.EXAMPLE.COM:443/sub/device-1',
          'https://push.example.com/sub/device-1',
        ],
      },
    ]);

    const cookies = getSetCookies(res);
    expect(
      cookies.some(
        (c) =>
          c.includes(`${SESSION_COOKIE_NAME}=;`) && c.includes('Max-Age=0'),
      ),
    ).toBe(true);
    expect(
      cookies.some(
        (c) =>
          c.includes(`${GOOGLE_STATE_COOKIE_NAME}=;`) &&
          c.includes('Max-Age=0'),
      ),
    ).toBe(true);
    expect(
      cookies.some(
        (c) =>
          c.includes(`${GOOGLE_PENDING_COOKIE_NAME}=;`) &&
          c.includes('Max-Age=0'),
      ),
    ).toBe(true);
  });
});
