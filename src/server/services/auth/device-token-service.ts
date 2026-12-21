import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { AuthenticatedUser } from '../../access/guard';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import { disconnectUserRealtimeClients } from '../realtime/event-bus';

export const DEVICE_TOKEN_PREFIX = 'mhs_dt_';
export const DEVICE_TOKEN_TTL_DAYS = 180;
export const DEVICE_TOKEN_MAX_ACTIVE = 20;
const LAST_USED_THROTTLE_MS = 15 * 60_000;
const SLIDING_EXPIRY_THROTTLE_MS = 24 * 60 * 60_000;

const BEARER_CACHE_TTL_MS = 60_000;
const BEARER_CACHE_MAX_ENTRIES = 2_000;

interface CachedBearerAuthEntry {
  user: AuthenticatedUser;
  tokenExpiresMs: number;
  cachedAtMs: number;
}

const bearerAuthCache = new Map<string, CachedBearerAuthEntry>();
let bearerInvalidationEpoch = 0;

function hashRawBearerCacheKey(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function setCachedBearerEntry(
  cacheKey: string,
  entry: CachedBearerAuthEntry,
): void {
  if (bearerAuthCache.has(cacheKey)) {
    bearerAuthCache.delete(cacheKey);
  } else if (bearerAuthCache.size >= BEARER_CACHE_MAX_ENTRIES) {
    const oldestKey = bearerAuthCache.keys().next().value;
    if (oldestKey !== undefined) {
      bearerAuthCache.delete(oldestKey);
    }
  }
  bearerAuthCache.set(cacheKey, entry);
}

/**
 * Immediately evicts all cached Bearer entries belonging to a specific device token.
 * Must be called on device revoke, native logout, and step-up `reauth_verified_until` updates.
 */
export function invalidateBearerCacheForDevice(
  deviceTokenId: string | null | undefined,
): void {
  if (!deviceTokenId) return;
  bearerInvalidationEpoch += 1;
  for (const [key, entry] of bearerAuthCache.entries()) {
    if (entry.user.deviceTokenId === deviceTokenId) {
      bearerAuthCache.delete(key);
    }
  }
}

/**
 * Immediately evicts all cached Bearer entries belonging to a user.
 * Must be called on signout-all, password change/reset, account suspension/deletion,
 * and `issueDeviceToken()` LRU evictions.
 */
export function invalidateBearerCacheForUser(
  userId: string | null | undefined,
): void {
  if (!userId) return;
  bearerInvalidationEpoch += 1;
  for (const [key, entry] of bearerAuthCache.entries()) {
    if (entry.user.id === userId) {
      bearerAuthCache.delete(key);
    }
  }
  disconnectUserRealtimeClients(userId);
}

export function clearBearerTokenCacheForTests(): void {
  bearerAuthCache.clear();
  bearerInvalidationEpoch = 0;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

export const DevicePlatformSchema = z.enum([
  'desktop_win',
  'desktop_linux',
  'desktop_mac',
  'android',
  'ios',
  'web_native_dev',
]);
export type DevicePlatform = z.infer<typeof DevicePlatformSchema>;

export const DeviceLabelSchema = z
  .string()
  .transform((v) => v.replace(/[\u0000-\u001F\u007F]/g, '').trim())
  .refine((v) => v.length >= 1 && v.length <= 80, {
    message: 'device_label must be 1..80 characters',
  });

export interface ParsedDeviceToken {
  id: string;
  secret: string;
}

export interface ConnectedDeviceItem {
  id: string;
  device_label: string;
  platform: DevicePlatform;
  client_version: string | null;
  last_used_at: string;
  created_at: string;
  expires_at: string;
  is_current: boolean;
}

export function hashDeviceTokenSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function parseRawDeviceToken(raw: string): ParsedDeviceToken | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(DEVICE_TOKEN_PREFIX)) return null;
  const rest = trimmed.slice(DEVICE_TOKEN_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== rest.lastIndexOf('.')) return null;
  const id = rest.slice(0, dotIdx);
  const secret = rest.slice(dotIdx + 1);
  if (!UUID_REGEX.test(id) || !SECRET_REGEX.test(secret)) return null;
  return { id, secret };
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || aHex.length === 0) return false;
  const aBuf = Buffer.from(aHex, 'utf8');
  const bBuf = Buffer.from(bHex, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return timingSafeEqual(aBuf, bBuf);
}

