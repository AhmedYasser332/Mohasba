import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  ALARM_SOUND_IDS,
  AlarmAlertStyleSchema,
  AlarmAnchorTypeSchema,
  AlarmPeriodEdgeSchema,
  AlarmPrayerAnchorSchema,
  AlarmTargetDevicesSchema,
  DEFAULT_ALARM_MAX_SNOOZES,
  normalizeAlarmRuleDefaults,
  type AlarmRule,
} from '@/domain/scheduler';
import { HhmmSchema } from '@/domain/types';
import { normalizeAlarmRuleRow } from '../../db/normalizers';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import { MAX_ALARM_RULES_PER_USER } from './crud-shared';

const SoundIdSchema = z.enum(ALARM_SOUND_IDS);

export const CreateAlarmRuleInputSchema = z.object({
  id: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(80),
  enabled: z.boolean().default(true),
  anchor_type: AlarmAnchorTypeSchema,
  prayer_anchor: AlarmPrayerAnchorSchema.nullable().optional(),
  period_id: z.string().uuid().nullable().optional(),
  period_edge: AlarmPeriodEdgeSchema.nullable().optional(),
  offset_min: z.number().int().min(-360).max(360).default(0),
  fixed_hhmm: HhmmSchema.nullable().optional(),
  days_of_week: z
    .array(z.number().int().min(0).max(6))
    .min(1)
    .max(7)
    .default([0, 1, 2, 3, 4, 5, 6]),
  alert_style: AlarmAlertStyleSchema.default('gentle'),
  snooze_min: z.number().int().min(1).max(30).default(5),
  sound_id: SoundIdSchema.default('water_drop'),
  only_if_unlogged: z.boolean().optional(),
  bypass_sleep_quiet: z.boolean().default(false),
  respect_prayer_quiet: z.boolean().optional(),
  target_devices: AlarmTargetDevicesSchema.default('all'),
  max_snoozes: z.number().int().min(0).max(10).nullable().default(DEFAULT_ALARM_MAX_SNOOZES),
  follow_up_check_min: z.number().int().min(3).max(30).nullable().default(null),
  sort_order: z.number().int().min(0).max(10_000).default(0),
});

export const UpdateAlarmRuleInputSchema = z
  .object({
    title: z.string().trim().min(1).max(80).optional(),
    enabled: z.boolean().optional(),
    anchor_type: AlarmAnchorTypeSchema.optional(),
    prayer_anchor: AlarmPrayerAnchorSchema.nullable().optional(),
    period_id: z.string().uuid().nullable().optional(),
    period_edge: AlarmPeriodEdgeSchema.nullable().optional(),
    offset_min: z.number().int().min(-360).max(360).optional(),
    fixed_hhmm: HhmmSchema.nullable().optional(),
    days_of_week: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
    alert_style: AlarmAlertStyleSchema.optional(),
    snooze_min: z.number().int().min(1).max(30).optional(),
    sound_id: SoundIdSchema.optional(),
    only_if_unlogged: z.boolean().optional(),
    bypass_sleep_quiet: z.boolean().optional(),
    respect_prayer_quiet: z.boolean().optional(),
    target_devices: AlarmTargetDevicesSchema.optional(),
    max_snoozes: z.number().int().min(0).max(10).nullable().optional(),
    follow_up_check_min: z.number().int().min(3).max(30).nullable().optional(),
    sort_order: z.number().int().min(0).max(10_000).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one field must be provided.',
  });

export async function listAlarmRules(params: {
  supabase: SupabaseClient;
  userId: string;
}): Promise<{ alarm_rules: AlarmRule[] }> {
  const { supabase, userId } = params;
  const { data, error } = await supabase
    .from('alarm_rules')
    .select('*')
    .eq('user_id', userId)
    .order('sort_order', { ascending: true })
    .order('id', { ascending: true });

  if (error) {
    throw new Error(`Failed loading alarm_rules: ${error.message}`);
  }

  return {
    alarm_rules: (data ?? []).map((row) =>
      normalizeAlarmRuleRow(row as Record<string, unknown>),
    ),
  };
}

