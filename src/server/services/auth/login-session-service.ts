import type { SupabaseClient } from '@supabase/supabase-js';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  clearRateLimitBucket,
  createSessionToken,
  hashRateLimitInput,
  recordRateLimitFailure,
  type AuthenticatedUser,
} from '../../access/guard';
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from '../../access/password';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import {
  GOOGLE_ONLY_HASH,
  buildAuthUserFromRow,
  getPasswordCheckBucketKey,
  writeSecurityNotification,
  type AuthProfileResult,
  type AuthServiceResult,
} from './auth-shared';
import { invalidateBearerCacheForUser } from './device-token-service';

function normalizePushEndpointForKeep(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).href;
  } catch {
    return trimmed;
  }
}

export async function loginUser(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  password: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const { supabase, config, ipHash, username, password, requestId } = params;

  const rateSalt = config.sessionSecret ?? config.cronSecret;
  const userHash = await hashRateLimitInput(username, rateSalt);
  const ipBucket = ipHash ? `login:ip:${ipHash}` : null;
  const userBucket = `login:user:${userHash}`;
  const ipUserBucket = ipHash ? `login:ip_user:${ipHash}:${userHash}` : null;

  const [ipUserRate, userRate, ipRate] = await Promise.all([
    checkRateLimitBucket(supabase, ipUserBucket),
    checkRateLimitBucket(supabase, userBucket),
    checkRateLimitBucket(supabase, ipBucket),
  ]);

  if (ipUserRate.locked || userRate.locked || ipRate.locked) {
    const retryAfterSec = Math.max(
      ipUserRate.retryAfterSec,
      userRate.retryAfterSec,
      ipRate.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many failed login attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const { data: userRow, error } = await supabase
    .from('users')
    .select(
      'id, username, display_name, google_sub, google_email, password_hash, session_version, is_active',
    )
    .eq('username', username)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed querying user account: ${error.message}`);
  }

  const storedHash =
    userRow && userRow.is_active === true ? String(userRow.password_hash) : null;
  const passwordValid = await verifyPassword(password, storedHash);

  if (!userRow || userRow.is_active !== true || !passwordValid) {
    const [ipUserFail, userFail, ipFail] = await Promise.all([
      recordRateLimitFailure(
        supabase,
        ipUserBucket,
        RATE_LIMIT_POLICIES.loginIpUser,
      ),
      recordRateLimitFailure(
        supabase,
        userBucket,
        RATE_LIMIT_POLICIES.loginUser,
      ),
      recordRateLimitFailure(supabase, ipBucket, RATE_LIMIT_POLICIES.loginIp),
    ]);

    if (ipUserFail.nowLocked || userFail.nowLocked || ipFail.nowLocked) {
      const retryAfterSec = Math.max(
        ipUserFail.retryAfterSec,
        userFail.retryAfterSec,
        ipFail.retryAfterSec,
        1,
      );
      await writeAuditLog(supabase, {
        user_id: userRow?.id ? String(userRow.id) : null,
        level: 'WARN',
        category: 'AUTH',
        event_name: 'login_rate_limited',
        request_id: requestId,
        summary: 'Login temporarily rate-limited after consecutive failures.',
        context: {
          ip_hash_prefix: ipHash ? ipHash.slice(0, 12) : null,
          attempts: Math.max(
            ipUserFail.attempts,
            userFail.attempts,
            ipFail.attempts,
          ),
        },
      });
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many failed login attempts. Try again shortly.',
        headers: { 'Retry-After': String(retryAfterSec) },
      };
    }

    return {
      ok: false,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid username or password.',
    };
  }

  await Promise.all([
    clearRateLimitBucket(supabase, ipUserBucket),
    clearRateLimitBucket(supabase, userBucket),
  ]);

  const nowIso = new Date().toISOString();
  const loginUpdates: Record<string, unknown> = { last_seen_at: nowIso };
  if (needsPasswordRehash(storedHash)) {
    try {
      loginUpdates.password_hash = await hashPassword(password);
    } catch {
      // non-fatal
    }
  }

  const authedUser = buildAuthUserFromRow(userRow, config);
  const sessionVersion = Number(userRow.session_version ?? 1);
  const token = await createSessionToken(config, {
    id: authedUser.id,
    sessionVersion,
  });

  try {
    await supabase
      .from('users')
      .update(loginUpdates)
      .eq('id', authedUser.id);
  } catch {
    // ignore best-effort activity update errors
  }

  await writeAuditLog(supabase, {
    user_id: authedUser.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'login_succeeded',
    request_id: requestId,
    summary: `Account @${authedUser.username} signed in.`,
    context: { has_ip: Boolean(ipHash) },
  });

  return {
    ok: true,
    user: authedUser,
    token,
    sessionVersion,
  };
}

export async function changeUserPassword(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  currentPassword?: string;
  newPassword: string;
  currentPushEndpoint?: string | null;
  allowGoogleReauthBypass?: boolean;
  requestId: string;
}): Promise<AuthServiceResult> {
  const {
    supabase,
    config,
    user,
    currentPassword,
    newPassword,
    currentPushEndpoint,
    allowGoogleReauthBypass = false,
    requestId,
  } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many password change attempts. Try again shortly.',
      headers: { 'Retry-After': String(rateState.retryAfterSec) },
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select('password_hash, session_version, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(
      `Failed loading account for password change: ${fetchErr.message}`,
    );
  }

  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
    };
  }

  // Require fresh Google re-auth proof strictly for Google-only accounts (`!hasPassword`).
  // Accounts that have a password MUST always prove `current_password`, preventing stolen
  // 180-day session cookies from bypassing password verification via Google re-auth.
  const isGoogleOnly = String(userRow.password_hash) === GOOGLE_ONLY_HASH;
  const hasFreshGoogleReauth =
    isGoogleOnly && allowGoogleReauthBypass && user.googleLinked;

  if (isGoogleOnly) {
    if (!hasFreshGoogleReauth) {
      return {
        ok: false,
        status: 403,
        code: 'GOOGLE_REAUTH_REQUIRED',
        message:
          'Please confirm your identity with Google before setting a password.',
      };
    }
  } else if (!hasFreshGoogleReauth) {
    if (!currentPassword) {
      return {
        ok: false,
        status: 400,
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Current password is required.',
      };
    }

    const currentValid = await verifyPassword(
      currentPassword,
      String(userRow.password_hash),
    );
    if (!currentValid) {
      const failure = await recordRateLimitFailure(
        supabase,
        pwBucket,
        RATE_LIMIT_POLICIES.pwChangeUser,
      );
      if (failure.nowLocked) {
        await writeAuditLog(supabase, {
          user_id: user.id,
          level: 'WARN',
          category: 'AUTH',
          event_name: 'password_change_rate_limited',
          request_id: requestId,
          summary: 'Password change temporarily rate-limited.',
          context: { attempts: failure.attempts },
        });
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many password change attempts. Try again shortly.',
          headers: { 'Retry-After': String(failure.retryAfterSec) },
        };
      }
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      };
    }
  }

  const newHash = await hashPassword(newPassword);

  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'advance_session_and_prune_devices_atomic',
    {
      p_user_id: user.id,
      p_expected_version: user.sessionVersion,
      p_keep_device_token_id: user.deviceTokenId ?? null,
      p_keep_push_endpoint: normalizePushEndpointForKeep(currentPushEndpoint),
      p_new_password_hash: newHash,
    },
  );

  if (rpcErr) {
    throw new Error(`Failed updating password: ${rpcErr.message}`);
  }

  const rpcRes = (rpcData ?? {}) as {
    outcome?: string;
    session_version?: number;
  };
  if (rpcRes.outcome !== 'ok' || !rpcRes.session_version) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session version changed concurrently. Please sign in again.',
    };
  }

  const rotatedVersion = Number(rpcRes.session_version);
  invalidateBearerCacheForUser(user.id);

  const { data: updated, error: fetchUpdatedErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, session_version',
    )
    .eq('id', user.id)
    .maybeSingle();

  if (fetchUpdatedErr || !updated) {
    throw new Error(
      `Failed loading updated user profile: ${fetchUpdatedErr?.message ?? 'missing row'}`,
    );
  }

  await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', user.id)
    .is('used_at', null);

  await clearRateLimitBucket(supabase, pwBucket);

  const token = await createSessionToken(config, {
    id: user.id,
    sessionVersion: rotatedVersion,
  });

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: isGoogleOnly ? 'تم إنشاء كلمة مرور لحسابك' : 'تم تغيير كلمة المرور',
    body: isGoogleOnly
      ? 'تم إعداد كلمة مرور لحسابك وإنهاء جميع الجلسات الأخرى.'
      : 'تم تحديث كلمة مرور حسابك وإنهاء جميع الجلسات الأخرى بنجاح.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: isGoogleOnly
      ? 'password_set_for_google_account'
      : 'password_changed',
    request_id: requestId,
    summary: `Password updated and other sessions revoked for @${user.username}.`,
    context: {
      session_version: rotatedVersion,
      was_google_only: isGoogleOnly,
      preserved_current_push: Boolean(currentPushEndpoint?.trim()),
      preserved_device_token: Boolean(user.deviceTokenId),
    },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
    token,
    sessionVersion: rotatedVersion,
  };
}

export async function signOutAllOtherSessions(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  currentPushEndpoint?: string | null;
  requestId: string;
}): Promise<AuthServiceResult> {
  const { supabase, config, user, currentPushEndpoint, requestId } = params;

  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'advance_session_and_prune_devices_atomic',
    {
      p_user_id: user.id,
      p_expected_version: user.sessionVersion,
      p_keep_device_token_id: user.deviceTokenId ?? null,
      p_keep_push_endpoint: normalizePushEndpointForKeep(currentPushEndpoint),
      p_new_password_hash: null,
    },
  );

  if (rpcErr) {
    throw new Error(`Failed revoking other sessions: ${rpcErr.message}`);
  }

  const rpcRes = (rpcData ?? {}) as {
    outcome?: string;
    session_version?: number;
  };
  if (rpcRes.outcome !== 'ok' || !rpcRes.session_version) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session version changed concurrently. Please sign in again.',
    };
  }

  const rotatedVersion = Number(rpcRes.session_version);
  invalidateBearerCacheForUser(user.id);

  const { data: updated, error: fetchUpdatedErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, session_version',
    )
    .eq('id', user.id)
    .maybeSingle();

  if (fetchUpdatedErr || !updated) {
    throw new Error(
      `Failed loading updated user profile: ${fetchUpdatedErr?.message ?? 'missing row'}`,
    );
  }

  await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', user.id)
    .is('used_at', null);

  const token = await createSessionToken(config, {
    id: user.id,
    sessionVersion: rotatedVersion,
  });

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: 'تسجيل الخروج من جميع الأجهزة الأخرى',
    body: 'تم إنهاء جميع الجلسات الأخرى بنجاح وإبقاء جهازك الحالي متصلاً.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'signout_all_succeeded',
    request_id: requestId,
    summary: `Revoked all other sessions for @${user.username}.`,
    context: {
      session_version: rotatedVersion,
      preserved_current_push: Boolean(currentPushEndpoint?.trim()),
      preserved_device_token: Boolean(user.deviceTokenId),
    },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
    token,
    sessionVersion: rotatedVersion,
  };
}

export async function updateUserProfile(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  displayName?: string | null;
  patch?: import('@/domain/auth-rules').UserProfilePatchInput;
  requestId: string;
}): Promise<AuthProfileResult> {
  const { supabase, config, user, displayName, patch, requestId } = params;

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (patch) {
    if (patch.display_name !== undefined) updates.display_name = patch.display_name;
    if (patch.birth_year !== undefined) updates.birth_year = patch.birth_year;
    if (patch.gender !== undefined) updates.gender = patch.gender;
    if (patch.telegram_handle !== undefined)
      updates.telegram_handle = patch.telegram_handle;
    if (patch.whatsapp_phone !== undefined)
      updates.whatsapp_phone = patch.whatsapp_phone;
    if (patch.mark_onboarding_completed === true)
      updates.profile_onboarding_completed = true;
  } else if (displayName !== undefined) {
    updates.display_name = displayName;
  }

  const { data: updated, error } = await supabase
    .from('users')
    .update(updates)
    .eq('id', user.id)
    .select(
      'id, username, display_name, birth_year, gender, telegram_handle, whatsapp_phone, profile_onboarding_completed, password_hash, google_sub, google_email',
    )
    .maybeSingle();

  if (error) {
    throw new Error(`Failed updating profile: ${error.message}`);
  }

  if (!updated) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'User account not found.',
    };
  }

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'profile_updated',
    request_id: requestId,
    summary: `Updated profile for @${user.username}.`,
    context: {
      updated_fields: Object.keys(updates).filter((k) => k !== 'updated_at'),
    },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
  };
}