export async function issueDeviceToken(params: {
  supabase: SupabaseClient;
  userId: string;
  sessionVersion: number;
  deviceLabel: string;
  platform: DevicePlatform;
  clientVersion?: string | null;
  requestId: string;
}): Promise<{
  deviceToken: string;
  deviceId: string;
  expiresAt: string;
  evictedCount: number;
}> {
  const {
    supabase,
    userId,
    sessionVersion,
    deviceLabel,
    platform,
    clientVersion,
    requestId,
  } = params;

  const tokenId = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  const tokenHash = hashDeviceTokenSecret(secret);
  const expiresAt = new Date(
    Date.now() + DEVICE_TOKEN_TTL_DAYS * 24 * 60 * 60_000,
  ).toISOString();

  const { data, error } = await supabase.rpc('issue_device_token_atomic', {
    p_user_id: userId,
    p_token_id: tokenId,
    p_token_hash: tokenHash,
    p_session_version: sessionVersion,
    p_device_label: deviceLabel,
    p_platform: platform,
    p_client_version: clientVersion?.trim() || null,
    p_expires_at: expiresAt,
    p_max_active: DEVICE_TOKEN_MAX_ACTIVE,
  });

  if (error) {
    throw new Error(`Failed issuing device token: ${error.message}`);
  }

  const res = (data ?? {}) as {
    outcome?: string;
    evicted_count?: number;
    expires_at?: string;
  };
  if (res.outcome !== 'ok') {
    throw new Error(`Device token issuance rejected: ${res.outcome ?? 'unknown'}`);
  }

  const evictedCount = Number(res.evicted_count ?? 0);
  if (evictedCount > 0) {
    // Evict any cached Bearer entries for this user so LRU-revoked tokens fail immediately
    invalidateBearerCacheForUser(userId);
    await writeAuditLog(supabase, {
      user_id: userId,
      level: 'INFO',
      category: 'AUTH',
      event_name: 'device_token_lru_evicted',
      request_id: requestId,
      summary: `Evicted ${evictedCount} oldest device token(s) at cap ${DEVICE_TOKEN_MAX_ACTIVE}.`,
      context: { evicted_count: evictedCount, new_device_id: tokenId, platform },
    });
  }

  return {
    deviceToken: `${DEVICE_TOKEN_PREFIX}${tokenId}.${secret}`,
    deviceId: tokenId,
    expiresAt: typeof res.expires_at === 'string' ? res.expires_at : expiresAt,
    evictedCount,
  };
}

export async function verifyDeviceBearerToken(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  rawToken: string;
  clientVersion?: string | null;
  allowBearerCache?: boolean;
}): Promise<
  | { ok: true; user: AuthenticatedUser }
  | { ok: false; status: 401 | 503; code: string; message: string }
