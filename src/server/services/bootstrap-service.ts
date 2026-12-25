import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/domain/auth-rules';
import { APP_VERSION, MIN_CLIENT_VERSION } from '@/domain/changelog';
import type { AlarmRule } from '@/domain/scheduler';
import {
  addDaysIso,
  parseIsoDateParts,
  resolveIslamicDate,
} from '@/domain/prayer-engine';
import { buildStarterPack } from '@/domain/starter-pack';
import {
  buildTemplateBundle,
  customizeTemplateBundle,
  planTemplateMerge,
  type TemplateLevelId,
} from '@/domain/templates';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '@/domain/types';
import { deriveUserScopedUuid, scopeBundleForUser } from '@/domain/uuid-scope';
import type { z } from 'zod';
import type { AuthenticatedUser } from '../access/guard';
import {
  isFeedbackConfigured,
  isFeedbackGitHubConfigured,
  isFeedbackTelegramConfigured,
  isWebPushConfigured,
  type RuntimeConfig,
} from '../config';
import { chunkArray } from '../db/pagination';
import {
  fetchAppSettings,
  normalizeActionRow,
  normalizeAlarmRuleRow,
  normalizeAppSettingsRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import { fetchAllDailyLogsKeyset } from '../db/pagination';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';
import { getLiveRuntimeLimits } from './runtime-policy-cache';
import { assertValidIanaTimezone } from '../validation';
import { toAuthUser } from './auth-service';
import {
  MAX_ACTIONS_PER_USER,
  MAX_PERIODS_PER_USER,
  MAX_TARGET_VERSIONS_PER_USER,
  updateSettings,
  type SettingsPatchSchema,
} from './crud-service';

const LAST_SEEN_THROTTLE_MS = 15 * 60 * 1000;

export interface BootstrapResponse {
  server_now: string;
  app_version: string;
  min_client_version: string;
  web_push_configured: boolean;
  feedback_enabled: boolean;
  feedback_channels?: { telegram: boolean; github: boolean; max_images?: number };
  feedback_unread_count?: number;
  user: AuthUser;
  settings: AppSettings;
  periods: Period[];
  actions: Action[];
  target_versions: TargetVersion[];
  alarm_rules: AlarmRule[];
  daily_logs: DailyLog[];
}

function normalizeBootstrapUser(user: AuthenticatedUser | AuthUser): AuthUser {
  if ('isOwner' in user) {
    return toAuthUser(user);
  }
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name ?? null,
    is_owner: user.is_owner ?? false,
    has_password: user.has_password ?? true,
    google_linked: user.google_linked ?? false,
    google_email: user.google_email ?? null,
  };
}

async function stampLastSeenThrottled(
  supabase: SupabaseClient,
  userId: string,
  nowIso: string,
  knownLastSeenAt?: string | null,
): Promise<void> {
  try {
    let prevIso = knownLastSeenAt;
    if (prevIso === undefined) {
      const { data, error } = await supabase
        .from('users')
        .select('last_seen_at')
        .eq('id', userId)
        .maybeSingle();
      if (error) {
        return;
      }
      prevIso = data?.last_seen_at ? String(data.last_seen_at) : null;
    }
    const prevMs = prevIso ? Date.parse(prevIso) : NaN;
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(prevMs) || nowMs - prevMs > LAST_SEEN_THROTTLE_MS) {
      await supabase
        .from('users')
        .update({ last_seen_at: nowIso })
        .eq('id', userId);
    }
  } catch {
    // Best-effort activity stamp; never fail bootstrap
  }
}

