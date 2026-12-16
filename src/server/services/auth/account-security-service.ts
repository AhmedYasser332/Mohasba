import type { SupabaseClient } from '@supabase/supabase-js';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  clearRateLimitBucket,
  recordRateLimitFailure,
  type AuthenticatedUser,
} from '../../access/guard';
import { verifyPassword } from '../../access/password';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import { replaceUserRecoveryCodes } from '../recovery-codes';
import {
  GOOGLE_ONLY_HASH,
  buildAuthUserFromRow,
  getPasswordCheckBucketKey,
  writeSecurityNotification,
  type AuthProfileResult,
} from './auth-shared';
import { invalidateBearerCacheForUser } from './device-token-service';

export async function unlinkGoogleAccount(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  currentPassword?: string;
  requestId: string;
}): Promise<AuthProfileResult> {
  const { supabase, config, user, currentPassword, requestId } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Try again shortly.',
      headers: {
        'Retry-After': String(Math.max(1, rateState.retryAfterSec)),
      },
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, is_active',
    )
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(
      `Failed loading account for Google unlink: ${fetchErr.message}`,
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

  const storedHash = String(userRow.password_hash ?? '');
  const hasPassword =
    storedHash.startsWith('pbkdf2_sha256$') || storedHash.startsWith('scrypt$');
  if (!hasPassword) {
    return {
      ok: false,
      status: 400,
      code: 'PASSWORD_REQUIRED_BEFORE_UNLINK',
      message:
        'You must set a password before unlinking your Google account.',
    };
  }

  if (!currentPassword) {
    return {
      ok: false,
      status: 400,
      code: 'CURRENT_PASSWORD_REQUIRED',
      message: 'Current password is required to unlink Google.',
    };
  }

  const valid = await verifyPassword(currentPassword, storedHash);
  if (!valid) {
    const failure = await recordRateLimitFailure(
      supabase,
      pwBucket,
      RATE_LIMIT_POLICIES.pwChangeUser,
    );
    if (failure.nowLocked) {
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many authentication attempts. Try again shortly.',
        headers: {
          'Retry-After': String(Math.max(1, failure.retryAfterSec)),
        },
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CURRENT_PASSWORD',
      message: 'Current password is incorrect.',
    };
  }

  await clearRateLimitBucket(supabase, pwBucket);

  const { data: updated, error: updateErr } = await supabase
    .from('users')
    .update({
      google_sub: null,
      google_email: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .select(
      'id, username, display_name, password_hash, google_sub, google_email',
    )
    .maybeSingle();

  if (updateErr || !updated) {
    throw new Error(
      `Failed unlinking Google account: ${updateErr?.message ?? 'missing user'}`,
    );
  }

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: 'تم فك ربط حساب جوجل',
    body: 'تم إزالة ربط حساب جوجل من حسابك بنجاح.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'google_account_unlinked',
    request_id: requestId,
    summary: `Unlinked Google account for @${user.username}.`,
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
  };
}

export async function verifyCurrentPasswordForGoogleLink(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  currentPassword: string | null | undefined;
  requestId: string;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      retryAfterSec?: number;
    }
> {
  const { supabase, user, currentPassword, requestId } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many failed password attempts. Please wait before retrying.',
      retryAfterSec: rateState.retryAfterSec,
    };
  }

  const { data: userRow, error: userErr } = await supabase
    .from('users')
    .select('id, password_hash, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (userErr) {
    throw new Error(`Failed loading user for Google link: ${userErr.message}`);
  }
  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
    };
  }

  const storedHash = String(userRow.password_hash ?? '');
  if (storedHash === GOOGLE_ONLY_HASH) {
    return { ok: true };
  }

  if (!currentPassword) {
    return {
      ok: false,
      status: 400,
      code: 'CURRENT_PASSWORD_REQUIRED',
      message: 'Current password is required to link a Google account.',
    };
  }

  const valid = await verifyPassword(currentPassword, storedHash);
  if (!valid) {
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
        event_name: 'google_link_rate_limited',
        request_id: requestId,
        summary: `Rate-limited Google link password checks for @${user.username}.`,
      });
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message:
          'Too many failed password attempts. Please wait before retrying.',
        retryAfterSec: failure.retryAfterSec,
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CURRENT_PASSWORD',
      message: 'Current password is incorrect.',
    };
  }

  await clearRateLimitBucket(supabase, pwBucket);
  return { ok: true };
}

