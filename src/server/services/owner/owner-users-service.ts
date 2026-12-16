import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import type { OwnerUserSummary } from '@/domain/types';
import type { RuntimeConfig } from '../../config';
import { fetchAllRangePages } from '../../db/pagination';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import { invalidateBearerCacheForUser } from '../auth/device-token-service';
import { mapUserSummary, type UpdateOwnerUserSchema } from './owner-schemas';

/**
 * Returns strictly administrative user metadata.
 * NEVER queries `periods`, `actions`, `target_versions`, or `daily_logs`,
 * and computes `ntfy_configured` strictly via `app_settings.select('user_id').not('ntfy_topic_url', 'is', null)`.
 */
export async function listOwnerUsers(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  q?: string | null;
  status?: 'all' | 'active' | 'suspended';
  page?: number;
  limit?: number;
}): Promise<{
  users: OwnerUserSummary[];
  total: number;
  page: number;
  limit: number;
  has_more: boolean;
}> {
  const { supabase, config } = params;
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 50)));
  const search = params.q?.trim().toLowerCase() ?? '';
  const status = params.status ?? 'all';
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  let usersQuery = supabase
    .from('users')
    .select(
      'id, username, display_name, is_active, password_hash, google_sub, created_at, last_seen_at, invited_by_code_id',
      { count: 'exact' },
    )
    .order('created_at', { ascending: false });

  if (status === 'active') {
    usersQuery = usersQuery.eq('is_active', true);
  } else if (status === 'suspended') {
    usersQuery = usersQuery.eq('is_active', false);
  }

  if (search && typeof (usersQuery as { or?: unknown }).or === 'function') {
    const safeTerm = search.replace(/[,()%*"\\]/g, '');
    if (safeTerm.length > 0) {
      usersQuery = usersQuery.or(
        `username.ilike.%${safeTerm}%,display_name.ilike.%${safeTerm}%`,
      );
    }
  }

  if (typeof (usersQuery as { range?: unknown }).range === 'function') {
    usersQuery = usersQuery.range(from, to);
  }

  const usersRes = await usersQuery;
  if (usersRes.error) {
    throw new Error(`Failed to list users: ${usersRes.error.message}`);
  }

  const pageRows = (usersRes.data ?? []) as Array<Record<string, unknown>>;
  const total =
    typeof usersRes.count === 'number' ? usersRes.count : pageRows.length;

  const pageUserIds = pageRows.map((r) => String(r.id));
  const inviteIds = Array.from(
    new Set(
      pageRows
        .map((r) => (r.invited_by_code_id ? String(r.invited_by_code_id) : null))
        .filter((v): v is string => v !== null),
    ),
  );

  const [invitesRes, pushRows, ntfyRes] = await Promise.all([
    inviteIds.length > 0
      ? supabase.from('invite_codes').select('id, code').in('id', inviteIds)
      : Promise.resolve({ data: [], error: null }),
    pageUserIds.length > 0
      ? fetchAllRangePages<Record<string, unknown>>(
          async (rangeFrom, rangeTo) => {
            const base = supabase
              .from('push_subscriptions')
              .select('user_id')
              .in('user_id', pageUserIds);
            const ordered =
              typeof (base as unknown as { order?: unknown }).order ===
              'function'
                ? base.order('id', { ascending: true })
                : base;
            if (
              typeof (ordered as unknown as { range?: unknown }).range ===
              'function'
            ) {
              return (await ordered.range(rangeFrom, rangeTo)) as {
                data: Record<string, unknown>[] | null;
                error: { message: string } | null;
              };
            }
            return (await ordered) as {
              data: Record<string, unknown>[] | null;
              error: { message: string } | null;
            };
          },
          { pageSize: 500, label: 'listOwnerUsers.pushSubscriptions' },
        )
      : Promise.resolve([]),
    pageUserIds.length > 0
      ? supabase
          .from('app_settings')
          .select('user_id')
          .in('user_id', pageUserIds)
          .not('ntfy_topic_url', 'is', null)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (invitesRes.error) {
    throw new Error(
      `Failed to load invite codes for users: ${invitesRes.error.message}`,
    );
  }
  if (ntfyRes.error) {
    throw new Error(
      `Failed to load ntfy configuration flags: ${ntfyRes.error.message}`,
    );
  }

  const codeById = new Map<string, string>();
  for (const inv of invitesRes.data ?? []) {
    codeById.set(String(inv.id), String(inv.code));
  }

  const pushCountByUser = new Map<string, number>();
  for (const sub of pushRows) {
    const uid = String(sub.user_id);
    pushCountByUser.set(uid, (pushCountByUser.get(uid) ?? 0) + 1);
  }

  const ntfyUserIds = new Set<string>();
  for (const row of ntfyRes.data ?? []) {
    ntfyUserIds.add(String(row.user_id));
  }

  const users: OwnerUserSummary[] = pageRows.map((row) => {
    const id = String(row.id);
    const invId = row.invited_by_code_id
      ? String(row.invited_by_code_id)
      : null;
    return mapUserSummary({
      row,
      config,
      invitedByCode: invId ? (codeById.get(invId) ?? null) : null,
      webPushDeviceCount: pushCountByUser.get(id) ?? 0,
      ntfyConfigured: ntfyUserIds.has(id),
    });
  });

  return {
    users,
    total,
    page,
    limit,
    has_more: from + users.length < total,
  };
}

/**
 * Updates a target user's `is_active` status or corrects their `username`.
 * Blocks self-modification, forbids renaming any user to `config.ownerUsername`,
 * and when suspending (`is_active: false`), atomically bumps `session_version`
 * and deletes target `push_subscriptions`.
 */
export async function updateOwnerUser(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ownerUserId: string;
  targetUserId: string;
  patch: z.infer<typeof UpdateOwnerUserSchema>;
  requestId: string;
}): Promise<{ user: OwnerUserSummary }> {
  const { supabase, config, ownerUserId, targetUserId, patch, requestId } =
    params;

  if (targetUserId === ownerUserId) {
    throw new ServiceError(
      400,
      'CANNOT_MODIFY_SELF',
      'You cannot modify your own owner account.',
    );
  }

  if (
    patch.username !== undefined &&
    config.ownerUsername &&
    patch.username === config.ownerUsername
  ) {
    throw new ServiceError(
      400,
      'RESERVED_OWNER_USERNAME',
      'Cannot rename a user to the configured owner username.',
    );
  }

  const { data: existing, error: fetchErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, is_active, session_version, password_hash, google_sub, created_at, last_seen_at, invited_by_code_id',
    )
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch target user: ${fetchErr.message}`);
  }
  if (!existing) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }

  const currentSessionVersion = Number(existing.session_version ?? 1);
  const updates: Record<string, unknown> = {};
  if (patch.username !== undefined) {
    updates.username = patch.username;
  }
  if (patch.is_active !== undefined) {
    updates.is_active = patch.is_active;
    if (patch.is_active === false) {
      updates.session_version = currentSessionVersion + 1;
    }
  }

  let updateQuery = supabase
    .from('users')
    .update(updates)
    .eq('id', targetUserId);

  if (patch.is_active === false) {
    updateQuery = updateQuery.eq('session_version', currentSessionVersion);
  }

  const { data: updated, error: updateErr } = await updateQuery
    .select(
      'id, username, display_name, is_active, session_version, password_hash, google_sub, created_at, last_seen_at, invited_by_code_id',
    )
    .maybeSingle();

  if (updateErr) {
    if (updateErr.code === '23505') {
      throw new ServiceError(
        409,
        'USERNAME_TAKEN',
        'Username is already taken.',
      );
    }
    throw new Error(`Failed to update user: ${updateErr.message}`);
  }

  if (!updated) {
    throw new ServiceError(
      409,
      'CONFLICT',
      'User session version changed concurrently; please retry.',
    );
  }

  if (patch.is_active === false) {
    invalidateBearerCacheForUser(targetUserId);
    const { error: deviceRevokeErr } = await supabase
      .from('device_tokens')
      .update({ revoked_at: new Date().toISOString() })
      .eq('user_id', targetUserId)
      .is('revoked_at', null);

    if (deviceRevokeErr) {
      throw new Error(
        `Failed to revoke suspended user's device tokens: ${deviceRevokeErr.message}`,
      );
    }

    const { error: pushDelErr } = await supabase
      .from('push_subscriptions')
      .delete()
      .eq('user_id', targetUserId);

    if (pushDelErr) {
      throw new Error(
        `Failed to revoke suspended user's push subscriptions: ${pushDelErr.message}`,
      );
    }

    await supabase
      .from('password_reset_tokens')
      .delete()
      .eq('user_id', targetUserId)
      .is('used_at', null);
  }

  const [invRes, pushRes, ntfyRes] = await Promise.all([
    updated.invited_by_code_id
      ? supabase
          .from('invite_codes')
          .select('code')
          .eq('id', String(updated.invited_by_code_id))
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from('push_subscriptions')
      .select('id')
      .eq('user_id', targetUserId),
    supabase
      .from('app_settings')
      .select('user_id')
      .eq('user_id', targetUserId)
      .not('ntfy_topic_url', 'is', null)
      .maybeSingle(),
  ]);

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_user_updated',
    request_id: requestId,
    entity_type: 'user',
    entity_id: targetUserId,
    summary: 'Owner updated user account status or username.',
    context: {
      target_user_id: targetUserId,
      is_active: patch.is_active,
      username_changed: patch.username !== undefined,
    },
  });

  return {
    user: mapUserSummary({
      row: updated as Record<string, unknown>,
      config,
      invitedByCode: invRes.data?.code ? String(invRes.data.code) : null,
      webPushDeviceCount: (pushRes.data ?? []).length,
      ntfyConfigured: Boolean(ntfyRes.data?.user_id),
    }),
  };
}

