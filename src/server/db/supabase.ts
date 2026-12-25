import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { RuntimeConfig } from '../config';

export interface SupabaseTimingEvent {
  startMs: number;
  endMs: number;
  ms: number;
  ok: boolean;
  status?: number;
  error?: string;
}

export const DEFAULT_SUPABASE_FETCH_TIMEOUT_MS = 15_000;

export interface CreateServerSupabaseOptions {
  onFetchTiming?: (event: SupabaseTimingEvent) => void;
  timeoutMs?: number;
}

function buildTimedAbortSignal(
  callerSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  return callerSignal;
}

/**
 * Rewrites a Supabase `/rest/v1/...` URL to a direct self-hosted PostgREST root URL.
 * `postgrest-js` always calls fetch with a URL string; rejecting `Request` inputs avoids
 * carrying dead undici body-stream/duplex reconstruction code.
 */
export function rewriteDirectPostgrestInput(
  input: Parameters<typeof fetch>[0],
): Parameters<typeof fetch>[0] {
  if (typeof input === 'string' || input instanceof URL) {
    const parsed = new URL(typeof input === 'string' ? input : input.toString());
    parsed.pathname = parsed.pathname.replace(/^\/rest\/v1(?=\/|$)/, '') || '/';
    return parsed;
  }
  throw new TypeError(
    'POSTGREST_DIRECT_MODE does not support Request objects as fetch input.',
  );
}

/**
 * Creates an HTTP-only server Supabase client using `SUPABASE_SERVICE_ROLE_KEY`.
 * Applies a default 15s AbortSignal.timeout so stalled upstream sockets never hang Node.
 * When `postgrestDirectMode` is enabled, strips `/rest/v1` so requests hit self-hosted PostgREST directly.
 */
export function createServerSupabaseClient(
  config: Pick<
    RuntimeConfig,
    'supabaseUrl' | 'supabaseServiceRoleKey' | 'postgrestDirectMode'
  >,
  options?: CreateServerSupabaseOptions,
): SupabaseClient {
  const onFetchTiming = options?.onFetchTiming;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;
  const directMode = Boolean(config.postgrestDirectMode);

  const customFetch: typeof fetch = async (input, init) => {
    const start = performance.now();
    const effectiveInput = directMode
      ? rewriteDirectPostgrestInput(input)
      : input;
    const signal = buildTimedAbortSignal(init?.signal, timeoutMs);
    const nextInit: RequestInit = { ...init, signal };
    try {
      const res = await fetch(effectiveInput, nextInit);
      if (onFetchTiming) {
        const end = performance.now();
        onFetchTiming({
          startMs: start,
          endMs: end,
          ms: Math.max(0, end - start),
          ok: res.ok,
          status: res.status,
        });
      }
      return res;
    } catch (err) {
      if (onFetchTiming) {
        const end = performance.now();
        onFetchTiming({
          startMs: start,
          endMs: end,
          ms: Math.max(0, end - start),
          ok: false,
          error:
            err instanceof Error
              ? err.message.slice(0, 160)
              : String(err).slice(0, 160),
        });
      }
      throw err;
    }
  };

  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: { fetch: customFetch },
  });
}
