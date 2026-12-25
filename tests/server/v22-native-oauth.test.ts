import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from '@/server/access/guard';
import type { RuntimeConfig } from '@/server/config';
import {
  completeNativeGoogleRegister,
  computePkceS256Challenge,
  exchangeNativeGoogleTicket,
  handleNativeGoogleCallback,
  isAllowedNativeRedirectUri,
  sha256HexSync,
  startNativeGoogleOAuth,
} from '@/server/services/oauth/native-oauth-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const PKCE_VERIFIER = 'verifier_abcdefghijklmnopqrstuvwxyz0123456789_ABC';
const PKCE_CHALLENGE = computePkceS256Challenge(PKCE_VERIFIER);

function makeConfig(): RuntimeConfig {
  return {
    supabaseUrl: 'https://test.supabase.co',
    supabaseServiceRoleKey: 'service-role-key',
    postgrestDirectMode: false,
    sessionSecret: 'test-session-secret-with-at-least-32-bytes-len',
    cronSecret: 'test-cron-secret-with-at-least-32-bytes-len',
    inviteCode: 'FRIEND2026',
    ownerUsername: 'owner',
    appUrl: 'https://mohasba.example.com',
    supportUrl: null,
    googleClientId: 'google-client-id.apps.googleusercontent.com',
    googleClientSecret: 'google-client-secret',
    vapidPublicKey: null,
    vapidPrivateKey: null,
    vapidSubject: null,
    minClientVersion: '2.2.0',
    nativeExtraCorsOrigins: [],
    nodeEnv: 'test',
    isProduction: false,
  };
}

function makeNativeBearerUser(
  overrides: Partial<AuthenticatedUser> = {},
): AuthenticatedUser {
  return {
    id: USER_ID,
    username: 'ahmed',
    sessionVersion: 1,
    displayName: 'أحمد',
    isOwner: false,
    hasPassword: false,
    googleLinked: true,
    googleEmail: 'ahmed@gmail.com',
    authMode: 'bearer',
    deviceTokenId: DEVICE_ID,
    reauthVerifiedUntil: null,
    ...overrides,
  };
}

