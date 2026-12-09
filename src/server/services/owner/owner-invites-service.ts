import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import type { OwnerInviteCode, OwnerInviteCodeUsage } from '@/domain/types';
import { fetchAllRangePages } from '../../db/pagination';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import {
  generateRandomInviteCode,
  type CreateOwnerInviteSchema,
  type UpdateOwnerInviteSchema,
} from './owner-schemas';

/**
 * Lists all invite codes along with `used_by` user metadata.
 */
export async function listOwnerInvites(params: {
  supabase: SupabaseClient;
}): Promise<{ invites: OwnerInviteCode[] }> {
  const { supabase } = params;

  const invitesQueryBase = supabase
    .from('invite_codes')
    .select(
      'id, code, note, max_uses, uses_count, expires_at, is_active, created_at',
    )
    .order('created_at', { ascending: false });
  const invitesQuery =
    typeof (invitesQueryBase as unknown as { limit?: unknown }).limit ===
    'function'
      ? invitesQueryBase.limit(500)
      : invitesQueryBase;

  const [invitesRes, usedByRows] = await Promise.all([
    invitesQuery,
    fetchAllRangePages<Record<string, unknown>>(
      async (from, to) => {
        const q = supabase
          .from('users')
          .select('username, display_name, created_at, invited_by_code_id')
          .not('invited_by_code_id', 'is', null)
          .order('created_at', { ascending: true });
        if (typeof (q as unknown as { range?: unknown }).range === 'function') {
          return (await q.range(from, to)) as {
            data: Record<string, unknown>[] | null;
            error: { message: string } | null;
          };
        }
        return (await q) as {
          data: Record<string, unknown>[] | null;
          error: { message: string } | null;
        };
      },
      { pageSize: 500, label: 'listOwnerInvites.usedBy' },
    ),
  ]);

  if (invitesRes.error) {
    throw new Error(`Failed to list invite codes: ${invitesRes.error.message}`);
  }

  const MAX_USED_BY_PREVIEW = 20;
  const usedByCodeId = new Map<string, OwnerInviteCodeUsage[]>();
  for (const row of usedByRows) {
    const codeId = row.invited_by_code_id
      ? String(row.invited_by_code_id)
      : null;
    if (!codeId) continue;
    const list = usedByCodeId.get(codeId) ?? [];
    if (list.length < MAX_USED_BY_PREVIEW) {
      list.push({
        username: String(row.username),
        display_name: row.display_name ? String(row.display_name) : null,
        created_at: String(row.created_at),
      });
      usedByCodeId.set(codeId, list);
    }
  }

  const invites: OwnerInviteCode[] = (invitesRes.data ?? []).map((row) => {
    const id = String(row.id);
    return {
      id,
      code: String(row.code),
      note: row.note ? String(row.note) : null,
      max_uses:
        row.max_uses !== null && row.max_uses !== undefined
          ? Number(row.max_uses)
          : null,
      uses_count: Number(row.uses_count ?? 0),
      expires_at: row.expires_at ? String(row.expires_at) : null,
      is_active: Boolean(row.is_active),
      created_at: String(row.created_at),
      used_by: usedByCodeId.get(id) ?? [],
    };
  });

  return { invites };
}

/**
 * Creates a new DB invite code and permanently disables static `.env` `INVITE_CODE` fallback.
 */
