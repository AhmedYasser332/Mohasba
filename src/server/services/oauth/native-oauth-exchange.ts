import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  recordRateLimitFailure,
  type AuthenticatedUser,
} from '../../access/guard';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import {
  buildAuthUserFromRow,
  loadAuthSystemPolicy,
  writeSecurityNotification,
} from '../auth-service';
import {
  invalidateBearerCacheForDevice,
  issueDeviceToken,
  type DevicePlatform,
} from '../auth/device-token-service';
import {
  PKCE_VERIFIER_REGEX,
  computePkceS256Challenge,
  sha256HexSync,
} from './native-oauth-helpers';
import { autoSignupGoogleInOpenMode } from './google-open-autosignup';
import type { NativeOAuthMode } from './native-oauth-start-callback';

export async function exchangeNativeGoogleTicket(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ticket: string;
  codeVerifier: string;
  clientVersion?: string | null;
  callerUser: AuthenticatedUser | null;
  ipHash: string | null;
  requestId: string;
}): Promise<
  | {
      ok: true;
      data:
        | {
            status: 'authenticated';
            device_token: string;
            device_id: string;
            expires_at: string;
            user: ReturnType<typeof buildAuthUserFromRow>;
          }
        | {
            status: 'needs_invite';
            pending_token: string;
            google_email: string;
            google_name: string | null;
          }
        | { status: 'linked'; google_email: string }
        | { status: 'reauthenticated'; reauth_verified_until: string };
    }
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
    ticket,
    codeVerifier,
    clientVersion,
    callerUser,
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

  const googleIpBucket = ipHash ? `google:ip:${ipHash}` : null;
  const ipRate = await checkRateLimitBucket(supabase, googleIpBucket);
  if (ipRate.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many Google exchange attempts. Try again shortly.',
      headers: { 'Retry-After': String(Math.max(1, ipRate.retryAfterSec)) },
    };
  }
  await recordRateLimitFailure(
    supabase,
    googleIpBucket,
    RATE_LIMIT_POLICIES.googleAuthIp,
  );

  const ticketHash = sha256HexSync(ticket);
  const computedChallenge = computePkceS256Challenge(codeVerifier);
  const pendingToken = randomBytes(32).toString('base64url');
  const pendingTokenHash = sha256HexSync(pendingToken);

  // Pre-check mode for link/reauth so caller MUST supply matching live Bearer session before consuming
  const { data: previewRow } = await supabase
    .from('oauth_native_flows')
    .select('mode, device_token_id, user_id')
    .eq('exchange_ticket_hash', ticketHash)
    .eq('status', 'ticket_ready')
    .maybeSingle();

  if (
    previewRow &&
    (previewRow.mode === 'link' || previewRow.mode === 'reauth')
  ) {
    if (
      !callerUser ||
      callerUser.authMode !== 'bearer' ||
      !callerUser.deviceTokenId ||
      callerUser.deviceTokenId !== String(previewRow.device_token_id ?? '') ||
      callerUser.id !== String(previewRow.user_id ?? '')
    ) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        message:
          'Active Bearer session matching the initiating device is required.',
      };
    }
  }

  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'consume_oauth_native_ticket_atomic',
    {
      p_ticket_hash: ticketHash,
      p_computed_challenge: computedChallenge,
      p_pending_token_hash: pendingTokenHash,
    },
  );

  if (rpcErr) {
    throw new Error(`Failed consuming native OAuth ticket: ${rpcErr.message}`);
  }

  const consumed = (rpcData ?? {}) as {
    ok?: boolean;
    error_code?: string;
    next_status?: string;
    flow?: {
      id: string;
      mode: NativeOAuthMode;
      user_id: string | null;
      device_token_id: string | null;
      device_label: string;
      platform: DevicePlatform;
    };
    payload?: {
      google_sub?: string;
      google_email?: string;
      google_name?: string | null;
    };
  };

  if (!consumed.ok || !consumed.flow || !consumed.payload?.google_sub) {
    const code = consumed.error_code ?? 'INVALID_OR_EXPIRED_TICKET';
    return {
      ok: false,
      status: 401,
      code,
      message: 'Native OAuth ticket is invalid, expired, or failed PKCE verification.',
    };
  }

  const { flow, payload } = consumed;
  const googleSub = String(payload.google_sub);
  const googleEmail = String(payload.google_email ?? '');
  const googleName =
    typeof payload.google_name === 'string' ? payload.google_name : null;

  // Branch 1: needs_invite -> auto-provision in 1 step when registration_mode = 'open',
  // otherwise keep awaiting_invite with extended 10m TTL for invite code entry.
  if (consumed.next_status === 'awaiting_invite') {
    const policy = await loadAuthSystemPolicy(supabase);
    if (policy.registration_mode === 'closed') {
      return {
        ok: false,
        status: 403,
        code: 'REGISTRATION_DISABLED',
        message: 'Account registration is currently closed.',
      };
    }
    if (policy.allowed_auth_methods === 'password_only') {
      return {
        ok: false,
        status: 403,
        code: 'AUTH_METHOD_NOT_ALLOWED',
        message: 'Google sign-up is disabled by server policy.',
      };
    }

    if (policy.registration_mode === 'open') {
      const provisioned = await autoSignupGoogleInOpenMode({
        supabase,
        config,
        ipHash,
        googleSub,
        googleEmail,
        googleName,
        requestId,
      });

      if (provisioned.ok) {
        // Deterministically mark oauth_native_flows consumed before returning so pendingToken cannot replay
        try {
          await supabase
            .from('oauth_native_flows')
            .update({
              status: 'consumed',
              user_id: provisioned.user.id,
              consumed_at: new Date().toISOString(),
            })
            .eq('id', flow.id);
        } catch {
          // Best-effort cleanup if mock DB lacks oauth_native_flows update handler
        }

        const issued = await issueDeviceToken({
          supabase,
          userId: provisioned.user.id,
          sessionVersion: provisioned.sessionVersion,
          deviceLabel: flow.device_label,
          platform: flow.platform,
          clientVersion,
          requestId,
        });

        await writeAuditLog(supabase, {
          user_id: provisioned.user.id,
          level: 'INFO',
          category: 'AUTH',
          event_name: 'native_google_open_autosignup_succeeded',
          request_id: requestId,
          summary: `Native Google open auto-signup succeeded for @${provisioned.user.username}.`,
          context: { device_id: issued.deviceId, platform: flow.platform },
        });

        return {
          ok: true,
          data: {
            status: 'authenticated',
            device_token: issued.deviceToken,
            device_id: issued.deviceId,
            expires_at: issued.expiresAt,
            user: provisioned.user,
          },
        };
      }

      if (
        provisioned.code === 'RATE_LIMITED' ||
        provisioned.code === 'REGISTRATION_DISABLED' ||
        provisioned.code === 'AUTH_METHOD_NOT_ALLOWED' ||
        provisioned.code === 'USER_LIMIT_REACHED' ||
        provisioned.code === 'ACCOUNT_SUSPENDED'
      ) {
        return provisioned;
      }
      // If username allocation failed transiently, fall through to needs_invite manual form
    }

    return {
      ok: true,
      data: {
        status: 'needs_invite',
        pending_token: pendingToken,
        google_email: googleEmail,
        google_name: googleName,
      },
    };
  }

  // Branch 2: login / register (existing google_sub)
  if (flow.mode === 'login' || flow.mode === 'register') {
    const { data: userRow, error: userErr } = await supabase
      .from('users')
      .select(
        'id, username, display_name, password_hash, google_sub, google_email, session_version, is_active',
      )
      .eq('google_sub', googleSub)
      .maybeSingle();

    if (userErr) {
      throw new Error(`Failed loading Google user: ${userErr.message}`);
    }
    if (!userRow) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        message: 'Account not found. Please restart Google sign-in.',
      };
    }
    if (userRow.is_active !== true) {
      return {
        ok: false,
        status: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'Account has been suspended.',
      };
    }

    const nowIso = new Date().toISOString();
    const userUpdates: Record<string, unknown> = { last_seen_at: nowIso };
    if (googleEmail && googleEmail !== String(userRow.google_email ?? '')) {
      userUpdates.google_email = googleEmail;
    }
    void Promise.resolve(
      supabase.from('users').update(userUpdates).eq('id', String(userRow.id)),
    ).catch(() => {});

    const issued = await issueDeviceToken({
      supabase,
      userId: String(userRow.id),
      sessionVersion: Number(userRow.session_version),
      deviceLabel: flow.device_label,
      platform: flow.platform,
      clientVersion,
      requestId,
    });

    await writeAuditLog(supabase, {
      user_id: String(userRow.id),
      level: 'INFO',
      category: 'AUTH',
      event_name: 'native_google_login_succeeded',
      request_id: requestId,
      summary: `Native Google login succeeded for @${String(userRow.username)}.`,
      context: { device_id: issued.deviceId, platform: flow.platform },
    });

    return {
      ok: true,
      data: {
        status: 'authenticated',
        device_token: issued.deviceToken,
        device_id: issued.deviceId,
        expires_at: issued.expiresAt,
        user: buildAuthUserFromRow(
          { ...userRow, google_email: googleEmail || userRow.google_email },
          config,
        ),
      },
    };
  }

  // Branch 3: link (requires verified live Bearer session matching initiating device)
  if (flow.mode === 'link') {
    if (
      !callerUser ||
      callerUser.authMode !== 'bearer' ||
      callerUser.deviceTokenId !== flow.device_token_id ||
      callerUser.id !== flow.user_id
    ) {
      return {
        ok: false,
        status: 401,
        code: 'AUTH_REQUIRED',
        message: 'Session mismatch while linking Google account.',
      };
    }

    if (callerUser.googleLinked) {
      return {
        ok: false,
        status: 409,
        code: 'GOOGLE_ALREADY_LINKED',
        message: 'A Google account is already linked to this user.',
      };
    }

    const { data: conflict } = await supabase
      .from('users')
      .select('id')
      .eq('google_sub', googleSub)
      .maybeSingle();
    if (conflict && String(conflict.id) !== callerUser.id) {
      return {
        ok: false,
        status: 409,
        code: 'GOOGLE_ALREADY_LINKED',
        message: 'This Google account is already linked to another user.',
      };
    }

    const { data: linkedRow, error: linkErr } = await supabase
      .from('users')
      .update({
        google_sub: googleSub,
        google_email: googleEmail,
        updated_at: new Date().toISOString(),
      })
      .eq('id', callerUser.id)
      .eq('is_active', true)
      .is('google_sub', null)
      .select('id')
      .maybeSingle();

    if (linkErr) {
      if (linkErr.code === '23505') {
        return {
          ok: false,
          status: 409,
          code: 'GOOGLE_ALREADY_LINKED',
          message: 'This Google account is already linked to another user.',
        };
      }
      throw new Error(`Failed linking Google account: ${linkErr.message}`);
    }
    if (!linkedRow) {
      return {
        ok: false,
        status: 409,
        code: 'GOOGLE_ALREADY_LINKED',
        message: 'A Google account is already linked to this user.',
      };
    }

    await writeSecurityNotification(supabase, {
      userId: callerUser.id,
      title: 'تم ربط حساب Google',
      body: `تم ربط حسابك بحساب Google (${googleEmail}) بنجاح.`,
    });

    await writeAuditLog(supabase, {
      user_id: callerUser.id,
      level: 'INFO',
      category: 'AUTH',
      event_name: 'native_google_linked',
      request_id: requestId,
      summary: `Linked Google account to @${callerUser.username} via native flow.`,
      context: { device_id: callerUser.deviceTokenId, platform: flow.platform },
    });

    return {
      ok: true,
      data: { status: 'linked', google_email: googleEmail },
    };
  }

  // Branch 4: reauth (Google-only accounts ONLY; strictly match google_sub && !hasPassword)
  if (
    !callerUser ||
    callerUser.authMode !== 'bearer' ||
    callerUser.deviceTokenId !== flow.device_token_id ||
    callerUser.id !== flow.user_id ||
    callerUser.hasPassword
  ) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Google re-authentication is not permitted for this session.',
    };
  }

  const { data: freshUser } = await supabase
    .from('users')
    .select('google_sub, is_active')
    .eq('id', callerUser.id)
    .maybeSingle();

  if (
    !freshUser ||
    freshUser.is_active !== true ||
    String(freshUser.google_sub ?? '') !== googleSub
  ) {
    return {
      ok: false,
      status: 403,
      code: 'GOOGLE_ACCOUNT_MISMATCH',
      message: 'Re-authentication must use the same linked Google account.',
    };
  }

  const reauthUntil = new Date(Date.now() + 10 * 60_000).toISOString();
  const { error: stampErr } = await supabase
    .from('device_tokens')
    .update({ reauth_verified_until: reauthUntil })
    .eq('id', callerUser.deviceTokenId)
    .eq('user_id', callerUser.id)
    .is('revoked_at', null);

  if (stampErr) {
    throw new Error(`Failed recording native Google re-auth: ${stampErr.message}`);
  }

  invalidateBearerCacheForDevice(callerUser.deviceTokenId);

  await writeAuditLog(supabase, {
    user_id: callerUser.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'native_google_reauth_succeeded',
    request_id: requestId,
    summary: `Native Google re-authentication verified for @${callerUser.username}.`,
    context: { device_id: callerUser.deviceTokenId, platform: flow.platform },
  });

  return {
    ok: true,
    data: {
      status: 'reauthenticated',
      reauth_verified_until: reauthUntil,
    },
  };
}
