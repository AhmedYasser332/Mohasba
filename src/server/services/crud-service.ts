import type { SupabaseClient } from '@supabase/supabase-js';
import { AppBadgeModeSchema } from '@/domain/badge';
import {
  applyDisabledDaysScheduleUpdate,
  getActionBoundPeriodIds,
  normalizeDisabledDaysList,
} from '@/domain/lifecycle';
import { parseIsoDateParts, resolveIslamicDate } from '@/domain/prayer-engine';
import { countOpenQadaaForAction } from '@/domain/qadaa';
import {
  ActionSchema,
  AnalyticsRoleSchema,
  AsrMadhhabSchema,
  AuditLogCategorySchema,
  AuditLogLevelSchema,
  CalcMethodSchema,
  DefaultHomeViewSchema,
  DefaultWeekModeSchema,
  DisabledDaysScheduleEntrySchema,
  EnterKeyModeSchema,
  HhmmSchema,
  IsoDateSchema,
  KeyboardShortcutsMapSchema,
  NtfyModeSchema,
  PeriodSchema,
  PeriodSideSchema,
  PrayerAnchorSchema,
  PrayerOffsetsSchema,
  RolloverModeSchema,
  TargetDirectionSchema,
  WeekdaySchema,
  type Action,
  type AppSettings,
  type AuditLogEntry,
  type NtfyStatusMeta,
  type Period,
  type TargetVersion,
} from '@/domain/types';
import { z } from 'zod';
import {
  buildNtfyStatusMeta,
  extractNtfySecretsFromRow,
  fetchAppSettings,
  normalizeActionRow,
  normalizeAppSettingsRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import { chunkArray, fetchAllDailyLogsKeyset } from '../db/pagination';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';
import {
  validateNtfyTopicUrl,
  validateNtfyTopicUrlWithDns,
} from '../security/ntfy-url';
import { assertValidIanaTimezone } from '../validation';

export const MAX_PERIODS_PER_USER = 50;
export const MAX_ACTIONS_PER_USER = 250;
export const MAX_TARGET_VERSIONS_PER_USER = 1000;

function validateCalendarIsoDate(iso: string, fieldName: string): void {
  try {
    parseIsoDateParts(iso);
  } catch {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      `Invalid calendar date for ${fieldName}: ${iso}`,
    );
  }
}

export const SettingsPatchSchema = z
  .object({
    rollover_mode: RolloverModeSchema.optional(),
    iana_timezone: z.string().trim().min(1).max(64).optional(),
    city_name: z.string().trim().min(1).max(100).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    calc_method: CalcMethodSchema.optional(),
    asr_madhhab: AsrMadhhabSchema.optional(),
    prayer_offsets: PrayerOffsetsSchema.optional(),
    week_start_day: z.number().int().min(0).max(6).optional(),
    ntfy_master_enabled: z.boolean().optional(),
    quiet_start_hhmm: HhmmSchema.nullable().optional(),
    quiet_end_hhmm: HhmmSchema.nullable().optional(),
    digest_enabled: z.boolean().optional(),
    digest_hhmm: HhmmSchema.optional(),
    backup_reminder_enabled: z.boolean().optional(),
    show_catchup_banner: z.boolean().optional(),
    show_normal_day_badge: z.boolean().optional(),
    show_hijri_date: z.boolean().optional(),
    exclude_multi_bound_from_bulk_done: z.boolean().optional(),
    ntfy_multi_bound_last_only: z.boolean().optional(),
    tutorial_completed_at: z.string().datetime({ offset: true }).nullable().optional(),
    default_home_view: DefaultHomeViewSchema.optional(),
    default_week_mode: DefaultWeekModeSchema.optional(),
    enter_key_mode: EnterKeyModeSchema.optional(),
    keyboard_shortcuts: KeyboardShortcutsMapSchema.optional(),
    web_push_enabled: z.boolean().optional(),
    app_badge_mode: AppBadgeModeSchema.optional(),
    last_seen_changelog_version: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .nullable()
      .optional(),
    ntfy_topic_url: z.string().nullable().optional(),
    ntfy_access_token: z.string().nullable().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one settings field must be provided.',
  });

export async function updateSettings(params: {
  supabase: SupabaseClient;
  userId: string;
  patch: z.infer<typeof SettingsPatchSchema>;
  requestId: string;
}): Promise<{ settings: AppSettings } & NtfyStatusMeta> {
  const { supabase, userId, patch, requestId } = params;

  if (patch.iana_timezone) {
    assertValidIanaTimezone(patch.iana_timezone);
  }

  const { ntfy_topic_url, ntfy_access_token, ...safePatch } = patch;
  const dbPatch: Record<string, unknown> = {
    ...safePatch,
    updated_at: new Date().toISOString(),
  };

  if (ntfy_topic_url !== undefined) {
    if (ntfy_topic_url === null || ntfy_topic_url.trim() === '') {
      dbPatch.ntfy_topic_url = null;
    } else {
      const staticCheck = validateNtfyTopicUrl(ntfy_topic_url);
      if (!staticCheck.ok) {
        throw new ServiceError(400, 'VALIDATION_ERROR', staticCheck.reason);
      }
      const dnsCheck = await validateNtfyTopicUrlWithDns(staticCheck.url);
      if (!dnsCheck.ok) {
        throw new ServiceError(400, 'VALIDATION_ERROR', dnsCheck.reason);
      }
      dbPatch.ntfy_topic_url = dnsCheck.url;
    }
  }

  if (ntfy_access_token !== undefined) {
    if (ntfy_access_token === null || ntfy_access_token === '') {
      dbPatch.ntfy_access_token = null;
    } else {
      const trimmedToken = ntfy_access_token.trim();
      if (
        trimmedToken.length < 1 ||
        trimmedToken.length > 500 ||
        !/^[\x21-\x7E]+$/.test(trimmedToken)
      ) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'ntfy access token must be 1..500 visible ASCII characters without whitespace or control characters.',
        );
      }
      dbPatch.ntfy_access_token = trimmedToken;
    }
  }

  const { data, error } = await supabase
    .from('app_settings')
    .update(dbPatch)
    .eq('user_id', userId)
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(
      `Failed updating app_settings: ${error?.message ?? 'missing row'}`,
    );
  }

  const row = data as Record<string, unknown>;
  const { ntfyTopicUrlDb, ntfyAccessTokenDb } = extractNtfySecretsFromRow(row);
  const ntfyMeta = buildNtfyStatusMeta({
    ntfyTopicUrlDb,
    ntfyAccessTokenDb,
  });

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'settings_updated',
    request_id: requestId,
    entity_type: 'app_settings',
    entity_id: userId,
    summary: 'Updated application settings.',
    context: { updated_fields: Object.keys(patch) },
  });

  return {
    settings: normalizeAppSettingsRow(row),
    ...ntfyMeta,
  };
}