> {
  const {
    supabase,
    config,
    rawToken,
    clientVersion,
    allowBearerCache = false,
  } = params;
  const parsed = parseRawDeviceToken(rawToken);
  if (!parsed) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Invalid bearer token.',
    };
  }

  const cacheKey = allowBearerCache ? hashRawBearerCacheKey(rawToken.trim()) : null;
  if (allowBearerCache && cacheKey) {
    const cached = bearerAuthCache.get(cacheKey);
    if (cached) {
      const nowMs = Date.now();
      if (
        nowMs - cached.cachedAtMs < BEARER_CACHE_TTL_MS &&
        cached.tokenExpiresMs > nowMs
      ) {
        bearerAuthCache.delete(cacheKey);
        bearerAuthCache.set(cacheKey, cached);
        return { ok: true, user: cached.user };
      }
      bearerAuthCache.delete(cacheKey);
    }
  }

  const invalidationEpoch0 = bearerInvalidationEpoch;

  let dtRow: Record<string, unknown> | null = null;
  let dbErr: { message?: string } | null = null;
  try {
    const res = await supabase
      .from('device_tokens')
      .select(
        'id, user_id, token_hash, session_version, client_version, last_used_at, expires_at, reauth_verified_until, revoked_at, users!inner(id, username, session_version, is_active, display_name, google_sub, google_email, password_hash, last_seen_at)',
      )
      .eq('id', parsed.id)
      .maybeSingle();
    dtRow = (res.data as Record<string, unknown> | null) ?? null;
    dbErr = res.error;
  } catch (err) {
    dbErr = {
      message: err instanceof Error ? err.message : 'Database transport error',
    };
  }

  if (dbErr) {
    return {
      ok: false,
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Unable to verify device token right now. Please retry shortly.',
    };
  }

  if (!dtRow) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Device session is invalid or revoked.',
    };
  }

  const expectedHash = String(dtRow.token_hash ?? '');
  const actualHash = hashDeviceTokenSecret(parsed.secret);
  if (!timingSafeHexEqual(actualHash, expectedHash)) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Device session is invalid.',
    };
  }

  if (dtRow.revoked_at !== null && dtRow.revoked_at !== undefined) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REVOKED',
      message: 'Device session has been revoked.',
    };
  }

  const nowMs = Date.now();
  const expiresMs = Date.parse(String(dtRow.expires_at ?? ''));
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Device session has expired.',
    };
  }

  const rawUser = Array.isArray(dtRow.users) ? dtRow.users[0] : dtRow.users;
  const userRow = (rawUser ?? null) as Record<string, unknown> | null;
  if (!userRow) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Account not found.',
    };
  }

  if (userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    };
  }

  const liveSessionVersion = Number(userRow.session_version);
  if (Number(dtRow.session_version) !== liveSessionVersion) {
    return {
      ok: false,
      status: 401,
      code: 'SESSION_REVOKED',
      message: 'Session has been signed out from another device.',
    };
  }

  // Best-effort throttled last_used_at (>15m) & sliding expires_at (>24h) touch
  const lastUsedMs = Date.parse(String(dtRow.last_used_at ?? ''));
  const slidingThresholdMs =
    nowMs + DEVICE_TOKEN_TTL_DAYS * 24 * 60 * 60_000 - SLIDING_EXPIRY_THROTTLE_MS;
  const needsLastUsedUpdate =
    !Number.isFinite(lastUsedMs) || nowMs - lastUsedMs > LAST_USED_THROTTLE_MS;
  const needsSlidingExpiry = expiresMs < slidingThresholdMs;
  const cleanVer = clientVersion?.trim().slice(0, 32) || null;
  const needsVersionUpdate =
    Boolean(cleanVer) && cleanVer !== (dtRow.client_version ?? null);

  if (needsLastUsedUpdate || needsSlidingExpiry || needsVersionUpdate) {
    const patch: Record<string, unknown> = {
      last_used_at: new Date(nowMs).toISOString(),
    };
    if (needsSlidingExpiry) {
      patch.expires_at = new Date(
        nowMs + DEVICE_TOKEN_TTL_DAYS * 24 * 60 * 60_000,
      ).toISOString();
    }
    if (needsVersionUpdate && cleanVer) {
      patch.client_version = cleanVer;
    }
    void Promise.resolve(
      supabase.from('device_tokens').update(patch).eq('id', parsed.id),
    ).catch(() => {
      // Best-effort touch; never fail auth
    });
  }

  const username = String(userRow.username);
  const displayName =
    typeof userRow.display_name === 'string' && userRow.display_name.trim().length > 0
      ? userRow.display_name.trim()
      : null;
  const googleSub =
    typeof userRow.google_sub === 'string' && userRow.google_sub.trim().length > 0
      ? userRow.google_sub.trim()
      : null;
  const googleEmail =
    typeof userRow.google_email === 'string' && userRow.google_email.trim().length > 0
      ? userRow.google_email.trim()
      : null;
  const passwordHash = String(userRow.password_hash ?? '');
  const lastSeenAt =
    typeof userRow.last_seen_at === 'string' && userRow.last_seen_at.length > 0
      ? userRow.last_seen_at
      : null;
  const reauthVerifiedUntil =
    typeof dtRow.reauth_verified_until === 'string' &&
    dtRow.reauth_verified_until.length > 0
      ? dtRow.reauth_verified_until
      : null;

  const authenticatedUser: AuthenticatedUser = {
    id: String(userRow.id),
    username,
    sessionVersion: liveSessionVersion,
    displayName,
    isOwner: Boolean(
      config.ownerUsername && username.toLowerCase() === config.ownerUsername,
    ),
    hasPassword:
      passwordHash.startsWith('pbkdf2_sha256$') ||
      passwordHash.startsWith('scrypt$'),
    googleLinked: Boolean(googleSub),
    googleEmail,
    lastSeenAt,
    authMode: 'bearer',
    deviceTokenId: String(dtRow.id),
    reauthVerifiedUntil,
  };

  if (
    allowBearerCache &&
    cacheKey &&
    bearerInvalidationEpoch === invalidationEpoch0
  ) {
    setCachedBearerEntry(cacheKey, {
      user: authenticatedUser,
      tokenExpiresMs: expiresMs,
      cachedAtMs: nowMs,
    });
  }

  return {
    ok: true,
    user: authenticatedUser,
  };
}

