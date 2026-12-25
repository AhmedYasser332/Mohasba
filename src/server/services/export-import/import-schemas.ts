import { AppBadgeModeSchema } from '@/domain/badge';
import {
  AlarmRuleSchema,
  PrayerQuietWindowsSchema,
  QuietWindowsListSchema,
} from '@/domain/scheduler';
import {
  ActionSchema,
  AsrMadhhabSchema,
  AvailabilityOverrideSchema,
  CalcMethodSchema,
  CellStatusSchema,
  DefaultHomeViewSchema,
  DefaultWeekModeSchema,
  EnterKeyModeSchema,
  HhmmSchema,
  IsoDateSchema,
  KeyboardShortcutsMapSchema,
  PeriodSchema,
  PrayerOffsetsSchema,
  RolloverModeSchema,
  TargetVersionSchema,
} from '@/domain/types';
import { deriveUserScopedUuid } from '@/domain/uuid-scope';
import { z } from 'zod';
import {
  MAX_ACTIONS_PER_USER,
  MAX_ALARM_RULES_PER_USER,
  MAX_PERIODS_PER_USER,
  MAX_TARGET_VERSIONS_PER_USER,
} from '../crud-service';

export const ImportSettingsSchema = z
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
    onboarding_completed: z.boolean().optional(),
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
  })
  .optional();

export const ImportDailyLogSchema = z.object({
  action_id: z.string().uuid(),
  log_date: IsoDateSchema,
  availability_override: AvailabilityOverrideSchema.nullable().default(null),
  status: CellStatusSchema.nullable().default(null),
  percent_value: z.number().int().min(0).max(100).nullable().default(null),
  qadaa_resolved_at: z.string().nullable().default(null),
  qadaa_dismissed_at: z.string().nullable().default(null),
  target_version_id: z.string().uuid().nullable().default(null),
  note: z.string().max(2000).nullable().default(null),
  note_updated_at: z.string().nullable().default(null),
  client_updated_at: z.string(),
});

export const ImportRemapModeSchema = z.enum([
  'none',
  'deterministic_user_scope',
]);
export type ImportRemapMode = z.infer<typeof ImportRemapModeSchema>;

export const ImportWeeklyReflectionSchema = z.object({
  week_start_date: IsoDateSchema,
  reflection_text: z.string().max(2000).default(''),
  next_week_intention: z.string().max(500).default(''),
  version: z.number().int().min(1).optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export const ImportChunkInputSchema = z.object({
  schema_version: z.literal(1),
  remap_mode: ImportRemapModeSchema.optional(),
  replace_existing: z.boolean().optional(),
  replace_weekly_reflections: z.boolean().optional(),
  bump_workspace_epoch: z.boolean().optional(),
  target_id_remap: z.record(z.string().uuid(), z.string().uuid()).optional(),
  probe_action_ids: z.array(z.string().uuid()).max(MAX_ACTIONS_PER_USER).optional(),
  probe_tv_ids: z
    .array(z.string().uuid())
    .max(MAX_TARGET_VERSIONS_PER_USER)
    .optional(),
  settings: ImportSettingsSchema,
  periods: z.array(PeriodSchema).max(MAX_PERIODS_PER_USER).optional(),
  actions: z.array(ActionSchema).max(MAX_ACTIONS_PER_USER).optional(),
  target_versions: z
    .array(TargetVersionSchema)
    .max(MAX_TARGET_VERSIONS_PER_USER)
    .optional(),
  alarm_rules: z
    .array(AlarmRuleSchema)
    .max(MAX_ALARM_RULES_PER_USER)
    .optional(),
  weekly_reflections: z.array(ImportWeeklyReflectionSchema).max(50).optional(),
  daily_logs: z.array(ImportDailyLogSchema).max(200).optional(),
});

export type ImportChunkInput = z.infer<typeof ImportChunkInputSchema>;
export type ImportDailyLogInput = z.infer<typeof ImportDailyLogSchema>;

export function scopeImportId(userId: string, rawId: string): string {
  return deriveUserScopedUuid(userId, `import:${rawId}`);
}
