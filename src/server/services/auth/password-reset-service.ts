import type { SupabaseClient } from '@supabase/supabase-js';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  clearRateLimitBucket,
  createSessionToken,
  hashRateLimitInput,
  recordRateLimitFailure,
} from '../../access/guard';
import { hashPassword } from '../../access/password';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import {
  hashRecoveryCode,
  isValidRecoveryCodeFormat,
} from '../recovery-codes';
import {
  buildAuthUserFromRow,
  sha256Hex,
  writeSecurityNotification,
  type AuthServiceResult,
} from './auth-shared';
import { invalidateBearerCacheForUser } from './device-token-service';

export async function resetPasswordWithToken(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  token: string;
  newPassword: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const {
    supabase,
    config,
    ipHash,
    username,
    token,
    newPassword,
    requestId,
  } = params;

  const rateSalt = config.sessionSecret ?? config.cronSecret;
  const userHash = await hashRateLimitInput(username, rateSalt);
  const ipBucket = ipHash ? `reset:ip:${ipHash}` : null;
  const userBucket = `reset:user:${userHash}`;
  const ipUserBucket = ipHash ? `reset:ip_user:${ipHash}:${userHash}` : null;

  const [ipRate, userRate, ipUserRate] = await Promise.all([
    checkRateLimitBucket(supabase, ipBucket),
    checkRateLimitBucket(supabase, userBucket),
    checkRateLimitBucket(supabase, ipUserBucket),
  ]);

  if (ipRate.locked || userRate.locked || ipUserRate.locked) {
    const retryAfterSec = Math.max(
      ipRate.retryAfterSec,
      userRate.retryAfterSec,
      ipUserRate.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many password reset attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const recordResetFailures = async (): Promise<AuthServiceResult> => {
    const [ipFail, userFail, ipUserFail] = await Promise.all([
      recordRateLimitFailure(supabase, ipBucket, RATE_LIMIT_POLICIES.resetIp),
      recordRateLimitFailure(
        supabase,
        userBucket,
        RATE_LIMIT_POLICIES.resetUser,
      ),
      recordRateLimitFailure(
        supabase,
        ipUserBucket,
        RATE_LIMIT_POLICIES.resetIpUser,
      ),
    ]);
    if (ipFail.nowLocked || userFail.nowLocked || ipUserFail.nowLocked) {
      const retryAfterSec = Math.max(
        ipFail.retryAfterSec,
        userFail.retryAfterSec,
        ipUserFail.retryAfterSec,
        1,
      );
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many password reset attempts. Try again shortly.',
        headers: { 'Retry-After': String(retryAfterSec) },
      };
    }
    return {
      ok: false,
      status: 400,
      code: 'INVALID_OR_EXPIRED_RESET_TOKEN',
      message: 'Reset link is invalid, expired, or has already been used.',
    };
  };

  const { data: userRow, error: userErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, session_version, is_active',
    )
    .eq('username', username)
    .maybeSingle();

  if (userErr) {
    throw new Error(
      `Failed loading user for password reset: ${userErr.message}`,
    );
  }

  if (!userRow || userRow.is_active !== true) {
    return recordResetFailures();
  }

  const tokenHash = await sha256Hex(token.trim());
  const nowIso = new Date().toISOString();

  // Verify token exists & is unused/unexpired BEFORE running 600k PBKDF2 so bogus
  // tokens cannot cause CPU amplification or username-enumeration timing oracles.
  const { data: candidateToken, error: precheckErr } = await supabase
    .from('password_reset_tokens')
    .select('id')
    .eq('token_hash', tokenHash)
    .eq('user_id', userRow.id)
    .is('used_at', null)
    .gt('expires_at', nowIso)
    .maybeSingle();

  if (precheckErr) {
    throw new Error(`Failed checking reset token: ${precheckErr.message}`);
  }

  if (!candidateToken) {
    return recordResetFailures();
  }

  // Pre-hash password BEFORE claiming the single-use token so hashing errors
  // cannot burn the user's reset link prematurely (DB-12).
  const newHash = await hashPassword(newPassword);

  // Atomically claim token, rotate password + session_version, prune stale push
  // subscriptions, and invalidate any other pending reset tokens in ONE transaction.
  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'consume_reset_token_and_reset_password_atomic',
    {
      p_user_id: userRow.id,
      p_token_hash: tokenHash,
      p_new_password_hash: newHash,
    },
  );

  if (rpcErr) {
    throw new Error(`Failed resetting password with token: ${rpcErr.message}`);
  }

  const outcome = (rpcData as { outcome?: string } | null)?.outcome;
  if (outcome !== 'ok') {
    return recordResetFailures();
  }

  const rpcResult = rpcData as {
    outcome: 'ok';
    user: {
      id: string;
      username: string;
      display_name?: string | null;
      password_hash: string;
      google_sub?: string | null;
      google_email?: string | null;
      session_version: number;
    };
  };

  const updatedRow = rpcResult.user;
  const rotatedVersion = Number(updatedRow.session_version);
  invalidateBearerCacheForUser(String(userRow.id));

  await Promise.all([
    clearRateLimitBucket(supabase, userBucket),
    clearRateLimitBucket(supabase, ipUserBucket),
  ]);

  const sessionToken = await createSessionToken(config, {
    id: String(userRow.id),
    sessionVersion: rotatedVersion,
  });

  await writeSecurityNotification(supabase, {
    userId: String(userRow.id),
    title: 'تم إعادة تعيين كلمة المرور',
    body: 'تم تحديث كلمة المرور باستخدام رابط إعادة التعيين وإنهاء جميع الجلسات السابقة.',
  });

  await writeAuditLog(supabase, {
    user_id: String(userRow.id),
    level: 'INFO',
    category: 'AUTH',
    event_name: 'password_reset_completed',
    request_id: requestId,
    summary: `Password reset completed for @${String(userRow.username)}.`,
    context: { session_version: rotatedVersion },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updatedRow, config),
    token: sessionToken,
    sessionVersion: rotatedVersion,
  };
}

