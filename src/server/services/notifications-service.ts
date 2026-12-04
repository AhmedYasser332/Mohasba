import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  NotificationKindSchema,
  isSafeInternalHref,
  type AnnouncementItem,
  type BellNotificationItem,
  type NotificationKind,
} from '@/domain/types';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';

export const MarkBellReadSchema = z
  .object({
    notification_ids: z.array(z.string().uuid()).max(100).optional(),
    announcement_ids: z.array(z.string().uuid()).max(100).optional(),
    dismiss_announcement_ids: z.array(z.string().uuid()).max(100).optional(),
    dismiss: z.boolean().optional(),
    mark_all_read: z.boolean().optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.mark_all_read === true ||
      (d.notification_ids !== undefined && d.notification_ids.length > 0) ||
      (d.announcement_ids !== undefined && d.announcement_ids.length > 0) ||
      (d.dismiss_announcement_ids !== undefined &&
        d.dismiss_announcement_ids.length > 0),
    {
      message:
        'Provide mark_all_read, notification_ids, announcement_ids, or dismiss_announcement_ids.',
    },
  );

export type MarkBellReadInput = z.infer<typeof MarkBellReadSchema>;

export interface UserBellFeed {
  notifications: BellNotificationItem[];
  announcements: AnnouncementItem[];
  unread_count: number;
}

interface RawAnnouncementReadRow {
  announcement_id: string;
  read_at: string | null;
  dismissed_at: string | null;
}

/**
 * Inserts a per-user notification row into `public.user_notifications`.
 * Validates `kind`, lengths, and root-relative `cta_href`.
 */
export async function writeUserNotification(params: {
  supabase: SupabaseClient;
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  ctaHref?: string | null;
  bestEffort?: boolean;
}): Promise<void> {
  const kind = NotificationKindSchema.parse(params.kind);
  const title = params.title.trim();
  const body = params.body.trim();

  if (title.length < 1 || title.length > 120) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'Notification title must be between 1 and 120 characters.',
    );
  }
  if (body.length < 1 || body.length > 500) {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      'Notification body must be between 1 and 500 characters.',
    );
  }

  let ctaHref: string | null = null;
  if (params.ctaHref !== undefined && params.ctaHref !== null) {
    const trimmedHref = params.ctaHref.trim();
    if (trimmedHref.length > 0) {
      if (!isSafeInternalHref(trimmedHref)) {
        throw new ServiceError(
          400,
          'INVALID_CTA_HREF',
          'Notification cta_href must be a safe internal path.',
        );
      }
      ctaHref = trimmedHref;
    }
  }

  const { error } = await params.supabase.from('user_notifications').insert({
    user_id: params.userId,
    kind,
    title,
    body,
    cta_href: ctaHref,
  });

  if (error) {
    if (params.bestEffort) {
      await writeAuditLog(params.supabase, {
        user_id: params.userId,
        level: 'WARN',
        category: 'SYSTEM',
        event_name: 'user_notification_write_failed',
        summary: 'Best-effort user notification insert failed.',
        context: { kind, error_message: error.message },
      });
      return;
    }
    throw new Error(`Failed to write user notification: ${error.message}`);
  }
}

function isAnnouncementActiveAndUnexpired(
  row: { is_active?: unknown; expires_at?: unknown },
  nowMs: number,
): boolean {
  if (row.is_active !== true) {
    return false;
  }
  if (row.expires_at === null || row.expires_at === undefined) {
    return true;
  }
  const expMs = Date.parse(String(row.expires_at));
  return Number.isFinite(expMs) && expMs > nowMs;
}

/**
 * Returns the latest 50 per-user notifications and all active unexpired announcements
 * joined with the user's `user_announcement_reads` state, plus total `unread_count`.
 */
