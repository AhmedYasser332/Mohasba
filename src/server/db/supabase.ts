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
 * Creates an HTTP-only server Supabase client using `SUPABASE_SERVICE_ROLE_KEY`.
 * Applies a default 15s AbortSignal.timeout so stalled upstream sockets never hang Node.
 */
export function createServerSupabaseClient(
  config: Pick<RuntimeConfig, 'supabaseUrl' | 'supabaseServiceRoleKey'>,
  options?: CreateServerSupabaseOptions,
): SupabaseClient {
  const onFetchTiming = options?.onFetchTiming;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;

  const customFetch: typeof fetch = async (input, init) => {
    const start = performance.now();
    const signal = buildTimedAbortSignal(init?.signal, timeoutMs);
    const nextInit: RequestInit = { ...init, signal };
    try {
      const res = await fetch(input, nextInit);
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
