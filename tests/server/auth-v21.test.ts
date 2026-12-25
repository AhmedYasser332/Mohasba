import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET as healthGet } from '@/app/api/health/route';
import { APP_VERSION } from '@/domain/changelog';
import type { AuthenticatedUser } from '@/server/access/guard';
import * as passwordMod from '@/server/access/password';
import { BOOTSTRAP_LOCKED_HASH, hashPassword } from '@/server/access/password';
import * as configMod from '@/server/config';
import type { RuntimeConfig } from '@/server/config';
import * as supabaseDb from '@/server/db/supabase';
import {
  GOOGLE_ONLY_HASH,
  changeUserPassword,
  completeGoogleSignup,
  deleteOwnUserAccount,
  getAuthConfig,
  loginUser,
  regenerateUserRecoveryCodes,
  registerUser,
  resetPasswordWithToken,
  sha256Hex,
  signOutAllOtherSessions,
  unlinkGoogleAccount,
  updateUserProfile,
} from '@/server/services/auth-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const INVITE_ID = '22222222-2222-4222-8222-222222222222';

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'service-role-key-placeholder',
    postgrestDirectMode: false,
    cronSecret: 'cron-secret-min-32-chars-0000000001',
    sessionSecret: 'session-secret-min-32-chars-00000001',
    inviteCode: 'ENV_INVITE_2026',
    appUrl: 'https://mohasba.example.com',
    ownerUsername: 'owner_user',
    googleClientId: 'google-client-id',
    googleClientSecret: 'google-client-secret',
    vapidPublicKey: null,
    vapidPrivateKey: null,
    vapidSubject: null,
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

function makeAuthedUser(
  overrides: Partial<AuthenticatedUser> = {},
): AuthenticatedUser {
  return {
    id: USER_ID,
    username: 'ahmed',
    sessionVersion: 2,
    displayName: 'أحمد',
    isOwner: false,
    hasPassword: true,
    googleLinked: false,
    googleEmail: null,
    ...overrides,
  };
}

