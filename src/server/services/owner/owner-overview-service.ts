import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import {
  resolveEffectiveRuntimeLimits,
  validateCrossFieldRuntimeLimits,
  type OwnerRuntimeLimitOverrides,
  type OwnerRuntimeLimits,
} from '@/domain/owner-policy';
import type {
  AllowedAuthMethods,
  OwnerOverview,
  RegistrationMode,
} from '@/domain/types';
import {
  isFcmConfigured,
  isFeedbackGitHubConfigured,
  isFeedbackTelegramConfigured,
  isGoogleOAuthConfigured,
  isTurnstileConfigured,
  isWebPushConfigured,
  type RuntimeConfig,
} from '../../config';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import {
  buildEnvDefaultsFromConfig,
  extractRuntimeLimitOverrides,
  invalidateRuntimePolicyCache,
} from '../runtime-policy-cache';
import {
  ACTIVE_WINDOW_MS,
  type OwnerSystemSettingsPatchSchema,
} from './owner-schemas';

/**
 * Returns aggregate server health KPIs and system policy without exposing any user workspace data.
 */
export async function getOwnerOverview(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
}): Promise<OwnerOverview> {
  const { supabase, config } = params;
  const nowMs = Date.now();
  const activeCutoffIso = new Date(nowMs - ACTIVE_WINDOW_MS).toISOString();
  const errors24hCutoffIso = new Date(nowMs - 24 * 60 * 60_000).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  const [
    totalUsersRes,
    active7dRes,
    pushRes,
    stateRes,
    invitesRes,
    errors24hRes,
    lockoutsRes,
    openFeedbackRes,
    unreadFeedbackRes,
  ] = await Promise.all([
    supabase.from('users').select('id', { count: 'exact', head: true }),
    supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .gte('last_seen_at', activeCutoffIso),
    supabase.from('push_subscriptions').select('id', { count: 'exact', head: true }),
    supabase
      .from('system_state')
      .select(
        'registration_mode, allowed_auth_methods, max_users, env_invite_fallback_disabled, last_cron_tick_at, last_cron_ok_at, last_cron_failed_count, signup_web_ip_max, signup_web_global_max, signup_native_ip_max, signup_native_global_max, feedback_enabled, feedback_github_auto_publish, feedback_user_hourly_max, feedback_user_daily_max, feedback_global_hourly_max, feedback_github_daily_max, feedback_max_images, feedback_github_maturity_hours, fcm_hourly_soft_high_cap, fcm_hourly_hard_cap',
      )
      .eq('id', 1)
      .maybeSingle(),
    supabase.from('invite_codes').select('id', { count: 'exact', head: true }),
    supabase
      .from('audit_logs')
      .select('id', { count: 'exact', head: true })
      .eq('level', 'ERROR')
      .gte('created_at', errors24hCutoffIso),
    supabase
      .from('unlock_rate_limits')
      .select('ip_hash', { count: 'exact', head: true })
      .gt('locked_until', nowIso),
    supabase
      .from('user_feedback_reports')
      .select('id', { count: 'exact', head: true })
      .not('status', 'in', '(resolved,closed)'),
    supabase
      .from('user_feedback_reports')
      .select('id', { count: 'exact', head: true })
      .gt('owner_unread_count', 0),
  ]);

  if (totalUsersRes.error) {
    throw new Error(`Failed to load users overview: ${totalUsersRes.error.message}`);
  }
  if (active7dRes.error) {
    throw new Error(
      `Failed to load active users overview: ${active7dRes.error.message}`,
    );
  }
  if (pushRes.error) {
    throw new Error(
      `Failed to load push device overview: ${pushRes.error.message}`,
    );
  }
  if (stateRes.error) {
    throw new Error(
      `Failed to load system_state overview: ${stateRes.error.message}`,
    );
  }
  if (invitesRes.error) {
    throw new Error(
      `Failed to load invite count overview: ${invitesRes.error.message}`,
    );
  }

  const totalUsers =
    typeof totalUsersRes.count === 'number'
      ? totalUsersRes.count
      : (totalUsersRes.data ?? []).length;
  const active7dUsers =
    typeof active7dRes.count === 'number'
      ? active7dRes.count
      : (active7dRes.data ?? []).length;
  const webPushDevices =
    typeof pushRes.count === 'number'
      ? pushRes.count
      : (pushRes.data ?? []).length;
  const dbInviteCount =
    typeof invitesRes.count === 'number'
      ? invitesRes.count
      : (invitesRes.data ?? []).length;
  const errors24h =
    !errors24hRes.error && typeof errors24hRes.count === 'number'
      ? errors24hRes.count
      : 0;
  const activeLockouts =
    !lockoutsRes.error && typeof lockoutsRes.count === 'number'
      ? lockoutsRes.count
      : 0;

  const state = stateRes.data as Record<string, unknown> | null;
  const registrationMode =
    (state?.registration_mode as RegistrationMode | undefined) ?? 'invite_only';
  const allowedAuthMethods =
    (state?.allowed_auth_methods as AllowedAuthMethods | undefined) ?? 'both';
  const maxUsers =
    state?.max_users !== null && state?.max_users !== undefined
      ? Number(state.max_users)
      : null;
  const envFallbackDisabled = Boolean(state?.env_invite_fallback_disabled);
  const runtimeLimitOverrides = extractRuntimeLimitOverrides(state);
  const runtimeLimits = resolveEffectiveRuntimeLimits({
    overrides: runtimeLimitOverrides,
    envDefaults: buildEnvDefaultsFromConfig(config),
  });
  const openFeedbackCount =
    !openFeedbackRes.error && typeof openFeedbackRes.count === 'number'
      ? openFeedbackRes.count
      : 0;
  const unreadFeedbackCount =
    !unreadFeedbackRes.error && typeof unreadFeedbackRes.count === 'number'
      ? unreadFeedbackRes.count
      : 0;

  return {
    health: {
      total_users: totalUsers,
      active_7d_users: active7dUsers,
      web_push_devices: webPushDevices,
      last_cron_tick_at: state?.last_cron_tick_at
        ? String(state.last_cron_tick_at)
        : null,
      last_cron_ok_at: state?.last_cron_ok_at
        ? String(state.last_cron_ok_at)
        : null,
      last_cron_failed_count: Number(state?.last_cron_failed_count ?? 0),
      errors_24h: errors24h,
      active_rate_lockouts: activeLockouts,
      open_feedback_count: openFeedbackCount,
      unread_feedback_count: unreadFeedbackCount,
    },
    system: {
      registration_mode: registrationMode,
      allowed_auth_methods: allowedAuthMethods,
      max_users: maxUsers,
      google_oauth_configured: isGoogleOAuthConfigured(config),
      web_push_configured: isWebPushConfigured(config),
      turnstile_configured: isTurnstileConfigured(config),
      github_feedback_configured: isFeedbackGitHubConfigured(config),
      telegram_feedback_configured: isFeedbackTelegramConfigured(config),
      fcm_configured: isFcmConfigured(config),
      using_env_invite_fallback:
        Boolean(config.inviteCode) &&
        !envFallbackDisabled &&
        dbInviteCount === 0,
      runtime_limits: runtimeLimits,
      runtime_limit_overrides: runtimeLimitOverrides,
    },
  };
}

