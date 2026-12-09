import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveIslamicDate } from '@/domain/prayer-engine';
import {
  HhmmSchema,
  IsoDateSchema,
  NtfyModeSchema,
  PeriodSchema,
  PeriodSideSchema,
  PrayerAnchorSchema,
  type Period,
} from '@/domain/types';
import { z } from 'zod';
import { fetchAppSettings, normalizePeriodRow } from '../../db/normalizers';
import { chunkArray } from '../../db/pagination';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import { MAX_PERIODS_PER_USER, validateCalendarIsoDate } from './crud-shared';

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