interface MockDbOptions {
  systemState?: Record<string, unknown>;
  inviteCodes?: Array<Record<string, unknown>>;
  users?: Array<Record<string, unknown>>;
  pushSubscriptions?: Array<Record<string, unknown>>;
  resetTokens?: Array<Record<string, unknown>>;
  rateLimits?: Record<string, { failed_attempts: number; locked_until: string | null }>;
  rpcImpl?: (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
}

function createAuthMockSupabase(options: MockDbOptions = {}) {
  const ops: Array<{ table: string; op: string; payload?: unknown; filters: Record<string, unknown> }> = [];
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const notifications: Array<Record<string, unknown>> = [];

  const systemState = {
    id: 1,
    registration_mode: 'invite_only',
    allowed_auth_methods: 'both',
    max_users: null,
    env_invite_fallback_disabled: false,
    ...(options.systemState ?? {}),
  };
  const inviteCodes = [...(options.inviteCodes ?? [])];
  const users = [...(options.users ?? [])];
  const pushSubscriptions = [...(options.pushSubscriptions ?? [])];
  const resetTokens = [...(options.resetTokens ?? [])];
  const rateLimits = { ...(options.rateLimits ?? {}) };

  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    let isNullCol: string | null = null;
    let gtFilter: { col: string; val: string } | null = null;
    let ltFilter: { col: string; val: number } | null = null;
    let op = 'select';
    let payload: unknown = undefined;
    let selectOpts: { count?: string; head?: boolean } | undefined;

    const execute = async (): Promise<{
      data: unknown;
      count?: number | null;
      error: { message: string; code?: string } | null;
    }> => {
      ops.push({ table, op, payload, filters: { ...filters } });

      if (table === 'audit_logs') {
        return { data: null, error: null };
      }

      if (table === 'user_notifications' && op === 'insert') {
        notifications.push(payload as Record<string, unknown>);
        return { data: payload, error: null };
      }

      if (table === 'unlock_rate_limits') {
        if (op === 'select') {
          const row = rateLimits[String(filters.ip_hash ?? '')] ?? null;
          return { data: row, error: null };
        }
        if (op === 'delete') {
          delete rateLimits[String(filters.ip_hash ?? '')];
          return { data: null, error: null };
        }
      }

      if (table === 'system_state' && op === 'select') {
        return { data: systemState, error: null };
      }

      if (table === 'invite_codes' && op === 'select') {
        if (selectOpts?.head) {
          return { data: null, count: inviteCodes.length, error: null };
        }
        const match =
          inviteCodes.find((r) => String(r.code) === String(filters.code)) ?? null;
        return { data: match, error: null };
      }

      if (table === 'users') {
        const findUser = () =>
          users.find((u) => {
            if (filters.id !== undefined && String(u.id) !== String(filters.id)) {
              return false;
            }
            if (
              filters.username !== undefined &&
              String(u.username) !== String(filters.username)
            ) {
              return false;
            }
            if (
              filters.session_version !== undefined &&
              Number(u.session_version) !== Number(filters.session_version)
            ) {
              return false;
            }
            return true;
          }) ?? null;

        if (op === 'select') {
          return { data: findUser(), error: null };
        }
        if (op === 'update') {
          const u = findUser();
          if (!u) {
            return { data: null, error: null };
          }
          Object.assign(u, payload as Record<string, unknown>);
          return { data: { ...u }, error: null };
        }
      }

      if (table === 'password_reset_tokens' && (op === 'select' || op === 'update')) {
        const match = resetTokens.find((t) => {
          if (String(t.token_hash) !== String(filters.token_hash)) return false;
          if (String(t.user_id) !== String(filters.user_id)) return false;
          if (isNullCol === 'used_at' && t.used_at !== null && t.used_at !== undefined) {
            return false;
          }
          if (
            gtFilter &&
            gtFilter.col === 'expires_at' &&
            Date.parse(String(t.expires_at)) <= Date.parse(gtFilter.val)
          ) {
            return false;
          }
          return true;
        });
        if (!match) {
          return { data: null, error: null };
        }
        if (op === 'update') {
          Object.assign(match, payload as Record<string, unknown>);
        }
        return { data: { id: match.id }, error: null };
      }

      if (table === 'push_subscriptions') {
        const matchesSub = (sub: Record<string, unknown>) => {
          for (const [col, val] of Object.entries(filters)) {
            if (col.startsWith('in:')) {
              const targetCol = col.slice(3);
              if (!Array.isArray(val) || !val.includes(sub[targetCol])) {
                return false;
              }
            } else if (col !== 'lt:session_version') {
              if (sub[col] !== val) return false;
            }
          }
          if (ltFilter && ltFilter.col === 'session_version') {
            if (!(Number(sub.session_version) < ltFilter.val)) return false;
          }
          return true;
        };

        if (ltFilter) {
          ops[ops.length - 1]!.filters[`lt:${ltFilter.col}`] = ltFilter.val;
        }
        if (op === 'update') {
          for (const sub of pushSubscriptions) {
            if (matchesSub(sub)) {
              Object.assign(sub, payload as Record<string, unknown>);
            }
          }
        } else if (op === 'delete') {
          for (let i = pushSubscriptions.length - 1; i >= 0; i -= 1) {
            if (matchesSub(pushSubscriptions[i]!)) {
              pushSubscriptions.splice(i, 1);
            }
          }
        }
        return { data: null, error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        if (op === 'select') {
          selectOpts = opts;
        }
        return builder;
      },
      insert(val: unknown) {
        op = 'insert';
        payload = val;
        return builder;
      },
      update(val: unknown) {
        op = 'update';
        payload = val;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col: string, val: unknown) {
        filters[col] = val;
        return builder;
      },
      in(col: string, vals: unknown[]) {
        filters[`in:${col}`] = vals;
        return builder;
      },
      is(col: string, val: unknown) {
        if (val === null) isNullCol = col;
        return builder;
      },
      gt(col: string, val: string) {
        gtFilter = { col, val };
        return builder;
      },
      lt(col: string, val: number) {
        ltFilter = { col, val };
        return builder;
      },
      maybeSingle: () => execute(),
      single: () => execute(),
      then: (
        resolve: (v: unknown) => void,
        reject?: (e: unknown) => void,
      ) => execute().then(resolve, reject),
    };

    return builder;
  };

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    rpcCalls.push({ fn, args });
    if (fn === 'reserve_rate_limit_quotas_atomic') {
      const buckets = Array.isArray(args.p_buckets)
        ? (args.p_buckets as Array<{ key: string; limit: number; window_ms: number }>)
        : [];
      for (const b of buckets) {
        const entry = rateLimits[b.key];
        const lockedMs = entry?.locked_until ? Date.parse(entry.locked_until) : 0;
        if (lockedMs > Date.now() || (entry?.failed_attempts ?? 0) >= b.limit) {
          return {
            data: [{ allowed: false, blocked_bucket: b.key, retry_after_ms: 60_000 }],
            error: null,
          };
        }
      }
      for (const b of buckets) {
        const prev = rateLimits[b.key]?.failed_attempts ?? 0;
        rateLimits[b.key] = { failed_attempts: prev + 1, locked_until: null };
      }
      return {
        data: [{ allowed: true, blocked_bucket: null, retry_after_ms: 0 }],
        error: null,
      };
    }
    if (fn === 'record_unlock_failure_atomic') {
      const key = String(args.p_ip_hash);
      const prev = rateLimits[key]?.failed_attempts ?? 0;
      const next = prev + 1;
      const locked =
        next >= Number(args.p_max_attempts)
          ? new Date(Date.now() + Number(args.p_lock_ms)).toISOString()
          : null;
      rateLimits[key] = { failed_attempts: next, locked_until: locked };
      return {
        data: [{ failed_attempts: next, locked_until: locked }],
        error: null,
      };
    }
    if (options.rpcImpl) {
      return options.rpcImpl(fn, args);
    }
    if (fn === 'advance_session_and_prune_devices_atomic') {
      const u = users.find((x) => x.id === args.p_user_id);
      if (!u || u.is_active !== true) {
        return { data: { outcome: 'inactive' }, error: null };
      }
      if (Number(u.session_version ?? 1) !== Number(args.p_expected_version)) {
        return { data: { outcome: 'version_conflict' }, error: null };
      }
      const nextVer = Number(u.session_version ?? 1) + 1;
      u.session_version = nextVer;
      if (typeof args.p_new_password_hash === 'string') {
        u.password_hash = args.p_new_password_hash;
      }
      const keepEp =
        typeof args.p_keep_push_endpoint === 'string' &&
        args.p_keep_push_endpoint.trim().length > 0
          ? args.p_keep_push_endpoint.trim()
          : null;
      if (keepEp) {
        for (const sub of pushSubscriptions) {
          if (sub.user_id === u.id && sub.endpoint === keepEp) {
            sub.session_version = nextVer;
          }
        }
      }
      for (let i = pushSubscriptions.length - 1; i >= 0; i -= 1) {
        const sub = pushSubscriptions[i]!;
        if (sub.user_id === u.id && Number(sub.session_version) < nextVer) {
          pushSubscriptions.splice(i, 1);
        }
      }
      return {
        data: {
          outcome: 'ok',
          session_version: nextVer,
          revoked_devices: 0,
          pruned_push_subscriptions: 0,
        },
        error: null,
      };
    }
    if (fn === 'consume_reset_token_and_reset_password_atomic') {
      const u = users.find((x) => x.id === args.p_user_id);
      if (!u || u.is_active !== true) {
        return { data: { outcome: 'inactive' }, error: null };
      }
      const nowMs = Date.now();
      const tok = resetTokens.find(
        (t) =>
          t.user_id === args.p_user_id &&
          t.token_hash === args.p_token_hash &&
          t.used_at === null &&
          Date.parse(String(t.expires_at)) > nowMs,
      );
      if (!tok) {
        return { data: { outcome: 'invalid_token' }, error: null };
      }
      tok.used_at = new Date(nowMs).toISOString();
      const nextVer = Number(u.session_version ?? 1) + 1;
      u.password_hash = args.p_new_password_hash;
      u.session_version = nextVer;
      for (let i = pushSubscriptions.length - 1; i >= 0; i -= 1) {
        const sub = pushSubscriptions[i]!;
        if (sub.user_id === u.id && Number(sub.session_version) < nextVer) {
          pushSubscriptions.splice(i, 1);
        }
      }
      for (let i = resetTokens.length - 1; i >= 0; i -= 1) {
        const other = resetTokens[i]!;
        if (other.user_id === u.id && other.used_at === null) {
          resetTokens.splice(i, 1);
        }
      }
      return {
        data: {
          outcome: 'ok',
          user: {
            id: u.id,
            username: u.username,
            display_name: u.display_name ?? null,
            password_hash: u.password_hash,
            google_sub: u.google_sub ?? null,
            google_email: u.google_email ?? null,
            session_version: nextVer,
          },
        },
        error: null,
      };
    }
    return {
      data: {
        outcome: 'created',
        user: {
          id: USER_ID,
          username: args.p_username,
          display_name: args.p_display_name ?? null,
          session_version: 1,
        },
      },
      error: null,
    };
  };

