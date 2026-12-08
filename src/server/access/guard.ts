import { isIP } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ClientIpHeaderMode, RuntimeConfig } from '../config';
import { jsonError } from '../http/response';
import { fromBase64Url, toBase64Url, toHex } from '../security/encoding';

export const SESSION_COOKIE_NAME = 'mohasba_session';
export const SESSION_MAX_AGE_SECONDS = 180 * 24 * 60 * 60; // 15552000 (180 days)
export const MIN_PRODUCTION_SESSION_SECRET_LEN = 32;

const DEV_FALLBACK_SESSION_SECRET =
  'dev-only-mohasba-session-secret-not-for-production';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuthenticatedUser {
  id: string;
  username: string;
  sessionVersion: number;
  displayName: string | null;
  isOwner: boolean;
  hasPassword: boolean;
  googleLinked: boolean;
  googleEmail: string | null;
  lastSeenAt?: string | null;
}

export function requireOwner(
  user: AuthenticatedUser,
  requestId: string,
): Response | null {
  if (!user.isOwner) {
    return jsonError({
      status: 403,
      code: 'OWNER_REQUIRED',
      message: 'Owner access required.',
      requestId,
    });
  }
  return null;
}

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
  ntfyTestUser: {
    maxAttempts: 5,
    lockMs: 15 * 60_000,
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
    maxAttempts: 10,
    lockMs: 15 * 60_000,
    windowMs: 15 * 60_000,
  },
  importContinueUser: {
    maxAttempts: 600,
    lockMs: 5 * 60_000,
    windowMs: 15 * 60_000,
  },
  settingsNtfyUser: {
    maxAttempts: 15,
    lockMs: 5 * 60_000,
    windowMs: 15 * 60_000,
  },
  googleAuthIp: {
    maxAttempts: 20,
    lockMs: 15 * 60_000,
    windowMs: 15 * 60_000,
  },
} as const satisfies Record<string, RateLimitPolicy>;

const encoder = new TextEncoder();

/**
 * Constant-time equality over SHA-256 digests so string length & prefix never leak via timing.
 */
export async function constantTimeStringEqual(
  a: string,
  b: string,
): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

export function getEffectiveSessionSecret(config: RuntimeConfig): string {
  if (config.sessionSecret && config.sessionSecret.length > 0) {
    return config.sessionSecret;
  }
  if (config.isProduction) {
    throw new Error('SESSION_SECRET is missing in production.');
  }
  return DEV_FALLBACK_SESSION_SECRET;
}

async function deriveSessionHmacKey(config: RuntimeConfig): Promise<CryptoKey> {
  const ikm = getEffectiveSessionSecret(config);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(ikm),
    'HKDF',
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: encoder.encode('mohasba-session-v2'),
    },
    keyMaterial,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

export async function createSessionToken(
  config: RuntimeConfig,
  user: { id: string; sessionVersion: number },
  nowMs: number = Date.now(),
): Promise<string> {
  const issuedSec = Math.floor(nowMs / 1000);
  const expSec = issuedSec + SESSION_MAX_AGE_SECONDS;
  const nonce = toHex(crypto.getRandomValues(new Uint8Array(12)));
  const payload = `v2.${user.id}.${user.sessionVersion}.${expSec}.${nonce}`;

  const key = await deriveSessionHmacKey(config);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const sig = toBase64Url(new Uint8Array(sigBuf));
  return `${payload}.${sig}`;
}

export async function verifySessionToken(
  token: string,
  config: RuntimeConfig,
  nowMs: number = Date.now(),
): Promise<{ userId: string; sessionVersion: number } | null> {
  const parts = token.split('.');
  if (parts.length !== 6 || parts[0] !== 'v2') {
    return null;
  }
  const userId = parts[1] ?? '';
  if (!UUID_REGEX.test(userId)) {
    return null;
  }
  const sessionVersion = Number(parts[2]);
  if (!Number.isInteger(sessionVersion) || sessionVersion < 1) {
    return null;
  }
  const expSec = Number(parts[3]);
  if (!Number.isInteger(expSec) || expSec <= Math.floor(nowMs / 1000)) {
    return null;
  }
  const nonce = parts[4] ?? '';
  if (nonce.length < 16) {
    return null;
  }
  const sigBytes = fromBase64Url(parts[5] ?? '');
  if (!sigBytes) {
    return null;
  }

  const payload = `${parts[0]}.${userId}.${sessionVersion}.${expSec}.${nonce}`;
  const key = await deriveSessionHmacKey(config);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes.buffer as ArrayBuffer,
    encoder.encode(payload),
  );
  if (!valid) {
    return null;
  }
  return { userId, sessionVersion };
}