/**
 * Permanently deletes a non-owner user account via `delete_user_account_atomic`
 * after verifying exact `{ confirm_username }` match.
 */
export async function deleteOwnerUser(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  targetUserId: string;
  confirmUsername: string;
  requestId: string;
}): Promise<{ ok: true; deleted_user_id: string; username: string }> {
  const { supabase, ownerUserId, targetUserId, confirmUsername, requestId } =
    params;

  if (targetUserId === ownerUserId) {
    throw new ServiceError(
      400,
      'CANNOT_DELETE_SELF',
      'You cannot delete your own owner account.',
    );
  }

  const { data: target, error: fetchErr } = await supabase
    .from('users')
    .select('id, username')
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch user for deletion: ${fetchErr.message}`);
  }
  if (!target) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }

  const targetUsername = String(target.username);
  if (confirmUsername.trim() !== targetUsername) {
    throw new ServiceError(
      400,
      'CONFIRM_USERNAME_MISMATCH',
      'Confirmation username does not match the target user.',
    );
  }

  const { data: rpcRes, error: rpcErr } = await supabase.rpc(
    'delete_user_account_atomic',
    { p_user_id: targetUserId },
  );

  if (rpcErr) {
    throw new Error(`Failed to delete user atomically: ${rpcErr.message}`);
  }

  const outcome = (rpcRes as { outcome?: string } | null)?.outcome;
  if (outcome === 'not_found') {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }
  if (outcome !== 'deleted') {
    throw new Error('Unexpected response from delete_user_account_atomic.');
  }

  invalidateBearerCacheForUser(targetUserId);

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'WARN',
    category: 'AUTH',
    event_name: 'owner_user_deleted',
    request_id: requestId,
    entity_type: 'user',
    entity_id: targetUserId,
    summary: 'Owner permanently deleted a user account.',
    context: {
      deleted_user_id: targetUserId,
      deleted_username: targetUsername,
    },
  });

  return {
    ok: true,
    deleted_user_id: targetUserId,
    username: targetUsername,
  };
}
