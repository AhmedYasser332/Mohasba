import type { SupabaseClient } from '@supabase/supabase-js';
import {
  guardAppRequest,
  requireOwner,
  type AuthenticatedUser,
} from '../access/guard';
import { loadRuntimeConfig, type RuntimeConfig } from '../config';
import { createServerSupabaseClient } from '../db/supabase';
import { ServiceError } from '../errors';
import { logAccess, writeAuditLog } from '../observability/logger';
import { getRequestId, jsonError } from './response';

export interface RouteContext {
  req: Request;
  requestId: string;
  config: RuntimeConfig;
  supabase: SupabaseClient;
  user: AuthenticatedUser | null;
}

export interface AuthedRouteContext extends RouteContext {
  user: AuthenticatedUser;
}

function computeMergedIntervalMs(
  intervals: readonly Array<{ startMs: number; endMs: number }>[number][],
): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  let total = 0;
  let curStart = sorted[0]!.startMs;
  let curEnd = sorted[0]!.endMs;
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]!;
    if (next.startMs <= curEnd) {
      if (next.endMs > curEnd) curEnd = next.endMs;
    } else {
      total += Math.max(0, curEnd - curStart);
      curStart = next.startMs;
      curEnd = next.endMs;
    }
  }
  total += Math.max(0, curEnd - curStart);
  return total;
}

