import type { SupabaseClient } from '@supabase/supabase-js';
import {
  RATE_LIMIT_POLICIES,
  constantTimeStringEqual,
  recordRateLimitFailure,
} from '../../access/guard';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import type { AuthServiceResult, AuthSystemPolicy } from './auth-shared';

type InviteResolution =
  | { ok: true; inviteCodeId: string | null; usedEnvInviteFallback?: boolean }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      recordRateLimit: boolean;
    };

export async function resolveInviteCodeForRegistration(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  policy: AuthSystemPolicy;
  inviteCode: string;
}): Promise<InviteResolution> {
  const { supabase, config, policy, inviteCode } = params;

  if (policy.registration_mode === 'open') {
    return { ok: true, inviteCodeId: null };
  }

  const trimmed = inviteCode.trim();

  const { count, error: countErr } = await supabase
    .from('invite_codes')
    .select('id', { count: 'exact', head: true });

  if (countErr) {
    throw new Error(`Failed counting invite codes: ${countErr.message}`);
  }

  const dbInviteCount = count ?? 0;

  // .env INVITE_CODE fallback works STRICTLY when !env_invite_fallback_disabled AND invite_codes count === 0
  if (!policy.env_invite_fallback_disabled && dbInviteCount === 0) {
    if (!config.inviteCode) {
      return {
        ok: false,
        status: 403,
        code: 'REGISTRATION_DISABLED',
        message: 'Account registration is currently disabled.',
        recordRateLimit: false,
      };
    }

    if (!trimmed) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_INVITE_CODE',
        message: 'Invalid invite code.',
        recordRateLimit: true,
      };
    }

    const matches = await constantTimeStringEqual(trimmed, config.inviteCode);
    if (!matches) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_INVITE_CODE',
        message: 'Invalid invite code.',
        recordRateLimit: true,
      };
    }

    return { ok: true, inviteCodeId: null, usedEnvInviteFallback: true };
  }

  if (!trimmed) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_INVITE_CODE',
      message: 'Invite code is required.',
      recordRateLimit: true,
    };
  }

  const normalizedCode = trimmed.toUpperCase();
  const { data: inviteRow, error: lookupErr } = await supabase
    .from('invite_codes')
    .select('id, is_active, expires_at, max_uses, uses_count')
    .eq('code', normalizedCode)
    .maybeSingle();

  if (lookupErr) {
    throw new Error(`Failed verifying invite code: ${lookupErr.message}`);
  }

  if (
    !inviteRow ||
    inviteRow.is_active !== true ||
    (inviteRow.expires_at &&
      Date.parse(String(inviteRow.expires_at)) <= Date.now())
  ) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_INVITE_CODE',
      message: 'Invalid or expired invite code.',
      recordRateLimit: true,
    };
  }

  if (
    inviteRow.max_uses !== null &&
    inviteRow.max_uses !== undefined &&
    Number(inviteRow.uses_count ?? 0) >= Number(inviteRow.max_uses)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'INVITE_EXHAUSTED',
      message: 'This invite code has reached its usage limit.',
      recordRateLimit: true,
    };
  }

  return { ok: true, inviteCodeId: String(inviteRow.id) };
}

export async function recordRegisterFailure(params: {
  supabase: SupabaseClient;
  ipBucket: string | null;
  ipHash: string | null;
  requestId: string;
}): Promise<AuthServiceResult | null> {
  const { supabase, ipBucket, ipHash, requestId } = params;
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
  return null;
}
