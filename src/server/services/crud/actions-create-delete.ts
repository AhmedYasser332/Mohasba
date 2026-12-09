import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeDisabledDaysList } from '@/domain/lifecycle';
import { resolveIslamicDate } from '@/domain/prayer-engine';
import {
  ActionSchema,
  AnalyticsRoleSchema,
  DisabledDaysScheduleEntrySchema,
  IsoDateSchema,
  TargetDirectionSchema,
  WeekdaySchema,
  type Action,
  type TargetVersion,
} from '@/domain/types';
import { z } from 'zod';
import {
  fetchAppSettings,
  normalizeActionRow,
  normalizeTargetVersionRow,
} from '../../db/normalizers';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import {
  MAX_ACTIONS_PER_USER,
  MAX_TARGET_VERSIONS_PER_USER,
  validateCalendarIsoDate,
} from './crud-shared';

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