export async function createAlarmRule(params: {
  supabase: SupabaseClient;
  userId: string;
  input: z.infer<typeof CreateAlarmRuleInputSchema>;
  requestId: string;
}): Promise<{ alarm_rule: AlarmRule }> {
  const { supabase, userId, input, requestId } = params;

  const uniqueDays = Array.from(new Set(input.days_of_week)).sort((a, b) => a - b);
  let validated: AlarmRule;
  try {
    validated = normalizeAlarmRuleDefaults({
      id: input.id ?? '00000000-0000-4000-8000-000000000001',
      title: input.title,
      enabled: input.enabled,
      anchor_type: input.anchor_type,
      prayer_anchor: input.prayer_anchor ?? null,
      period_id: input.period_id ?? null,
      period_edge: input.period_edge ?? null,
      offset_min: input.offset_min,
      fixed_hhmm: input.fixed_hhmm ?? null,
      days_of_week: uniqueDays,
      alert_style: input.alert_style,
      snooze_min: input.snooze_min,
      sound_id: input.sound_id,
      only_if_unlogged: input.only_if_unlogged,
      bypass_sleep_quiet: input.bypass_sleep_quiet,
      respect_prayer_quiet: input.respect_prayer_quiet,
      target_devices: input.target_devices,
      max_snoozes: input.max_snoozes,
      follow_up_check_min: input.follow_up_check_min,
      sort_order: input.sort_order,
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        err.issues[0]?.message ?? 'Invalid alarm rule configuration.',
      );
    }
    throw err;
  }

  const payload = {
    ...(input.id ? { id: input.id } : {}),
    title: validated.title,
    enabled: validated.enabled,
    anchor_type: validated.anchor_type,
    prayer_anchor: validated.prayer_anchor,
    period_id: validated.period_id,
    period_edge: validated.period_edge,
    offset_min: validated.offset_min,
    fixed_hhmm: validated.fixed_hhmm,
    days_of_week: validated.days_of_week,
    alert_style: validated.alert_style,
    snooze_min: validated.snooze_min,
    sound_id: validated.sound_id,
    only_if_unlogged: validated.only_if_unlogged,
    bypass_sleep_quiet: validated.bypass_sleep_quiet,
    respect_prayer_quiet: validated.respect_prayer_quiet,
    target_devices: validated.target_devices,
    max_snoozes: validated.max_snoozes,
    follow_up_check_min: validated.follow_up_check_min,
    sort_order: validated.sort_order,
  };

  const { data, error } = await supabase.rpc('create_alarm_rule_atomic', {
    p_user_id: userId,
    p_rule: payload,
    p_max_cap: MAX_ALARM_RULES_PER_USER,
  });

  if (error) {
    if (error.code === '23505') {
      throw new ServiceError(
        409,
        'CONFLICT',
        'An alarm rule with this id already exists.',
      );
    }
    throw new Error(`Failed creating alarm rule: ${error.message}`);
  }

  const res = (data ?? {}) as {
    outcome?: string;
    rule?: Record<string, unknown>;
  };

  if (res.outcome === 'limit_reached') {
    throw new ServiceError(
      409,
      'ALARM_RULE_LIMIT_REACHED',
      `Maximum of ${MAX_ALARM_RULES_PER_USER} alarm rules per account reached.`,
    );
  }
  if (res.outcome === 'period_not_found') {
    throw new ServiceError(404, 'NOT_FOUND', 'Referenced period was not found.');
  }
  if (res.outcome === 'period_not_time_bound') {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'Period-anchored alarms require a TIME_BOUND period.',
    );
  }
  if (res.outcome !== 'ok' || !res.rule) {
    throw new Error(
      `Unexpected create_alarm_rule_atomic outcome: ${res.outcome ?? 'unknown'}`,
    );
  }

  const alarm_rule = normalizeAlarmRuleRow(res.rule);

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'alarm_rule_created',
    request_id: requestId,
    entity_type: 'alarm_rules',
    entity_id: alarm_rule.id,
    summary: `Created alarm rule "${alarm_rule.title}".`,
    context: {
      anchor_type: alarm_rule.anchor_type,
      alert_style: alarm_rule.alert_style,
    },
  });

  return { alarm_rule };
}