export async function resetPasswordWithRecoveryCode(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  recoveryCode: string;
  newPassword: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const {
    supabase,
    config,
    ipHash,
    username,
    recoveryCode,
    newPassword,
    requestId,
  } = params;

  const rateSalt = config.sessionSecret ?? config.cronSecret;
  const userHash = await hashRateLimitInput(username, rateSalt);
  const ipBucket = ipHash ? `reset:ip:${ipHash}` : null;
  const userBucket = `reset:user:${userHash}`;
  const ipUserBucket = ipHash ? `reset:ip_user:${ipHash}:${userHash}` : null;

  const [ipRate, userRate, ipUserRate] = await Promise.all([
    checkRateLimitBucket(supabase, ipBucket),
    checkRateLimitBucket(supabase, userBucket),
    checkRateLimitBucket(supabase, ipUserBucket),
  ]);

  if (ipRate.locked || userRate.locked || ipUserRate.locked) {
    const retryAfterSec = Math.max(
      ipRate.retryAfterSec,
      userRate.retryAfterSec,
      ipUserRate.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many password reset attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const recordResetFailure = async (): Promise<AuthServiceResult> => {
    const [ipFail, userFail, ipUserFail] = await Promise.all([
      recordRateLimitFailure(supabase, ipBucket, RATE_LIMIT_POLICIES.resetIp),
      recordRateLimitFailure(
        supabase,
        userBucket,
        RATE_LIMIT_POLICIES.resetUser,
      ),
      recordRateLimitFailure(
        supabase,
        ipUserBucket,
        RATE_LIMIT_POLICIES.resetIpUser,
      ),
    ]);
    if (ipFail.nowLocked || userFail.nowLocked || ipUserFail.nowLocked) {
      const retryAfterSec = Math.max(
        ipFail.retryAfterSec,
        userFail.retryAfterSec,
        ipUserFail.retryAfterSec,
        1,
      );
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many password reset attempts. Try again shortly.',
        headers: { 'Retry-After': String(retryAfterSec) },
      };
    }
    return {
      ok: false,
      status: 400,
      code: 'INVALID_RECOVERY_CODE',
      message: 'Invalid username or recovery code.',
    };
  };

  if (!isValidRecoveryCodeFormat(recoveryCode)) {
    return recordResetFailure();
  }

  const { data: userRow, error: userErr } = await supabase
    .from('users')
    .select('id, username, is_active')
    .eq('username', username)
    .maybeSingle();

  if (userErr) {
    throw new Error(
      `Failed loading user for recovery reset: ${userErr.message}`,
    );
  }
  if (!userRow || userRow.is_active !== true) {
    return recordResetFailure();
  }

  const codeHash = await hashRecoveryCode(recoveryCode);

  // Pre-check unused code existence BEFORE running 600k PBKDF2 to prevent CPU DoS
  const { data: precheck, error: preErr } = await supabase
    .from('user_recovery_codes')
    .select('id')
    .eq('user_id', userRow.id)
    .eq('code_hash', codeHash)
    .is('used_at', null)
    .maybeSingle();

  if (preErr) {
    throw new Error(`Failed verifying recovery code: ${preErr.message}`);
  }
  if (!precheck) {
    return recordResetFailure();
  }

  const newHash = await hashPassword(newPassword);
  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'consume_recovery_code_and_reset_password_atomic',
    {
      p_user_id: userRow.id,
      p_code_hash: codeHash,
      p_new_password_hash: newHash,
    },
  );

  if (rpcErr) {
    throw new Error(`Failed consuming recovery code: ${rpcErr.message}`);
  }

  const outcome = (rpcData as { outcome?: string } | null)?.outcome;
  if (outcome !== 'ok') {
    return recordResetFailure();
  }

  const rpcResult = rpcData as {
    outcome: 'ok';
    remaining_codes: number;
    user: {
      id: string;
      username: string;
      display_name?: string | null;
      password_hash: string;
      google_sub?: string | null;
      google_email?: string | null;
      session_version: number;
    };
  };

  await Promise.all([
    clearRateLimitBucket(supabase, userBucket),
    clearRateLimitBucket(supabase, ipUserBucket),
  ]);
  invalidateBearerCacheForUser(rpcResult.user.id);

  const sessionToken = await createSessionToken(config, {
    id: rpcResult.user.id,
    sessionVersion: Number(rpcResult.user.session_version ?? 1),
  });

  await writeSecurityNotification(supabase, {
    userId: rpcResult.user.id,
    title: 'تم استرداد الحساب بكود استرداد',
    body: `تم تعيين كلمة مرور جديدة باستخدام كود استرداد لمرة واحدة (المتبقي: ${rpcResult.remaining_codes} أكواد) وإنهاء جميع الجلسات السابقة.`,
  });

  await writeAuditLog(supabase, {
    user_id: rpcResult.user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'password_reset_via_recovery_code',
    request_id: requestId,
    summary: `Password reset via recovery code for @${rpcResult.user.username}.`,
    context: {
      session_version: rpcResult.user.session_version,
      remaining_codes: rpcResult.remaining_codes,
    },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(rpcResult.user, config),
    token: sessionToken,
    sessionVersion: Number(rpcResult.user.session_version ?? 1),
    remainingCodes: rpcResult.remaining_codes,
  };
}
