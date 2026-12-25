import { z } from 'zod';
import { IsoDateSchema, PrayerAnchorSchema } from '../types';

export const AI_IMPORT_FORMAT_VERSION = 'mohasba-ai-import-v1' as const;
export const AI_IMPORT_MIN_LOG_DATE = '2020-01-01';
export const AI_IMPORT_MAX_PERIODS = 20;
export const AI_IMPORT_MAX_ACTIONS = 150;
export const AI_IMPORT_MAX_LOGS = 3_000;
export const AI_IMPORT_MAX_BODY_BYTES = 512 * 1024;

export const AiImportModeSchema = z.enum(['merge', 'replace_archive']);
export type AiImportMode = z.infer<typeof AiImportModeSchema>;

const HHMM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/**
 * Single Source of Truth Arabic/Latin title normalizer used identically by
 * client Dry-Run preview and server `ai-import-service.ts` candidate matching.
 */
export function normalizeImportTitle(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic diacritics (tashkeel)
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase();
}

export const AiImportPeriodSchema = z.object({
  client_key: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(80),
  side: z.enum(['TIME_BOUND', 'DAILY_GROUP']),
  start_anchor: PrayerAnchorSchema.nullable().optional().default(null),
  start_offset_min: z.number().int().min(-360).max(360).optional().default(0),
  start_fixed_hhmm: z.string().regex(HHMM_RE).nullable().optional().default(null),
  end_anchor: PrayerAnchorSchema.nullable().optional().default(null),
  end_offset_min: z.number().int().min(-360).max(360).optional().default(0),
  end_fixed_hhmm: z.string().regex(HHMM_RE).nullable().optional().default(null),
});

export type AiImportPeriod = z.infer<typeof AiImportPeriodSchema>;

export const AiImportActionSchema = z.object({
  client_key: z.string().trim().min(1).max(64),
  period_key: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(120),
  supports_percentage: z.boolean().optional().default(false),
  is_qadaa_eligible: z.boolean().optional().default(false),
  is_mosque_action: z.boolean().optional().default(false),
  analytics_role: z
    .enum(['standard', 'core_jamaah', 'core_habit'])
    .optional()
    .default('standard'),
  default_disabled_days: z
    .array(z.number().int().min(0).max(6))
    .max(7)
    .optional()
    .default([]),
  target_label: z.string().trim().max(80).nullable().optional().default(null),
  target_value: z.number().positive().max(1_000_000).nullable().optional().default(null),
  target_unit: z.string().trim().max(32).nullable().optional().default(null),
});

export type AiImportAction = z.infer<typeof AiImportActionSchema>;

export const AiImportLogSchema = z.object({
  action_key: z.string().trim().min(1).max(64),
  log_date: IsoDateSchema,
  status: z.enum(['DONE', 'MISSED', 'QADAA_DONE', 'PERCENT']),
  percent_value: z.number().int().min(1).max(99).nullable().optional().default(null),
  note: z.string().trim().max(2000).nullable().optional().default(null),
});

export type AiImportLog = z.infer<typeof AiImportLogSchema>;

export const AiImportServerRequestSchema = z
  .object({
    client_request_id: z.string().uuid(),
    expected_workspace_epoch: z.number().int().min(1),
    mode: AiImportModeSchema,
    overwrite_conflicts: z.boolean().default(false),
    today_iso: IsoDateSchema,
    periods: z.array(AiImportPeriodSchema).min(1).max(AI_IMPORT_MAX_PERIODS),
    actions: z.array(AiImportActionSchema).min(1).max(AI_IMPORT_MAX_ACTIONS),
    logs: z.array(AiImportLogSchema).max(AI_IMPORT_MAX_LOGS).optional().default([]),
  })
  .strict();

export type AiImportServerRequest = z.infer<typeof AiImportServerRequestSchema>;
