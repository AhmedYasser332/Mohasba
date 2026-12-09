import type { SupabaseClient } from '@supabase/supabase-js';
import {
  applyDisabledDaysScheduleUpdate,
  getActionBoundPeriodIds,
  normalizeDisabledDaysList,
} from '@/domain/lifecycle';
import { resolveIslamicDate } from '@/domain/prayer-engine';
import { countOpenQadaaForAction } from '@/domain/qadaa';
import {
  ActionSchema,
  AnalyticsRoleSchema,
  DisabledDaysScheduleEntrySchema,
  IsoDateSchema,
  WeekdaySchema,
  type Action,
} from '@/domain/types';
import { z } from 'zod';
import { fetchAppSettings, normalizeActionRow } from '../../db/normalizers';
import { fetchAllDailyLogsKeyset } from '../../db/pagination';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import { validateCalendarIsoDate } from './crud-shared';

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