export async function regenerateUserRecoveryCodes(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  currentPassword?: string;
  allowGoogleReauthBypass?: boolean;
  requestId: string;
}): Promise<
  | { ok: true; recoveryCodes: string[]; remainingCount: number }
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
    user,
    currentPassword,
    allowGoogleReauthBypass = false,
    requestId,
  } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    const retryAfterSec = Math.max(1, rateState.retryAfterSec);
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select('password_hash, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(
      `Failed loading account for recovery codes: ${fetchErr.message}`,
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

  const storedHash = String(userRow.password_hash ?? '');
  const isGoogleOnly = storedHash === GOOGLE_ONLY_HASH;
  const hasFreshGoogleReauth =
    isGoogleOnly && allowGoogleReauthBypass && user.googleLinked;

  if (isGoogleOnly) {
    if (!hasFreshGoogleReauth) {
      return {
        ok: false,
        status: 403,
        code: 'GOOGLE_REAUTH_REQUIRED',
        message:
          'Please confirm your identity with Google before regenerating recovery codes.',
      };
    }
  } else {
    if (!currentPassword) {
      return {
        ok: false,
        status: 400,
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Current password is required to regenerate recovery codes.',
      };
    }
    const valid = await verifyPassword(currentPassword, storedHash);
    if (!valid) {
      const fail = await recordRateLimitFailure(
        supabase,
        pwBucket,
        RATE_LIMIT_POLICIES.pwChangeUser,
      );
      if (fail.nowLocked) {
        const retryAfterSec = Math.max(1, fail.retryAfterSec);
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many authentication attempts. Try again shortly.',
          headers: { 'Retry-After': String(retryAfterSec) },
        };
      }
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      };
    }
    await clearRateLimitBucket(supabase, pwBucket);
  }

  const recoveryCodes = await replaceUserRecoveryCodes(supabase, user.id);

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: 'تم تجديد أكواد استرداد الحساب',
    body: 'تم إصدار 8 أكواد استرداد جديدة وإلغاء جميع الأكواد السابقة. احتفظ بها في مكان آمن.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'recovery_codes_regenerated',
    request_id: requestId,
    summary: `Regenerated recovery codes for @${user.username}.`,
  });

  return {
    ok: true,
    recoveryCodes,
    remainingCount: recoveryCodes.length,
  };
}

export async function deleteOwnUserAccount(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  currentPassword?: string;
  confirmUsername?: string;
  allowGoogleReauthBypass?: boolean;
}): Promise<
  | { ok: true }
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
    user,
    currentPassword,
    confirmUsername,
    allowGoogleReauthBypass = false,
  } = params;

  if (user.isOwner) {
    return {
      ok: false,
      status: 403,
      code: 'OWNER_CANNOT_SELF_DELETE',
      message: 'The server owner account cannot be self-deleted.',
    };
  }

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    const retryAfterSec = Math.max(1, rateState.retryAfterSec);
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select('id, username, password_hash, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(
      `Failed loading account for self-delete: ${fetchErr.message}`,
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

  const storedHash = String(userRow.password_hash ?? '');
  const isGoogleOnly = storedHash === GOOGLE_ONLY_HASH;
  const hasFreshGoogleReauth =
    isGoogleOnly && allowGoogleReauthBypass && user.googleLinked;

  if (isGoogleOnly && !hasFreshGoogleReauth) {
    return {
      ok: false,
      status: 403,
      code: 'GOOGLE_REAUTH_REQUIRED',
      message:
        'Please confirm your identity with Google before deleting your account.',
    };
  }

  if (!isGoogleOnly) {
    if (!currentPassword) {
      return {
        ok: false,
        status: 400,
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Current password is required to delete your account.',
      };
    }
    const valid = await verifyPassword(currentPassword, storedHash);
    if (!valid) {
      const fail = await recordRateLimitFailure(
        supabase,
        pwBucket,
        RATE_LIMIT_POLICIES.pwChangeUser,
      );
      if (fail.nowLocked) {
        const retryAfterSec = Math.max(1, fail.retryAfterSec);
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many authentication attempts. Try again shortly.',
          headers: { 'Retry-After': String(retryAfterSec) },
        };
      }
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      };
    }
  } else {
    const expected = String(userRow.username).trim().toLowerCase();
    const provided = (confirmUsername ?? '').trim().toLowerCase();
    if (!provided || provided !== expected) {
      return {
        ok: false,
        status: 400,
        code: 'CONFIRM_USERNAME_MISMATCH',
        message: 'Please type your exact username to confirm account deletion.',
      };
    }
  }

  await clearRateLimitBucket(supabase, pwBucket);

  const { error: delErr } = await supabase.rpc('delete_user_account_atomic', {
    p_user_id: user.id,
  });

  if (delErr) {
    throw new Error(`Failed deleting account: ${delErr.message}`);
  }

  invalidateBearerCacheForUser(user.id);

  return { ok: true };
}