function createOAuthMockDb(opts: {
  users?: Array<Record<string, unknown>>;
  flows?: Array<Record<string, unknown>>;
  completeRpcOutcome?: Record<string, unknown>;
} = {}) {
  const users = [...(opts.users ?? [])];
  const flows = [...(opts.flows ?? [])];
  const deviceUpdates: Array<Record<string, unknown>> = [];
  const userMutations: Array<Record<string, unknown>> = [];

  const from = (table: string) => {
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Record<string, unknown> | null = null;
    const filters: Record<string, unknown> = {};

    const run = async () => {
      if (table === 'unlock_rate_limits' || table === 'audit_logs' || table === 'user_notifications') {
        return { data: null, error: null };
      }
      if (table === 'system_state') {
        return {
          data: {
            registration_mode: 'invite_only',
            allowed_auth_methods: 'both',
            env_invite_fallback_disabled: false,
          },
          error: null,
        };
      }
      if (table === 'invite_codes') {
        return { data: null, count: 0, error: null };
      }
      if (table === 'oauth_native_flows') {
        if (op === 'insert' && payload) {
          const row = { id: `flow-${flows.length + 1}`, ...payload };
          flows.push(row);
          return { data: row, error: null };
        }
        if (op === 'delete') {
          return { data: null, error: null };
        }
        const match = flows.find((f) =>
          Object.entries(filters).every(([k, v]) => f[k] === v),
        );
        if (!match) return { data: null, error: null };
        if (op === 'update' && payload) {
          Object.assign(match, payload);
        }
        return { data: match, error: null };
      }
      if (table === 'users') {
        const match = users.find((u) =>
          Object.entries(filters).every(([k, v]) => u[k] === v),
        );
        if (op === 'update' && payload) {
          userMutations.push({ filters: { ...filters }, payload });
          if (match) Object.assign(match, payload);
        }
        return { data: match ?? null, error: null };
      }
      if (table === 'device_tokens') {
        if (op === 'update' && payload) {
          deviceUpdates.push({ filters: { ...filters }, payload });
        }
        return { data: null, error: null };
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
      delete: () => {
        op = 'delete';
        return builder;
      },
      eq: (k: string, v: unknown) => {
        filters[k] = v;
        return builder;
      },
      is: () => builder,
      lt: () => builder,
      maybeSingle: () => run(),
      single: () => run(),
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
        run().then(res, rej),
    };
    return builder;
  };

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    if (fn === 'reserve_rate_limit_quotas_atomic') {
      return {
        data: [{ allowed: true, blocked_bucket: null, retry_after_ms: 0 }],
        error: null,
      };
    }
    if (fn === 'record_unlock_failure_atomic') {
      return { data: [{ failed_attempts: 1, locked_until: null }], error: null };
    }
    if (fn === 'issue_device_token_atomic') {
      return {
        data: { outcome: 'ok', evicted_count: 0, expires_at: args.p_expires_at },
        error: null,
      };
    }
    if (fn === 'consume_oauth_native_ticket_atomic') {
      const flow = flows.find(
        (f) =>
          f.exchange_ticket_hash === args.p_ticket_hash &&
          f.status === 'ticket_ready',
      );
      if (!flow) {
        return { data: { ok: false, error_code: 'INVALID_OR_EXPIRED_TICKET' }, error: null };
      }
      if (flow.native_code_challenge !== args.p_computed_challenge) {
        flow.status = 'consumed';
        return { data: { ok: false, error_code: 'PKCE_MISMATCH' }, error: null };
      }
      const payload = flow.result_payload as Record<string, unknown>;
      if (
        payload.outcome_hint === 'needs_invite' &&
        (flow.mode === 'login' || flow.mode === 'register')
      ) {
        flow.status = 'awaiting_invite';
        flow.pending_token_hash = args.p_pending_token_hash;
        return {
          data: { ok: true, next_status: 'awaiting_invite', flow, payload },
          error: null,
        };
      }
      flow.status = 'consumed';
      return {
        data: { ok: true, next_status: 'consumed', flow, payload },
        error: null,
      };
    }
    if (fn === 'complete_oauth_native_register_atomic') {
      if (opts.completeRpcOutcome) {
        return { data: opts.completeRpcOutcome, error: null };
      }
      return {
        data: {
          ok: true,
          user: { id: USER_ID, username: args.p_username, display_name: args.p_display_name, session_version: 1 },
          google_sub: 'google-sub-new',
          google_email: 'new@gmail.com',
          device_label: 'Android Phone',
          platform: 'android',
        },
        error: null,
      };
    }
    return { data: null, error: null };
  };

  return {
    supabase: { from, rpc } as unknown as SupabaseClient,
    flows,
    deviceUpdates,
    userMutations,
  };
}

