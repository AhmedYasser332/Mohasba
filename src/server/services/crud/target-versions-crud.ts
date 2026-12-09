import type { SupabaseClient } from '@supabase/supabase-js';
import {
  IsoDateSchema,
  TargetDirectionSchema,
  type TargetVersion,
} from '@/domain/types';
import { z } from 'zod';
import { normalizeTargetVersionRow } from '../../db/normalizers';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import {
  MAX_TARGET_VERSIONS_PER_USER,
  validateCalendarIsoDate,
} from './crud-shared';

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