export async function getUserBellFeed(
  supabase: SupabaseClient,
  userId: string,
): Promise<UserBellFeed> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const [notifRes, annRes] = await Promise.all([
    supabase
      .from('user_notifications')
      .select('id, kind, title, body, cta_href, read_at, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('announcements')
      .select(
        'id, title, body, display_mode, cta_label, cta_href, is_active, expires_at, created_at, updated_at',
      )
      .eq('is_active', true)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  if (notifRes.error) {
    throw new Error(`Failed to load notifications: ${notifRes.error.message}`);
  }
  if (annRes.error) {
    throw new Error(`Failed to load announcements: ${annRes.error.message}`);
  }

  const notifications: BellNotificationItem[] = (notifRes.data ?? []).map(
    (row) => ({
      id: String(row.id),
      kind: row.kind as NotificationKind,
      title: String(row.title),
      body: String(row.body),
      cta_href: row.cta_href ? String(row.cta_href) : null,
      read_at: row.read_at ? String(row.read_at) : null,
      created_at: String(row.created_at),
    }),
  );

  const activeAnnouncements = (annRes.data ?? []).filter((row) =>
    isAnnouncementActiveAndUnexpired(row, nowMs),
  );

  const announcementIds = activeAnnouncements.map((row) => String(row.id));
  const readByAnnouncementId = new Map<string, RawAnnouncementReadRow>();

  if (announcementIds.length > 0) {
    const readsRes = await supabase
      .from('user_announcement_reads')
      .select('announcement_id, read_at, dismissed_at')
      .eq('user_id', userId)
      .in('announcement_id', announcementIds);

    if (readsRes.error) {
      throw new Error(
        `Failed to load announcement read states: ${readsRes.error.message}`,
      );
    }

    for (const row of readsRes.data ?? []) {
      readByAnnouncementId.set(String(row.announcement_id), {
        announcement_id: String(row.announcement_id),
        read_at: row.read_at ? String(row.read_at) : null,
        dismissed_at: row.dismissed_at ? String(row.dismissed_at) : null,
      });
    }
  }

  const announcements: AnnouncementItem[] = activeAnnouncements.map((row) => {
    const id = String(row.id);
    const readState = readByAnnouncementId.get(id);
    return {
      id,
      title: String(row.title),
      body: String(row.body),
      display_mode: row.display_mode as AnnouncementItem['display_mode'],
      cta_label: row.cta_label ? String(row.cta_label) : null,
      cta_href: row.cta_href ? String(row.cta_href) : null,
      is_active: Boolean(row.is_active),
      expires_at: row.expires_at ? String(row.expires_at) : null,
      created_at: String(row.created_at),
      updated_at: row.updated_at ? String(row.updated_at) : undefined,
      read_at: readState?.read_at ?? null,
      dismissed_at: readState?.dismissed_at ?? null,
    };
  });

  const unreadNotifications = notifications.filter(
    (n) => n.read_at === null,
  ).length;
  const unreadAnnouncements = announcements.filter(
    (a) => a.read_at === null && a.dismissed_at === null,
  ).length;

  return {
    notifications,
    announcements,
    unread_count: unreadNotifications + unreadAnnouncements,
  };
}

/**
 * Marks user notifications or announcements as read/dismissed.
 * Preserves `dismissed_at` when marking read (by omitting `dismissed_at` from read-only
 * `ON CONFLICT (user_id, announcement_id) DO UPDATE` upserts) and sets both
 * `read_at = COALESCE(read_at, now())` and `dismissed_at = now()` on dismissal.
 */
export async function markBellItemsRead(
  supabase: SupabaseClient,
  userId: string,
  payload: MarkBellReadInput,
): Promise<UserBellFeed> {
  const parsed = MarkBellReadSchema.parse(payload);
  const nowIso = new Date().toISOString();

  if (parsed.mark_all_read) {
    const { error: notifErr } = await supabase
      .from('user_notifications')
      .update({ read_at: nowIso })
      .eq('user_id', userId)
      .is('read_at', null);

    if (notifErr) {
      throw new Error(
        `Failed to mark all notifications read: ${notifErr.message}`,
      );
    }

    const nowMs = Date.now();
    const { data: activeAnns, error: annErr } = await supabase
      .from('announcements')
      .select('id, is_active, expires_at')
      .eq('is_active', true)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .limit(100);

    if (annErr) {
      throw new Error(
        `Failed to load active announcements for mark-all-read: ${annErr.message}`,
      );
    }

    const activeIds = (activeAnns ?? [])
      .filter((row) => isAnnouncementActiveAndUnexpired(row, nowMs))
      .map((row) => String(row.id));

    if (activeIds.length > 0) {
      await upsertAnnouncementStates({
        supabase,
        userId,
        markReadIds: activeIds,
        dismissIds: [],
        nowIso,
      });
    }
  } else {
    if (parsed.notification_ids && parsed.notification_ids.length > 0) {
      const { error } = await supabase
        .from('user_notifications')
        .update({ read_at: nowIso })
        .eq('user_id', userId)
        .in('id', parsed.notification_ids)
        .is('read_at', null);

      if (error) {
        throw new Error(`Failed to mark notifications read: ${error.message}`);
      }
    }

    const dismissIds = new Set<string>(parsed.dismiss_announcement_ids ?? []);
    const markReadIds: string[] = [];

    if (parsed.announcement_ids && parsed.announcement_ids.length > 0) {
      if (parsed.dismiss) {
        for (const id of parsed.announcement_ids) {
          dismissIds.add(id);
        }
      } else {
        for (const id of parsed.announcement_ids) {
          if (!dismissIds.has(id)) {
            markReadIds.push(id);
          }
        }
      }
    }

    if (markReadIds.length > 0 || dismissIds.size > 0) {
      await upsertAnnouncementStates({
        supabase,
        userId,
        markReadIds,
        dismissIds: Array.from(dismissIds),
        nowIso,
      });
    }
  }

  return getUserBellFeed(supabase, userId);
}

async function upsertAnnouncementStates(params: {
  supabase: SupabaseClient;
  userId: string;
  markReadIds: string[];
  dismissIds: string[];
  nowIso: string;
}): Promise<void> {
  const { supabase, userId, nowIso } = params;
  const dismissIdSet = new Set(params.dismissIds);
  const markReadIdSet = new Set(
    params.markReadIds.filter((id) => !dismissIdSet.has(id)),
  );
  const allUniqueIds = Array.from(
    new Set([...markReadIdSet, ...dismissIdSet]),
  );
  if (allUniqueIds.length === 0) {
    return;
  }

  // Filter out deleted/unknown announcement IDs so FK constraints (23503) never 500
  const { data: existingAnnouncements, error: annLookupErr } = await supabase
    .from('announcements')
    .select('id')
    .in('id', allUniqueIds);

  if (annLookupErr) {
    throw new Error(
      `Failed to verify announcements: ${annLookupErr.message}`,
    );
  }

  const existingAnnouncementIds = new Set(
    (existingAnnouncements ?? []).map((row) => String(row.id)),
  );
  const markReadIds = Array.from(markReadIdSet).filter((id) =>
    existingAnnouncementIds.has(id),
  );
  const dismissIds = Array.from(dismissIdSet).filter((id) =>
    existingAnnouncementIds.has(id),
  );
  const validAllIds = [...markReadIds, ...dismissIds];
  if (validAllIds.length === 0) {
    return;
  }

  const { data: existingRows, error: selectErr } = await supabase
    .from('user_announcement_reads')
    .select('announcement_id, read_at, dismissed_at')
    .eq('user_id', userId)
    .in('announcement_id', validAllIds);

  if (selectErr) {
    throw new Error(
      `Failed to read announcement states: ${selectErr.message}`,
    );
  }

  const existingMap = new Map<string, RawAnnouncementReadRow>();
  for (const row of existingRows ?? []) {
    existingMap.set(String(row.announcement_id), {
      announcement_id: String(row.announcement_id),
      read_at: row.read_at ? String(row.read_at) : null,
      dismissed_at: row.dismissed_at ? String(row.dismissed_at) : null,
    });
  }

  // Only pass `read_at` (never `dismissed_at: null`) so ON CONFLICT DO UPDATE
  // preserves any existing `dismissed_at`.
  const readOnlyRows = markReadIds
    .filter((id) => !existingMap.get(id)?.read_at)
    .map((id) => ({
      user_id: userId,
      announcement_id: id,
      read_at: nowIso,
    }));

  if (readOnlyRows.length > 0) {
    const { error: readUpsertErr } = await supabase
      .from('user_announcement_reads')
      .upsert(readOnlyRows, {
        onConflict: 'user_id,announcement_id',
      });

    if (readUpsertErr) {
      throw new Error(
        `Failed to mark announcements read: ${readUpsertErr.message}`,
      );
    }
  }

  if (dismissIds.length > 0) {
    const dismissRows = dismissIds.map((id) => {
      const existing = existingMap.get(id);
      return {
        user_id: userId,
        announcement_id: id,
        read_at: existing?.read_at ?? nowIso,
        dismissed_at: existing?.dismissed_at ?? nowIso,
      };
    });

    const { error: dismissUpsertErr } = await supabase
      .from('user_announcement_reads')
      .upsert(dismissRows, {
        onConflict: 'user_id,announcement_id',
      });

    if (dismissUpsertErr) {
      throw new Error(
        `Failed to dismiss announcements: ${dismissUpsertErr.message}`,
      );
    }
  }
}
