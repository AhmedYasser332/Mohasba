import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_VERSION } from '@/domain/changelog';
import {
  buildSignupQuotaBuckets,
  checkRateLimitBucket,
  clearRateLimitBucket,
  getRegisterFailureBucketKey,
  reserveRateLimitQuotas,
} from '../../access/guard';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import { getLiveRuntimeLimits } from '../runtime-policy-cache';
import { buildAuthUserFromRow, loadAuthSystemPolicy } from '../auth-service';
import {
  issueDeviceToken,
  type DevicePlatform,
} from '../auth/device-token-service';
import {
  recordRegisterFailure,
  resolveInviteCodeForRegistration,
} from '../auth/invite-policy';
import {
  PKCE_VERIFIER_REGEX,
  computePkceS256Challenge,
  sha256HexSync,
} from './native-oauth-helpers';

export async function completeNativeGoogleRegister(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  pendingToken: string;
  codeVerifier: string;
  inviteCode: string;
  username: string;
  displayName?: string | null;
  clientVersion?: string | null;
  ipHash: string | null;
  requestId: string;
}): Promise<
  | {
      ok: true;
      data: {
        status: 'authenticated';
        device_token: string;
        device_id: string;
        expires_at: string;
        user: ReturnType<typeof buildAuthUserFromRow>;
      };
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      retryable?: boolean;
      attempts_remaining?: number;
      headers?: Record<string, string>;
    }
