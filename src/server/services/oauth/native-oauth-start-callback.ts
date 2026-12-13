import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  recordRateLimitFailure,
  type AuthenticatedUser,
} from '../../access/guard';
import { isGoogleOAuthConfigured, type RuntimeConfig } from '../../config';
import { verifyCurrentPasswordForGoogleLink } from '../auth-service';
import type { DevicePlatform } from '../auth/device-token-service';
import { exchangeGoogleCodeForProfile } from './google-oauth-client';
import {
  GOOGLE_AUTH_URL,
  getGoogleRedirectUri,
} from './google-oauth-cookies';
import {
  FLOW_START_TTL_MS,
  NATIVE_OAUTH_STATE_PREFIX,
  PKCE_CHALLENGE_REGEX,
  TICKET_TTL_MS,
  buildNativeHandoffResponse,
  computePkceS256Challenge,
  decryptOAuthVerifier,
  encryptOAuthVerifier,
  isAllowedNativeRedirectUri,
  sha256HexSync,
} from './native-oauth-helpers';

export type NativeOAuthMode = 'login' | 'register' | 'link' | 'reauth';

export async function startNativeGoogleOAuth(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  mode: NativeOAuthMode;
  nativeRedirectUri: string;
  codeChallenge: string;
  deviceLabel: string;
  platform: DevicePlatform;
  user: AuthenticatedUser | null;
  currentPassword?: string;
  ipHash: string | null;
  requestId: string;
}): Promise<
  | { ok: true; authorizeUrl: string }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      headers?: Record<string, string>;
    }
> {
  const {
    supabase,
    config,
    mode,
    nativeRedirectUri,
    codeChallenge,
    deviceLabel,
    platform,
    user,
    currentPassword,
    ipHash,
    requestId,
  } = params;

  if (!isGoogleOAuthConfigured(config) || !config.googleClientId) {
    return {
      ok: false,
      status: 503,
      code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
      message: 'Google Sign-In is not configured on this server.',
    };
  }

  if (!isAllowedNativeRedirectUri(nativeRedirectUri)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_REDIRECT_URI',
      message: 'native_redirect_uri is not on the allowlist.',
    };
  }

  if (!PKCE_CHALLENGE_REGEX.test(codeChallenge)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid PKCE S256 code_challenge.',
    };
  }

  const googleIpBucket = ipHash ? `google:ip:${ipHash}` : null;
  const ipRate = await checkRateLimitBucket(supabase, googleIpBucket);
  if (ipRate.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many Google auth requests. Try again shortly.',
      headers: { 'Retry-After': String(Math.max(1, ipRate.retryAfterSec)) },
    };
  }
  await recordRateLimitFailure(
    supabase,
    googleIpBucket,
    RATE_LIMIT_POLICIES.googleAuthIp,
  );

  if (mode === 'link' || mode === 'reauth') {
    if (!user || user.authMode !== 'bearer' || !user.deviceTokenId) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        message: 'Active native Bearer session is required.',
      };
    }

    if (mode === 'reauth') {
      if (!user.googleLinked || user.hasPassword) {
        return {
          ok: false,
          status: 400,
          code: 'REAUTH_NOT_APPLICABLE',
          message:
            'Google re-authentication is only applicable to Google-only accounts.',
        };
      }
    }

    if (mode === 'link') {
      if (user.googleLinked) {
        return {
          ok: false,
          status: 409,
          code: 'GOOGLE_ALREADY_LINKED',
          message: 'A Google account is already linked to this user.',
        };
      }
      if (user.hasPassword) {
        const pwCheck = await verifyCurrentPasswordForGoogleLink({
          supabase,
          user,
          currentPassword: currentPassword ?? '',
          requestId,
        });
        if (!pwCheck.ok) {
          return {
            ok: false,
            status: pwCheck.status,
            code: pwCheck.code,
            message: pwCheck.message,
            headers:
              typeof pwCheck.retryAfterSec === 'number'
                ? { 'Retry-After': String(Math.max(1, pwCheck.retryAfterSec)) }
                : undefined,
          };
        }
      }
    }
  }

  // Opportunistic prune of expired flows > 1h old
  const pruneCutoff = new Date(Date.now() - 60 * 60_000).toISOString();
  void Promise.resolve(
    supabase.from('oauth_native_flows').delete().lt('expires_at', pruneCutoff),
  ).catch(() => {});

  const state = `${NATIVE_OAUTH_STATE_PREFIX}${randomBytes(24).toString('base64url')}`;
  const stateHash = sha256HexSync(state);
  const googleCodeVerifier = randomBytes(32).toString('base64url');
  const googleCodeChallenge = computePkceS256Challenge(googleCodeVerifier);
  const encryptedVerifier = encryptOAuthVerifier(googleCodeVerifier, config);
  const expiresAt = new Date(Date.now() + FLOW_START_TTL_MS).toISOString();

  const { error: insertErr } = await supabase.from('oauth_native_flows').insert({
    flow_state_hash: stateHash,
    mode,
    user_id: user?.id ?? null,
    device_token_id: user?.deviceTokenId ?? null,
    google_code_verifier_enc: encryptedVerifier,
    native_code_challenge: codeChallenge,
    native_redirect_uri: nativeRedirectUri.trim(),
    device_label: deviceLabel,
    platform,
    status: 'started',
    expires_at: expiresAt,
  });

  if (insertErr) {
    throw new Error(`Failed starting native Google OAuth flow: ${insertErr.message}`);
  }

  const authParams = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: getGoogleRedirectUri(config),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: googleCodeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });

  return {
    ok: true,
    authorizeUrl: `${GOOGLE_AUTH_URL}?${authParams.toString()}`,
  };
}

