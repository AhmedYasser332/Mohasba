import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_VERSION } from '@/domain/changelog';
import { GET as healthGet } from '@/app/api/health/route';
import { proxy } from '@/proxy';
import {
  SESSION_COOKIE_NAME,
  createSessionToken,
  guardAppRequest,
} from '@/server/access/guard';
import * as configMod from '@/server/config';
import * as supabaseDb from '@/server/db/supabase';
import { jsonOk } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import {
  applyNativeCorsHeaders,
  resolveAllowedNativeOrigin,
} from '@/server/security/cors';
import {
  DEVICE_TOKEN_PREFIX,
  hashDeviceTokenSecret,
} from '@/server/services/auth/device-token-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const RAW_SECRET = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
const VALID_BEARER = `${DEVICE_TOKEN_PREFIX}${DEVICE_ID}.${RAW_SECRET}`;

function makeConfig(overrides: Partial<configMod.RuntimeConfig> = {}): configMod.RuntimeConfig {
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
    minClientVersion: '2.2.0',
    nativeExtraCorsOrigins: [],
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

function makeDualAuthSupabase(opts: {
  deviceRow?: Record<string, unknown> | null;
  userRow?: Record<string, unknown> | null;
} = {}): SupabaseClient {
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
    id: DEVICE_ID,
    user_id: USER_ID,
    token_hash: hashDeviceTokenSecret(RAW_SECRET),
    session_version: 2,
    client_version: '2.2.0',
    last_used_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    reauth_verified_until: null,
    revoked_at: null,
    users: opts.userRow === undefined ? defaultUser : opts.userRow,
  };

  return {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'device_tokens') {
              return {
                data: opts.deviceRow === undefined ? defaultDevice : opts.deviceRow,
                error: null,
              };
            }
            if (table === 'users') {
              return {
                data: opts.userRow === undefined ? defaultUser : opts.userRow,
                error: null,
              };
            }
            return { data: null, error: null };
          },
        }),
      }),
      update: () => ({
        eq: async () => ({ data: null, error: null }),
      }),
    }),
  } as unknown as SupabaseClient;
}

describe('v2.2 CORS Policy & Next.js 16 proxy.ts', () => {
  it('echoes allowlisted native origins, rejects evil/dev-in-prod origins, and never emits Allow-Credentials', () => {
    expect(resolveAllowedNativeOrigin('tauri://localhost', { isProduction: true })).toBe(
      'tauri://localhost',
    );
    expect(resolveAllowedNativeOrigin('https://localhost', { isProduction: true })).toBe(
      'https://localhost',
    );
    expect(resolveAllowedNativeOrigin('capacitor://localhost', { isProduction: true })).toBe(
      'capacitor://localhost',
    );
    expect(resolveAllowedNativeOrigin('http://localhost:5173', { isProduction: false })).toBe(
      'http://localhost:5173',
    );
    expect(resolveAllowedNativeOrigin('http://localhost:5173', { isProduction: true })).toBeNull();
    expect(resolveAllowedNativeOrigin('https://evil.example.com', { isProduction: false })).toBeNull();

    const headers = new Headers({ 'access-control-allow-credentials': 'true' });
    applyNativeCorsHeaders(headers, 'tauri://localhost', true);
    expect(headers.get('access-control-allow-origin')).toBe('tauri://localhost');
    expect(headers.get('access-control-allow-credentials')).toBeNull();
    expect(headers.get('vary')).toContain('Origin');
    expect(headers.get('access-control-allow-headers')).toContain('X-Mohasba-Client-Version');
  });

  it('proxy() handles OPTIONS 204 preflight cleanly for allowlisted origins without credentials', () => {
    const req = new NextRequest('https://mohasba.example.com/api/bootstrap', {
      method: 'OPTIONS',
      headers: { origin: 'https://tauri.localhost' },
    });
    const res = proxy(req);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://tauri.localhost');
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    expect(res.headers.get('vary')).toContain('Origin');
  });
});

