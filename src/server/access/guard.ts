import type { SupabaseClient } from '@supabase/supabase-js';
import type { RuntimeConfig } from '../config';
import { jsonError } from '../http/response';
import { verifyDeviceBearerToken } from '../services/auth/device-token-service';
import {
  SESSION_COOKIE_NAME,
  buildLogoutSetCookieHeader,
  constantTimeStringEqual,
  isSetupIncomplete,
  parseCookieHeader,
  verifySessionToken,
} from './session-cookie';

export {
  MIN_PRODUCTION_SESSION_SECRET_LEN,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  buildLogoutSetCookieHeader,
  buildSessionSetCookieHeader,
  constantTimeStringEqual,
  createSessionToken,
  getEffectiveSessionSecret,
  isHttpsContext,
  isSetupIncomplete,
  parseCookieHeader,
  verifySessionToken,
} from './session-cookie';

export {
  RATE_LIMIT_POLICIES,
  buildSignupQuotaBuckets,
  checkRateLimitBucket,
  clearRateLimitBucket,
  extractClientIp,
  getRegisterFailureBucketKey,
  getSignupVelocityGlobalOpenBucketKey,
  getSignupVelocityIpBucketKey,
  hashClientIp,
  hashRateLimitInput,
  recordRateLimitFailure,
  reserveRateLimitQuotas,
  resolveClientIpForRateLimit,
  resolveHashedClientIp,
  type QuotaBucketSpec,
  type QuotaReservationResult,
  type RateLimitPolicy,
  type SignupChannel,
} from './rate-limit';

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
  authMode?: 'cookie' | 'bearer';
  deviceTokenId?: string | null;
  reauthVerifiedUntil?: string | null;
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
    allowBearerCache?: boolean;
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
  const rawAuthHeader = req.headers.get('authorization');
  const hasAnyAuthHeader = rawAuthHeader !== null;

  // Dual-Mode Fail-Closed Isolation (scoped strictly to guardAppRequest so CRON_SECRET routes stay untouched):
  // If ANY Authorization header is present (even empty/whitespace), NEVER read or fall back to Cookie auth.
  if (hasAnyAuthHeader) {
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(rawAuthHeader.trim());
    if (!bearerMatch?.[1]) {
      return {
        ok: false,
        code: 'AUTH_REQUIRED',
        response: jsonError({
          status: 401,
          code: 'AUTH_REQUIRED',
          message: 'Malformed Authorization header.',
          requestId,
        }),
      };
    }

    if (requireAuth) {
      const verified = await verifyDeviceBearerToken({
        supabase,
        config,
        rawToken: bearerMatch[1],
        clientVersion: req.headers.get('x-mohasba-client-version'),
        allowBearerCache: options.allowBearerCache === true,
      });
      if (!verified.ok) {
        return {
          ok: false,
          code: verified.code,
          response: jsonError({
            status: verified.status,
            code: verified.code,
            message: verified.message,
            requestId,
          }),
        };
      }
      authenticatedUser = verified.user;

      // Verified Bearer mode bypasses Cookie CSRF (Origin === Host), but still enforces JSON Content-Type
      if (requireJsonContentType) {
        const contentType = req.headers.get('content-type') ?? '';
        if (!contentType.toLowerCase().includes('application/json')) {
          return {
            ok: false,
            code: 'UNSUPPORTED_MEDIA_TYPE',
            response: jsonError({
              status: 415,
              code: 'UNSUPPORTED_MEDIA_TYPE',
              message: 'Content-Type must be application/json.',
              requestId,
            }),
          };
        }
      }
      return { ok: true, user: authenticatedUser };
    }

    // NEVER allow an unverified Authorization header to bypass Cookie CSRF on public CSRF-protected routes
    if (requireCsrf) {
      return {
        ok: false,
        code: 'AUTH_REQUIRED',
        response: jsonError({
          status: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authorization header is not accepted on this endpoint.',
          requestId,
        }),
      };
    }
  }

  if (requireAuth) {
    // Defense in depth: refuse Cookie auth on any cross-origin request
    const originHeader = req.headers.get('origin');
    if (originHeader) {
      const allowedSameOrigins = getAllowedOrigins(req, config);
      if (!allowedSameOrigins.has(originHeader)) {
        return {
          ok: false,
          code: 'AUTH_REQUIRED',
          response: jsonError({
            status: 401,
            code: 'AUTH_REQUIRED',
            message: 'Cross-origin requests must use Authorization: Bearer.',
            requestId,
          }),
        };
      }
    }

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
      authMode: 'cookie',
      deviceTokenId: null,
      reauthVerifiedUntil: null,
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
  } else if (requireJsonContentType) {
    const contentType = req.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return {
        ok: false,
        code: 'UNSUPPORTED_MEDIA_TYPE',
        response: jsonError({
          status: 415,
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: 'Content-Type must be application/json.',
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