function attachTimingHeaders(
  response: Response,
  metrics: {
    totalMs: number;
    dbMs: number;
    dbCalls: number;
    requestId: string;
  },
): Response {
  const total = Math.max(0, Math.round(metrics.totalMs * 10) / 10);
  const db = Math.max(0, Math.round(metrics.dbMs * 10) / 10);
  const app = Math.max(0, Math.round((total - db) * 10) / 10);
  const serverTiming =
    metrics.dbCalls > 0
      ? `total;dur=${total}, db;dur=${db};desc="calls=${metrics.dbCalls}", app;dur=${app}`
      : `total;dur=${total}, app;dur=${total}`;

  try {
    response.headers.set('server-timing', serverTiming);
    if (!response.headers.has('x-request-id')) {
      response.headers.set('x-request-id', metrics.requestId);
    }
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set('server-timing', serverTiming);
    if (!headers.has('x-request-id')) {
      headers.set('x-request-id', metrics.requestId);
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
}

export async function handleAppRoute(
  req: Request,
  options: {
    route: string;
    requireAuth?: boolean;
    requireCsrf?: boolean;
    requireJsonContentType?: boolean;
  },
  handler: (ctx: RouteContext) => Promise<Response>,
): Promise<Response> {
  const startMs = performance.now();
  const requestId = getRequestId(req);

  let config: RuntimeConfig;
  try {
    config = loadRuntimeConfig();
  } catch (err) {
    const totalMs = performance.now() - startMs;
    const message =
      err instanceof Error ? err.message : 'Invalid server configuration.';
    const res = attachTimingHeaders(
      jsonError({
        status: 500,
        code: 'CONFIG_ERROR',
        message,
        requestId,
      }),
      { totalMs, dbMs: 0, dbCalls: 0, requestId },
    );
    logAccess({
      level: 'ERROR',
      requestId,
      route: options.route,
      method: req.method,
      status: 500,
      ms: totalMs,
      code: 'CONFIG_ERROR',
      errorName: err instanceof Error ? err.name : 'ConfigError',
      errorMessage: message,
      errorStack: err,
    });
    return res;
  }

  const dbIntervals: Array<{ startMs: number; endMs: number }> = [];
  const supabase = createServerSupabaseClient(config, {
    onFetchTiming: (ev) => {
      dbIntervals.push({ startMs: ev.startMs, endMs: ev.endMs });
    },
  });

  const guard = await guardAppRequest(req, config, supabase, requestId, {
    requireAuth: options.requireAuth,
    requireCsrf: options.requireCsrf,
    requireJsonContentType: options.requireJsonContentType,
  });

  if (!guard.ok) {
    const totalMs = performance.now() - startMs;
    const dbMs = computeMergedIntervalMs(dbIntervals);
    const dbCalls = dbIntervals.length;
    const guardCode =
      guard.code ||
      (guard.response.status === 401
        ? 'AUTH_REQUIRED'
        : guard.response.status === 403
          ? 'CSRF_REJECTED'
          : guard.response.status === 415
            ? 'UNSUPPORTED_MEDIA_TYPE'
            : guard.response.status === 503
              ? 'SERVICE_UNAVAILABLE'
              : 'GUARD_REJECTED');
    logAccess({
      requestId,
      route: options.route,
      method: req.method,
      status: guard.response.status,
      ms: totalMs,
      dbMs,
      dbCalls,
      code: guardCode,
    });
    return attachTimingHeaders(guard.response, {
      totalMs,
      dbMs,
      dbCalls,
      requestId,
    });
  }

  try {
    const response = await handler({
      req,
      requestId,
      config,
      supabase,
      user: guard.user,
    });
    const totalMs = performance.now() - startMs;
    const dbMs = computeMergedIntervalMs(dbIntervals);
    const dbCalls = dbIntervals.length;
    logAccess({
      requestId,
      route: options.route,
      method: req.method,
      status: response.status,
      ms: totalMs,
      dbMs,
      dbCalls,
    });
    return attachTimingHeaders(response, {
      totalMs,
      dbMs,
      dbCalls,
      requestId,
    });
  } catch (err) {
    if (err instanceof ServiceError) {
      const totalMs = performance.now() - startMs;
      const dbMs = computeMergedIntervalMs(dbIntervals);
      const dbCalls = dbIntervals.length;
      const res = attachTimingHeaders(
        jsonError({
          status: err.status,
          code: err.code,
          message: err.message,
          details: err.details,
          headers: err.headers,
          requestId,
        }),
        { totalMs, dbMs, dbCalls, requestId },
      );
      logAccess({
        requestId,
        route: options.route,
        method: req.method,
        status: err.status,
        ms: totalMs,
        dbMs,
        dbCalls,
        code: err.code,
        errorMessage: err.message,
        errorDetails:
          err.details && typeof err.details === 'object' && !Array.isArray(err.details)
            ? (err.details as Record<string, unknown>)
            : undefined,
      });
      return res;
    }

    await writeAuditLog(supabase, {
      user_id: guard.user?.id ?? null,
      level: 'ERROR',
      category: 'SYSTEM',
      event_name: 'unhandled_route_error',
      request_id: requestId,
      summary: `Unhandled error on ${req.method} ${options.route}.`,
      context: { route: options.route, method: req.method },
      error: err,
    });

    const totalMs = performance.now() - startMs;
    const dbMs = computeMergedIntervalMs(dbIntervals);
    const dbCalls = dbIntervals.length;
    const res = attachTimingHeaders(
      jsonError({
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'An unexpected server error occurred.',
        requestId,
      }),
      { totalMs, dbMs, dbCalls, requestId },
    );
    logAccess({
      level: 'ERROR',
      requestId,
      route: options.route,
      method: req.method,
      status: 500,
      ms: totalMs,
      dbMs,
      dbCalls,
      code: 'INTERNAL_ERROR',
      errorName: err instanceof Error ? err.name : 'UnknownError',
      errorMessage: err instanceof Error ? err.message : String(err),
      errorStack: err,
    });
    return res;
  }
}

/**
 * Compile-time guarantee for authenticated workspace routes:
 * always enforces `requireAuth: true` and provides a non-null `ctx.user`.
 */
export async function handleAuthedAppRoute(
  req: Request,
  options: {
    route: string;
    requireCsrf?: boolean;
    requireJsonContentType?: boolean;
  },
  handler: (ctx: AuthedRouteContext) => Promise<Response>,
): Promise<Response> {
  return handleAppRoute(
    req,
    {
      ...options,
      requireAuth: true,
    },
    async (ctx) => {
      if (!ctx.user) {
        return jsonError({
          status: 401,
          code: 'AUTH_REQUIRED',
          message: 'Authentication is required.',
          requestId: ctx.requestId,
        });
      }
      return handler({ ...ctx, user: ctx.user });
    },
  );
}

/**
 * Compile-time guarantee for Owner Panel routes:
 * enforces `requireAuth: true` AND `user.isOwner === true` at the wrapper boundary.
 */
export async function handleOwnerAppRoute(
  req: Request,
  options: {
    route: string;
    requireCsrf?: boolean;
    requireJsonContentType?: boolean;
  },
  handler: (ctx: AuthedRouteContext) => Promise<Response>,
): Promise<Response> {
  return handleAuthedAppRoute(req, options, async (ctx) => {
    const denied = requireOwner(ctx.user, ctx.requestId);
    if (denied) return denied;
    return handler(ctx);
  });
}