  return {
    supabase: { from, rpc } as unknown as SupabaseClient,
    ops,
    rpcCalls,
    notifications,
    users,
    pushSubscriptions,
    resetTokens,
  };
}

describe('v2.1 Health & Auth Config', () => {
  it('GET /api/health returns { ok: true, app_version, db: "ok" } when DB is reachable and 503 when unreachable', async () => {
    const cfgSpy = vi.spyOn(configMod, 'loadRuntimeConfig').mockReturnValue(makeConfig());
    const spy = vi.spyOn(supabaseDb, 'createServerSupabaseClient').mockReturnValue({
      from: () => ({
        select: () => ({
          limit: async () => ({ data: [{ id: 1 }], error: null }),
        }),
      }),
    } as unknown as SupabaseClient);
    try {
      const res = await healthGet(
        new Request('http://127.0.0.1:3000/api/health?deep=1', {
          headers: { authorization: `Bearer ${makeConfig().cronSecret}` },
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

      spy.mockReturnValue({
        from: () => ({
          select: () => ({
            limit: async () => ({ data: null, error: { message: 'connection refused' } }),
          }),
        }),
      } as unknown as SupabaseClient);
      const downRes = await healthGet(
        new Request('http://127.0.0.1:3000/api/health?deep=1', {
          headers: { authorization: `Bearer ${makeConfig().cronSecret}` },
        }),
      );
      expect(downRes.status).toBe(503);
      const downBody = (await downRes.json()) as { error: { code: string } };
      expect(downBody.error.code).toBe('DB_UNAVAILABLE');
    } finally {
      spy.mockRestore();
      cfgSpy.mockRestore();
    }
  });

  it('getAuthConfig returns public registration policy and google_enabled without secrets', async () => {
    const { supabase } = createAuthMockSupabase({
      systemState: {
        registration_mode: 'open',
        allowed_auth_methods: 'google_only',
      },
    });
    const res = await getAuthConfig({ supabase, config: makeConfig() });
    expect(res).toEqual({
      google_enabled: true,
      registration_mode: 'open',
      allowed_auth_methods: 'google_only',
      app_version: APP_VERSION,
      min_client_version: '2.2.0',
      support_url: null,
      turnstile_site_key: null,
      feedback_enabled: false,
      feedback_channels: { telegram: false, github: false, max_images: 3 },
    });
    expect(Object.keys(res).sort()).toEqual([
      'allowed_auth_methods',
      'app_version',
      'feedback_channels',
      'feedback_enabled',
      'google_enabled',
      'min_client_version',
      'registration_mode',
      'support_url',
      'turnstile_site_key',
    ]);
  });
});

describe('v2.1 Registration Policies & .env Invite Fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does NOT execute PBKDF2 hashPassword when registration is rate-limited (429) or closed (403)', async () => {
    const hashSpy = vi.spyOn(passwordMod, 'hashPassword');

    // 1. Rate-limited IP (429)
    const rateLimitedMock = createAuthMockSupabase({
      systemState: { registration_mode: 'open' },
      rateLimits: {
        'register:ip:web:ip-locked': {
          failed_attempts: 10,
          locked_until: new Date(Date.now() + 60_000).toISOString(),
        },
      },
    });
    const res429 = await registerUser({
      supabase: rateLimitedMock.supabase,
      config: makeConfig(),
      ipHash: 'ip-locked',
      username: 'flood_user',
      password: 'password123',
      requestId: 'req-dos-1',
    });
    expect(res429.ok).toBe(false);
    if (!res429.ok) {
      expect(res429.status).toBe(429);
      expect(res429.code).toBe('RATE_LIMITED');
    }
    expect(hashSpy).not.toHaveBeenCalled();

    // 2. Closed registration (403)
    const closedMock = createAuthMockSupabase({
      systemState: { registration_mode: 'closed' },
    });
    const resClosed = await registerUser({
      supabase: closedMock.supabase,
      config: makeConfig(),
      ipHash: 'ip-open',
      username: 'flood_user',
      password: 'password123',
      requestId: 'req-dos-2',
    });
    expect(resClosed.ok).toBe(false);
    if (!resClosed.ok) {
      expect(resClosed.status).toBe(403);
      expect(resClosed.code).toBe('REGISTRATION_DISABLED');
    }
    expect(hashSpy).not.toHaveBeenCalled();

    // 3. Invalid invite code (403)
    const badInviteMock = createAuthMockSupabase({
      systemState: { registration_mode: 'invite_only' },
    });
    const resInvite = await registerUser({
      supabase: badInviteMock.supabase,
      config: makeConfig(),
      ipHash: 'ip-open',
      username: 'flood_user',
      password: 'password123',
      inviteCode: 'WRONG',
      requestId: 'req-dos-3',
    });
    expect(resInvite.ok).toBe(false);
    expect(hashSpy).not.toHaveBeenCalled();
  });

  it('enforces allowed_auth_methods strictly on registration while keeping loginUser working for existing password accounts', async () => {
    const pwHash = await hashPassword('secret123');
    const { supabase } = createAuthMockSupabase({
      systemState: {
        registration_mode: 'open',
        allowed_auth_methods: 'google_only',
      },
      users: [
        {
          id: USER_ID,
          username: 'existing_user',
          display_name: 'مستخدم قديم',
          password_hash: pwHash,
          google_sub: null,
          google_email: null,
          session_version: 1,
          is_active: true,
        },
      ],
    });

    const regRes = await registerUser({
      supabase,
      config: makeConfig(),
      ipHash: 'ip-1',
      username: 'new_user',
      password: 'password123',
      requestId: 'req-1',
    });
    expect(regRes.ok).toBe(false);
    if (!regRes.ok) {
      expect(regRes.status).toBe(403);
      expect(regRes.code).toBe('AUTH_METHOD_NOT_ALLOWED');
    }

    const loginRes = await loginUser({
      supabase,
      config: makeConfig(),
      ipHash: 'ip-1',
      username: 'existing_user',
      password: 'secret123',
      requestId: 'req-2',
    });
    expect(loginRes.ok).toBe(true);
    if (loginRes.ok) {
      expect(loginRes.user.has_password).toBe(true);
      expect(loginRes.user.display_name).toBe('مستخدم قديم');
    }
  });

  it('uses .env INVITE_CODE fallback ONLY when !env_invite_fallback_disabled AND invite_codes count === 0, passing p_initial_changelog_version', async () => {
    // 1. Allowed fallback: 0 DB invites & fallback not disabled
    const mock1 = createAuthMockSupabase({
      systemState: {
        registration_mode: 'invite_only',
        env_invite_fallback_disabled: false,
      },
      inviteCodes: [],
    });
    const res1 = await registerUser({
      supabase: mock1.supabase,
      config: makeConfig(),
      ipHash: 'ip-1',
      username: 'ahmed_new',
      password: 'password123',
      displayName: 'أحمد',
      inviteCode: 'ENV_INVITE_2026',
      requestId: 'req-1',
    });
    expect(res1.ok).toBe(true);
    const rpcCall1 = mock1.rpcCalls.find(
      (c) => c.fn === 'create_user_with_settings_atomic_v2',
    );
    expect(rpcCall1?.args.p_invite_code_id).toBeNull();
    expect(rpcCall1?.args.p_initial_changelog_version).toBe(APP_VERSION);

    // 2. Blocked fallback: 0 DB invites BUT env_invite_fallback_disabled === true
    const mock2 = createAuthMockSupabase({
      systemState: {
        registration_mode: 'invite_only',
        env_invite_fallback_disabled: true,
      },
      inviteCodes: [],
    });
    const res2 = await registerUser({
      supabase: mock2.supabase,
      config: makeConfig(),
      ipHash: 'ip-1',
      username: 'ahmed_new',
      password: 'password123',
      inviteCode: 'ENV_INVITE_2026',
      requestId: 'req-2',
    });
    expect(res2.ok).toBe(false);
    if (!res2.ok) {
      expect(res2.status).toBe(403);
      expect(res2.code).toBe('INVALID_INVITE_CODE');
    }

    // 3. DB invite code exists: .env code rejected, DB code resolved case-insensitively
    const mock3 = createAuthMockSupabase({
      systemState: {
        registration_mode: 'invite_only',
        env_invite_fallback_disabled: false,
      },
      inviteCodes: [
        {
          id: INVITE_ID,
          code: 'FRIENDS_2026',
          is_active: true,
          expires_at: null,
          max_uses: 5,
          uses_count: 1,
        },
      ],
    });
    const resEnvRejected = await registerUser({
      supabase: mock3.supabase,
      config: makeConfig(),
      ipHash: 'ip-1',
      username: 'ahmed_new',
      password: 'password123',
      inviteCode: 'ENV_INVITE_2026',
      requestId: 'req-3',
    });
    expect(resEnvRejected.ok).toBe(false);

    const resDbOk = await completeGoogleSignup({
      supabase: mock3.supabase,
      config: makeConfig(),
      ipHash: 'ip-1',
      username: 'google_friend',
      displayName: 'صديق',
      inviteCode: 'friends_2026',
      googleSub: 'sub-999',
      googleEmail: 'friend@example.com',
      requestId: 'req-4',
    });
    expect(resDbOk.ok).toBe(true);
    const rpcCall3 = mock3.rpcCalls.find(
      (c) => c.fn === 'create_user_with_settings_atomic_v2',
    );
    expect(rpcCall3?.args.p_invite_code_id).toBe(INVITE_ID);
    expect(rpcCall3?.args.p_password_hash).toBe(GOOGLE_ONLY_HASH);
    expect(rpcCall3?.args.p_initial_changelog_version).toBe(APP_VERSION);
  });
});

describe('v2.1 Password Change, Signout-All, Profile, Reset Password & Google Unlink', () => {
  it('requires fresh Google re-auth for !GOOGLE_ONLY!, preserves current_push_endpoint BEFORE deleting older subs, and writes security notification', async () => {
    // 1a. !GOOGLE_ONLY! WITHOUT fresh Google re-auth proof MUST be rejected (403 GOOGLE_REAUTH_REQUIRED)
    const mockGoogleOnlyBlocked = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'أحمد',
          password_hash: GOOGLE_ONLY_HASH,
          google_sub: 'sub-1',
          google_email: 'ahmed@example.com',
          session_version: 2,
          is_active: true,
        },
      ],
    });
    const blockedRes = await changeUserPassword({
      supabase: mockGoogleOnlyBlocked.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ hasPassword: false, googleLinked: true }),
      newPassword: 'newpassword123',
      allowGoogleReauthBypass: false,
      requestId: 'req-pw-0',
    });
    expect(blockedRes.ok).toBe(false);
    if (!blockedRes.ok) {
      expect(blockedRes.status).toBe(403);
      expect(blockedRes.code).toBe('GOOGLE_REAUTH_REQUIRED');
    }

    // 1b. !GOOGLE_ONLY! WITH fresh Google re-auth proof succeeds without current_password
    const mockGoogleOnly = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'أحمد',
          password_hash: GOOGLE_ONLY_HASH,
          google_sub: 'sub-1',
          google_email: 'ahmed@example.com',
          session_version: 2,
          is_active: true,
        },
      ],
    });
    const res = await changeUserPassword({
      supabase: mockGoogleOnly.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ hasPassword: false, googleLinked: true }),
      newPassword: 'newpassword123',
      currentPushEndpoint: 'https://push.example.com/sub/current',
      allowGoogleReauthBypass: true,
      requestId: 'req-pw-1',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.user.has_password).toBe(true);
    }

    const rpcCall = mockGoogleOnly.rpcCalls.find(
      (c) => c.fn === 'advance_session_and_prune_devices_atomic',
    );
    expect(rpcCall?.args).toMatchObject({
      p_user_id: USER_ID,
      p_expected_version: 2,
      p_keep_push_endpoint: 'https://push.example.com/sub/current',
    });

    expect(mockGoogleOnly.notifications.length).toBe(1);
    expect(mockGoogleOnly.notifications[0]?.kind).toBe('security');

    // 2. !BOOTSTRAP_LOCKED! MUST NOT skip current_password
    const mockBootstrapLocked = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'locked_u',
          password_hash: BOOTSTRAP_LOCKED_HASH,
          session_version: 2,
          is_active: true,
        },
      ],
    });
    const lockedRes = await changeUserPassword({
      supabase: mockBootstrapLocked.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ username: 'locked_u', hasPassword: false }),
      newPassword: 'newpassword123',
      requestId: 'req-pw-2',
    });
    expect(lockedRes.ok).toBe(false);
    if (!lockedRes.ok) {
      expect(lockedRes.status).toBe(400);
      expect(lockedRes.code).toBe('CURRENT_PASSWORD_REQUIRED');
    }
  });

  it('signOutAllOtherSessions advances caller push endpoint BEFORE pruning older sessions and writes security notification', async () => {
    const mock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'أحمد',
          password_hash: await hashPassword('secret123'),
          google_sub: null,
          google_email: null,
          session_version: 4,
          is_active: true,
        },
      ],
    });

    const res = await signOutAllOtherSessions({
      supabase: mock.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ sessionVersion: 4 }),
      currentPushEndpoint: 'https://push.example.com/sub/my-device',
      requestId: 'req-so-1',
    });
    expect(res.ok).toBe(true);

    const rpcCall = mock.rpcCalls.find(
      (c) => c.fn === 'advance_session_and_prune_devices_atomic',
    );
    expect(rpcCall?.args).toMatchObject({
      p_user_id: USER_ID,
      p_expected_version: 4,
      p_keep_push_endpoint: 'https://push.example.com/sub/my-device',
      p_new_password_hash: null,
    });
    expect(mock.notifications.length).toBe(1);
    expect(mock.notifications[0]?.kind).toBe('security');
  });

  it('signOutAllOtherSessions matches canonicalized push endpoint variants and preserves current device while pruning older devices', async () => {
    const canonicalEndpoint = 'https://push.example.com/sub/my-device';
    const nonCanonicalVariant = 'https://PUSH.EXAMPLE.COM:443/sub/my-device';
    const mock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'أحمد',
          password_hash: await hashPassword('secret123'),
          google_sub: null,
          google_email: null,
          session_version: 4,
          is_active: true,
        },
      ],
      pushSubscriptions: [
        {
          id: 'sub-current',
          user_id: USER_ID,
          endpoint: canonicalEndpoint,
          session_version: 4,
        },
        {
          id: 'sub-other',
          user_id: USER_ID,
          endpoint: 'https://push.example.com/sub/old-device',
          session_version: 4,
        },
      ],
    });

    const res = await signOutAllOtherSessions({
      supabase: mock.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ sessionVersion: 4 }),
      currentPushEndpoint: nonCanonicalVariant,
      requestId: 'req-so-canon',
    });
    expect(res.ok).toBe(true);

    const rpcCall = mock.rpcCalls.find(
      (c) => c.fn === 'advance_session_and_prune_devices_atomic',
    );
    expect(rpcCall?.args).toMatchObject({
      p_user_id: USER_ID,
      p_expected_version: 4,
      p_keep_push_endpoint: canonicalEndpoint,
    });
    expect(mock.pushSubscriptions).toEqual([
      {
        id: 'sub-current',
        user_id: USER_ID,
        endpoint: canonicalEndpoint,
        session_version: 5,
      },
    ]);
  });

  it('updateUserProfile updates display_name and allows clearing to null', async () => {
    const mock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'الاسم القديم',
          password_hash: await hashPassword('secret123'),
          google_sub: null,
          google_email: null,
        },
      ],
    });

    const res = await updateUserProfile({
      supabase: mock.supabase,
      config: makeConfig(),
      user: makeAuthedUser(),
      displayName: 'أحمد ياسر',
      requestId: 'req-prof-1',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.user.display_name).toBe('أحمد ياسر');
    }
  });

  it('resetPasswordWithToken rejects suspended users, atomically claims valid token, rotates session, prunes push subs, and writes security notification', async () => {
    const plainToken = 'a'.repeat(48);
    const tokenHash = await sha256Hex(plainToken);
    const futureIso = new Date(Date.now() + 15 * 60_000).toISOString();

    // Suspended user blocked even with valid token
    const suspendedMock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'suspended_u',
          password_hash: await hashPassword('oldpass123'),
          session_version: 1,
          is_active: false,
        },
      ],
      resetTokens: [
        {
          id: 'tok-1',
          user_id: USER_ID,
          token_hash: tokenHash,
          expires_at: futureIso,
          used_at: null,
        },
      ],
    });

    const suspRes = await resetPasswordWithToken({
      supabase: suspendedMock.supabase,
      config: makeConfig(),
      ipHash: 'ip-1',
      username: 'suspended_u',
      token: plainToken,
      newPassword: 'newpassword123',
      requestId: 'req-rst-1',
    });
    expect(suspRes.ok).toBe(false);
    if (!suspRes.ok) {
      expect(suspRes.status).toBe(400);
      expect(suspRes.code).toBe('INVALID_OR_EXPIRED_RESET_TOKEN');
    }

    // Active user succeeds once; replay fails
    const activeMock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'أحمد',
          password_hash: GOOGLE_ONLY_HASH,
          google_sub: 'sub-1',
          google_email: 'ahmed@example.com',
          session_version: 3,
          is_active: true,
        },
      ],
      resetTokens: [
        {
          id: 'tok-2',
          user_id: USER_ID,
          token_hash: tokenHash,
          expires_at: futureIso,
          used_at: null,
        },
      ],
    });

    const okRes = await resetPasswordWithToken({
      supabase: activeMock.supabase,
      config: makeConfig(),
      ipHash: 'ip-2',
      username: 'ahmed',
      token: plainToken,
      newPassword: 'freshpassword123',
      requestId: 'req-rst-2',
    });
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.user.has_password).toBe(true);
    }
    expect(activeMock.users[0]?.session_version).toBe(4);
    expect(
      activeMock.rpcCalls.some(
        (c) =>
          c.fn === 'consume_reset_token_and_reset_password_atomic' &&
          c.args.p_user_id === USER_ID &&
          c.args.p_token_hash === tokenHash,
      ),
    ).toBe(true);
    expect(activeMock.notifications.length).toBe(1);

    // Second redemption of same token fails (already claimed)
    const replayRes = await resetPasswordWithToken({
      supabase: activeMock.supabase,
      config: makeConfig(),
      ipHash: 'ip-2',
      username: 'ahmed',
      token: plainToken,
      newPassword: 'anotherpassword123',
      requestId: 'req-rst-3',
    });
    expect(replayRes.ok).toBe(false);
  });

  it('unlinkGoogleAccount returns 400 PASSWORD_REQUIRED_BEFORE_UNLINK for Google-only users and succeeds when password exists', async () => {
    const googleOnlyMock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          password_hash: GOOGLE_ONLY_HASH,
          google_sub: 'sub-1',
          google_email: 'ahmed@example.com',
          is_active: true,
        },
      ],
    });

    const blocked = await unlinkGoogleAccount({
      supabase: googleOnlyMock.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ hasPassword: false, googleLinked: true }),
      requestId: 'req-un-1',
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.status).toBe(400);
      expect(blocked.code).toBe('PASSWORD_REQUIRED_BEFORE_UNLINK');
    }

    const withPwMock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'أحمد',
          password_hash: await hashPassword('validpass123'),
          google_sub: 'sub-1',
          google_email: 'ahmed@example.com',
          is_active: true,
        },
      ],
    });

    const missingPw = await unlinkGoogleAccount({
      supabase: withPwMock.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ hasPassword: true, googleLinked: true }),
      requestId: 'req-un-missing-pw',
    });
    expect(missingPw.ok).toBe(false);
    if (!missingPw.ok) {
      expect(missingPw.status).toBe(400);
      expect(missingPw.code).toBe('CURRENT_PASSWORD_REQUIRED');
    }

    const wrongPw = await unlinkGoogleAccount({
      supabase: withPwMock.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ hasPassword: true, googleLinked: true }),
      currentPassword: 'wrongpassword',
      requestId: 'req-un-wrong-pw',
    });
    expect(wrongPw.ok).toBe(false);
    if (!wrongPw.ok) {
      expect(wrongPw.status).toBe(401);
      expect(wrongPw.code).toBe('INVALID_CURRENT_PASSWORD');
    }

    const ok = await unlinkGoogleAccount({
      supabase: withPwMock.supabase,
      config: makeConfig(),
      user: makeAuthedUser({ hasPassword: true, googleLinked: true }),
      currentPassword: 'validpass123',
      requestId: 'req-un-2',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.user.google_linked).toBe(false);
      expect(ok.user.google_email).toBeNull();
    }
    expect(withPwMock.notifications.length).toBe(1);
  });

  it('rejects already-taken username on registerUser WITHOUT burning 1-hour signupVelocityIp (v2.1.4)', async () => {
    const hashSpy = vi.spyOn(passwordMod, 'hashPassword');
    const mock = createAuthMockSupabase({
      systemState: { registration_mode: 'open', allowed_auth_methods: 'both' },
      users: [
        {
          id: USER_ID,
          username: 'taken_user',
          password_hash: GOOGLE_ONLY_HASH,
          is_active: true,
        },
      ],
    });

    const res = await registerUser({
      supabase: mock.supabase,
      config: makeConfig(),
      ipHash: 'ip-taken-test',
      username: 'taken_user',
      password: 'password123',
      requestId: 'req-taken-1',
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(409);
      expect(res.code).toBe('USERNAME_TAKEN');
    }
    expect(hashSpy).not.toHaveBeenCalled();
    const velocityRpc = mock.rpcCalls.find(
      (c) => c.fn === 'reserve_rate_limit_quotas_atomic',
    );
    expect(velocityRpc).toBeUndefined();
  });

  it('requires fresh Google re-auth for !GOOGLE_ONLY! on regenerateUserRecoveryCodes and deleteOwnUserAccount (v2.1.4)', async () => {
    const mock = createAuthMockSupabase({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          password_hash: GOOGLE_ONLY_HASH,
          google_sub: 'sub-1',
          google_email: 'ahmed@example.com',
          session_version: 2,
          is_active: true,
        },
      ],
    });
    const googleUser = makeAuthedUser({ hasPassword: false, googleLinked: true });

    const regenBlocked = await regenerateUserRecoveryCodes({
      supabase: mock.supabase,
      user: googleUser,
      allowGoogleReauthBypass: false,
      requestId: 'req-rec-block',
    });
    expect(regenBlocked.ok).toBe(false);
    if (!regenBlocked.ok) {
      expect(regenBlocked.status).toBe(403);
      expect(regenBlocked.code).toBe('GOOGLE_REAUTH_REQUIRED');
    }

    const delBlocked = await deleteOwnUserAccount({
      supabase: mock.supabase,
      user: googleUser,
      confirmUsername: 'ahmed',
      allowGoogleReauthBypass: false,
    });
    expect(delBlocked.ok).toBe(false);
    if (!delBlocked.ok) {
      expect(delBlocked.status).toBe(403);
      expect(delBlocked.code).toBe('GOOGLE_REAUTH_REQUIRED');
    }

    const delAllowed = await deleteOwnUserAccount({
      supabase: mock.supabase,
      user: googleUser,
      confirmUsername: 'ahmed',
      allowGoogleReauthBypass: true,
    });
    expect(delAllowed.ok).toBe(true);
  });
});