export const CreatePeriodInputSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(80),
  side: PeriodSideSchema,
  sort_order: z.number().int().default(0),
  start_anchor: PrayerAnchorSchema.nullable().default(null),
  start_offset_min: z.number().int().min(-360).max(360).default(0),
  start_fixed_hhmm: HhmmSchema.nullable().default(null),
  end_anchor: PrayerAnchorSchema.nullable().default(null),
  end_offset_min: z.number().int().min(-360).max(360).default(0),
  end_fixed_hhmm: HhmmSchema.nullable().default(null),
  ntfy_enabled: z.boolean().default(true),
  ntfy_mode: NtfyModeSchema.nullable().default('pre_expiry'),
  ntfy_offset_min: z.number().int().min(1).max(180).default(25),
  active_from: IsoDateSchema.optional(),
});

export async function createPeriod(params: {
  supabase: SupabaseClient;
  userId: string;
  input: z.infer<typeof CreatePeriodInputSchema>;
  requestId: string;
}): Promise<{ period: Period }> {
  const { supabase, userId, input, requestId } = params;

  const { count: periodCount, error: periodCountErr } = await supabase
    .from('periods')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (periodCountErr) {
    throw new Error(`Failed counting user periods: ${periodCountErr.message}`);
  }
  if (typeof periodCount === 'number' && periodCount >= MAX_PERIODS_PER_USER) {
    throw new ServiceError(
      409,
      'ENTITY_LIMIT_REACHED',
      `Maximum of ${MAX_PERIODS_PER_USER} periods per account reached.`,
    );
  }

  const settings = await fetchAppSettings(supabase, userId);
  const activeFrom =
    input.active_from ?? resolveIslamicDate(Date.now(), settings);
  validateCalendarIsoDate(activeFrom, 'active_from');

  const candidate: Period = {
    id: input.id ?? crypto.randomUUID(),
    title: input.title,
    side: input.side,
    sort_order: input.sort_order,
    start_anchor: input.side === 'DAILY_GROUP' ? null : input.start_anchor,
    start_offset_min: input.start_offset_min,
    start_fixed_hhmm:
      input.side === 'DAILY_GROUP' ? null : input.start_fixed_hhmm,
    end_anchor: input.side === 'DAILY_GROUP' ? null : input.end_anchor,
    end_offset_min: input.end_offset_min,
    end_fixed_hhmm: input.side === 'DAILY_GROUP' ? null : input.end_fixed_hhmm,
    ntfy_enabled: input.ntfy_enabled,
    ntfy_mode: input.ntfy_mode,
    ntfy_offset_min: input.ntfy_offset_min,
    active_from: activeFrom,
    archived_at: null,
  };

  const validated = PeriodSchema.safeParse(candidate);
  if (!validated.success) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'Invalid period configuration.',
      validated.error.flatten(),
    );
  }

  const { data, error } = await supabase
    .from('periods')
    .insert({ ...validated.data, user_id: userId })
    .select('*')
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new ServiceError(
        409,
        'ID_CONFLICT',
        'A period with this identifier already exists.',
      );
    }
    throw new Error(`Failed creating period: ${error.message}`);
  }
  if (!data) {
    throw new Error('Failed creating period: unknown');
  }

  const period = normalizePeriodRow(data as Record<string, unknown>);

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'period_created',
    request_id: requestId,
    entity_type: 'period',
    entity_id: period.id,
    summary: `Created period (${period.side}).`,
    context: { side: period.side },
  });

  return { period };
}

export const UpdatePeriodInputSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    sort_order: z.number().int().optional(),
    start_anchor: PrayerAnchorSchema.nullable().optional(),
    start_offset_min: z.number().int().min(-360).max(360).optional(),
    start_fixed_hhmm: HhmmSchema.nullable().optional(),
    end_anchor: PrayerAnchorSchema.nullable().optional(),
    end_offset_min: z.number().int().min(-360).max(360).optional(),
    end_fixed_hhmm: HhmmSchema.nullable().optional(),
    ntfy_enabled: z.boolean().optional(),
    ntfy_mode: NtfyModeSchema.nullable().optional(),
    ntfy_offset_min: z.number().int().min(1).max(180).optional(),
    archived_at: IsoDateSchema.nullable().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one period field must be provided.',
  });