describe('v2.2 Native Google OAuth Allowlist, Callback Handoff & PKCE Exchange', () => {
  it('enforces strict native_redirect_uri allowlist', () => {
    expect(isAllowedNativeRedirectUri('http://127.0.0.1:49152/oauth/callback')).toBe(true);
    expect(isAllowedNativeRedirectUri('mohasba://oauth/callback')).toBe(true);
    expect(isAllowedNativeRedirectUri('http://127.0.0.1:80/oauth/callback')).toBe(false);
    expect(isAllowedNativeRedirectUri('http://localhost:49152/oauth/callback')).toBe(false);
    expect(isAllowedNativeRedirectUri('https://evil.example.com/oauth/callback')).toBe(false);
    expect(isAllowedNativeRedirectUri('mohasba://evil/callback')).toBe(false);
  });

  it('rejects reauth start for password accounts and requires Bearer for link/reauth', async () => {
    const db = createOAuthMockDb();
    const noAuth = await startNativeGoogleOAuth({
      supabase: db.supabase,
      config: makeConfig(),
      mode: 'link',
      nativeRedirectUri: 'mohasba://oauth/callback',
      codeChallenge: PKCE_CHALLENGE,
      deviceLabel: 'Pixel',
      platform: 'android',
      user: null,
      ipHash: 'ip-1',
      requestId: 'req-1',
    });
    expect(noAuth.ok).toBe(false);
    if (!noAuth.ok) expect(noAuth.status).toBe(401);

    const pwReauth = await startNativeGoogleOAuth({
      supabase: db.supabase,
      config: makeConfig(),
      mode: 'reauth',
      nativeRedirectUri: 'mohasba://oauth/callback',
      codeChallenge: PKCE_CHALLENGE,
      deviceLabel: 'Pixel',
      platform: 'android',
      user: makeNativeBearerUser({ hasPassword: true }),
      ipHash: 'ip-1',
      requestId: 'req-2',
    });
    expect(pwReauth.ok).toBe(false);
    if (!pwReauth.ok) expect(pwReauth.code).toBe('REAUTH_NOT_APPLICABLE');
  });

  it('callback performs zero user/device mutations, tightens TTL <= 2m, emits 302 for loopback & zero-JS HTML for Custom Tabs, and burns flow on PKCE mismatch', async () => {
    const db = createOAuthMockDb({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          display_name: 'أحمد',
          password_hash: '!GOOGLE_ONLY!',
          google_sub: 'sub-existing',
          google_email: 'ahmed@gmail.com',
          session_version: 1,
          is_active: true,
        },
      ],
    });
    const config = makeConfig();

    // 1. Start Capacitor Custom Tabs flow
    const started = await startNativeGoogleOAuth({
      supabase: db.supabase,
      config,
      mode: 'login',
      nativeRedirectUri: 'mohasba://oauth/callback',
      codeChallenge: PKCE_CHALLENGE,
      deviceLabel: 'Pixel 9',
      platform: 'android',
      user: null,
      ipHash: 'ip-1',
      requestId: 'req-start',
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const state = new URL(started.authorizeUrl).searchParams.get('state')!;
    expect(state.startsWith('nat_')).toBe(true);

    // 2. Callback with mocked Google token + userinfo exchange
    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'g-access' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          sub: 'sub-existing',
          email: 'ahmed@gmail.com',
          email_verified: true,
          name: 'Ahmed',
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const beforeCb = Date.now();
    const cbRes = await handleNativeGoogleCallback({
      req: new Request(`https://mohasba.example.com/api/auth/google/callback?state=${encodeURIComponent(state)}&code=auth-code`),
      incomingState: state,
      requestId: 'req-cb',
      config,
      supabase: db.supabase,
      fetchImpl: mockFetch,
    });

    expect(cbRes.status).toBe(200);
    expect(cbRes.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(cbRes.headers.get('cache-control')).toBe('no-store');
    const html = await cbRes.text();
    expect(html).not.toContain('<script');
    expect(html).toContain('mohasba://oauth/callback?ticket=');
    expect(db.userMutations.length).toBe(0);
    expect(db.deviceUpdates.length).toBe(0);

    // TTL tightened to <= 2 minutes
    const tightenedExp = Date.parse(String(db.flows[0]!.expires_at));
    expect(tightenedExp - beforeCb).toBeLessThanOrEqual(2 * 60_000 + 2_000);

    const ticketMatch = html.match(/ticket=([A-Za-z0-9_-]+)/);
    expect(ticketMatch).not.toBeNull();
    const ticket = ticketMatch![1]!;

    // 3. Wrong PKCE verifier burns the ticket immediately
    const badPkce = await exchangeNativeGoogleTicket({
      supabase: db.supabase,
      config,
      ticket,
      codeVerifier: 'wrong_verifier_abcdefghijklmnopqrstuvwxyz0123456789',
      callerUser: null,
      ipHash: 'ip-1',
      requestId: 'req-bad-pkce',
    });
    expect(badPkce.ok).toBe(false);
    if (!badPkce.ok) expect(badPkce.code).toBe('PKCE_MISMATCH');
    expect(db.flows[0]!.status).toBe('consumed');

    // 4. Loopback cancel hands off 302 ?error=google_cancelled
    const loopStart = await startNativeGoogleOAuth({
      supabase: db.supabase,
      config,
      mode: 'login',
      nativeRedirectUri: 'http://127.0.0.1:49152/oauth/callback',
      codeChallenge: PKCE_CHALLENGE,
      deviceLabel: 'Windows PC',
      platform: 'desktop_win',
      user: null,
      ipHash: 'ip-1',
      requestId: 'req-loop',
    });
    expect(loopStart.ok).toBe(true);
    if (!loopStart.ok) return;
    const loopState = new URL(loopStart.authorizeUrl).searchParams.get('state')!;
    const cancelRes = await handleNativeGoogleCallback({
      req: new Request(`https://mohasba.example.com/api/auth/google/callback?state=${encodeURIComponent(loopState)}&error=access_denied`),
      incomingState: loopState,
      requestId: 'req-cancel',
      config,
      supabase: db.supabase,
    });
    expect(cancelRes.status).toBe(302);
    expect(cancelRes.headers.get('location')).toBe(
      'http://127.0.0.1:49152/oauth/callback?error=google_cancelled',
    );
  });

  it('stamps device_tokens.reauth_verified_until on reauth exchange and preserves retryable complete errors', async () => {
    const ticket = 'valid_ticket_1234567890abcdef1234567890';
    const db = createOAuthMockDb({
      users: [
        {
          id: USER_ID,
          username: 'ahmed',
          google_sub: 'sub-owner',
          is_active: true,
        },
      ],
      flows: [
        {
          id: 'flow-reauth',
          mode: 'reauth',
          user_id: USER_ID,
          device_token_id: DEVICE_ID,
          native_code_challenge: PKCE_CHALLENGE,
          exchange_ticket_hash: sha256HexSync(ticket),
          status: 'ticket_ready',
          device_label: 'Pixel',
          platform: 'android',
          result_payload: {
            google_sub: 'sub-owner',
            google_email: 'ahmed@gmail.com',
            google_name: 'Ahmed',
            outcome_hint: 'ready',
          },
        },
      ],
      completeRpcOutcome: {
        ok: false,
        error_code: 'username_taken',
        retryable: true,
        attempts_remaining: 4,
      },
    });

    // Missing Bearer rejected before consuming ticket
    const noBearer = await exchangeNativeGoogleTicket({
      supabase: db.supabase,
      config: makeConfig(),
      ticket,
      codeVerifier: PKCE_VERIFIER,
      callerUser: null,
      ipHash: 'ip-1',
      requestId: 'req-no-bearer',
    });
    expect(noBearer.ok).toBe(false);
    expect(db.flows[0]!.status).toBe('ticket_ready');

    // Valid matching Bearer succeeds and stamps reauth_verified_until
    const reauthOk = await exchangeNativeGoogleTicket({
      supabase: db.supabase,
      config: makeConfig(),
      ticket,
      codeVerifier: PKCE_VERIFIER,
      callerUser: makeNativeBearerUser(),
      ipHash: 'ip-1',
      requestId: 'req-reauth-ok',
    });
    expect(reauthOk.ok).toBe(true);
    if (reauthOk.ok) expect(reauthOk.data.status).toBe('reauthenticated');
    expect(db.deviceUpdates.length).toBe(1);

    // Retryable typo on completeNativeGoogleRegister preserves retryable + attempts_remaining
    const retryRes = await completeNativeGoogleRegister({
      supabase: db.supabase,
      config: makeConfig(),
      pendingToken: 'pending_token_1234567890abcdef',
      codeVerifier: PKCE_VERIFIER,
      inviteCode: 'FRIEND2026',
      username: 'taken_name',
      ipHash: 'ip-1',
      requestId: 'req-complete-retry',
    });
    expect(retryRes.ok).toBe(false);
    if (!retryRes.ok) {
      expect(retryRes.status).toBe(409);
      expect(retryRes.retryable).toBe(true);
      expect(retryRes.attempts_remaining).toBe(4);
    }

    // OWNER_USERNAME check is delegated to RPC (no unauthenticated pre-PKCE oracle)
    const oracleDb = createOAuthMockDb({
      completeRpcOutcome: {
        ok: false,
        error_code: 'INVALID_OR_EXPIRED_PENDING',
      },
    });
    const probeOwner = await completeNativeGoogleRegister({
      supabase: oracleDb.supabase,
      config: makeConfig(),
      pendingToken: 'dummy_pending_token_1234567890',
      codeVerifier: PKCE_VERIFIER,
      inviteCode: 'FRIEND2026',
      username: 'owner',
      ipHash: 'ip-1',
      requestId: 'req-no-oracle',
    });
    expect(probeOwner.ok).toBe(false);
    if (!probeOwner.ok) {
      expect(probeOwner.status).toBe(401);
      expect(probeOwner.code).toBe('INVALID_OR_EXPIRED_PENDING');
    }
  });
});