describe('v2.2 Dual-Mode Auth Isolation & Centralized 426 Guard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('authenticates valid Bearer device token, bypasses Cookie CSRF, and strips Set-Cookie', async () => {
    const config = makeConfig();
    const supabase = makeDualAuthSupabase();
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(config);
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(supabase);

    const req = new Request('https://mohasba.example.com/api/settings', {
      method: 'PATCH',
      headers: {
        origin: 'tauri://localhost',
        authorization: `Bearer ${VALID_BEARER}`,
        'content-type': 'application/json',
        'x-mohasba-client-version': '2.2.0',
      },
      body: JSON.stringify({}),
    });

    const res = await handleAppRoute(
      req,
      {
        route: '/api/settings',
        requireAuth: true,
        requireCsrf: true,
        requireJsonContentType: true,
      },
      async ({ requestId, user }) => {
        expect(user?.authMode).toBe('bearer');
        expect(user?.deviceTokenId).toBe(DEVICE_ID);
        return jsonOk(
          { ok: true },
          { requestId, headers: { 'Set-Cookie': 'mohasba_session=should_be_stripped' } },
        );
      },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('x-mohasba-min-client-version')).toBe('2.2.0');
  });

  it('fails closed (401) on malformed or revoked Bearer even if a valid Web session cookie is present', async () => {
    const config = makeConfig();
    const validCookieToken = await createSessionToken(config, {
      id: USER_ID,
      sessionVersion: 2,
    });
    const supabase = makeDualAuthSupabase({
      deviceRow: {
        id: DEVICE_ID,
        user_id: USER_ID,
        token_hash: hashDeviceTokenSecret(RAW_SECRET),
        session_version: 2,
        last_used_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        revoked_at: new Date().toISOString(),
        users: {
          id: USER_ID,
          username: 'ahmed',
          session_version: 2,
          is_active: true,
          display_name: 'أحمد',
          google_sub: null,
          google_email: null,
          password_hash: 'pbkdf2_sha256$600000$aa$bb',
          last_seen_at: null,
        },
      },
    });

    const req = new Request('https://mohasba.example.com/api/bootstrap', {
      method: 'GET',
      headers: {
        authorization: `Bearer ${VALID_BEARER}`,
        cookie: `${SESSION_COOKIE_NAME}=${validCookieToken}`,
      },
    });

    const guard = await guardAppRequest(req, config, supabase, 'req-fail-closed', {
      requireAuth: true,
      requireCsrf: false,
    });
    expect(guard.ok).toBe(false);
    if (!guard.ok) {
      expect(guard.response.status).toBe(401);
      expect(guard.code).toBe('SESSION_REVOKED');
    }
  });

  it('rejects cross-origin Cookie auth when no Authorization header is sent', async () => {
    const config = makeConfig();
    const validCookieToken = await createSessionToken(config, {
      id: USER_ID,
      sessionVersion: 2,
    });
    const supabase = makeDualAuthSupabase();

    const req = new Request('https://mohasba.example.com/api/bootstrap', {
      method: 'GET',
      headers: {
        origin: 'tauri://localhost',
        cookie: `${SESSION_COOKIE_NAME}=${validCookieToken}`,
      },
    });

    const guard = await guardAppRequest(req, config, supabase, 'req-xorigin-cookie', {
      requireAuth: true,
      requireCsrf: false,
    });
    expect(guard.ok).toBe(false);
    if (!guard.ok) {
      expect(guard.response.status).toBe(401);
    }
  });

  it('never lets an unverified Authorization header bypass CSRF on public routes, fails closed on whitespace Authorization, and enforces 415 Content-Type when requireCsrf is false', async () => {
    const config = makeConfig();
    const supabase = makeDualAuthSupabase();

    // 1. Bogus Bearer on requireAuth:false, requireCsrf:true MUST reject (no CSRF bypass)
    const bogusBypass = await guardAppRequest(
      new Request('https://mohasba.example.com/api/auth/login', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example.com',
          authorization: 'Bearer fake',
          'content-type': 'application/json',
        },
        body: '{}',
      }),
      config,
      supabase,
      'req-csrf-bypass',
      { requireAuth: false, requireCsrf: true, requireJsonContentType: true },
    );
    expect(bogusBypass.ok).toBe(false);
    if (!bogusBypass.ok) expect(bogusBypass.response.status).toBe(401);

    // 2. Whitespace-only Authorization header fails closed 401 (never falls back to cookie)
    const emptyAuth = await guardAppRequest(
      new Request('https://mohasba.example.com/api/bootstrap', {
        method: 'GET',
        headers: { authorization: '   ' },
      }),
      config,
      supabase,
      'req-empty-auth',
      { requireAuth: true, requireCsrf: false },
    );
    expect(emptyAuth.ok).toBe(false);
    if (!emptyAuth.ok) expect(emptyAuth.response.status).toBe(401);

    // 3. requireAuth:false, requireCsrf:false, requireJsonContentType:true enforces 415
    const badCt = await guardAppRequest(
      new Request('https://mohasba.example.com/api/auth/native/login', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      }),
      config,
      supabase,
      'req-bad-ct',
      { requireAuth: false, requireCsrf: false, requireJsonContentType: true },
    );
    expect(badCt.ok).toBe(false);
    if (!badCt.ok) expect(badCt.response.status).toBe(415);
  });

  it('enforces centralized 426 CLIENT_UPDATE_REQUIRED on mutating routes while allowing GET and allowOutdatedClient opt-out', async () => {
    const config = makeConfig({ minClientVersion: '2.2.0' });
    const supabase = makeDualAuthSupabase();
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(config);
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue(supabase);

    const postOutdated = await handleAppRoute(
      new Request('https://mohasba.example.com/api/sync', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'content-type': 'application/json',
          'x-mohasba-client-version': '2.1.9',
        },
        body: JSON.stringify({}),
      }),
      { route: '/api/sync', requireAuth: true, requireCsrf: true, requireJsonContentType: true },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(postOutdated.status).toBe(426);
    const body426 = (await postOutdated.json()) as {
      error: { code: string; details: { min_client_version: string } };
    };
    expect(body426.error.code).toBe('CLIENT_UPDATE_REQUIRED');
    expect(body426.error.details.min_client_version).toBe('2.2.0');

    // GET remains allowed even when outdated (so user can inspect/export data)
    const getOutdated = await handleAppRoute(
      new Request('https://mohasba.example.com/api/export', {
        method: 'GET',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'x-mohasba-client-version': '2.1.9',
        },
      }),
      { route: '/api/export', requireAuth: true, requireCsrf: false },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(getOutdated.status).toBe(200);

    // allowOutdatedClient opt-out (e.g. logout / device revoke) remains allowed
    const logoutOutdated = await handleAppRoute(
      new Request('https://mohasba.example.com/api/auth/native/logout', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${VALID_BEARER}`,
          'x-mohasba-client-version': '2.1.9',
        },
      }),
      {
        route: '/api/auth/native/logout',
        requireAuth: true,
        requireCsrf: false,
        allowOutdatedClient: true,
      },
      async ({ requestId }) => jsonOk({ ok: true }, { requestId }),
    );
    expect(logoutOutdated.status).toBe(200);
  });

  it('preserves Authorization: Bearer <CRON_SECRET> on GET /api/health?deep=1', async () => {
    const config = makeConfig();
    vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(config);
    vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue({
      from: () => ({
        select: () => ({
          limit: async () => ({ data: [{ id: 1 }], error: null }),
        }),
      }),
    } as unknown as SupabaseClient);

    const res = await healthGet(
      new Request('https://mohasba.example.com/api/health?deep=1', {
        headers: { authorization: `Bearer ${config.cronSecret}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      app_version: string;
      min_client_version: string;
      db: string;
    };
    expect(body).toEqual({
      ok: true,
      app_version: APP_VERSION,
      min_client_version: '2.2.0',
      db: 'ok',
    });
  });
});