export async function updatePeriod(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  patch: z.infer<typeof UpdatePeriodInputSchema>;
  requestId: string;
}): Promise<{ period: Period }> {
  const { supabase, userId, id, patch, requestId } = params;

  if (patch.archived_at) {
    validateCalendarIsoDate(patch.archived_at, 'archived_at');
  }

  const { data: existingRow, error: fetchErr } = await supabase
    .from('periods')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed loading period: ${fetchErr.message}`);
  }
  if (!existingRow) {
    throw new ServiceError(404, 'NOT_FOUND', `Period ${id} not found.`);
  }

  const existing = normalizePeriodRow(existingRow as Record<string, unknown>);
  const merged: Period = {
    ...existing,
    ...patch,
  };

  const validated = PeriodSchema.safeParse(merged);
  if (!validated.success) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'Invalid period update.',
      validated.error.flatten(),
    );
  }

  const { data: updatedRow, error: updateErr } = await supabase
    .from('periods')
    .update({
      ...patch,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .single();

  if (updateErr || !updatedRow) {
    throw new Error(
      `Failed updating period: ${updateErr?.message ?? 'unknown'}`,
    );
  }

  const period = normalizePeriodRow(updatedRow as Record<string, unknown>);

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'period_updated',
    request_id: requestId,
    entity_type: 'period',
    entity_id: period.id,
    summary: `Updated period ${period.id}.`,
    context: { updated_fields: Object.keys(patch) },
  });

  return { period };
}

export const CreateActionInputSchema = z.object({
  id: z.string().uuid().optional(),
  period_id: z.string().uuid(),
  bound_time_period_id: z.string().uuid().nullable().default(null),
  bound_time_period_ids: z.array(z.string().uuid()).max(20).optional(),
  title: z.string().trim().min(1).max(120),
  sort_order: z.number().int().default(0),
  is_mosque_action: z.boolean().default(false),
  is_qadaa_eligible: z.boolean().default(false),
  supports_percentage: z.boolean().default(false),
  include_in_normal_day_preset: z.boolean().default(false),
  analytics_role: AnalyticsRoleSchema.default('standard'),
  default_disabled_days: z.array(WeekdaySchema).default([]),
  disabled_days_schedule: z
    .array(DisabledDaysScheduleEntrySchema)
    .max(50)
    .optional(),
  disabled_days_effective_from: IsoDateSchema.optional(),
  apply_disabled_days_from_start: z.boolean().optional(),
  active_from: IsoDateSchema.optional(),
  initial_target: z
    .object({
      id: z.string().uuid().optional(),
      effective_from: IsoDateSchema.optional(),
      target_label: z.string().trim().min(1).max(80),
      target_value: z.number().positive().nullable().default(null),
      target_unit: z.string().trim().min(1).max(32).nullable().default(null),
      direction: TargetDirectionSchema.default('level_up'),
    })
    .optional(),
});

export async function createAction(params: {
  supabase: SupabaseClient;
  userId: string;
  input: z.infer<typeof CreateActionInputSchema>;
  requestId: string;
}): Promise<{ action: Action; target_version: TargetVersion | null }> {
  const { supabase, userId, input, requestId } = params;
  const settings = await fetchAppSettings(supabase, userId);
  const activeFrom =
    input.active_from ?? resolveIslamicDate(Date.now(), settings);
  validateCalendarIsoDate(activeFrom, 'active_from');

  const initialTargetEffectiveFrom = input.initial_target
    ? (input.initial_target.effective_from ?? activeFrom)
    : null;
  if (initialTargetEffectiveFrom !== null) {
    validateCalendarIsoDate(
      initialTargetEffectiveFrom,
      'initial_target.effective_from',
    );
  }

  const { data: periodRow, error: periodErr } = await supabase
    .from('periods')
    .select('id, side')
    .eq('id', input.period_id)
    .eq('user_id', userId)
    .maybeSingle();

  if (periodErr) {
    throw new Error(`Failed verifying period_id: ${periodErr.message}`);
  }
  if (!periodRow) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      `period_id ${input.period_id} does not exist.`,
    );
  }

  const { count: actionCount, error: actionCountErr } = await supabase
    .from('actions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (actionCountErr) {
    throw new Error(`Failed counting user actions: ${actionCountErr.message}`);
  }
  if (typeof actionCount === 'number' && actionCount >= MAX_ACTIONS_PER_USER) {
    throw new ServiceError(
      409,
      'ENTITY_LIMIT_REACHED',
      `Maximum of ${MAX_ACTIONS_PER_USER} actions per account reached.`,
    );
  }

  const requestedBoundIds = Array.from(
    new Set(
      input.bound_time_period_ids !== undefined
        ? input.bound_time_period_ids
        : input.bound_time_period_id
          ? [input.bound_time_period_id]
          : [],
    ),
  );

  if (periodRow.side === 'TIME_BOUND' && requestedBoundIds.length > 0) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'bound_time_period_id is only allowed for DAILY_GROUP actions.',
    );
  }

  if (requestedBoundIds.length > 0) {
    const { data: boundRows, error: boundErr } = await supabase
      .from('periods')
      .select('id, side')
      .in('id', requestedBoundIds)
      .eq('user_id', userId);
    if (boundErr) {
      throw new Error(
        `Failed verifying bound_time_period_ids: ${boundErr.message}`,
      );
    }
    const validTimeBoundSet = new Set(
      (boundRows ?? [])
        .filter((r) => r.side === 'TIME_BOUND')
        .map((r) => String(r.id)),
    );
    for (const bid of requestedBoundIds) {
      if (!validTimeBoundSet.has(bid)) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'bound_time_period_id must reference an existing TIME_BOUND period.',
        );
      }
    }
  }

  const normalizedDisabledDays = normalizeDisabledDaysList(
    input.default_disabled_days,
  );
  let initialSchedule = input.disabled_days_schedule ?? [];
  if (
    initialSchedule.length === 0 &&
    input.disabled_days_effective_from &&
    !input.apply_disabled_days_from_start &&
    normalizedDisabledDays.length > 0
  ) {
    validateCalendarIsoDate(
      input.disabled_days_effective_from,
      'disabled_days_effective_from',
    );
    initialSchedule = [
      {
        effective_from: input.disabled_days_effective_from,
        disabled_days: normalizedDisabledDays,
      },
    ];
  }

  const effectiveBoundIds =
    periodRow.side === 'TIME_BOUND' ? [] : requestedBoundIds;

  const candidateAction: Action = {
    id: input.id ?? crypto.randomUUID(),
    period_id: input.period_id,
    bound_time_period_id: effectiveBoundIds[0] ?? null,
    bound_time_period_ids: effectiveBoundIds,
    title: input.title,
    sort_order: input.sort_order,
    is_mosque_action: input.is_mosque_action,
    is_qadaa_eligible: input.is_qadaa_eligible,
    supports_percentage: input.supports_percentage,
    include_in_normal_day_preset: input.include_in_normal_day_preset,
    analytics_role: input.analytics_role,
    default_disabled_days: normalizedDisabledDays,
    disabled_days_schedule: initialSchedule,
    active_from: activeFrom,
    archived_at: null,
  };

  const validated = ActionSchema.safeParse(candidateAction);
  if (!validated.success) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'Invalid action payload.',
      validated.error.flatten(),
    );
  }

  if (input.initial_target && initialTargetEffectiveFrom !== null) {
    const { count: existingTvCount, error: tvCountErr } = await supabase
      .from('target_versions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    if (tvCountErr) {
      throw new Error(
        `Failed checking target_versions limit: ${tvCountErr.message}`,
      );
    }
    if (
      typeof existingTvCount === 'number' &&
      existingTvCount >= MAX_TARGET_VERSIONS_PER_USER
    ) {
      throw new ServiceError(
        409,
        'ENTITY_LIMIT_REACHED',
        `Maximum of ${MAX_TARGET_VERSIONS_PER_USER} target versions per account reached.`,
      );
    }
  }

  const { data: insertedAction, error: insertErr } = await supabase
    .from('actions')
    .insert({ ...validated.data, user_id: userId })
    .select('*')
    .single();

  if (insertErr) {
    if (insertErr.code === '23505') {
      throw new ServiceError(
        409,
        'ID_CONFLICT',
        'An action with this identifier already exists.',
      );
    }
    throw new Error(`Failed creating action: ${insertErr.message}`);
  }
  if (!insertedAction) {
    throw new Error('Failed creating action: unknown');
  }

  const action = normalizeActionRow(insertedAction as Record<string, unknown>);
  let targetVersion: TargetVersion | null = null;

  if (input.initial_target && initialTargetEffectiveFrom !== null) {
    const { data: tvData, error: tvErr } = await supabase
      .from('target_versions')
      .insert({
        id: input.initial_target.id ?? crypto.randomUUID(),
        user_id: userId,
        action_id: action.id,
        effective_from: initialTargetEffectiveFrom,
        target_label: input.initial_target.target_label,
        target_value: input.initial_target.target_value,
        target_unit: input.initial_target.target_unit,
        direction: input.initial_target.direction,
      })
      .select('*')
      .single();

    if (tvErr || !tvData) {
      await supabase
        .from('actions')
        .delete()
        .eq('id', action.id)
        .eq('user_id', userId);
      if (tvErr?.code === '23505') {
        throw new ServiceError(
          409,
          'ID_CONFLICT',
          'Initial target version identifier already exists.',
        );
      }
      throw new Error(
        `Failed creating initial target_version: ${tvErr?.message ?? 'unknown'}`,
      );
    }
    targetVersion = normalizeTargetVersionRow(
      tvData as Record<string, unknown>,
    );
  }

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'action_created',
    request_id: requestId,
    entity_type: 'action',
    entity_id: action.id,
    summary: `Created action ${action.id}.`,
    context: {
      period_id: action.period_id,
      has_initial_target: Boolean(targetVersion),
    },
  });

  return { action, target_version: targetVersion };
}

export const UpdateActionInputSchema = z
  .object({
    period_id: z.string().uuid().optional(),
    bound_time_period_id: z.string().uuid().nullable().optional(),
    bound_time_period_ids: z.array(z.string().uuid()).max(20).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    sort_order: z.number().int().optional(),
    is_mosque_action: z.boolean().optional(),
    is_qadaa_eligible: z.boolean().optional(),
    supports_percentage: z.boolean().optional(),
    include_in_normal_day_preset: z.boolean().optional(),
    analytics_role: AnalyticsRoleSchema.optional(),
    default_disabled_days: z.array(WeekdaySchema).optional(),
    disabled_days_schedule: z
      .array(DisabledDaysScheduleEntrySchema)
      .max(50)
      .optional(),
    disabled_days_effective_from: IsoDateSchema.optional(),
    apply_disabled_days_from_start: z.boolean().optional(),
    archived_at: IsoDateSchema.nullable().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one action field must be provided.',
  });

export async function updateAction(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  patch: z.infer<typeof UpdateActionInputSchema>;
  requestId: string;
}): Promise<{ action: Action; open_qadaa_warning_count?: number }> {
  const { supabase, userId, id, patch, requestId } = params;

  if (patch.archived_at) {
    validateCalendarIsoDate(patch.archived_at, 'archived_at');
  }

  const [{ data: existingRow, error: fetchErr }, settings] = await Promise.all([
    supabase
      .from('actions')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle(),
    fetchAppSettings(supabase, userId),
  ]);

  if (fetchErr) {
    throw new Error(`Failed loading action: ${fetchErr.message}`);
  }
  if (!existingRow) {
    throw new ServiceError(404, 'NOT_FOUND', `Action ${id} not found.`);
  }

  const existing = normalizeActionRow(existingRow as Record<string, unknown>);

  const targetPeriodId = patch.period_id ?? existing.period_id;
  const { data: targetPeriodRow, error: pErr } = await supabase
    .from('periods')
    .select('id, side')
    .eq('id', targetPeriodId)
    .eq('user_id', userId)
    .maybeSingle();
  if (pErr) throw new Error(`Failed verifying period_id: ${pErr.message}`);
  if (!targetPeriodRow) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      `period_id ${targetPeriodId} does not exist.`,
    );
  }

  const isTargetTimeBound = targetPeriodRow.side === 'TIME_BOUND';
  const hasBoundPatch =
    patch.bound_time_period_ids !== undefined ||
    patch.bound_time_period_id !== undefined;
  const requestedBoundIds = hasBoundPatch
    ? Array.from(
        new Set(
          patch.bound_time_period_ids !== undefined
            ? patch.bound_time_period_ids
            : patch.bound_time_period_id
              ? [patch.bound_time_period_id]
              : [],
        ),
      )
    : getActionBoundPeriodIds(existing);

  if (isTargetTimeBound && hasBoundPatch && requestedBoundIds.length > 0) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'bound_time_period_id is only allowed for DAILY_GROUP actions.',
    );
  }

  if (hasBoundPatch && requestedBoundIds.length > 0) {
    const { data: bRows, error: bErr } = await supabase
      .from('periods')
      .select('id, side')
      .in('id', requestedBoundIds)
      .eq('user_id', userId);
    if (bErr) {
      throw new Error(`Failed verifying bound_time_period_ids: ${bErr.message}`);
    }
    const validTimeBoundSet = new Set(
      (bRows ?? [])
        .filter((r) => r.side === 'TIME_BOUND')
        .map((r) => String(r.id)),
    );
    for (const bid of requestedBoundIds) {
      if (!validTimeBoundSet.has(bid)) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          'bound_time_period_id must reference an existing TIME_BOUND period.',
        );
      }
    }
  }

  const {
    disabled_days_effective_from: effectiveFromInput,
    apply_disabled_days_from_start: applyFromStartInput,
    ...restPatch
  } = patch;

  let disabledPatch:
    | {
        default_disabled_days: number[];
        disabled_days_schedule: NonNullable<Action['disabled_days_schedule']>;
      }
    | undefined;

  if (patch.disabled_days_schedule !== undefined) {
    const sorted = [...patch.disabled_days_schedule]
      .map((entry) => {
        validateCalendarIsoDate(
          entry.effective_from,
          'disabled_days_schedule.effective_from',
        );
        return {
          effective_from: entry.effective_from,
          disabled_days: normalizeDisabledDaysList(entry.disabled_days),
        };
      })
      .sort((a, b) => a.effective_from.localeCompare(b.effective_from));
    const latest = sorted[sorted.length - 1];
    disabledPatch = {
      disabled_days_schedule: sorted,
      default_disabled_days:
        patch.default_disabled_days !== undefined
          ? normalizeDisabledDaysList(patch.default_disabled_days)
          : latest
            ? latest.disabled_days
            : existing.default_disabled_days,
    };
  } else if (patch.default_disabled_days !== undefined) {
    const hasExistingSchedule =
      Array.isArray(existing.disabled_days_schedule) &&
      existing.disabled_days_schedule.length > 0;
    if (
      effectiveFromInput !== undefined ||
      applyFromStartInput !== undefined ||
      hasExistingSchedule
    ) {
      if (effectiveFromInput) {
        validateCalendarIsoDate(
          effectiveFromInput,
          'disabled_days_effective_from',
        );
      }
      const todayIslamic = resolveIslamicDate(Date.now(), settings);
      disabledPatch = applyDisabledDaysScheduleUpdate({
        currentDefaultDisabledDays: existing.default_disabled_days,
        currentSchedule: existing.disabled_days_schedule,
        nextDisabledDays: patch.default_disabled_days,
        effectiveFrom: effectiveFromInput ?? todayIslamic,
        applyFromStart: Boolean(applyFromStartInput),
      });
    } else {
      disabledPatch = {
        default_disabled_days: normalizeDisabledDaysList(
          patch.default_disabled_days,
        ),
        disabled_days_schedule: [],
      };
    }
  }

  const nextBoundIds = isTargetTimeBound ? [] : requestedBoundIds;
  const shouldWriteBoundFields =
    hasBoundPatch ||
    (isTargetTimeBound && getActionBoundPeriodIds(existing).length > 0);

  const normalizedPatch: Record<string, unknown> = {
    ...restPatch,
    ...(shouldWriteBoundFields
      ? {
          bound_time_period_id: nextBoundIds[0] ?? null,
          bound_time_period_ids: nextBoundIds,
        }
      : {}),
    ...(disabledPatch ?? {}),
  };

  const merged: Action = {
    ...existing,
    ...(normalizedPatch as Partial<Action>),
  };

  const validated = ActionSchema.safeParse(merged);
  if (!validated.success) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'Invalid action update.',
      validated.error.flatten(),
    );
  }

  let openQadaaWarningCount: number | undefined;
  if (
    existing.is_qadaa_eligible === true &&
    patch.is_qadaa_eligible === false
  ) {
    const missedLogs = await fetchAllDailyLogsKeyset(supabase, userId, (q) =>
      q.eq('action_id', id).eq('status', 'MISSED'),
    );
    const todayIslamic = resolveIslamicDate(Date.now(), settings);
    openQadaaWarningCount = countOpenQadaaForAction(
      id,
      missedLogs,
      todayIslamic,
      merged,
    );
  }

  const { data: updatedRow, error: updateErr } = await supabase
    .from('actions')
    .update({
      ...normalizedPatch,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .single();

  if (updateErr || !updatedRow) {
    throw new Error(
      `Failed updating action: ${updateErr?.message ?? 'unknown'}`,
    );
  }

  const action = normalizeActionRow(updatedRow as Record<string, unknown>);

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'action_updated',
    request_id: requestId,
    entity_type: 'action',
    entity_id: action.id,
    summary: `Updated action ${action.id}.`,
    context: {
      updated_fields: Object.keys(patch),
      ...(openQadaaWarningCount !== undefined
        ? { open_qadaa_warning_count: openQadaaWarningCount }
        : {}),
    },
  });

  return {
    action,
    ...(openQadaaWarningCount !== undefined
      ? { open_qadaa_warning_count: openQadaaWarningCount }
      : {}),
  };
}

export const CreateTargetVersionInputSchema = z.object({
  id: z.string().uuid().optional(),
  action_id: z.string().uuid(),
  effective_from: IsoDateSchema,
  target_label: z.string().trim().min(1).max(80),
  target_value: z.number().positive().nullable().default(null),
  target_unit: z.string().trim().min(1).max(32).nullable().default(null),
  direction: TargetDirectionSchema.default('level_up'),
});

export async function createTargetVersion(params: {
  supabase: SupabaseClient;
  userId: string;
  input: z.infer<typeof CreateTargetVersionInputSchema>;
  requestId: string;
}): Promise<{ target_version: TargetVersion }> {
  const { supabase, userId, input, requestId } = params;
  validateCalendarIsoDate(input.effective_from, 'effective_from');

  const { data: actionRow, error: actionErr } = await supabase
    .from('actions')
    .select('id')
    .eq('id', input.action_id)
    .eq('user_id', userId)
    .maybeSingle();

  if (actionErr) {
    throw new Error(`Failed verifying action_id: ${actionErr.message}`);
  }
  if (!actionRow) {
    throw new ServiceError(
      404,
      'NOT_FOUND',
      `Action ${input.action_id} not found.`,
    );
  }

  const { count: tvCount, error: tvCountErr } = await supabase
    .from('target_versions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (tvCountErr) {
    throw new Error(
      `Failed counting user target_versions: ${tvCountErr.message}`,
    );
  }
  if (
    typeof tvCount === 'number' &&
    tvCount >= MAX_TARGET_VERSIONS_PER_USER
  ) {
    throw new ServiceError(
      409,
      'ENTITY_LIMIT_REACHED',
      `Maximum of ${MAX_TARGET_VERSIONS_PER_USER} target versions per account reached.`,
    );
  }

  const { data, error } = await supabase
    .from('target_versions')
    .insert({
      id: input.id ?? crypto.randomUUID(),
      user_id: userId,
      action_id: input.action_id,
      effective_from: input.effective_from,
      target_label: input.target_label,
      target_value: input.target_value,
      target_unit: input.target_unit,
      direction: input.direction,
    })
    .select('*')
    .single();

  if (error) {
    if (error.code === '23505') {
      const isDateDup = error.message.includes('target_versions_action_effective_uidx');
      throw new ServiceError(
        409,
        isDateDup ? 'DUPLICATE_EFFECTIVE_DATE' : 'ID_CONFLICT',
        isDateDup
          ? `A target version already exists for action ${input.action_id} on ${input.effective_from}.`
          : 'A target version with this identifier already exists.',
      );
    }
    throw new Error(`Failed creating target_version: ${error.message}`);
  }

  const targetVersion = normalizeTargetVersionRow(
    data as Record<string, unknown>,
  );

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'TARGET',
    event_name: 'target_version_created',
    request_id: requestId,
    entity_type: 'target_version',
    entity_id: targetVersion.id,
    summary: `Created target version effective ${targetVersion.effective_from}.`,
    context: {
      action_id: targetVersion.action_id,
      effective_from: targetVersion.effective_from,
      direction: targetVersion.direction,
    },
  });

  return { target_version: targetVersion };
}

export const UpdateTargetVersionInputSchema = z
  .object({
    effective_from: IsoDateSchema.optional(),
    target_label: z.string().trim().min(1).max(80).optional(),
    target_value: z.number().positive().nullable().optional(),
    target_unit: z.string().trim().min(1).max(32).nullable().optional(),
    direction: TargetDirectionSchema.optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one target_version field must be provided.',
  });

async function assertTargetVersionUnreferenced(
  supabase: SupabaseClient,
  userId: string,
  targetVersionId: string,
): Promise<void> {
  const { data, error } = await supabase
    .from('daily_logs')
    .select('action_id')
    .eq('user_id', userId)
    .eq('target_version_id', targetVersionId)
    .limit(1);

  if (error) {
    throw new Error(
      `Failed checking target_version references: ${error.message}`,
    );
  }
  if (data && data.length > 0) {
    throw new ServiceError(
      409,
      'TARGET_VERSION_REFERENCED',
      'Cannot modify or delete a target version referenced by existing logs.',
    );
  }
}

export async function updateTargetVersion(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  patch: z.infer<typeof UpdateTargetVersionInputSchema>;
  requestId: string;
}): Promise<{ target_version: TargetVersion }> {
  const { supabase, userId, id, patch, requestId } = params;

  if (patch.effective_from) {
    validateCalendarIsoDate(patch.effective_from, 'effective_from');
  }

  // Prefer single atomic RPC (locks target_versions FOR UPDATE + checks daily_logs inside 1 tx)
  let rpcHandled = false;
  let updatedRowData: Record<string, unknown> | null = null;
  if (typeof (supabase as { rpc?: unknown }).rpc === 'function') {
    const rpcRes = await supabase.rpc(
      'update_target_version_if_unreferenced_atomic',
      {
        p_user_id: userId,
        p_id: id,
        p_patch: patch,
      },
    );
    if (rpcRes.error) {
      const msg = rpcRes.error.message.toLowerCase();
      const isMissingRpc =
        rpcRes.error.code === 'PGRST202' || msg.includes('unknown rpc');
      if (!isMissingRpc) {
        throw new Error(
          `Failed updating target_version: ${rpcRes.error.message}`,
        );
      }
    } else if (rpcRes.data && typeof rpcRes.data === 'object') {
      const resObj = rpcRes.data as {
        outcome?: string;
        target_version?: Record<string, unknown>;
      };
      if (resObj.outcome === 'not_found') {
        throw new ServiceError(404, 'NOT_FOUND', `Target version ${id} not found.`);
      }
      if (resObj.outcome === 'referenced') {
        throw new ServiceError(
          409,
          'TARGET_VERSION_REFERENCED',
          'Cannot modify or delete a target version referenced by existing logs.',
        );
      }
      if (resObj.outcome === 'duplicate_effective_date') {
        throw new ServiceError(
          409,
          'DUPLICATE_EFFECTIVE_DATE',
          'A target version already exists on that effective_from date.',
        );
      }
      if (resObj.outcome === 'updated' && resObj.target_version) {
        updatedRowData = resObj.target_version;
        rpcHandled = true;
      }
    }
  }

  let data: unknown = updatedRowData;
  if (!rpcHandled) {
    const { data: existingRow, error: fetchErr } = await supabase
      .from('target_versions')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();

    if (fetchErr) {
      throw new Error(`Failed loading target_version: ${fetchErr.message}`);
    }
    if (!existingRow) {
      throw new ServiceError(404, 'NOT_FOUND', `Target version ${id} not found.`);
    }

    await assertTargetVersionUnreferenced(supabase, userId, id);

    const updateRes = await supabase
      .from('target_versions')
      .update(patch)
      .eq('id', id)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (updateRes.error) {
      if (updateRes.error.code === '23505') {
        throw new ServiceError(
          409,
          'DUPLICATE_EFFECTIVE_DATE',
          'A target version already exists on that effective_from date.',
        );
      }
      throw new Error(
        `Failed updating target_version: ${updateRes.error.message}`,
      );
    }
    data = updateRes.data;
  }

  const targetVersion = normalizeTargetVersionRow(
    data as Record<string, unknown>,
  );

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'TARGET',
    event_name: 'target_version_updated',
    request_id: requestId,
    entity_type: 'target_version',
    entity_id: targetVersion.id,
    summary: `Updated unreferenced target version ${targetVersion.id}.`,
    context: { updated_fields: Object.keys(patch) },
  });

  return { target_version: targetVersion };
}

export async function deleteTargetVersion(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  requestId: string;
}): Promise<{ ok: true; id: string }> {
  const { supabase, userId, id, requestId } = params;

  const { data: existingRow, error: fetchErr } = await supabase
    .from('target_versions')
    .select('id, action_id')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed loading target_version: ${fetchErr.message}`);
  }
  if (!existingRow) {
    throw new ServiceError(404, 'NOT_FOUND', `Target version ${id} not found.`);
  }

  await assertTargetVersionUnreferenced(supabase, userId, id);

  const { error } = await supabase
    .from('target_versions')
    .delete()
    .eq('id', id)
    .eq('user_id', userId);

  if (error) {
    if (error.code === '23503') {
      throw new ServiceError(
        409,
        'TARGET_VERSION_REFERENCED',
        'Cannot delete a target version referenced by existing logs.',
      );
    }
    throw new Error(`Failed deleting target_version: ${error.message}`);
  }

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'TARGET',
    event_name: 'target_version_deleted',
    request_id: requestId,
    entity_type: 'target_version',
    entity_id: id,
    summary: `Deleted unreferenced target version ${id}.`,
    context: { action_id: existingRow.action_id },
  });

  return { ok: true, id };
}