export async function listUserDevices(params: {
  supabase: SupabaseClient;
  userId: string;
  currentDeviceTokenId: string | null;
  currentSessionVersion?: number;
}): Promise<ConnectedDeviceItem[]> {
  const { supabase, userId, currentDeviceTokenId, currentSessionVersion } =
    params;
  const nowIso = new Date().toISOString();

  let query = supabase
    .from('device_tokens')
    .select(
      'id, device_label, platform, client_version, last_used_at, created_at, expires_at',
    )
    .eq('user_id', userId)
    .is('revoked_at', null)
    .gt('expires_at', nowIso);

  if (typeof currentSessionVersion === 'number') {
    query = query.eq('session_version', currentSessionVersion);
  }

  const { data, error } = await query
    .order('last_used_at', { ascending: false })
    .limit(50);

  if (error) {
    throw new Error(`Failed loading connected devices: ${error.message}`);
  }

  return (data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    const id = String(r.id);
    return {
      id,
      device_label: String(r.device_label),
      platform: String(r.platform) as DevicePlatform,
      client_version:
        typeof r.client_version === 'string' ? r.client_version : null,
      last_used_at: String(r.last_used_at),
      created_at: String(r.created_at),
      expires_at: String(r.expires_at),
      is_current: currentDeviceTokenId !== null && id === currentDeviceTokenId,
    };
  });
}

export async function revokeUserDevice(params: {
  supabase: SupabaseClient;
  userId: string;
  deviceId: string;
  requestId: string;
}): Promise<boolean> {
  const { supabase, userId, deviceId, requestId } = params;
  const nowIso = new Date().toISOString();

  const { data, error } = await supabase
    .from('device_tokens')
    .update({
      revoked_at: nowIso,
      fcm_token: null,
      fcm_token_updated_at: null,
    })
    .eq('id', deviceId)
    .eq('user_id', userId)
    .is('revoked_at', null)
    .select('id, device_label, platform')
    .maybeSingle();

  if (error) {
    throw new Error(`Failed revoking device token: ${error.message}`);
  }
  if (!data) {
    return false;
  }

  invalidateBearerCacheForDevice(deviceId);
  disconnectUserRealtimeClients(userId, deviceId);

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'device_token_revoked',
    request_id: requestId,
    entity_type: 'device_tokens',
    entity_id: deviceId,
    summary: `Revoked connected device "${String(data.device_label)}".`,
    context: { device_id: deviceId, platform: data.platform },
  });

  return true;
}
