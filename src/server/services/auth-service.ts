import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/domain/auth-rules';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  clearRateLimitBucket,
  constantTimeStringEqual,
  createSessionToken,
  hashRateLimitInput,
  recordRateLimitFailure,
  type AuthenticatedUser,
} from '../access/guard';
import { hashPassword, verifyPassword } from '../access/password';
import type { RuntimeConfig } from '../config';
import { writeAuditLog } from '../observability/logger';

export type AuthServiceResult =
  | {
      ok: true;
      user: AuthUser;
      token: string;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      headers?: Record<string, string>;
    };

export async function registerUser(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  password: string;
  inviteCode: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const { supabase, config, ipHash, username, password, inviteCode, requestId } =
    params;

  const ipBucket = ipHash ? `register:ip:${ipHash}` : null;
  const rateState = await checkRateLimitBucket(supabase, ipBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many registration attempts. Try again shortly.',
      headers: { 'Retry-After': String(rateState.retryAfterSec) },
    };
  }

  if (!config.inviteCode) {
    return {
      ok: false,
      status: 403,
      code: 'REGISTRATION_DISABLED',
      message: 'Account registration is currently disabled.',
    };
  }

  const inviteMatches = await constantTimeStringEqual(
    inviteCode.trim(),
    config.inviteCode,
  );
  if (!inviteMatches) {
    const failure = await recordRateLimitFailure(
      supabase,
      ipBucket,
      RATE_LIMIT_POLICIES.registerIp,
    );
    if (failure.nowLocked) {
      await writeAuditLog(supabase, {
        level: 'WARN',
        category: 'AUTH',
        event_name: 'register_rate_limited',
        request_id: requestId,
        summary: 'Registration temporarily rate-limited after repeated failures.',
        context: {
          ip_hash_prefix: ipHash ? ipHash.slice(0, 12) : null,
          attempts: failure.attempts,
        },
      });
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many registration attempts. Try again shortly.',
        headers: { 'Retry-After': String(failure.retryAfterSec) },
      };
    }
    return {
      ok: false,
      status: 403,
      code: 'INVALID_INVITE_CODE',
      message: 'Invalid invite code.',
    };
  }

  const passwordHash = await hashPassword(password);
  const { data, error } = await supabase.rpc('create_user_with_settings_atomic', {
    p_username: username,
    p_password_hash: passwordHash,
  });

  if (error) {
    throw new Error(`Failed to register user: ${error.message}`);
  }

  const result = data as
    | {
        outcome?: string;
        user?: { id?: string; username?: string; session_version?: number };
      }
    | null
    | undefined;

  if (result?.outcome === 'username_taken') {
    const failure = await recordRateLimitFailure(
      supabase,
      ipBucket,
      RATE_LIMIT_POLICIES.registerIp,
    );
    if (failure.nowLocked) {
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many registration attempts. Try again shortly.',
        headers: { 'Retry-After': String(failure.retryAfterSec) },
      };
    }
    return {
      ok: false,
      status: 409,
      code: 'USERNAME_TAKEN',
      message: 'Username is already taken.',
    };
  }

  if (
    result?.outcome !== 'created' ||
    !result.user?.id ||
    !result.user?.username
  ) {
    throw new Error('Unexpected response from create_user_with_settings_atomic.');
  }

  await clearRateLimitBucket(supabase, ipBucket);

  const createdUser: AuthUser = {
    id: String(result.user.id),
    username: String(result.user.username),
  };
  const sessionVersion = Number(result.user.session_version ?? 1);
  const token = await createSessionToken(config, {
    id: createdUser.id,
    sessionVersion,
  });

  await writeAuditLog(supabase, {
    user_id: createdUser.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'register_succeeded',
    request_id: requestId,
    summary: `Account @${createdUser.username} registered.`,
    context: { has_ip: Boolean(ipHash) },
  });

  return {
    ok: true,
    user: createdUser,
    token,
  };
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
  const ipUserBucket = ipHash ? `login:ip_user:${ipHash}:${userHash}` : null;
  const userBucket = `login:user:${userHash}`;

  const [ipUserRate, ipRate, userRate] = await Promise.all([
    checkRateLimitBucket(supabase, ipUserBucket),
    checkRateLimitBucket(supabase, ipBucket),
    checkRateLimitBucket(supabase, userBucket),
  ]);

  if (ipUserRate.locked || ipRate.locked || userRate.locked) {
    const retryAfterSec = Math.max(
      ipUserRate.retryAfterSec,
      ipRate.retryAfterSec,
      userRate.retryAfterSec,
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
    .select('id, username, password_hash, session_version, is_active')
    .eq('username', username)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed querying user account: ${error.message}`);
  }

  const storedHash =
    userRow && userRow.is_active === true ? String(userRow.password_hash) : null;
  const passwordValid = await verifyPassword(password, storedHash);

  if (!userRow || userRow.is_active !== true || !passwordValid) {
    const [ipUserFail, ipFail, userFail] = await Promise.all([
      recordRateLimitFailure(
        supabase,
        ipUserBucket,
        RATE_LIMIT_POLICIES.loginIpUser,
      ),
      recordRateLimitFailure(supabase, ipBucket, RATE_LIMIT_POLICIES.loginIp),
      recordRateLimitFailure(
        supabase,
        userBucket,
        RATE_LIMIT_POLICIES.loginUser,
      ),
    ]);

    if (ipUserFail.nowLocked || ipFail.nowLocked || userFail.nowLocked) {
      const retryAfterSec = Math.max(
        ipUserFail.retryAfterSec,
        ipFail.retryAfterSec,
        userFail.retryAfterSec,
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
            ipFail.attempts,
            userFail.attempts,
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

  // Clear per-(ip, user) and per-user buckets on success; never clear the shared per-IP bucket
  await Promise.all([
    clearRateLimitBucket(supabase, ipUserBucket),
    clearRateLimitBucket(supabase, userBucket),
  ]);

  const authedUser: AuthUser = {
    id: String(userRow.id),
    username: String(userRow.username),
  };
  const sessionVersion = Number(userRow.session_version ?? 1);
  const token = await createSessionToken(config, {
    id: authedUser.id,
    sessionVersion,
  });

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
  };
}

export async function changeUserPassword(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  currentPassword: string;
  newPassword: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const { supabase, config, user, currentPassword, newPassword, requestId } =
    params;

  const pwBucket = `pwchange:user:${user.id}`;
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
    throw new Error(`Failed loading account for password change: ${fetchErr.message}`);
  }

  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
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

  const newHash = await hashPassword(newPassword);
  const nextSessionVersion = user.sessionVersion + 1;

  // PostgREST-valid Compare-And-Swap on session_version prevents lost updates
  const { data: updated, error: updateErr } = await supabase
    .from('users')
    .update({
      password_hash: newHash,
      session_version: nextSessionVersion,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .eq('session_version', user.sessionVersion)
    .select('session_version')
    .maybeSingle();

  if (updateErr) {
    throw new Error(`Failed updating password: ${updateErr.message}`);
  }

  if (!updated) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session version changed concurrently. Please sign in again.',
    };
  }

  await clearRateLimitBucket(supabase, pwBucket);

  const rotatedVersion = Number(updated.session_version);
  const token = await createSessionToken(config, {
    id: user.id,
    sessionVersion: rotatedVersion,
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'password_changed',
    request_id: requestId,
    summary: `Password changed and other sessions revoked for @${user.username}.`,
    context: { session_version: rotatedVersion },
  });

  return {
    ok: true,
    user: { id: user.id, username: user.username },
    token,
  };
}
