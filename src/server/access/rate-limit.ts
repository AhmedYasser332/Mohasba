import { isIP } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ClientIpHeaderMode, RuntimeConfig } from '../config';
import { toHex } from '../security/encoding';
import { DEV_FALLBACK_SESSION_SECRET } from './session-cookie';

const encoder = new TextEncoder();

export interface RateLimitPolicy {
  maxAttempts: number;
  lockMs: number;
  windowMs: number;
}

export const RATE_LIMIT_POLICIES = {
  registerIp: {
    maxAttempts: 5,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  signupVelocityIp: {
    maxAttempts: 3,
    lockMs: 60 * 60_000,
    windowMs: 60 * 60_000,
  },
  signupVelocityGlobalOpen: {
    maxAttempts: 30,
    lockMs: 30 * 60_000,
    windowMs: 60 * 60_000,
  },
  loginIpUser: {
    maxAttempts: 5,
    lockMs: 60_000,
    windowMs: 15 * 60_000,
  },
  loginIp: {
    maxAttempts: 25,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  loginUser: {
    maxAttempts: 20,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  pwChangeUser: {
    maxAttempts: 5,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  resetIp: {
    maxAttempts: 10,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  resetIpUser: {
    maxAttempts: 5,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  resetUser: {
    maxAttempts: 5,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  pushTestUser: {
    maxAttempts: 5,
    lockMs: 120_000,
    windowMs: 15 * 60_000,
  },
  pushSubscribeUser: {
    maxAttempts: 15,
    lockMs: 15 * 60_000,
    windowMs: 15 * 60_000,
  },
  exportUser: {
    maxAttempts: 5,
    lockMs: 15 * 60_000,
    windowMs: 15 * 60_000,
  },
  importUser: {
    maxAttempts: 30,
    lockMs: 15 * 60_000,
    windowMs: 15 * 60_000,
  },
  importContinueUser: {
    maxAttempts: 600,
    lockMs: 5 * 60_000,
    windowMs: 15 * 60_000,
  },
  googleAuthIp: {
    maxAttempts: 20,
    lockMs: 15 * 60_000,
    windowMs: 15 * 60_000,
  },
} as const satisfies Record<string, RateLimitPolicy>;

function normalizeValidatedIp(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const cleaned =
    trimmed.startsWith('[') && trimmed.endsWith(']')
      ? trimmed.slice(1, -1)
      : trimmed;
  return isIP(cleaned) !== 0 ? cleaned : null;
}

function extractRightmostValidXffIp(xff: string | null): string | null {
  if (!xff) return null;
  const parts = xff.split(',');
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const ip = normalizeValidatedIp(parts[i]);
    if (ip) return ip;
  }
  return null;
}

export function extractClientIp(
  req: Request,
  mode: ClientIpHeaderMode = 'caddy',
): string | null {
  if (mode === 'cloudflare') {
    const cfIp = normalizeValidatedIp(req.headers.get('cf-connecting-ip'));
    if (cfIp) return cfIp;
    return extractRightmostValidXffIp(req.headers.get('x-forwarded-for'));
  }

  if (mode === 'caddy') {
    return extractRightmostValidXffIp(req.headers.get('x-forwarded-for'));
  }

  return null;
}

export function resolveClientIpForRateLimit(
  req: Request,
  isProduction: boolean,
  mode: ClientIpHeaderMode = 'caddy',
): string | null {
  const ip = extractClientIp(req, mode);
  if (ip) {
    return ip;
  }
  return isProduction ? 'unknown' : null;
}

export async function resolveHashedClientIp(
  req: Request,
  config: RuntimeConfig,
): Promise<string | null> {
  const ip = resolveClientIpForRateLimit(
    req,
    config.isProduction,
    config.clientIpHeaderMode ?? 'caddy',
  );
  if (!ip) return null;
  const secret =
    config.sessionSecret ??
    (config.isProduction ? null : DEV_FALLBACK_SESSION_SECRET);
  return hashRateLimitInput(ip, secret);
}

export async function hashRateLimitInput(
  value: string,
  secret: string | null,
): Promise<string> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret ?? 'mohasba-local-ip-salt'),
    'HKDF',
    false,
    ['deriveBits'],
  );
  const saltBits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: encoder.encode('mohasba-ip-salt-v1'),
    },
    keyMaterial,
    256,
  );
  const saltBytes = new Uint8Array(saltBits);
  const valueBytes = encoder.encode(value);
  const combined = new Uint8Array(saltBytes.length + valueBytes.length);
  combined.set(saltBytes, 0);
  combined.set(valueBytes, saltBytes.length);

  const digest = await crypto.subtle.digest('SHA-256', combined);
  return toHex(new Uint8Array(digest));
}

export async function hashClientIp(
  ip: string,
  secret: string | null,
): Promise<string> {
  return hashRateLimitInput(ip, secret);
}

export async function checkRateLimitBucket(
  supabase: SupabaseClient,
  bucketKey: string | null,
  nowMs: number = Date.now(),
): Promise<{ locked: boolean; retryAfterSec: number; existingAttempts: number }> {
  if (!bucketKey) {
    return { locked: false, retryAfterSec: 0, existingAttempts: 0 };
  }

  const { data, error } = await supabase
    .from('unlock_rate_limits')
    .select('failed_attempts, locked_until')
    .eq('ip_hash', bucketKey)
    .maybeSingle();

  if (error || !data) {
    return { locked: false, retryAfterSec: 0, existingAttempts: 0 };
  }

  const lockedUntilMs = data.locked_until ? Date.parse(String(data.locked_until)) : 0;
  if (Number.isFinite(lockedUntilMs) && lockedUntilMs > nowMs) {
    const retryAfterSec = Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000));
    return {
      locked: true,
      retryAfterSec,
      existingAttempts: Number(data.failed_attempts ?? 0),
    };
  }

  if (lockedUntilMs > 0 && lockedUntilMs <= nowMs) {
    return { locked: false, retryAfterSec: 0, existingAttempts: 0 };
  }

  return {
    locked: false,
    retryAfterSec: 0,
    existingAttempts: Number(data.failed_attempts ?? 0),
  };
}