/**
 * Handles `GET /api/auth/google/callback` for native `nat_*` states.
 * NORMATIVE INVARIANT: NEVER mutates `users` or `device_tokens` here.
 * Stores ONLY verified Google identity `{ google_sub, google_email, google_name, outcome_hint }`,
 * tightens `expires_at = LEAST(expires_at, now() + 2 minutes)`, and hands off the one-time
 * exchange ticket (or safe error code) to the allowlisted `native_redirect_uri`.
 */
export async function handleNativeGoogleCallback(params: {
  req: Request;
  incomingState: string;
  requestId: string;
  config: RuntimeConfig;
  supabase: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const { req, incomingState, requestId, config, supabase, fetchImpl = fetch } =
    params;

  const stateHash = sha256HexSync(incomingState);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const { data: flow, error: flowErr } = await supabase
    .from('oauth_native_flows')
    .select(
      'id, mode, user_id, google_code_verifier_enc, native_redirect_uri, status, expires_at',
    )
    .eq('flow_state_hash', stateHash)
    .maybeSingle();

  if (
    flowErr ||
    !flow ||
    flow.status !== 'started' ||
    Date.parse(String(flow.expires_at)) <= nowMs ||
    !isAllowedNativeRedirectUri(String(flow.native_redirect_uri))
  ) {
    return new Response('Invalid or expired native OAuth state.', {
      status: 400,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Request-Id': requestId,
      },
    });
  }

  const redirectUri = String(flow.native_redirect_uri);
  const failAndConsume = async (safeErrorCode: string): Promise<Response> => {
    await supabase
      .from('oauth_native_flows')
      .update({ status: 'consumed', consumed_at: nowIso })
      .eq('id', flow.id)
      .eq('status', 'started');
    return buildNativeHandoffResponse({
      redirectUri,
      queryParams: { error: safeErrorCode },
      requestId,
      isError: true,
    });
  };

  const callbackUrl = new URL(req.url);
  const oauthError = callbackUrl.searchParams.get('error')?.trim();
  if (oauthError) {
    return failAndConsume('google_cancelled');
  }

  const code = callbackUrl.searchParams.get('code')?.trim() ?? '';
  if (!code) {
    return failAndConsume('google_state_invalid');
  }

  const googleVerifier = decryptOAuthVerifier(
    String(flow.google_code_verifier_enc),
    config,
  );
  if (!googleVerifier) {
    return failAndConsume('google_state_invalid');
  }

  const exchanged = await exchangeGoogleCodeForProfile({
    config,
    code,
    codeVerifier: googleVerifier,
    fetchImpl,
  });
  if (!exchanged.ok) {
    return failAndConsume(exchanged.errorCode);
  }

  const { profile } = exchanged;

  // Read-only outcome hint ONLY (zero mutations to users/device_tokens in callback!)
  let outcomeHint: 'ready' | 'needs_invite' = 'ready';
  if (flow.mode === 'login' || flow.mode === 'register') {
    const { data: existingUser, error: existingErr } = await supabase
      .from('users')
      .select('id')
      .eq('google_sub', profile.sub)
      .maybeSingle();
    if (existingErr) {
      return failAndConsume('google_exchange_failed');
    }
    if (!existingUser) {
      outcomeHint = 'needs_invite';
    }
  }

  const exchangeTicket = randomBytes(32).toString('base64url');
  const ticketHash = sha256HexSync(exchangeTicket);
  const currentExpMs = Date.parse(String(flow.expires_at));
  const tightenedExpIso = new Date(
    Math.min(currentExpMs, nowMs + TICKET_TTL_MS),
  ).toISOString();

  const { data: updatedFlow, error: updateErr } = await supabase
    .from('oauth_native_flows')
    .update({
      status: 'ticket_ready',
      exchange_ticket_hash: ticketHash,
      expires_at: tightenedExpIso,
      result_payload: {
        google_sub: profile.sub,
        google_email: profile.email,
        google_name: profile.name,
        outcome_hint: outcomeHint,
      },
    })
    .eq('id', flow.id)
    .eq('status', 'started')
    .select('id')
    .maybeSingle();

  if (updateErr || !updatedFlow) {
    return failAndConsume('google_exchange_failed');
  }

  return buildNativeHandoffResponse({
    redirectUri,
    queryParams: { ticket: exchangeTicket },
    requestId,
  });
}
