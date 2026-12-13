import { APP_VERSION, MIN_CLIENT_VERSION } from '@/domain/changelog';
import {
  constantTimeStringEqual,
  isSetupIncomplete,
} from '@/server/access/guard';
import { loadRuntimeConfig, type RuntimeConfig } from '@/server/config';
import { createServerSupabaseClient } from '@/server/db/supabase';
import { getRequestId, jsonError, jsonOk } from '@/server/http/response';

export const dynamic = 'force-dynamic';

const HEALTH_DB_CACHE_TTL_MS = 15_000;
const HEALTH_DB_TIMEOUT_MS = 3_000;

let cachedDbProbe: { ok: boolean; checkedAtMs: number } | null = null;
let inFlightDbProbe: Promise<boolean> | null = null;

async function probeDatabaseHealth(
  config: RuntimeConfig,
  bypassCache: boolean,
): Promise<boolean> {
  const now = Date.now();
  if (
    !bypassCache &&
    cachedDbProbe &&
    now - cachedDbProbe.checkedAtMs < HEALTH_DB_CACHE_TTL_MS
  ) {
    return cachedDbProbe.ok;
  }

  if (inFlightDbProbe) {
    return inFlightDbProbe;
  }

  const runProbe = (async (): Promise<boolean> => {
    try {
      const supabase = createServerSupabaseClient(config, {
        timeoutMs: HEALTH_DB_TIMEOUT_MS,
      });
      const { error } = await supabase.from('system_state').select('id').limit(1);
      const ok = !error;
      cachedDbProbe = { ok, checkedAtMs: Date.now() };
      return ok;
    } catch {
      cachedDbProbe = { ok: false, checkedAtMs: Date.now() };
      return false;
    }
  })();

  inFlightDbProbe = runProbe;
  return runProbe.finally(() => {
    if (inFlightDbProbe === runProbe) {
      inFlightDbProbe = null;
    }
  });
}

async function isAuthorizedDeepHealthRequest(
  req: Request,
  config: RuntimeConfig,
): Promise<boolean> {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !config.cronSecret) {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) {
    return false;
  }
  return constantTimeStringEqual(match[1].trim(), config.cronSecret);
}

export async function GET(req: Request): Promise<Response> {
  const requestId = getRequestId(req);
  const url = new URL(req.url);
  const wantsDeep = url.searchParams.get('deep') === '1';

  let config: RuntimeConfig;
  try {
    config = loadRuntimeConfig();
  } catch {
    return jsonError({
      status: 503,
      code: 'CONFIG_ERROR',
      message: 'Server configuration is incomplete.',
      requestId,
    });
  }

  if (isSetupIncomplete(config)) {
    return jsonError({
      status: 503,
      code: 'SETUP_INCOMPLETE',
      message: 'SESSION_SECRET is missing or too short for production.',
      requestId,
    });
  }

  const bypassCache =
    wantsDeep && (await isAuthorizedDeepHealthRequest(req, config));
  const dbOk = await probeDatabaseHealth(config, bypassCache);
  if (!dbOk) {
    return jsonError({
      status: 503,
      code: 'DB_UNAVAILABLE',
      message: 'Database connectivity check failed.',
      requestId,
    });
  }

  return jsonOk(
    {
      ok: true,
      app_version: APP_VERSION,
      min_client_version: config.minClientVersion ?? MIN_CLIENT_VERSION,
      db: 'ok',
    },
    { requestId },
  );
}
