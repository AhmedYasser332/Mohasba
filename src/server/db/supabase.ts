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

export interface CreateServerSupabaseOptions {
  onFetchTiming?: (event: SupabaseTimingEvent) => void;
}

/**
 * Creates an HTTP-only server Supabase client using `SUPABASE_SERVICE_ROLE_KEY`.
 * Compatible with Node 20 and Web Standard runtimes.
 */
export function createServerSupabaseClient(
  config: Pick<RuntimeConfig, 'supabaseUrl' | 'supabaseServiceRoleKey'>,
  options?: CreateServerSupabaseOptions,
): SupabaseClient {
  const onFetchTiming = options?.onFetchTiming;
  const timedFetch: typeof fetch | undefined = onFetchTiming
    ? async (input, init) => {
        const start = performance.now();
        try {
          const res = await fetch(input, init);
          const end = performance.now();
          onFetchTiming({
            startMs: start,
            endMs: end,
            ms: Math.max(0, end - start),
            ok: res.ok,
            status: res.status,
          });
          return res;
        } catch (err) {
          const end = performance.now();
          onFetchTiming({
            startMs: start,
            endMs: end,
            ms: Math.max(0, end - start),
            ok: false,
            error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
          });
          throw err;
        }
      }
    : undefined;

  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    ...(timedFetch ? { global: { fetch: timedFetch } } : {}),
  });
}