export async function updateAlarmRule(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  patch: z.infer<typeof UpdateAlarmRuleInputSchema>;
  requestId: string;
}): Promise<{ alarm_rule: AlarmRule }> {
  const { supabase, userId, id, patch, requestId } = params;

  const { data: existingRow, error: readErr } = await supabase
    .from('alarm_rules')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();

  if (readErr) {
    throw new Error(`Failed loading alarm rule: ${readErr.message}`);
  }
  if (!existingRow) {
    throw new ServiceError(404, 'NOT_FOUND', 'Alarm rule not found.');
  }

  const existing = normalizeAlarmRuleRow(existingRow as Record<string, unknown>);
  const nextAnchorType = patch.anchor_type ?? existing.anchor_type;
  const anchorChanged =
    patch.anchor_type !== undefined && patch.anchor_type !== existing.anchor_type;

  const nextDays = patch.days_of_week
    ? Array.from(new Set(patch.days_of_week)).sort((a, b) => a - b)
    : existing.days_of_week;

  const effectiveAlertStyle = patch.alert_style ?? existing.alert_style;

  let merged: AlarmRule;
  try {
    merged = normalizeAlarmRuleDefaults({
      id: existing.id,
      title: patch.title ?? existing.title,
      enabled: patch.enabled ?? existing.enabled,
      anchor_type: nextAnchorType,
      prayer_anchor:
        patch.prayer_anchor !== undefined
          ? patch.prayer_anchor
          : existing.prayer_anchor,
      period_id:
        patch.period_id !== undefined ? patch.period_id : existing.period_id,
      period_edge:
        patch.period_edge !== undefined ? patch.period_edge : existing.period_edge,
      offset_min:
        patch.offset_min !== undefined ? patch.offset_min : existing.offset_min,
      fixed_hhmm:
        patch.fixed_hhmm !== undefined ? patch.fixed_hhmm : existing.fixed_hhmm,
      days_of_week: nextDays,
      alert_style: effectiveAlertStyle,
      snooze_min: patch.snooze_min ?? existing.snooze_min,
      sound_id: patch.sound_id ?? existing.sound_id,
      only_if_unlogged:
        patch.only_if_unlogged !== undefined
          ? patch.only_if_unlogged
          : anchorChanged
            ? undefined
            : existing.only_if_unlogged,
      bypass_sleep_quiet:
        patch.bypass_sleep_quiet !== undefined
          ? patch.bypass_sleep_quiet
          : existing.bypass_sleep_quiet,
      respect_prayer_quiet:
        patch.respect_prayer_quiet !== undefined
          ? patch.respect_prayer_quiet
          : anchorChanged
            ? undefined
            : existing.respect_prayer_quiet,
      target_devices:
        patch.target_devices !== undefined
          ? patch.target_devices
          : existing.target_devices,
      max_snoozes:
        patch.max_snoozes !== undefined
          ? patch.max_snoozes
          : existing.max_snoozes,
      follow_up_check_min:
        effectiveAlertStyle === 'alarm'
          ? patch.follow_up_check_min !== undefined
            ? patch.follow_up_check_min
            : existing.follow_up_check_min
          : null,
      sort_order: patch.sort_order ?? existing.sort_order,
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        err.issues[0]?.message ?? 'Invalid alarm rule configuration.',
      );
    }
    throw err;
  }

  if (merged.anchor_type === 'period' && merged.period_id) {
    const { data: periodRow, error: periodErr } = await supabase
      .from('periods')
      .select('id, side')
      .eq('id', merged.period_id)
      .eq('user_id', userId)
      .maybeSingle();

    if (periodErr) {
      throw new Error(`Failed verifying alarm period: ${periodErr.message}`);
    }
    if (!periodRow) {
      throw new ServiceError(404, 'NOT_FOUND', 'Referenced period was not found.');
    }
    if (String(periodRow.side) !== 'TIME_BOUND') {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        'Period-anchored alarms require a TIME_BOUND period.',
      );
    }
  }

  const { data: updatedRow, error: updateErr } = await supabase
    .from('alarm_rules')
    .update({
      title: merged.title,
      enabled: merged.enabled,
      anchor_type: merged.anchor_type,
      prayer_anchor: merged.prayer_anchor,
      period_id: merged.period_id,
      period_edge: merged.period_edge,
      offset_min: merged.offset_min,
      fixed_hhmm: merged.fixed_hhmm,
      days_of_week: merged.days_of_week,
      alert_style: merged.alert_style,
      snooze_min: merged.snooze_min,
      sound_id: merged.sound_id,
      only_if_unlogged: merged.only_if_unlogged,
      bypass_sleep_quiet: merged.bypass_sleep_quiet,
      respect_prayer_quiet: merged.respect_prayer_quiet,
      target_devices: merged.target_devices,
      max_snoozes: merged.max_snoozes,
      follow_up_check_min: merged.follow_up_check_min,
      sort_order: merged.sort_order,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('user_id', userId)
    .select('*')
    .single();

  if (updateErr || !updatedRow) {
    throw new Error(
      `Failed updating alarm rule: ${updateErr?.message ?? 'missing row'}`,
    );
  }

  const alarm_rule = normalizeAlarmRuleRow(updatedRow as Record<string, unknown>);

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'alarm_rule_updated',
    request_id: requestId,
    entity_type: 'alarm_rules',
    entity_id: id,
    summary: `Updated alarm rule "${alarm_rule.title}".`,
    context: { updated_fields: Object.keys(patch) },
  });

  return { alarm_rule };
}

export async function deleteAlarmRule(params: {
  supabase: SupabaseClient;
  userId: string;
  id: string;
  requestId: string;
}): Promise<{ ok: true; deleted_id: string }> {
  const { supabase, userId, id, requestId } = params;

  const { data, error } = await supabase
    .from('alarm_rules')
    .delete()
    .eq('id', id)
    .eq('user_id', userId)
    .select('id, title')
    .maybeSingle();

  if (error) {
    throw new Error(`Failed deleting alarm rule: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(404, 'NOT_FOUND', 'Alarm rule not found.');
  }

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'alarm_rule_deleted',
    request_id: requestId,
    entity_type: 'alarm_rules',
    entity_id: id,
    summary: `Deleted alarm rule "${String(data.title)}".`,
  });

  return { ok: true, deleted_id: id };
}