export async function deleteAction(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  force?: boolean;
  requestId: string;
}): Promise<{
  ok: true;
  id: string;
  deleted_logs_count: number;
  workspace_epoch?: number;
}> {
  const { supabase, userId, id, force = false, requestId } = params;

  const { data: rpcRaw, error: rpcErr } = await supabase.rpc(
    'delete_action_atomic',
    {
      p_user_id: userId,
      p_action_id: id,
      p_force: force,
    },
  );

  if (rpcErr || !rpcRaw || typeof rpcRaw !== 'object') {
    throw new Error(
      `Failed atomic action deletion: ${rpcErr?.message ?? 'empty RPC payload'}`,
    );
  }

  const rpc = rpcRaw as {
    outcome?: string;
    log_count?: number;
    deleted_logs_count?: number;
    title?: string;
    period_id?: string;
    workspace_epoch?: number | null;
  };

  if (rpc.outcome === 'not_found') {
    throw new ServiceError(404, 'NOT_FOUND', `Action ${id} not found.`);
  }

  if (rpc.outcome === 'has_history') {
    const logCount = Number(rpc.log_count ?? 0);
    throw new ServiceError(
      409,
      'HAS_HISTORY',
      `Action has ${logCount} logged entries. Archive it to keep history or confirm permanent deletion.`,
      {
        entity_type: 'action',
        action_id: id,
        log_count: logCount,
      },
    );
  }

  const deletedLogsCount = Number(rpc.deleted_logs_count ?? 0);
  const workspaceEpoch =
    typeof rpc.workspace_epoch === 'number' && Number.isFinite(rpc.workspace_epoch)
      ? rpc.workspace_epoch
      : null;

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'action_deleted',
    request_id: requestId,
    entity_type: 'action',
    entity_id: id,
    summary: `Permanently deleted action "${String(rpc.title ?? id)}" (${deletedLogsCount} logs removed).`,
    context: {
      forced: force,
      deleted_logs_count: deletedLogsCount,
      period_id: rpc.period_id ?? null,
      ...(workspaceEpoch !== null ? { workspace_epoch: workspaceEpoch } : {}),
    },
  });

  return {
    ok: true,
    id,
    deleted_logs_count: deletedLogsCount,
    ...(workspaceEpoch !== null ? { workspace_epoch: workspaceEpoch } : {}),
  };
}