export async function recordRateLimitFailure(
  supabase: SupabaseClient,
  bucketKey: string | null,
  policy: RateLimitPolicy,
  nowMs: number = Date.now(),
): Promise<{ nowLocked: boolean; attempts: number; retryAfterSec: number }> {
  if (!bucketKey) {
    return { nowLocked: false, attempts: 0, retryAfterSec: 0 };
  }

  const { data, error } = await supabase.rpc('record_unlock_failure_atomic', {
    p_ip_hash: bucketKey,
    p_now: new Date(nowMs).toISOString(),
    p_window_ms: policy.windowMs,
    p_max_attempts: policy.maxAttempts,
    p_lock_ms: policy.lockMs,
  });

  if (error) {
    throw new Error(`Failed recording rate-limit failure: ${error.message}`);
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | { failed_attempts?: number; locked_until?: string | null }
    | null
    | undefined;

  const attempts = Number(row?.failed_attempts ?? 1);
  const lockedUntilMs = row?.locked_until
    ? Date.parse(String(row.locked_until))
    : 0;
  const nowLocked = Number.isFinite(lockedUntilMs) && lockedUntilMs > nowMs;
  const retryAfterSec = nowLocked
    ? Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000))
    : 0;

  return {
    nowLocked,
    attempts,
    retryAfterSec,
  };
}

export type SignupChannel = 'web' | 'native';

export interface QuotaBucketSpec {
  key: string;
  limit: number;
  windowMs: number;
}

export interface QuotaReservationResult {
  allowed: boolean;
  blockedBucket: string | null;
  retryAfterSec: number;
}

export function getRegisterFailureBucketKey(
  ipHash: string | null,
  channel: SignupChannel = 'web',
): string | null {
  return ipHash ? `register:ip:${channel}:${ipHash}` : null;
}

