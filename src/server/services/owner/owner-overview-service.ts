import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import type {
  AllowedAuthMethods,
  OwnerOverview,
  RegistrationMode,
} from '@/domain/types';
import {
  isGoogleOAuthConfigured,
  isWebPushConfigured,
  type RuntimeConfig,
} from '../../config';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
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
        'registration_mode, allowed_auth_methods, max_users, env_invite_fallback_disabled, last_cron_tick_at, last_cron_ok_at, last_cron_failed_count',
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
    },
    system: {
      registration_mode: registrationMode,
      allowed_auth_methods: allowedAuthMethods,
      max_users: maxUsers,
      google_oauth_configured: isGoogleOAuthConfigured(config),
      web_push_configured: isWebPushConfigured(config),
      using_env_invite_fallback:
        Boolean(config.inviteCode) &&
        !envFallbackDisabled &&
        dbInviteCount === 0,
    },
  };
}

/**
 * Updates global registration policy fields on `public.system_state` (`id = 1`).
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

  const { data, error } = await supabase
    .from('system_state')
    .update(updates)
    .eq('id', 1)
    .select('registration_mode, allowed_auth_methods, max_users')
    .single();

  if (error || !data) {
    throw new Error(
      `Failed to update system settings: ${error?.message ?? 'Row missing'}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_settings_updated',
    request_id: requestId,
    summary: 'Owner updated system registration policy.',
    context: updates,
  });

  return {
    registration_mode: data.registration_mode as RegistrationMode,
    allowed_auth_methods: data.allowed_auth_methods as AllowedAuthMethods,
    max_users:
      data.max_users !== null && data.max_users !== undefined
        ? Number(data.max_users)
        : null,
  };
}