export async function getBootstrap(params: {
  supabase: SupabaseClient;
  config?: RuntimeConfig;
  user: AuthenticatedUser | AuthUser;
  since?: string | null;
}): Promise<BootstrapResponse> {
  const { supabase, config, user, since } = params;
  const userId = user.id;

  let sinceMs: number | null = null;
  if (since !== undefined && since !== null && since.trim() !== '') {
    const parsed = Date.parse(since);
    if (!Number.isFinite(parsed)) {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        'Invalid since timestamp parameter.',
      );
    }
    sinceMs = parsed;
  }

  const serverNow = new Date().toISOString();

  const [settings, periodsRes, actionsRes, targetsRes, alarmRulesRes] =
    await Promise.all([
      fetchAppSettings(supabase, userId),
      supabase
        .from('periods')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('actions')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .order('effective_from', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('alarm_rules')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
    ]);

  if (periodsRes.error) {
    throw new Error(`Failed loading periods: ${periodsRes.error.message}`);
  }
  if (actionsRes.error) {
    throw new Error(`Failed loading actions: ${actionsRes.error.message}`);
  }
  if (targetsRes.error) {
    throw new Error(
      `Failed loading target_versions: ${targetsRes.error.message}`,
    );
  }
  if (alarmRulesRes.error) {
    throw new Error(
      `Failed loading alarm_rules: ${alarmRulesRes.error.message}`,
    );
  }

  const periods = (periodsRes.data ?? []).map((r) =>
    normalizePeriodRow(r as Record<string, unknown>),
  );
  const actions = (actionsRes.data ?? []).map((r) =>
    normalizeActionRow(r as Record<string, unknown>),
  );
  const target_versions = (targetsRes.data ?? []).map((r) =>
    normalizeTargetVersionRow(r as Record<string, unknown>),
  );
  const alarm_rules = (alarmRulesRes.data ?? []).map((r) =>
    normalizeAlarmRuleRow(r as Record<string, unknown>),
  );

  let daily_logs: DailyLog[];

  if (sinceMs !== null) {
    const overlapIso = new Date(sinceMs - 5 * 60 * 1000).toISOString();
    daily_logs = await fetchAllDailyLogsKeyset(supabase, userId, (q) =>
      q.gte('updated_at', overlapIso),
    );
  } else {
    const todayIslamic = resolveIslamicDate(Date.now(), settings);
    const cutoff90d = addDaysIso(todayIslamic, -90);
    const qadaaActionIds = actions
      .filter((a) => a.is_qadaa_eligible)
      .map((a) => a.id);

    const [recentLogs, openQadaaLogs] = await Promise.all([
      fetchAllDailyLogsKeyset(supabase, userId, (q) =>
        q.gte('log_date', cutoff90d),
      ),
      qadaaActionIds.length > 0
        ? (async () => {
            const chunks = chunkArray(qadaaActionIds, 100);
            const results = await Promise.all(
              chunks.map((idChunk) =>
                fetchAllDailyLogsKeyset(supabase, userId, (q) =>
                  q
                    .eq('status', 'MISSED')
                    .is('qadaa_dismissed_at', null)
                    .in('action_id', idChunk)
                    .or(
                      'availability_override.is.null,availability_override.neq.DISABLED',
                    ),
                ),
              ),
            );
            return results.flat();
          })()
        : Promise.resolve([] as DailyLog[]),
    ]);

    const dedup = new Map<string, DailyLog>();
    for (const log of recentLogs) {
      dedup.set(makeCellKey(log.action_id, log.log_date), log);
    }
    for (const log of openQadaaLogs) {
      dedup.set(makeCellKey(log.action_id, log.log_date), log);
    }

    daily_logs = Array.from(dedup.values()).sort((a, b) => {
      if (a.log_date !== b.log_date) {
        return a.log_date.localeCompare(b.log_date);
      }
      return a.action_id.localeCompare(b.action_id);
    });
  }

  const knownLastSeen =
    'lastSeenAt' in user ? user.lastSeenAt : undefined;
  void stampLastSeenThrottled(supabase, userId, serverNow, knownLastSeen);

  const [profileRes, unreadRes, liveLimitsRes] = await Promise.all([
    supabase
      .from('users')
      .select(
        'birth_year, gender, telegram_handle, whatsapp_phone, profile_onboarding_completed',
      )
      .eq('id', userId)
      .maybeSingle(),
    supabase
      .from('user_feedback_reports')
      .select('user_unread_count')
      .eq('user_id', userId)
      .gt('user_unread_count', 0),
    getLiveRuntimeLimits({ supabase, config }),
  ]);

  const baseUser = normalizeBootstrapUser(user);
  const profRow = (profileRes.data ?? null) as Record<string, unknown> | null;
  const enrichedUser: AuthUser = profRow
    ? {
        ...baseUser,
        birth_year:
          typeof profRow.birth_year === 'number'
            ? Number(profRow.birth_year)
            : null,
        gender:
          profRow.gender === 'male' || profRow.gender === 'female'
            ? (profRow.gender as 'male' | 'female')
            : null,
        telegram_handle:
          typeof profRow.telegram_handle === 'string' &&
          profRow.telegram_handle.length > 0
            ? profRow.telegram_handle
            : null,
        whatsapp_phone:
          typeof profRow.whatsapp_phone === 'string' &&
          profRow.whatsapp_phone.length > 0
            ? profRow.whatsapp_phone
            : null,
        profile_onboarding_completed:
          typeof profRow.profile_onboarding_completed === 'boolean'
            ? profRow.profile_onboarding_completed
            : true,
      }
    : baseUser;

  const feedbackUnreadCount = !unreadRes.error
    ? ((unreadRes.data ?? []) as Array<{ user_unread_count?: number }>).reduce(
        (sum, r) => sum + Number(r.user_unread_count ?? 0),
        0,
      )
    : 0;

  return {
    server_now: serverNow,
    app_version: APP_VERSION,
    min_client_version: config?.minClientVersion ?? MIN_CLIENT_VERSION,
    web_push_configured: config ? isWebPushConfigured(config) : false,
    feedback_enabled:
      Boolean(config && isFeedbackConfigured(config)) &&
      liveLimitsRes.limits.feedback_enabled,
    feedback_channels: config
      ? {
          telegram: isFeedbackTelegramConfigured(config),
          github: isFeedbackGitHubConfigured(config),
          max_images: liveLimitsRes.limits.feedback_max_images,
        }
      : { telegram: false, github: false, max_images: 3 },
    feedback_unread_count: feedbackUnreadCount,
    user: enrichedUser,
    settings,
    periods,
    actions,
    target_versions,
    alarm_rules,
    daily_logs,
  };
}