export function getSignupVelocityIpBucketKey(
  ipHash: string | null,
  channel: SignupChannel = 'web',
): string | null {
  return ipHash ? `signup:ip:${channel}:${ipHash}` : null;
}

export function getSignupVelocityGlobalOpenBucketKey(
  channel: SignupChannel = 'web',
): string {
  return `signup:global:open:${channel}`;
}

export function buildSignupQuotaBuckets(params: {
  config: RuntimeConfig;
  ipHash: string | null;
  channel: SignupChannel;
  isOpenMode: boolean;
  liveLimits?: {
    signup_web_ip_max?: number;
    signup_web_global_max?: number;
    signup_native_ip_max?: number;
    signup_native_global_max?: number;
  };
}): QuotaBucketSpec[] {
  const { config, ipHash, channel, isOpenMode, liveLimits } = params;
  const buckets: QuotaBucketSpec[] = [];
  const ipKey = getSignupVelocityIpBucketKey(ipHash, channel);
  const ipLimit =
    channel === 'native'
      ? (liveLimits?.signup_native_ip_max ?? config.nativeSignupVelocityIpMax ?? 5)
      : (liveLimits?.signup_web_ip_max ?? config.signupVelocityIpMax ?? 15);
  const globalLimit =
    channel === 'native'
      ? (liveLimits?.signup_native_global_max ??
        config.nativeSignupVelocityGlobalOpenMax ??
        30)
      : (liveLimits?.signup_web_global_max ??
        config.signupVelocityGlobalOpenMax ??
        300);

  if (ipKey) {
    buckets.push({
      key: ipKey,
      limit: ipLimit,
      windowMs: 60 * 60_000,
    });
  }
  if (isOpenMode) {
    buckets.push({
      key: getSignupVelocityGlobalOpenBucketKey(channel),
      limit: globalLimit,
      windowMs: 60 * 60_000,
    });
  }
  return buckets;
}

/**
 * Atomically reserves fixed-window quota across one or more buckets inside a single
 * PostgreSQL transaction (`reserve_rate_limit_quotas_atomic`).
 * Guarantees zero sibling-bucket consumption when ANY bucket rejects, zero early
 * counter resets, and deadlock-free sorted row locking.
 */
export async function reserveRateLimitQuotas(
  supabase: SupabaseClient,
  buckets: readonly QuotaBucketSpec[],
  nowMs: number = Date.now(),
): Promise<QuotaReservationResult> {
  const normalized = buckets.filter(
    (b) => b.key.trim().length > 0 && b.limit >= 1 && b.windowMs >= 1000,
  );
  if (normalized.length === 0) {
    return { allowed: true, blockedBucket: null, retryAfterSec: 0 };
  }

  const { data, error } = await supabase.rpc(
    'reserve_rate_limit_quotas_atomic',
    {
      p_buckets: normalized.map((b) => ({
        key: b.key,
        limit: b.limit,
        window_ms: b.windowMs,
      })),
      p_now: new Date(nowMs).toISOString(),
    },
  );

  if (error) {
    throw new Error(`Failed reserving rate-limit quota: ${error.message}`);
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        allowed?: boolean;
        blocked_bucket?: string | null;
        retry_after_ms?: number | string | null;
      }
    | null
    | undefined;

  if (!row || typeof row.allowed !== 'boolean') {
    throw new Error(
      'Unexpected response from reserve_rate_limit_quotas_atomic.',
    );
  }

  const retryAfterMs = Number(row.retry_after_ms ?? 0);
  const retryAfterSec = row.allowed
    ? 0
    : Math.max(1, Math.ceil((Number.isFinite(retryAfterMs) ? retryAfterMs : 1000) / 1000));

  return {
    allowed: row.allowed,
    blockedBucket: row.blocked_bucket ?? null,
    retryAfterSec,
  };
}

export async function clearRateLimitBucket(
  supabase: SupabaseClient,
  bucketKey: string | null,
): Promise<void> {
  if (!bucketKey) {
    return;
  }
  await supabase.from('unlock_rate_limits').delete().eq('ip_hash', bucketKey);
}
