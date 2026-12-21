import type { SupabaseClient } from '@supabase/supabase-js';
import { AppBadgeModeSchema } from '@/domain/badge';
import {
  PrayerQuietWindowsSchema,
  QuietWindowsListSchema,
  mirrorSleepQuietWithLegacy,
} from '@/domain/scheduler';
import {
  AsrMadhhabSchema,
  AuditLogCategorySchema,
  AuditLogLevelSchema,
  CalcMethodSchema,
  DefaultHomeViewSchema,
  DefaultWeekModeSchema,
  EnterKeyModeSchema,
  HhmmSchema,
  KeyboardShortcutsMapSchema,
  PrayerOffsetsSchema,
  RolloverModeSchema,
  type AppSettings,
  type AuditLogEntry,
} from '@/domain/types';
import { z } from 'zod';
import {
  fetchAppSettings,
  normalizeAppSettingsRow,
} from '../../db/normalizers';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';
import { assertValidIanaTimezone } from '../../validation';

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
    prayer_quiet_enabled: z.boolean().optional(),
    prayer_quiet_windows: PrayerQuietWindowsSchema.optional(),
    quiet_windows: QuietWindowsListSchema.optional(),
    digest_enabled: z.boolean().optional(),
    digest_hhmm: HhmmSchema.optional(),
    backup_reminder_enabled: z.boolean().optional(),
    show_catchup_banner: z.boolean().optional(),
    show_normal_day_badge: z.boolean().optional(),
    show_hijri_date: z.boolean().optional(),
    exclude_multi_bound_from_bulk_done: z.boolean().optional(),
    exclude_percentage_from_bulk_done: z.boolean().optional(),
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
    // Legacy v2.1–v2.4 ntfy fields: accepted only so they can be silently stripped
    // without breaking older clients or cached patches.
    ntfy_topic_url: z.unknown().optional(),
    ntfy_access_token: z.unknown().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one settings field must be provided.',
  });

export async function updateSettings(params: {
  supabase: SupabaseClient;
  userId: string;
  patch: z.infer<typeof SettingsPatchSchema>;
  requestId: string;
}): Promise<{ settings: AppSettings }> {
  const { supabase, userId, patch, requestId } = params;

  if (patch.iana_timezone) {
    assertValidIanaTimezone(patch.iana_timezone);
  }

  // Silently strip retired ntfy secret keys
  const {
    ntfy_topic_url: _droppedNtfyUrl,
    ntfy_access_token: _droppedNtfyToken,
    ...safePatch
  } = patch;
  void _droppedNtfyUrl;
  void _droppedNtfyToken;

  if (Object.keys(safePatch).length === 0) {
    const existing = await fetchAppSettings(supabase, userId);
    return { settings: existing };
  }

  const dbPatch: Record<string, unknown> = {
    ...safePatch,
    updated_at: new Date().toISOString(),
  };

  const touchesQuietMirror =
    safePatch.quiet_start_hhmm !== undefined ||
    safePatch.quiet_end_hhmm !== undefined ||
    safePatch.quiet_windows !== undefined;

  if (touchesQuietMirror) {
    const existing = await fetchAppSettings(supabase, userId);
    const mirrored = mirrorSleepQuietWithLegacy({
      existingQuietWindows: existing.quiet_windows,
      existingLegacyStart: existing.quiet_start_hhmm,
      existingLegacyEnd: existing.quiet_end_hhmm,
      patchQuietWindows: safePatch.quiet_windows,
      patchLegacyStart: safePatch.quiet_start_hhmm,
      patchLegacyEnd: safePatch.quiet_end_hhmm,
    });
    if (!mirrored.ok) {
      throw new ServiceError(
        409,
        mirrored.errorCode,
        'Maximum of 20 quiet windows reached; remove an existing window before adding sleep quiet hours.',
      );
    }
    dbPatch.quiet_start_hhmm = mirrored.quiet_start_hhmm;
    dbPatch.quiet_end_hhmm = mirrored.quiet_end_hhmm;
    dbPatch.quiet_windows = mirrored.quiet_windows;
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

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'CRUD',
    event_name: 'settings_updated',
    request_id: requestId,
    entity_type: 'app_settings',
    entity_id: userId,
    summary: 'Updated application settings.',
    context: { updated_fields: Object.keys(safePatch) },
  });

  return {
    settings: normalizeAppSettingsRow(row),
  };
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