export type BootstrapInitMode = 'starter_pack' | 'blank' | 'template';

export async function initStarterPack(params: {
  supabase: SupabaseClient;
  userId: string;
  mode: BootstrapInitMode;
  level?: TemplateLevelId;
  excludedPeriodIds?: readonly string[];
  excludedActionIds?: readonly string[];
  customActions?: ReadonlyArray<{ id?: string; period_id: string; title: string }>;
  ntfyAllPeriodsEnabled?: boolean;
  settingsPatch?: z.infer<typeof SettingsPatchSchema>;
  requestId: string;
  activeFromIso?: string;
}): Promise<{
  ok: true;
  already_completed: boolean;
  onboarding_completed: true;
  mode: BootstrapInitMode;
  level?: TemplateLevelId;
  settings: AppSettings;
}> {
  const {
    supabase,
    userId,
    mode,
    level,
    excludedPeriodIds,
    excludedActionIds,
    customActions,
    ntfyAllPeriodsEnabled,
    settingsPatch,
    requestId,
    activeFromIso,
  } = params;
  let settings = await fetchAppSettings(supabase, userId);

  if (settings.onboarding_completed) {
    return {
      ok: true,
      already_completed: true,
      onboarding_completed: true,
      mode,
      ...(level ? { level } : {}),
      settings,
    };
  }

  // Validate active_from calendar date & template bundle BEFORE any DB mutation
  if (activeFromIso !== undefined) {
    try {
      parseIsoDateParts(activeFromIso);
    } catch {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        `Invalid calendar date for active_from: ${activeFromIso}`,
      );
    }
  }

  if (settingsPatch?.iana_timezone) {
    assertValidIanaTimezone(settingsPatch.iana_timezone);
  }

  const resolvedLevel: TemplateLevelId = level ?? 'level_1';
  const effectiveActiveFrom =
    activeFromIso ??
    resolveIslamicDate(Date.now(), {
      ...settings,
      ...(settingsPatch?.iana_timezone
        ? { iana_timezone: settingsPatch.iana_timezone }
        : {}),
      ...(settingsPatch?.latitude !== undefined
        ? { latitude: settingsPatch.latitude }
        : {}),
      ...(settingsPatch?.longitude !== undefined
        ? { longitude: settingsPatch.longitude }
        : {}),
      ...(settingsPatch?.calc_method
        ? { calc_method: settingsPatch.calc_method }
        : {}),
      ...(settingsPatch?.asr_madhhab
        ? { asr_madhhab: settingsPatch.asr_madhhab }
        : {}),
      ...(settingsPatch?.prayer_offsets
        ? { prayer_offsets: settingsPatch.prayer_offsets }
        : {}),
      ...(settingsPatch?.rollover_mode
        ? { rollover_mode: settingsPatch.rollover_mode }
        : {}),
    });

  let preparedBundle: ReturnType<typeof buildStarterPack> | null = null;

  if (mode === 'template') {
    const baseTemplate = buildTemplateBundle(resolvedLevel, effectiveActiveFrom);
    const excludedPeriods = new Set(excludedPeriodIds ?? []);
    const keptTemplatePeriodIds = new Set(
      baseTemplate.periods
        .filter((p) => !excludedPeriods.has(p.id))
        .map((p) => p.id),
    );

    const resolvedCustomActions: Array<{
      id: string;
      period_id: string;
      title: string;
    }> = [];

    for (let idx = 0; idx < (customActions ?? []).length; idx += 1) {
      const item = customActions![idx]!;
      if (!keptTemplatePeriodIds.has(item.period_id)) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          `custom_actions[${idx}].period_id (${item.period_id}) is not an active period in template "${resolvedLevel}".`,
        );
      }
      const id = deriveUserScopedUuid(
        userId,
        `custom:${item.id ?? `${resolvedLevel}:${item.period_id}:${idx}:${item.title.trim()}`}`,
      );
      resolvedCustomActions.push({
        id,
        period_id: item.period_id,
        title: item.title.trim(),
      });
    }

    const rawCustomized = customizeTemplateBundle({
      level: resolvedLevel,
      activeFromIso: effectiveActiveFrom,
      excludedPeriodIds,
      excludedActionIds,
      customActions: resolvedCustomActions,
      ntfyAllPeriodsEnabled,
    });

    if (rawCustomized.periods.length === 0 || rawCustomized.actions.length === 0) {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        'Template selection must retain at least 1 period and 1 action. Use mode "blank" to start empty.',
      );
    }

    preparedBundle = scopeBundleForUser(rawCustomized, userId);
  } else if (mode === 'starter_pack') {
    preparedBundle = scopeBundleForUser(
      buildStarterPack(effectiveActiveFrom),
      userId,
    );
  }

  // Apply and validate any optional Step 2 settings patch BEFORE seeding schema rows
  if (settingsPatch && Object.keys(settingsPatch).length > 0) {
    const updatedSettingsRes = await updateSettings({
      supabase,
      userId,
      patch: settingsPatch,
      requestId,
    });
    settings = updatedSettingsRes.settings;
  }

  let seededPeriodsCount = 0;
  let seededActionsCount = 0;

  if (preparedBundle) {
    seededPeriodsCount = preparedBundle.periods.length;
    seededActionsCount = preparedBundle.actions.length;

    if (
      preparedBundle.periods.length > 0 ||
      preparedBundle.actions.length > 0 ||
      preparedBundle.targetVersions.length > 0
    ) {
      const { error: rpcErr } = await supabase.rpc(
        'upsert_import_entities_atomic',
        {
          p_user_id: userId,
          p_periods: preparedBundle.periods,
          p_actions: preparedBundle.actions,
          p_target_versions: preparedBundle.targetVersions,
        },
      );
      if (rpcErr) {
        throw new Error(`Template atomic seed failed: ${rpcErr.message}`);
      }
    }
  }

  const { data: updatedRow, error: sErr } = await supabase
    .from('app_settings')
    .update({
      onboarding_completed: true,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
    .select('*')
    .single();

  if (sErr || !updatedRow) {
    throw new Error(
      `Failed completing onboarding flag: ${sErr?.message ?? 'missing row'}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'onboarding_initialized',
    request_id: requestId,
    entity_type: 'app_settings',
    entity_id: userId,
    summary:
      mode === 'template'
        ? `Initialized onboarding with template ${level ?? 'level_1'} (${seededPeriodsCount} periods, ${seededActionsCount} actions).`
        : `Initialized onboarding in ${mode} mode.`,
    context: {
      mode,
      level: level ?? null,
      periods_count: seededPeriodsCount,
      actions_count: seededActionsCount,
      custom_actions_count: customActions?.length ?? 0,
    },
  });

  return {
    ok: true,
    already_completed: false,
    onboarding_completed: true,
    mode,
    ...(level ? { level } : {}),
    settings: normalizeAppSettingsRow(updatedRow as Record<string, unknown>),
  };
}

export interface MergeTemplateResult {
  ok: true;
  level: TemplateLevelId;
  added_periods: number;
  added_actions: number;
  added_target_versions: number;
  skipped_existing_actions: number;
  matched_existing_periods: number;
}

/**
 * Non-destructively merges net-new periods/actions/targets from a template level
 * into an already-initialized workspace while preserving 100% of existing logs,
 * actions, targets, and periods.
 */
export async function mergeTemplateIntoWorkspace(params: {
  supabase: SupabaseClient;
  userId: string;
  level: TemplateLevelId;
  excludedPeriodIds?: readonly string[];
  excludedActionIds?: readonly string[];
  activeFromIso?: string;
  requestId: string;
}): Promise<MergeTemplateResult> {
  const {
    supabase,
    userId,
    level,
    excludedPeriodIds,
    excludedActionIds,
    activeFromIso,
    requestId,
  } = params;

  const settings = await fetchAppSettings(supabase, userId);
  if (!settings.onboarding_completed) {
    throw new ServiceError(
      409,
      'CONFLICT',
      'Workspace is not initialized yet. Use /api/bootstrap/init first.',
    );
  }

  if (activeFromIso !== undefined) {
    try {
      parseIsoDateParts(activeFromIso);
    } catch {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        `Invalid calendar date for active_from: ${activeFromIso}`,
      );
    }
  }

  const effectiveActiveFrom =
    activeFromIso ?? resolveIslamicDate(Date.now(), settings);

  const [periodsRes, actionsRes, targetsRes] = await Promise.all([
    supabase
      .from('periods')
      .select('*')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('actions')
      .select('*')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true }),
    supabase.from('target_versions').select('id').eq('user_id', userId),
  ]);

  if (periodsRes.error) {
    throw new Error(`Failed loading periods for merge: ${periodsRes.error.message}`);
  }
  if (actionsRes.error) {
    throw new Error(`Failed loading actions for merge: ${actionsRes.error.message}`);
  }
  if (targetsRes.error) {
    throw new Error(
      `Failed loading target_versions for merge: ${targetsRes.error.message}`,
    );
  }

  const existingPeriods = (periodsRes.data ?? []).map((r) =>
    normalizePeriodRow(r as Record<string, unknown>),
  );
  const existingActions = (actionsRes.data ?? []).map((r) =>
    normalizeActionRow(r as Record<string, unknown>),
  );
  const existingTargetVersionIds = (targetsRes.data ?? [])
    .map((r) => String((r as Record<string, unknown>).id ?? ''))
    .filter(Boolean);

  const plan = planTemplateMerge({
    level,
    activeFromIso: effectiveActiveFrom,
    existingPeriods,
    existingActions,
    existingTargetVersionIds,
    excludedPeriodIds,
    excludedActionIds,
    userId,
  });

  if (existingPeriods.length + plan.newPeriods.length > MAX_PERIODS_PER_USER) {
    throw new ServiceError(
      409,
      'ENTITY_LIMIT_REACHED',
      `Template merge would exceed maximum of ${MAX_PERIODS_PER_USER} periods per account.`,
    );
  }
  if (existingActions.length + plan.newActions.length > MAX_ACTIONS_PER_USER) {
    throw new ServiceError(
      409,
      'ENTITY_LIMIT_REACHED',
      `Template merge would exceed maximum of ${MAX_ACTIONS_PER_USER} actions per account.`,
    );
  }
  if (
    existingTargetVersionIds.length + plan.newTargetVersions.length >
    MAX_TARGET_VERSIONS_PER_USER
  ) {
    throw new ServiceError(
      409,
      'ENTITY_LIMIT_REACHED',
      `Template merge would exceed maximum of ${MAX_TARGET_VERSIONS_PER_USER} target versions per account.`,
    );
  }

  if (
    plan.newPeriods.length > 0 ||
    plan.newActions.length > 0 ||
    plan.newTargetVersions.length > 0
  ) {
    const { error: rpcErr } = await supabase.rpc(
      'upsert_import_entities_atomic',
      {
        p_user_id: userId,
        p_periods: plan.newPeriods,
        p_actions: plan.newActions,
        p_target_versions: plan.newTargetVersions,
      },
    );
    if (rpcErr) {
      throw new Error(`Template atomic merge failed: ${rpcErr.message}`);
    }
  }

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'template_merged',
    request_id: requestId,
    entity_type: 'app_settings',
    entity_id: userId,
    summary: `Merged template ${level}: +${plan.newPeriods.length} periods, +${plan.newActions.length} actions (skipped ${plan.skippedExistingActionsCount} existing).`,
    context: {
      level,
      added_periods: plan.newPeriods.length,
      added_actions: plan.newActions.length,
      added_target_versions: plan.newTargetVersions.length,
      skipped_existing_actions: plan.skippedExistingActionsCount,
      matched_existing_periods: plan.matchedExistingPeriodsCount,
    },
  });

  return {
    ok: true,
    level,
    added_periods: plan.newPeriods.length,
    added_actions: plan.newActions.length,
    added_target_versions: plan.newTargetVersions.length,
    skipped_existing_actions: plan.skippedExistingActionsCount,
    matched_existing_periods: plan.matchedExistingPeriodsCount,
  };
}

export interface ResetWorkspaceResult {
  ok: true;
  onboarding_completed: false;
  settings: AppSettings;
}

/**
 * Safely resets schedule & log tables so the user can re-run the 3-Level Onboarding Wizard
 * from a clean slate while preserving device/location/ntfy/UI settings and audit logs.
 */
export async function resetWorkspaceForOnboarding(params: {
  supabase: SupabaseClient;
  userId: string;
  requestId: string;
}): Promise<ResetWorkspaceResult> {
  const { supabase, userId, requestId } = params;

  const { data: deletedCounts, error: rpcErr } = await supabase.rpc(
    'reset_workspace_atomic',
    { p_user_id: userId },
  );
  if (rpcErr) {
    throw new Error(`Workspace reset failed: ${rpcErr.message}`);
  }

  const settings = await fetchAppSettings(supabase, userId);

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'workspace_reset',
    request_id: requestId,
    entity_type: 'app_settings',
    entity_id: userId,
    summary:
      'Reset workspace schedule and logs to return to 3-level onboarding wizard (preferences preserved).',
    context: {
      preserved_settings: true,
      workspace_epoch: settings.workspace_epoch,
      deleted_counts:
        deletedCounts && typeof deletedCounts === 'object'
          ? deletedCounts
          : null,
    },
  });

  return {
    ok: true,
    onboarding_completed: false,
    settings,
  };
}