export async function deletePeriod(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  force?: boolean;
  requestId: string;
}): Promise<{
  ok: true;
  id: string;
  deleted_actions_count: number;
  deleted_logs_count: number;
  unbound_actions_count: number;
  workspace_epoch?: number;
}> {
  const { supabase, userId, id, force = false, requestId } = params;

  const { data: rpcRaw, error: rpcErr } = await supabase.rpc(
    'delete_period_atomic',
    {
      p_user_id: userId,
      p_period_id: id,
      p_force: force,
    },
  );

  if (rpcErr || !rpcRaw || typeof rpcRaw !== 'object') {
    throw new Error(
      `Failed atomic period deletion: ${rpcErr?.message ?? 'empty RPC payload'}`,
    );
  }

  const rpc = rpcRaw as {
    outcome?: string;
    action_count?: number;
    log_count?: number;
    bound_action_count?: number;
    deleted_actions_count?: number;
    deleted_logs_count?: number;
    unbound_actions_count?: number;
    title?: string;
    side?: string;
    workspace_epoch?: number | null;
  };

  if (rpc.outcome === 'not_found') {
    throw new ServiceError(404, 'NOT_FOUND', `Period ${id} not found.`);
  }

  if (rpc.outcome === 'has_history' || rpc.outcome === 'has_children') {
    const actionCount = Number(rpc.action_count ?? 0);
    const logCount = Number(rpc.log_count ?? 0);
    const boundActionCount = Number(rpc.bound_action_count ?? 0);
    const code = logCount > 0 ? 'HAS_HISTORY' : 'HAS_CHILDREN';
    throw new ServiceError(
      409,
      code,
      logCount > 0
        ? `Period has ${actionCount} actions and ${logCount} logged entries. Archive it to keep history or confirm permanent deletion.`
        : `Period has ${actionCount} actions and ${boundActionCount} linked habits. Confirm permanent deletion to continue.`,
      {
        entity_type: 'period',
        period_id: id,
        action_count: actionCount,
        log_count: logCount,
        bound_action_count: boundActionCount,
      },
    );
  }

  const deletedActionsCount = Number(rpc.deleted_actions_count ?? 0);
  const deletedLogsCount = Number(rpc.deleted_logs_count ?? 0);
  const unboundActionsCount = Number(rpc.unbound_actions_count ?? 0);
  const workspaceEpoch =
    typeof rpc.workspace_epoch === 'number' && Number.isFinite(rpc.workspace_epoch)
      ? rpc.workspace_epoch
      : null;

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'period_deleted',
    request_id: requestId,
    entity_type: 'period',
    entity_id: id,
    summary: `Permanently deleted period "${String(rpc.title ?? id)}" (${deletedActionsCount} actions, ${deletedLogsCount} logs removed, ${unboundActionsCount} habits unbound).`,
    context: {
      forced: force,
      side: rpc.side ?? null,
      deleted_actions_count: deletedActionsCount,
      deleted_logs_count: deletedLogsCount,
      unbound_actions_count: unboundActionsCount,
      ...(workspaceEpoch !== null ? { workspace_epoch: workspaceEpoch } : {}),
    },
  });

  return {
    ok: true,
    id,
    deleted_actions_count: deletedActionsCount,
    deleted_logs_count: deletedLogsCount,
    unbound_actions_count: unboundActionsCount,
    ...(workspaceEpoch !== null ? { workspace_epoch: workspaceEpoch } : {}),
  };
}