/**
 * Updates global registration & live runtime policy fields on `public.system_state` (`id = 1`).
 */
export async function updateOwnerSystemSettings(params: {
  supabase: SupabaseClient;
  config?: RuntimeConfig;
  ownerUserId: string;
  patch: z.infer<typeof OwnerSystemSettingsPatchSchema>;
  requestId: string;
}): Promise<{
  registration_mode: RegistrationMode;
  allowed_auth_methods: AllowedAuthMethods;
  max_users: number | null;
  runtime_limits: OwnerRuntimeLimits;
  runtime_limit_overrides: OwnerRuntimeLimitOverrides;
}> {
  const { supabase, config, ownerUserId, patch, requestId } = params;
  if (
    patch.allowed_auth_methods === 'google_only' &&
    config &&
    !isGoogleOAuthConfigured(config)
  ) {
    throw new ServiceError(
      400,
      'GOOGLE_OAUTH_NOT_CONFIGURED',
      'Cannot enforce Google-only registration while Google OAuth is not configured.',
    );
  }

  const limitKeys: Array<keyof OwnerRuntimeLimitOverrides> = [
    'signup_web_ip_max',
    'signup_web_global_max',
    'signup_native_ip_max',
    'signup_native_global_max',
    'feedback_enabled',
    'feedback_github_auto_publish',
    'feedback_user_hourly_max',
    'feedback_user_daily_max',
    'feedback_global_hourly_max',
    'feedback_github_daily_max',
    'feedback_max_images',
    'feedback_github_maturity_hours',
    'fcm_hourly_soft_high_cap',
    'fcm_hourly_hard_cap',
  ];

  const hasLimitChange = limitKeys.some((k) => patch[k] !== undefined);
  if (hasLimitChange) {
    const { data: currentRow, error: curErr } = await supabase
      .from('system_state')
      .select(
        'signup_web_ip_max, signup_web_global_max, signup_native_ip_max, signup_native_global_max, feedback_enabled, feedback_github_auto_publish, feedback_user_hourly_max, feedback_user_daily_max, feedback_global_hourly_max, feedback_github_daily_max, feedback_max_images, feedback_github_maturity_hours, fcm_hourly_soft_high_cap, fcm_hourly_hard_cap',
      )
      .eq('id', 1)
      .maybeSingle();
    if (curErr) {
      throw new Error(`Failed reading current runtime policy: ${curErr.message}`);
    }
    const mergedOverrides: OwnerRuntimeLimitOverrides = {
      ...extractRuntimeLimitOverrides(
        currentRow as Record<string, unknown> | null,
      ),
    };
    for (const k of limitKeys) {
      if (patch[k] !== undefined) {
        (mergedOverrides as unknown as Record<string, unknown>)[k] = patch[k];
      }
    }
    const envDef = buildEnvDefaultsFromConfig(config);
    const rawEffective: OwnerRuntimeLimits = {
      signup_web_ip_max:
        mergedOverrides.signup_web_ip_max ?? envDef.signup_web_ip_max ?? 15,
      signup_web_global_max:
        mergedOverrides.signup_web_global_max ?? envDef.signup_web_global_max ?? 300,
      signup_native_ip_max:
        mergedOverrides.signup_native_ip_max ?? envDef.signup_native_ip_max ?? 5,
      signup_native_global_max:
        mergedOverrides.signup_native_global_max ??
        envDef.signup_native_global_max ??
        30,
      feedback_enabled: mergedOverrides.feedback_enabled,
      feedback_github_auto_publish: mergedOverrides.feedback_github_auto_publish,
      feedback_user_hourly_max: mergedOverrides.feedback_user_hourly_max ?? 3,
      feedback_user_daily_max: mergedOverrides.feedback_user_daily_max ?? 5,
      feedback_global_hourly_max: mergedOverrides.feedback_global_hourly_max ?? 25,
      feedback_github_daily_max: mergedOverrides.feedback_github_daily_max ?? 10,
      feedback_max_images: mergedOverrides.feedback_max_images ?? 3,
      feedback_github_maturity_hours:
        mergedOverrides.feedback_github_maturity_hours ?? 24,
      fcm_hourly_soft_high_cap: mergedOverrides.fcm_hourly_soft_high_cap ?? 40,
      fcm_hourly_hard_cap: mergedOverrides.fcm_hourly_hard_cap ?? 100,
    };
    const crossErr = validateCrossFieldRuntimeLimits(rawEffective);
    if (crossErr) {
      throw new ServiceError(400, 'INVALID_RUNTIME_LIMITS', crossErr);
    }
  }

  const updates: Record<string, unknown> = {};
  if (patch.registration_mode !== undefined) {
    updates.registration_mode = patch.registration_mode;
  }
  if (patch.allowed_auth_methods !== undefined) {
    updates.allowed_auth_methods = patch.allowed_auth_methods;
  }
  if (patch.max_users !== undefined) {
    updates.max_users = patch.max_users;
  }
  for (const k of limitKeys) {
    if (patch[k] !== undefined) {
      updates[k] = patch[k];
    }
  }

  const { data, error } = await supabase
    .from('system_state')
    .update(updates)
    .eq('id', 1)
    .select(
      'registration_mode, allowed_auth_methods, max_users, signup_web_ip_max, signup_web_global_max, signup_native_ip_max, signup_native_global_max, feedback_enabled, feedback_github_auto_publish, feedback_user_hourly_max, feedback_user_daily_max, feedback_global_hourly_max, feedback_github_daily_max, feedback_max_images, feedback_github_maturity_hours, fcm_hourly_soft_high_cap, fcm_hourly_hard_cap',
    )
    .single();

  if (error || !data) {
    throw new Error(
      `Failed to update system settings: ${error?.message ?? 'Row missing'}`,
    );
  }

  invalidateRuntimePolicyCache();

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_settings_updated',
    request_id: requestId,
    summary: 'Owner updated system registration & runtime limits policy.',
    context: updates,
  });

  const savedOverrides = extractRuntimeLimitOverrides(
    data as Record<string, unknown>,
  );
  const savedLimits = resolveEffectiveRuntimeLimits({
    overrides: savedOverrides,
    envDefaults: buildEnvDefaultsFromConfig(config),
  });

  return {
    registration_mode: data.registration_mode as RegistrationMode,
    allowed_auth_methods: data.allowed_auth_methods as AllowedAuthMethods,
    max_users:
      data.max_users !== null && data.max_users !== undefined
        ? Number(data.max_users)
        : null,
    runtime_limits: savedLimits,
    runtime_limit_overrides: savedOverrides,
  };
}
