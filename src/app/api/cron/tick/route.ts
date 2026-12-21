import { verifyCronSecret } from '@/server/access/guard';
import { loadRuntimeConfig, type RuntimeConfig } from '@/server/config';
import { createServerSupabaseClient } from '@/server/db/supabase';
import { ServiceError } from '@/server/errors';
import { getRequestId, jsonError, jsonOk } from '@/server/http/response';
import { logAccess, writeAuditLog } from '@/server/observability/logger';
import { runCronTick } from '@/server/services/cron/cron-runner';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const requestId = getRequestId(req);
  return jsonError({
    status: 405,
    code: 'METHOD_NOT_ALLOWED',
    message: 'Use POST /api/cron/tick with Authorization: Bearer <CRON_SECRET>.',
    requestId,
    headers: { Allow: 'POST' },
  });
}

export async function POST(req: Request): Promise<Response> {
  const startMs = performance.now();
  const requestId = getRequestId(req);

  let config: RuntimeConfig;
  try {
    config = loadRuntimeConfig();
  } catch (err) {
    const res = jsonError({
      status: 500,
      code: 'CONFIG_ERROR',
      message:
        err instanceof Error ? err.message : 'Invalid server configuration.',
      requestId,
    });
    logAccess({
      level: 'ERROR',
      requestId,
      route: '/api/cron/tick',
      method: 'POST',
      status: 500,
      ms: performance.now() - startMs,
      code: 'CONFIG_ERROR',
    });
    return res;
  }

  const auth = await verifyCronSecret(req, config, requestId);
  if (!auth.ok) {
    logAccess({
      requestId,
      route: '/api/cron/tick',
      method: 'POST',
      status: auth.response.status,
      ms: performance.now() - startMs,
    });
    return auth.response;
  }

  let dbCalls = 0;
  let dbMs = 0;
  const supabase = createServerSupabaseClient(config, {
    onFetchTiming: (ev) => {
      dbCalls += 1;
      dbMs += ev.ms;
    },
  });

  try {
    const summary = await runCronTick(config, supabase, { requestId });
    const totalMs = performance.now() - startMs;
    logAccess({
      requestId,
      route: '/api/cron/tick',
      method: 'POST',
      status: 200,
      ms: totalMs,
      dbMs,
      dbCalls,
      errorDetails: {
        users_evaluated: summary.users_evaluated,
        dispatched_count: summary.dispatched_count,
        failed_count: summary.failed_count,
        failed_users_count: summary.failed_users_count,
        pruned: summary.pruned,
      },
    });
    return jsonOk(summary, {
      requestId,
      headers: {
        'server-timing': `total;dur=${Math.round(totalMs * 10) / 10}, db;dur=${Math.round(dbMs * 10) / 10};desc="calls=${dbCalls}"`,
      },
    });
  } catch (err) {
    await writeAuditLog(supabase, {
      level: 'ERROR',
      category: 'CRON',
      event_name: 'cron_tick_failed',
      request_id: requestId,
      summary: 'Cron tick execution failed.',
      error: err,
    });

    const status = err instanceof ServiceError ? err.status : 500;
    const code = err instanceof ServiceError ? err.code : 'INTERNAL_ERROR';
    const message =
      err instanceof ServiceError ? err.message : 'Cron tick failed.';

    const totalMs = performance.now() - startMs;
    logAccess({
      level: 'ERROR',
      requestId,
      route: '/api/cron/tick',
      method: 'POST',
      status,
      ms: totalMs,
      dbMs,
      dbCalls,
      code,
    });

    return jsonError({
      status,
      code,
      message,
      requestId,
    });
  }
}