export const ReorderSchemaInputSchema = z.object({
  target: z.enum(['periods', 'actions']),
  items: z
    .array(
      z.object({
        id: z.string().uuid(),
        sort_order: z.number().int().min(0).max(32767),
        period_id: z.string().uuid().optional(),
      }),
    )
    .min(1)
    .max(300)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      { message: 'Duplicate item ids are not allowed.' },
    ),
});

export async function reorderSchema(params: {
  supabase: SupabaseClient;
  userId: string;
  input: z.infer<typeof ReorderSchemaInputSchema>;
  requestId: string;
}): Promise<{ updated_count: number; failed_ids: string[] }> {
  const { supabase, userId, input, requestId } = params;
  const nowIso = new Date().toISOString();

  const periodSideById = new Map<string, Period['side']>();
  if (input.target === 'actions') {
    const distinctPeriodIds = Array.from(
      new Set(
        input.items
          .map((item) => item.period_id)
          .filter((pid): pid is string => pid !== undefined),
      ),
    );
    if (distinctPeriodIds.length > 0) {
      for (const idChunk of chunkArray(distinctPeriodIds, 100)) {
        const { data: periodRows, error: periodErr } = await supabase
          .from('periods')
          .select('id, side')
          .eq('user_id', userId)
          .in('id', idChunk);
        if (periodErr) {
          throw new Error(
            `Failed verifying target period_ids: ${periodErr.message}`,
          );
        }
        for (const row of periodRows ?? []) {
          periodSideById.set(String(row.id), row.side as Period['side']);
        }
      }
      for (const pid of distinctPeriodIds) {
        if (!periodSideById.has(pid)) {
          throw new ServiceError(
            400,
            'VALIDATION_ERROR',
            `Target period_id ${pid} does not exist.`,
          );
        }
      }
    }
  }

  let updatedCount = 0;
  const failedIds: string[] = [];

  let usedAtomicReorder = false;
  if (typeof (supabase as { rpc?: unknown }).rpc === 'function') {
    const rpcRes = await supabase.rpc('reorder_schema_atomic', {
      p_user_id: userId,
      p_target: input.target,
      p_items: input.items,
    });
    if (rpcRes.error) {
      const msg = rpcRes.error.message.toLowerCase();
      const isMissingRpc =
        rpcRes.error.code === 'PGRST202' || msg.includes('unknown rpc');
      if (!isMissingRpc) {
        throw new Error(`Failed reordering schema: ${rpcRes.error.message}`);
      }
    } else if (rpcRes.data && typeof rpcRes.data === 'object') {
      const payload = rpcRes.data as {
        updated_count?: number;
        failed_ids?: string[];
      };
      if (typeof payload.updated_count === 'number') {
        updatedCount = payload.updated_count;
        if (Array.isArray(payload.failed_ids)) {
          failedIds.push(...payload.failed_ids.map(String));
        }
        usedAtomicReorder = true;
      }
    }
  }

  if (!usedAtomicReorder) {
    const CHUNK_SIZE = 10;

    for (let i = 0; i < input.items.length; i += CHUNK_SIZE) {
      const chunk = input.items.slice(i, i + CHUNK_SIZE);
      const results = await Promise.all(
        chunk.map(async (item) => {
          const updatePayload: Record<string, unknown> = {
            sort_order: item.sort_order,
            updated_at: nowIso,
          };
          if (input.target === 'actions' && item.period_id !== undefined) {
            updatePayload.period_id = item.period_id;
            if (periodSideById.get(item.period_id) === 'TIME_BOUND') {
              updatePayload.bound_time_period_id = null;
              updatePayload.bound_time_period_ids = [];
            }
          }

          const { data, error } = await supabase
            .from(input.target)
            .update(updatePayload)
            .eq('id', item.id)
            .eq('user_id', userId)
            .select('id')
            .maybeSingle();

          return error || !data ? item.id : null;
        }),
      );

      for (const failedId of results) {
        if (failedId === null) {
          updatedCount += 1;
        } else {
          failedIds.push(failedId);
        }
      }
    }
  }

  await writeAuditLog(supabase, {
    user_id: userId,
    level: failedIds.length > 0 ? 'WARN' : 'INFO',
    category: 'CRUD',
    event_name: 'schema_reordered',
    request_id: requestId,
    entity_type: input.target,
    summary: `Reordered ${input.target}: ${updatedCount} updated, ${failedIds.length} failed.`,
    context: {
      target: input.target,
      updated_count: updatedCount,
      failed_ids: failedIds,
    },
  });

  return { updated_count: updatedCount, failed_ids: failedIds };
}

export const ListAuditLogsQuerySchema = z.object({
  level: AuditLogLevelSchema.optional(),
  category: AuditLogCategorySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export async function listAuditLogs(params: {
  supabase: SupabaseClient;
  userId: string;
  level?: z.infer<typeof AuditLogLevelSchema>;
  category?: z.infer<typeof AuditLogCategorySchema>;
  limit?: number;
}): Promise<{ audit_logs: AuditLogEntry[] }> {
  const { supabase, userId, level, category } = params;
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);

  let query = supabase
    .from('audit_logs')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);

  if (level) {
    query = query.eq('level', level);
  }
  if (category) {
    query = query.eq('category', category);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Failed reading audit_logs: ${error.message}`);
  }

  return {
    audit_logs: (data ?? []) as AuditLogEntry[],
  };
}