export function parseCookieHeader(
  cookieHeader: string | null,
  name: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const k = pair.slice(0, eqIdx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(pair.slice(eqIdx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function isHttpsContext(req: Request, config: RuntimeConfig): boolean {
  if (req.headers.get('x-forwarded-proto')?.toLowerCase() === 'https') {
    return true;
  }
  try {
    if (new URL(req.url).protocol === 'https:') {
      return true;
    }
  } catch {
    // ignore
  }
  if (config.appUrl) {
    try {
      if (new URL(config.appUrl).protocol === 'https:') {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

export function buildSessionSetCookieHeader(
  req: Request,
  config: RuntimeConfig,
  token: string,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`;
}

export function buildLogoutSetCookieHeader(
  req: Request,
  config: RuntimeConfig,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export function isSetupIncomplete(config: RuntimeConfig): boolean {
  return (
    config.isProduction &&
    (!config.sessionSecret ||
      config.sessionSecret.length < MIN_PRODUCTION_SESSION_SECRET_LEN)
  );
}

function normalizeValidatedIp(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  // Strip optional brackets on IPv6 literals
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
    // Caddy's default reverse_proxy appends the verified peer IP to X-Forwarded-For,
    // whereas client-supplied X-Real-Ip / X-Real-Client-Ip pass through unless stripped.
    return extractRightmostValidXffIp(req.headers.get('x-forwarded-for'));
  }

  // In 'direct' mode (no trusted reverse proxy), never trust client-supplied forwarding headers.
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
  const secret = config.sessionSecret ?? (config.isProduction ? null : DEV_FALLBACK_SESSION_SECRET);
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

export async function clearRateLimitBucket(
  supabase: SupabaseClient,
  bucketKey: string | null,
): Promise<void> {
  if (!bucketKey) {
    return;
  }
  await supabase.from('unlock_rate_limits').delete().eq('ip_hash', bucketKey);
}

function getAllowedOrigins(req: Request, config: RuntimeConfig): Set<string> {
  const allowed = new Set<string>();
  if (config.appUrl) {
    try {
      allowed.add(new URL(config.appUrl).origin);
      return allowed;
    } catch {
      // fall through to request origin if APP_URL is malformed
    }
  }
  try {
    allowed.add(new URL(req.url).origin);
  } catch {
    // ignore
  }
  return allowed;
}

/**
 * Verifies CSRF protection on mutating routes (`POST`/`PATCH`/`DELETE`):
 * - Checks `Content-Type: application/json` when a JSON body is expected.
 * - Requires matching `Origin` (against `APP_URL` or request URL origin) OR `Sec-Fetch-Site: same-origin`.
 */
export function verifyCsrf(
  req: Request,
  config: RuntimeConfig,
  options: { requireJsonContentType?: boolean } = {},
): { ok: true } | { ok: false; code: 'CSRF_REJECTED'; message: string } {
  const { requireJsonContentType = true } = options;

  if (requireJsonContentType) {
    const ct = req.headers.get('content-type')?.toLowerCase() ?? '';
    if (!ct.includes('application/json')) {
      return {
        ok: false,
        code: 'CSRF_REJECTED',
        message: 'Content-Type application/json is required.',
      };
    }
  }

  const originHeader = req.headers.get('origin')?.trim();
  const secFetchSite = req.headers.get('sec-fetch-site')?.trim().toLowerCase();
  const allowed = getAllowedOrigins(req, config);

  if (originHeader) {
    if (!allowed.has(originHeader)) {
      return {
        ok: false,
        code: 'CSRF_REJECTED',
        message: 'Cross-origin request rejected.',
      };
    }
    return { ok: true };
  }

  if (secFetchSite === 'same-origin') {
    return { ok: true };
  }

  return {
    ok: false,
    code: 'CSRF_REJECTED',
    message: 'Missing or invalid Origin / Sec-Fetch-Site header.',
  };
}

/**
 * Enforces Fail-Closed production check, live DB-verified `v2` session cookie,
 * and CSRF protection on mutating methods (`POST`/`PATCH`/`DELETE`).
 */
export async function guardAppRequest(
  req: Request,
  config: RuntimeConfig,
  supabase: SupabaseClient,
  requestId: string,
  options: {
    requireAuth?: boolean;
    requireCsrf?: boolean;
    requireJsonContentType?: boolean;
  } = {},
): Promise<
  | { ok: true; user: AuthenticatedUser | null }
  | { ok: false; code: string; response: Response }
> {
  if (isSetupIncomplete(config)) {
    return {
      ok: false,
      code: 'SETUP_INCOMPLETE',
      response: jsonError({
        status: 503,
        code: 'SETUP_INCOMPLETE',
        message:
          'Server security configuration is incomplete: set SESSION_SECRET (at least 32 characters).',
        requestId,
      }),
    };
  }

  const {
    requireAuth = true,
    requireCsrf = req.method === 'POST' ||
      req.method === 'PATCH' ||
      req.method === 'DELETE',
    requireJsonContentType = requireCsrf,
  } = options;

  let authenticatedUser: AuthenticatedUser | null = null;

  if (requireAuth) {
    const token = parseCookieHeader(
      req.headers.get('cookie'),
      SESSION_COOKIE_NAME,
    );
    const parsed = token ? await verifySessionToken(token, config) : null;
    if (!parsed) {
      const clearHeaders = token
        ? { 'set-cookie': buildLogoutSetCookieHeader(req, config) }
        : undefined;
      return {
        ok: false,
        code: 'AUTH_REQUIRED',
        response: jsonError({
          status: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authentication is required.',
          requestId,
          headers: clearHeaders,
        }),
      };
    }

    let data: {
      id?: unknown;
      username?: unknown;
      session_version?: unknown;
      is_active?: unknown;
      display_name?: unknown;
      google_sub?: unknown;
      google_email?: unknown;
      password_hash?: unknown;
      last_seen_at?: unknown;
    } | null = null;
    let dbError: { message?: string } | null = null;
    try {
      const result = await supabase
        .from('users')
        .select(
          'id, username, session_version, is_active, display_name, google_sub, google_email, password_hash, last_seen_at',
        )
        .eq('id', parsed.userId)
        .maybeSingle();
      data = result.data;
      dbError = result.error;
    } catch (err) {
      dbError = {
        message: err instanceof Error ? err.message : 'Database transport error',
      };
    }

    if (dbError) {
      return {
        ok: false,
        code: 'SERVICE_UNAVAILABLE',
        response: jsonError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Unable to verify session right now. Please retry shortly.',
          requestId,
        }),
      };
    }

    if (!data) {
      return {
        ok: false,
        code: 'AUTH_REQUIRED',
        response: jsonError({
          status: 401,
          code: 'AUTH_REQUIRED',
          message: 'Session is invalid or has been revoked.',
          requestId,
          headers: { 'set-cookie': buildLogoutSetCookieHeader(req, config) },
        }),
      };
    }

    if (data.is_active !== true) {
      return {
        ok: false,
        code: 'ACCOUNT_SUSPENDED',
        response: jsonError({
          status: 401,
          code: 'ACCOUNT_SUSPENDED',
          message: 'Account has been suspended.',
          requestId,
          headers: { 'set-cookie': buildLogoutSetCookieHeader(req, config) },
        }),
      };
    }

    if (Number(data.session_version) !== parsed.sessionVersion) {
      return {
        ok: false,
        code: 'SESSION_REVOKED',
        response: jsonError({
          status: 401,
          code: 'SESSION_REVOKED',
          message: 'Session has been signed out from another device.',
          requestId,
          headers: { 'set-cookie': buildLogoutSetCookieHeader(req, config) },
        }),
      };
    }

    const username = String(data.username);
    const displayName =
      typeof data.display_name === 'string' && data.display_name.trim().length > 0
        ? data.display_name.trim()
        : null;
    const googleSub =
      typeof data.google_sub === 'string' && data.google_sub.trim().length > 0
        ? data.google_sub.trim()
        : null;
    const googleEmail =
      typeof data.google_email === 'string' && data.google_email.trim().length > 0
        ? data.google_email.trim()
        : null;
    const passwordHash = String(data.password_hash ?? '');
    const lastSeenAt =
      typeof data.last_seen_at === 'string' && data.last_seen_at.length > 0
        ? data.last_seen_at
        : null;

    authenticatedUser = {
      id: String(data.id),
      username,
      sessionVersion: Number(data.session_version),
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
    };
  }

  if (requireCsrf) {
    const csrf = verifyCsrf(req, config, { requireJsonContentType });
    if (!csrf.ok) {
      return {
        ok: false,
        code: csrf.code,
        response: jsonError({
          status: 403,
          code: csrf.code,
          message: csrf.message,
          requestId,
        }),
      };
    }
  }

  return { ok: true, user: authenticatedUser };
}

export async function verifyCronSecret(
  req: Request,
  config: RuntimeConfig,
  requestId: string,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  if (!config.cronSecret) {
    return {
      ok: false,
      response: jsonError({
        status: 503,
        code: 'CRON_NOT_CONFIGURED',
        message: 'CRON_SECRET is not configured.',
        requestId,
      }),
    };
  }

  const authHeader = req.headers.get('authorization')?.trim() ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const token = match?.[1]?.trim() ?? '';

  if (!token || !(await constantTimeStringEqual(token, config.cronSecret))) {
    return {
      ok: false,
      response: jsonError({
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'Invalid cron authorization.',
        requestId,
      }),
    };
  }

  return { ok: true };
}