> {
  const {
    supabase,
    config,
    pendingToken,
    codeVerifier,
    inviteCode,
    username,
    displayName = null,
    clientVersion,
    ipHash,
    requestId,
  } = params;

  if (!PKCE_VERIFIER_REGEX.test(codeVerifier)) {
    return {
      ok: false,
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Invalid PKCE code_verifier.',
    };
  }

  const ipBucket = getRegisterFailureBucketKey(ipHash, 'web');

  const rateState = await checkRateLimitBucket(supabase, ipBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many registration attempts. Try again shortly.',
      headers: {
        'Retry-After': String(Math.max(1, rateState.retryAfterSec)),
      },
    };
  }

  const policy = await loadAuthSystemPolicy(supabase);

  const invite = await resolveInviteCodeForRegistration({
    supabase,
    config,
    policy,
    inviteCode,
  });

  if (!invite.ok) {
    if (!invite.recordRateLimit) {
      return {
        ok: false,
        status: invite.status,
        code: invite.code,
        message: invite.message,
      };
    }
    const rateLimitErr = await recordRegisterFailure({
      supabase,
      ipBucket,
      ipHash,
      requestId,
    });
    if (rateLimitErr && !rateLimitErr.ok) {
      return {
        ok: false,
        status: rateLimitErr.status,
        code: rateLimitErr.code,
        message: rateLimitErr.message,
        headers: rateLimitErr.headers,
      };
    }
  }

  const pendingHash = sha256HexSync(pendingToken);
  const computedChallenge = computePkceS256Challenge(codeVerifier);

  // Reserve unified Web/Google signup quota BEFORE atomic account provisioning ONLY when
  // this request proves possession of an active, PKCE-matching pending flow and an eligible
  // username. Invalid/unauthenticated pending tokens and taken/reserved usernames fall through
  // to the RPC without burning global/IP web signup slots (and without creating a pre-PKCE oracle).
  if (
    invite.ok &&
    policy.registration_mode !== 'closed' &&
    policy.allowed_auth_methods !== 'password_only'
  ) {
    const { data: pendingFlow, error: pendingFlowErr } = await supabase
      .from('oauth_native_flows')
      .select(
        'id, native_code_challenge, status, consumed_at, expires_at, complete_attempts',
      )
      .eq('pending_token_hash', pendingHash)
      .maybeSingle();

    if (pendingFlowErr) {
      throw new Error(
        `Failed checking native OAuth flow before quota: ${pendingFlowErr.message}`,
      );
    }

    const nowMs = Date.now();
    const expiresAtMs = pendingFlow?.expires_at
      ? Date.parse(String(pendingFlow.expires_at))
      : NaN;
    const isPkceVerifiedPending =
      Boolean(pendingFlow) &&
      pendingFlow?.status === 'awaiting_invite' &&
      pendingFlow?.consumed_at == null &&
      Number.isFinite(expiresAtMs) &&
      expiresAtMs > nowMs &&
      pendingFlow?.native_code_challenge === computedChallenge &&
      Number(pendingFlow?.complete_attempts ?? 0) < 5;

    if (isPkceVerifiedPending) {
      const normalizedUsername = username.trim().toLowerCase();
      const reservedOwner = config.ownerUsername?.trim().toLowerCase() ?? null;
      let canAttemptCreate =
        !reservedOwner || normalizedUsername !== reservedOwner;

      if (canAttemptCreate) {
        const { data: existingUser, error: existingUserErr } = await supabase
          .from('users')
          .select('id')
          .eq('username', normalizedUsername)
          .maybeSingle();
        if (existingUserErr) {
          throw new Error(
            `Failed checking username availability before quota: ${existingUserErr.message}`,
          );
        }
        if (existingUser) {
          canAttemptCreate = false;
        }
      }

      if (canAttemptCreate) {
        const { limits: liveLimits } = await getLiveRuntimeLimits({
          supabase,
          config,
        });
        const quotaRes = await reserveRateLimitQuotas(
          supabase,
          buildSignupQuotaBuckets({
            config,
            ipHash,
            channel: 'web',
            isOpenMode: policy.registration_mode === 'open',
            liveLimits,
          }),
        );
        if (!quotaRes.allowed) {
          return {
            ok: false,
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Too many registration attempts. Try again shortly.',
            headers: {
              'Retry-After': String(Math.max(1, quotaRes.retryAfterSec)),
            },
          };
        }
      }
    }
  }

  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'complete_oauth_native_register_atomic',
    {
      p_pending_token_hash: pendingHash,
      p_computed_challenge: computedChallenge,
      p_username: username,
      p_display_name: displayName,
      p_invite_code_id: invite.ok ? invite.inviteCodeId : null,
      p_initial_changelog_version: APP_VERSION,
      p_used_env_invite_fallback: invite.ok
        ? Boolean(invite.usedEnvInviteFallback)
        : false,
      p_reserved_username: config.ownerUsername?.toLowerCase() ?? null,
    },
  );

  if (rpcErr) {
    throw new Error(`Failed completing native Google registration: ${rpcErr.message}`);
  }

  const res = (rpcData ?? {}) as {
    ok?: boolean;
    error_code?: string;
    retryable?: boolean;
    attempts_remaining?: number;
    user?: {
      id: string;
      username: string;
      display_name: string | null;
      session_version: number;
    };
    google_sub?: string;
    google_email?: string | null;
    device_label?: string;
    platform?: DevicePlatform;
  };

  if (!res.ok || !res.user) {
    const code = res.error_code ?? 'REGISTRATION_FAILED';
    const statusMap: Record<string, number> = {
      username_taken: 409,
      username_reserved: 403,
      google_sub_taken: 409,
      invite_invalid: 403,
      invite_exhausted: 403,
      registration_closed: 403,
      auth_method_not_allowed: 403,
      user_limit_reached: 403,
      PKCE_MISMATCH: 401,
      ATTEMPTS_EXCEEDED: 429,
      INVALID_OR_EXPIRED_PENDING: 401,
    };
    return {
      ok: false,
      status: statusMap[code] ?? 400,
      code: code.toUpperCase(),
      message:
        code === 'username_taken'
          ? 'Username is already taken.'
          : code === 'username_reserved'
            ? 'This username is reserved by server configuration.'
            : code === 'invite_invalid' || code === 'invite_exhausted'
              ? 'Invite code is invalid or exhausted.'
              : 'Unable to complete Google registration.',
      retryable: Boolean(res.retryable),
      attempts_remaining: res.attempts_remaining,
    };
  }

  await clearRateLimitBucket(supabase, ipBucket);

  const issued = await issueDeviceToken({
    supabase,
    userId: res.user.id,
    sessionVersion: Number(res.user.session_version ?? 1),
    deviceLabel: res.device_label ?? 'Native Device',
    platform: res.platform ?? 'web_native_dev',
    clientVersion,
    requestId,
  });

  await writeAuditLog(supabase, {
    user_id: res.user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'native_google_register_succeeded',
    request_id: requestId,
    summary: `Native Google registration succeeded for @${res.user.username}.`,
    context: { device_id: issued.deviceId, platform: res.platform },
  });

  return {
    ok: true,
    data: {
      status: 'authenticated',
      device_token: issued.deviceToken,
      device_id: issued.deviceId,
      expires_at: issued.expiresAt,
      user: buildAuthUserFromRow(
        {
          id: res.user.id,
          username: res.user.username,
          display_name: res.user.display_name,
          password_hash: '!GOOGLE_ONLY!',
          google_sub: res.google_sub ?? null,
          google_email: res.google_email ?? null,
        },
        config,
      ),
    },
  };
}
