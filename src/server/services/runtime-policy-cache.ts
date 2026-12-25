import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_OWNER_RUNTIME_LIMITS,
  resolveEffectiveRuntimeLimits,
  type OwnerRuntimeLimitOverrides,
  type OwnerRuntimeLimits,
} from '@/domain/owner-policy';
import type { RuntimeConfig } from '../config';

const CACHE_TTL_MS = 15_000;
const RUNTIME_POLICY_SYMBOL = Symbol.for('mohasba.runtimePolicy.v1');

interface RuntimePolicyCacheState {
  generation: number;
  expiresAtMs: number;
  lastGoodOverrides: OwnerRuntimeLimitOverrides | null;
  lastGoodLoaded: boolean;
  inFlight: Promise<OwnerRuntimeLimitOverrides | null> | null;
}

function getCacheState(): RuntimePolicyCacheState {
  const g = globalThis as Record<symbol, RuntimePolicyCacheState | undefined>;
  let state = g[RUNTIME_POLICY_SYMBOL];
  if (!state) {
    state = {
      generation: 0,
      expiresAtMs: 0,
      lastGoodOverrides: null,
      lastGoodLoaded: false,
      inFlight: null,
    };
    g[RUNTIME_POLICY_SYMBOL] = state;
  }
  return state;
}

export function invalidateRuntimePolicyCache(): void {
  const state = getCacheState();
  state.generation += 1;
  state.expiresAtMs = 0;
  state.inFlight = null;
}

export function resetRuntimePolicyCacheForTests(): void {
  const state = getCacheState();
  state.generation += 1;
  state.expiresAtMs = 0;
  state.lastGoodOverrides = null;
  state.lastGoodLoaded = false;
  state.inFlight = null;
}

function toNullableInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isInteger(n) ? n : null;
}

export function extractRuntimeLimitOverrides(
  row: Record<string, unknown> | null | undefined,
): OwnerRuntimeLimitOverrides {
  return {
    signup_web_ip_max: toNullableInt(row?.signup_web_ip_max),
    signup_web_global_max: toNullableInt(row?.signup_web_global_max),
    signup_native_ip_max: toNullableInt(row?.signup_native_ip_max),
    signup_native_global_max: toNullableInt(row?.signup_native_global_max),
    feedback_enabled:
      typeof row?.feedback_enabled === 'boolean' ? row.feedback_enabled : true,
    feedback_github_auto_publish:
      typeof row?.feedback_github_auto_publish === 'boolean'
        ? row.feedback_github_auto_publish
        : true,
    feedback_user_hourly_max: toNullableInt(row?.feedback_user_hourly_max),
    feedback_user_daily_max: toNullableInt(row?.feedback_user_daily_max),
    feedback_global_hourly_max: toNullableInt(row?.feedback_global_hourly_max),
    feedback_github_daily_max: toNullableInt(row?.feedback_github_daily_max),
    feedback_max_images: toNullableInt(row?.feedback_max_images),
    feedback_github_maturity_hours: toNullableInt(
      row?.feedback_github_maturity_hours,
    ),
    fcm_hourly_soft_high_cap: toNullableInt(row?.fcm_hourly_soft_high_cap),
    fcm_hourly_hard_cap: toNullableInt(row?.fcm_hourly_hard_cap),
  };
}

export function buildEnvDefaultsFromConfig(
  config?: RuntimeConfig,
): Partial<OwnerRuntimeLimits> {
  if (!config) return {};
  return {
    signup_web_ip_max: config.signupVelocityIpMax,
    signup_web_global_max: config.signupVelocityGlobalOpenMax,
    signup_native_ip_max: config.nativeSignupVelocityIpMax,
    signup_native_global_max: config.nativeSignupVelocityGlobalOpenMax,
  };
}

const RUNTIME_POLICY_SELECT =
  'signup_web_ip_max, signup_web_global_max, signup_native_ip_max, signup_native_global_max, feedback_enabled, feedback_github_auto_publish, feedback_user_hourly_max, feedback_user_daily_max, feedback_global_hourly_max, feedback_github_daily_max, feedback_max_images, feedback_github_maturity_hours, fcm_hourly_soft_high_cap, fcm_hourly_hard_cap';

/**
 * Reads live owner-configured runtime limits with a 15s globalThis cache.
 * Fail-closed guarantee:
 * - On transient DB error AFTER a successful load, retains the last-known-good overrides.
 * - On cold-start DB error (never loaded), fails closed for external public GitHub publishing
 *   (`feedback_github_auto_publish: false`) while preserving conservative rate caps.
 */
export async function getLiveRuntimeLimits(params: {
  supabase: SupabaseClient;
  config?: RuntimeConfig;
  nowMs?: number;
}): Promise<{
  limits: OwnerRuntimeLimits;
  overrides: OwnerRuntimeLimitOverrides | null;
  degraded: boolean;
}> {
  const { supabase, config, nowMs = Date.now() } = params;
  const envDefaults = buildEnvDefaultsFromConfig(config);
  const state = getCacheState();

  if (state.lastGoodLoaded && nowMs < state.expiresAtMs) {
    return {
      limits: resolveEffectiveRuntimeLimits({
        overrides: state.lastGoodOverrides,
        envDefaults,
      }),
      overrides: state.lastGoodOverrides,
      degraded: false,
    };
  }

  let task = state.inFlight;
  if (!task) {
    const startGen = state.generation;
    task = (async () => {
      try {
        const { data, error } = await supabase
          .from('system_state')
          .select(RUNTIME_POLICY_SELECT)
          .eq('id', 1)
          .maybeSingle();
        if (error || !data) {
          return null;
        }
        const overrides = extractRuntimeLimitOverrides(
          data as Record<string, unknown>,
        );
        // Never allow a stale in-flight DB query to re-poison the cache after an owner invalidation
        if (state.generation === startGen) {
          state.lastGoodOverrides = overrides;
          state.lastGoodLoaded = true;
          state.expiresAtMs = nowMs + CACHE_TTL_MS;
        }
        return overrides;
      } catch {
        return null;
      } finally {
        if (state.inFlight === task) {
          state.inFlight = null;
        }
      }
    })();
    state.inFlight = task;
  }

  const loaded = await task;
  if (loaded) {
    return {
      limits: resolveEffectiveRuntimeLimits({
        overrides: loaded,
        envDefaults,
      }),
      overrides: loaded,
      degraded: false,
    };
  }

  // Transient DB failure: retain last-known-good policy if we ever loaded one
  if (state.lastGoodLoaded && state.lastGoodOverrides) {
    return {
      limits: resolveEffectiveRuntimeLimits({
        overrides: state.lastGoodOverrides,
        envDefaults,
      }),
      overrides: state.lastGoodOverrides,
      degraded: true,
    };
  }

  // Cold-start DB failure: fail CLOSED for public external GitHub publishing
  const coldStartFailClosed = resolveEffectiveRuntimeLimits({
    overrides: {
      feedback_github_auto_publish: false,
    },
    envDefaults: {
      ...DEFAULT_OWNER_RUNTIME_LIMITS,
      ...envDefaults,
    },
  });
  return {
    limits: coldStartFailClosed,
    overrides: null,
    degraded: true,
  };
}
