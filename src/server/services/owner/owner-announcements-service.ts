import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import type { AnnouncementItem } from '@/domain/types';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import {
  mapAnnouncementRow,
  validateAndNormalizeAnnouncementCta,
  type CreateAnnouncementSchema,
  type UpdateAnnouncementSchema,
} from './owner-schemas';

/**
 * Lists all announcements for the Owner Panel.
 */
export async function listOwnerAnnouncements(params: {
  supabase: SupabaseClient;
}): Promise<{ announcements: AnnouncementItem[] }> {
  const { supabase } = params;
  const queryBase = supabase
    .from('announcements')
    .select(
      'id, title, body, display_mode, cta_label, cta_href, is_active, expires_at, created_at, updated_at',
    )
    .order('created_at', { ascending: false });
  const { data, error } =
    typeof (queryBase as unknown as { limit?: unknown }).limit === 'function'
      ? await queryBase.limit(200)
      : await queryBase;

  if (error) {
    throw new Error(`Failed to list announcements: ${error.message}`);
  }

  return {
    announcements: (data ?? []).map((row) =>
      mapAnnouncementRow(row as Record<string, unknown>),
    ),
  };
}

/**
 * Creates a new owner announcement with strict `isSafeInternalHref` validation.
 */
export async function createOwnerAnnouncement(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  input: z.infer<typeof CreateAnnouncementSchema>;
  requestId: string;
}): Promise<{ announcement: AnnouncementItem }> {
  const { supabase, ownerUserId, input, requestId } = params;
  const cta = validateAndNormalizeAnnouncementCta({
    ctaHref: input.cta_href,
    ctaLabel: input.cta_label,
  });

  const { data, error } = await supabase
    .from('announcements')
    .insert({
      title: input.title,
      body: input.body,
      display_mode: input.display_mode,
      cta_label: cta.cta_label,
      cta_href: cta.cta_href,
      is_active: input.is_active,
      expires_at: input.expires_at ?? null,
      created_by: ownerUserId,
    })
    .select(
      'id, title, body, display_mode, cta_label, cta_href, is_active, expires_at, created_at, updated_at',
    )
    .single();

  if (error || !data) {
    throw new Error(
      `Failed to create announcement: ${error?.message ?? 'No row returned'}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'owner_announcement_created',
    request_id: requestId,
    entity_type: 'announcement',
    entity_id: String(data.id),
    summary: 'Owner created an announcement.',
    context: {
      display_mode: data.display_mode,
      is_active: data.is_active,
    },
  });

  return {
    announcement: mapAnnouncementRow(data as Record<string, unknown>),
  };
}

/**
 * Updates an existing announcement with strict `isSafeInternalHref` validation.
 */
export async function updateOwnerAnnouncement(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  announcementId: string;
  patch: z.infer<typeof UpdateAnnouncementSchema>;
  requestId: string;
}): Promise<{ announcement: AnnouncementItem }> {
  const { supabase, ownerUserId, announcementId, patch, requestId } = params;
  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (patch.title !== undefined) updates.title = patch.title;
  if (patch.body !== undefined) updates.body = patch.body;
  if (patch.display_mode !== undefined) updates.display_mode = patch.display_mode;
  if (patch.is_active !== undefined) updates.is_active = patch.is_active;
  if (patch.expires_at !== undefined) updates.expires_at = patch.expires_at;

  if (patch.cta_href !== undefined) {
    const cta = validateAndNormalizeAnnouncementCta({
      ctaHref: patch.cta_href,
      ctaLabel: patch.cta_label,
    });
    updates.cta_href = cta.cta_href;
    if (cta.cta_href === null) {
      updates.cta_label = null;
    } else if (patch.cta_label !== undefined) {
      updates.cta_label = cta.cta_label;
    }
  } else if (patch.cta_label !== undefined) {
    updates.cta_label =
      patch.cta_label && patch.cta_label.length > 0 ? patch.cta_label : null;
  }

  const { data, error } = await supabase
    .from('announcements')
    .update(updates)
    .eq('id', announcementId)
    .select(
      'id, title, body, display_mode, cta_label, cta_href, is_active, expires_at, created_at, updated_at',
    )
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to update announcement: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(
      404,
      'ANNOUNCEMENT_NOT_FOUND',
      'Announcement not found.',
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'owner_announcement_updated',
    request_id: requestId,
    entity_type: 'announcement',
    entity_id: announcementId,
    summary: 'Owner updated an announcement.',
    context: {
      is_active: data.is_active,
      display_mode: data.display_mode,
    },
  });

  return {
    announcement: mapAnnouncementRow(data as Record<string, unknown>),
  };
}

/**
 * Deletes an announcement by ID.
 */
export async function deleteOwnerAnnouncement(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  announcementId: string;
  requestId: string;
}): Promise<{ ok: true; id: string }> {
  const { supabase, ownerUserId, announcementId, requestId } = params;

  const { data, error } = await supabase
    .from('announcements')
    .delete()
    .eq('id', announcementId)
    .select('id')
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to delete announcement: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(
      404,
      'ANNOUNCEMENT_NOT_FOUND',
      'Announcement not found.',
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'owner_announcement_deleted',
    request_id: requestId,
    entity_type: 'announcement',
    entity_id: announcementId,
    summary: 'Owner deleted an announcement.',
  });

  return { ok: true, id: announcementId };
}