export async function createOwnerInvite(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  input: z.infer<typeof CreateOwnerInviteSchema>;
  requestId: string;
}): Promise<{ invite: OwnerInviteCode }> {
  const { supabase, ownerUserId, input, requestId } = params;
  const code =
    input.code && input.code.length > 0
      ? input.code.toUpperCase()
      : generateRandomInviteCode();
  const note = input.note && input.note.length > 0 ? input.note : null;

  const { data, error } = await supabase
    .from('invite_codes')
    .insert({
      code,
      note,
      max_uses: input.max_uses ?? null,
      expires_at: input.expires_at ?? null,
      is_active: true,
      created_by: ownerUserId,
    })
    .select(
      'id, code, note, max_uses, uses_count, expires_at, is_active, created_at',
    )
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new ServiceError(
        409,
        'INVITE_CODE_EXISTS',
        'An invite code with this code already exists.',
      );
    }
    throw new Error(`Failed to create invite code: ${error.message}`);
  }

  const { error: stateErr } = await supabase
    .from('system_state')
    .update({ env_invite_fallback_disabled: true })
    .eq('id', 1);

  if (stateErr) {
    throw new Error(
      `Failed to disable env invite fallback: ${stateErr.message}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_invite_created',
    request_id: requestId,
    entity_type: 'invite_code',
    entity_id: String(data.id),
    summary: 'Owner created a new invite code.',
    context: {
      max_uses: data.max_uses,
      has_expiry: Boolean(data.expires_at),
    },
  });

  return {
    invite: {
      id: String(data.id),
      code: String(data.code),
      note: data.note ? String(data.note) : null,
      max_uses:
        data.max_uses !== null && data.max_uses !== undefined
          ? Number(data.max_uses)
          : null,
      uses_count: Number(data.uses_count ?? 0),
      expires_at: data.expires_at ? String(data.expires_at) : null,
      is_active: Boolean(data.is_active),
      created_at: String(data.created_at),
      used_by: [],
    },
  };
}

/**
 * Updates an invite code's status, note, max_uses, or expiry.
 */
export async function updateOwnerInvite(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  inviteId: string;
  patch: z.infer<typeof UpdateOwnerInviteSchema>;
  requestId: string;
}): Promise<{ invite: OwnerInviteCode }> {
  const { supabase, ownerUserId, inviteId, patch, requestId } = params;
  const updates: Record<string, unknown> = {};
  if (patch.is_active !== undefined) updates.is_active = patch.is_active;
  if (patch.note !== undefined) {
    updates.note = patch.note && patch.note.length > 0 ? patch.note : null;
  }
  if (patch.max_uses !== undefined) updates.max_uses = patch.max_uses;
  if (patch.expires_at !== undefined) updates.expires_at = patch.expires_at;

  const { data, error } = await supabase
    .from('invite_codes')
    .update(updates)
    .eq('id', inviteId)
    .select(
      'id, code, note, max_uses, uses_count, expires_at, is_active, created_at',
    )
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to update invite code: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(404, 'INVITE_NOT_FOUND', 'Invite code not found.');
  }

  const { data: usedRows, error: usedErr } = await supabase
    .from('users')
    .select('username, display_name, created_at')
    .eq('invited_by_code_id', inviteId)
    .order('created_at', { ascending: true })
    .limit(20);

  if (usedErr) {
    throw new Error(
      `Failed to load invite code usages: ${usedErr.message}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_invite_updated',
    request_id: requestId,
    entity_type: 'invite_code',
    entity_id: inviteId,
    summary: 'Owner updated an invite code.',
    context: updates,
  });

  return {
    invite: {
      id: String(data.id),
      code: String(data.code),
      note: data.note ? String(data.note) : null,
      max_uses:
        data.max_uses !== null && data.max_uses !== undefined
          ? Number(data.max_uses)
          : null,
      uses_count: Number(data.uses_count ?? 0),
      expires_at: data.expires_at ? String(data.expires_at) : null,
      is_active: Boolean(data.is_active),
      created_at: String(data.created_at),
      used_by: (usedRows ?? []).map((u) => ({
        username: String(u.username),
        display_name: u.display_name ? String(u.display_name) : null,
        created_at: String(u.created_at),
      })),
    },
  };
}

/**
 * Deletes an invite code by ID.
 */
export async function deleteOwnerInvite(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  inviteId: string;
  requestId: string;
}): Promise<{ ok: true; id: string }> {
  const { supabase, ownerUserId, inviteId, requestId } = params;

  const { data, error } = await supabase
    .from('invite_codes')
    .delete()
    .eq('id', inviteId)
    .select('id')
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to delete invite code: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(404, 'INVITE_NOT_FOUND', 'Invite code not found.');
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_invite_deleted',
    request_id: requestId,
    entity_type: 'invite_code',
    entity_id: inviteId,
    summary: 'Owner deleted an invite code.',
  });

  return { ok: true, id: inviteId };
}
