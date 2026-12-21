import { z } from 'zod';
import {
  AlarmSoundIdSchema,
  DEFAULT_ALARM_SOUND_ID,
  type AlarmSoundId,
} from './audio-catalog';

const HHMM_REGEX = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const SchedulerHhmmSchema = z
  .string()
  .regex(HHMM_REGEX, 'Expected 24h time HH:MM');

const SchedulerWeekdaySchema = z.number().int().min(0).max(6);

const DaysOfWeekSchema = z
  .array(SchedulerWeekdaySchema)
  .min(1, 'Select at least one day of the week')
  .max(7)
  .transform((days) => Array.from(new Set(days)).sort((a, b) => a - b));

export const ALL_DAYS_OF_WEEK: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

export const QUIET_PRAYER_KEYS = [
  'fajr',
  'dhuhr',
  'asr',
  'maghrib',
  'isha',
] as const;
export type QuietPrayerKey = (typeof QUIET_PRAYER_KEYS)[number];

export const QuietPrayerKeySchema = z.enum(QUIET_PRAYER_KEYS);

export const QuietBehaviorSchema = z.enum(['defer', 'skip']);
export type QuietBehavior = z.infer<typeof QuietBehaviorSchema>;

export const PrayerQuietRuleSchema = z.object({
  enabled: z.boolean(),
  start_offset_min: z.number().int().min(-30).max(60),
  duration_min: z.number().int().min(5).max(120),
  behavior: QuietBehaviorSchema,
});
export type PrayerQuietRule = z.infer<typeof PrayerQuietRuleSchema>;

export const PrayerQuietWindowsSchema = z.object({
  fajr: PrayerQuietRuleSchema,
  dhuhr: PrayerQuietRuleSchema,
  asr: PrayerQuietRuleSchema,
  maghrib: PrayerQuietRuleSchema,
  isha: PrayerQuietRuleSchema,
});
export type PrayerQuietWindows = z.infer<typeof PrayerQuietWindowsSchema>;

/**
 * Confirmed v2.2 defaults for Prayer-Time Quiet Windows (enabled by default):
 * Fajr 40m, Dhuhr 30m, Asr 30m, Maghrib 25m, Isha 30m — starting at Adhan (+0m) with smart defer.
 */
export const DEFAULT_PRAYER_QUIET_WINDOWS: PrayerQuietWindows = {
  fajr: { enabled: true, start_offset_min: 0, duration_min: 40, behavior: 'defer' },
  dhuhr: { enabled: true, start_offset_min: 0, duration_min: 30, behavior: 'defer' },
  asr: { enabled: true, start_offset_min: 0, duration_min: 30, behavior: 'defer' },
  maghrib: { enabled: true, start_offset_min: 0, duration_min: 25, behavior: 'defer' },
  isha: { enabled: true, start_offset_min: 0, duration_min: 30, behavior: 'defer' },
};

export function cloneDefaultPrayerQuietWindows(): PrayerQuietWindows {
  return {
    fajr: { ...DEFAULT_PRAYER_QUIET_WINDOWS.fajr },
    dhuhr: { ...DEFAULT_PRAYER_QUIET_WINDOWS.dhuhr },
    asr: { ...DEFAULT_PRAYER_QUIET_WINDOWS.asr },
    maghrib: { ...DEFAULT_PRAYER_QUIET_WINDOWS.maghrib },
    isha: { ...DEFAULT_PRAYER_QUIET_WINDOWS.isha },
  };
}

export const QuietWindowKindSchema = z.enum(['sleep', 'custom']);
export type QuietWindowKind = z.infer<typeof QuietWindowKindSchema>;

export const QuietWindowSchema = z
  .object({
    id: z.string().uuid(),
    label: z.string().trim().min(1).max(60),
    kind: QuietWindowKindSchema.default('custom'),
    enabled: z.boolean().default(true),
    start_hhmm: SchedulerHhmmSchema,
    end_hhmm: SchedulerHhmmSchema,
    days_of_week: DaysOfWeekSchema.default([0, 1, 2, 3, 4, 5, 6]),
    behavior: QuietBehaviorSchema.default('skip'),
  })
  .superRefine((w, ctx) => {
    if (w.start_hhmm === w.end_hhmm) {
      ctx.addIssue({
        code: 'custom',
        path: ['end_hhmm'],
        message: 'start_hhmm and end_hhmm cannot be identical',
      });
    }
  });
export type QuietWindow = z.infer<typeof QuietWindowSchema>;

export const MAX_QUIET_WINDOWS_PER_USER = 20;

export const QuietWindowsListSchema = z
  .array(QuietWindowSchema)
  .max(MAX_QUIET_WINDOWS_PER_USER)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      const id = list[i]!.id;
      if (seen.has(id)) {
        ctx.addIssue({
          code: 'custom',
          path: [i, 'id'],
          message: `Duplicate quiet window id "${id}"`,
        });
      }
      seen.add(id);
    }
  });

export const AlarmAnchorTypeSchema = z.enum(['prayer', 'period', 'fixed_time']);
export type AlarmAnchorType = z.infer<typeof AlarmAnchorTypeSchema>;

export const AlarmPrayerAnchorSchema = z.enum([
  'FAJR',
  'SUNRISE',
  'DHUHR',
  'ASR',
  'MAGHRIB',
  'ISHA',
]);
export type AlarmPrayerAnchor = z.infer<typeof AlarmPrayerAnchorSchema>;

export const AlarmPeriodEdgeSchema = z.enum(['start', 'end']);
export type AlarmPeriodEdge = z.infer<typeof AlarmPeriodEdgeSchema>;

export const AlarmAlertStyleSchema = z.enum(['gentle', 'alarm']);
export type AlarmAlertStyle = z.infer<typeof AlarmAlertStyleSchema>;

export const ALARM_TARGET_DEVICES = ['all', 'desktop', 'mobile'] as const;
export const AlarmTargetDevicesSchema = z.enum(ALARM_TARGET_DEVICES);
export type AlarmTargetDevices = z.infer<typeof AlarmTargetDevicesSchema>;
export type AlarmDeviceClass = AlarmTargetDevices;

export const DEFAULT_ALARM_MAX_SNOOZES = 3;

export const MAX_ALARM_RULES_PER_USER = 60;

export const AlarmRuleSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string().trim().min(1).max(80),
    enabled: z.boolean().default(true),
    anchor_type: AlarmAnchorTypeSchema,
    prayer_anchor: AlarmPrayerAnchorSchema.nullable().default(null),
    period_id: z.string().uuid().nullable().default(null),
    period_edge: AlarmPeriodEdgeSchema.nullable().default(null),
    offset_min: z.number().int().min(-360).max(360).default(0),
    fixed_hhmm: SchedulerHhmmSchema.nullable().default(null),
    days_of_week: DaysOfWeekSchema.default([0, 1, 2, 3, 4, 5, 6]),
    alert_style: AlarmAlertStyleSchema.default('gentle'),
    snooze_min: z.number().int().min(1).max(30).default(5),
    sound_id: AlarmSoundIdSchema.default(DEFAULT_ALARM_SOUND_ID),
    only_if_unlogged: z.boolean().default(false),
    bypass_sleep_quiet: z.boolean().default(false),
    respect_prayer_quiet: z.boolean(),
    target_devices: AlarmTargetDevicesSchema.default('all'),
    max_snoozes: z.number().int().min(0).max(10).nullable().default(DEFAULT_ALARM_MAX_SNOOZES),
    follow_up_check_min: z.number().int().min(3).max(30).nullable().default(null),
    sort_order: z.number().int().default(0),
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
  })
  .superRefine((rule, ctx) => {
    if (rule.anchor_type === 'prayer') {
      if (rule.prayer_anchor === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['prayer_anchor'],
          message: 'prayer_anchor is required for prayer alarm rules',
        });
      }
      if (
        rule.period_id !== null ||
        rule.period_edge !== null ||
        rule.fixed_hhmm !== null
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'prayer alarm rules cannot set period_id, period_edge, or fixed_hhmm',
        });
      }
      if (rule.only_if_unlogged) {
        ctx.addIssue({
          code: 'custom',
          path: ['only_if_unlogged'],
          message: 'only_if_unlogged is only supported for period-anchored alarm rules',
        });
      }
    } else if (rule.anchor_type === 'period') {
      if (rule.period_id === null || rule.period_edge === null) {
        ctx.addIssue({
          code: 'custom',
          message: 'period_id and period_edge are required for period alarm rules',
        });
      }
      if (rule.prayer_anchor !== null || rule.fixed_hhmm !== null) {
        ctx.addIssue({
          code: 'custom',
          message: 'period alarm rules cannot set prayer_anchor or fixed_hhmm',
        });
      }
    } else if (rule.anchor_type === 'fixed_time') {
      if (rule.fixed_hhmm === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['fixed_hhmm'],
          message: 'fixed_hhmm is required for fixed_time alarm rules',
        });
      }
      if (
        rule.prayer_anchor !== null ||
        rule.period_id !== null ||
        rule.period_edge !== null
      ) {
        ctx.addIssue({
          code: 'custom',
          message: 'fixed_time alarm rules cannot set prayer_anchor, period_id, or period_edge',
        });
      }
      if (rule.offset_min !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['offset_min'],
          message: 'fixed_time alarm rules must have offset_min = 0',
        });
      }
      if (rule.only_if_unlogged) {
        ctx.addIssue({
          code: 'custom',
          path: ['only_if_unlogged'],
          message: 'only_if_unlogged is only supported for period-anchored alarm rules',
        });
      }
    }
  });
export type AlarmRule = z.infer<typeof AlarmRuleSchema>;

export type AlarmRuleInput = Omit<
  AlarmRule,
  | 'enabled'
  | 'prayer_anchor'
  | 'period_id'
  | 'period_edge'
  | 'offset_min'
  | 'fixed_hhmm'
  | 'days_of_week'
  | 'alert_style'
  | 'snooze_min'
  | 'sound_id'
  | 'only_if_unlogged'
  | 'bypass_sleep_quiet'
  | 'respect_prayer_quiet'
  | 'target_devices'
  | 'max_snoozes'
  | 'follow_up_check_min'
  | 'sort_order'
> &
  Partial<
    Pick<
      AlarmRule,
      | 'enabled'
      | 'prayer_anchor'
      | 'period_id'
      | 'period_edge'
      | 'offset_min'
      | 'fixed_hhmm'
      | 'days_of_week'
      | 'alert_style'
      | 'snooze_min'
      | 'sound_id'
      | 'only_if_unlogged'
      | 'bypass_sleep_quiet'
      | 'respect_prayer_quiet'
      | 'target_devices'
      | 'max_snoozes'
      | 'follow_up_check_min'
      | 'sort_order'
    >
  >;

/**
 * Single source of truth for anchor-dependent AlarmRule defaults used across CRUD,
 * JSON import, and client forms. Critically sets `respect_prayer_quiet = false` for
 * `anchor_type === 'prayer'` (preventing Fajr wake-up alarms from self-deferring +41m)
 * and `true` for `period` / `fixed_time` alarms, and coerces `follow_up_check_min = null`
 * whenever `alert_style !== 'alarm'`.
 */
export function normalizeAlarmRuleDefaults(input: AlarmRuleInput): AlarmRule {
  const anchorType = input.anchor_type;
  const alertStyle = input.alert_style ?? 'gentle';
  const respectPrayerQuiet =
    input.respect_prayer_quiet !== undefined
      ? input.respect_prayer_quiet
      : anchorType !== 'prayer';

  const normalized: AlarmRule = {
    id: input.id,
    title: input.title.trim(),
    enabled: input.enabled ?? true,
    anchor_type: anchorType,
    prayer_anchor: anchorType === 'prayer' ? (input.prayer_anchor ?? null) : null,
    period_id: anchorType === 'period' ? (input.period_id ?? null) : null,
    period_edge: anchorType === 'period' ? (input.period_edge ?? null) : null,
    offset_min: anchorType === 'fixed_time' ? 0 : (input.offset_min ?? 0),
    fixed_hhmm: anchorType === 'fixed_time' ? (input.fixed_hhmm ?? null) : null,
    days_of_week:
      input.days_of_week && input.days_of_week.length > 0
        ? Array.from(new Set(input.days_of_week)).sort((a, b) => a - b)
        : [...ALL_DAYS_OF_WEEK],
    alert_style: alertStyle,
    snooze_min: input.snooze_min ?? 5,
    sound_id: input.sound_id ?? DEFAULT_ALARM_SOUND_ID,
    only_if_unlogged:
      anchorType === 'period' ? (input.only_if_unlogged ?? true) : false,
    bypass_sleep_quiet: input.bypass_sleep_quiet ?? false,
    respect_prayer_quiet: respectPrayerQuiet,
    target_devices: input.target_devices ?? 'all',
    max_snoozes:
      input.max_snoozes === undefined
        ? DEFAULT_ALARM_MAX_SNOOZES
        : input.max_snoozes,
    follow_up_check_min:
      alertStyle === 'alarm' ? (input.follow_up_check_min ?? null) : null,
    sort_order: input.sort_order ?? 0,
    ...(input.created_at !== undefined ? { created_at: input.created_at } : {}),
    ...(input.updated_at !== undefined ? { updated_at: input.updated_at } : {}),
  };

  return AlarmRuleSchema.parse(normalized);
}

function pickNonCollidingSleepUuid(existingIds: ReadonlySet<string>): string {
  for (let i = 1; i <= 99; i++) {
    const candidate = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
  return '00000000-0000-4000-8000-0000000000ff';
}

export type MirrorSleepQuietResult =
  | {
      ok: true;
      quiet_windows: QuietWindow[];
      quiet_start_hhmm: string | null;
      quiet_end_hhmm: string | null;
    }
  | {
      ok: false;
      errorCode: 'QUIET_WINDOWS_LIMIT_REACHED';
    };

/**
 * Keeps legacy `quiet_start_hhmm`/`quiet_end_hhmm` (honored by `ntfy`/Web Push cron)
 * mirrored with the first enabled `kind: 'sleep'` entry in `quiet_windows` so both
 * channels never silently drift apart when edited from either Settings screen.
 * Returns `{ ok: false, errorCode: 'QUIET_WINDOWS_LIMIT_REACHED' }` instead of silently
 * dropping sleep quiet if the user already has 20 custom windows and no sleep slot.
 */
export function mirrorSleepQuietWithLegacy(params: {
  existingQuietWindows: readonly QuietWindow[];
  existingLegacyStart: string | null;
  existingLegacyEnd: string | null;
  patchQuietWindows?: readonly QuietWindow[];
  patchLegacyStart?: string | null;
  patchLegacyEnd?: string | null;
  generateId?: () => string;
}): MirrorSleepQuietResult {
  const {
    existingQuietWindows,
    existingLegacyStart,
    existingLegacyEnd,
    patchQuietWindows,
    patchLegacyStart,
    patchLegacyEnd,
    generateId,
  } = params;

  const hasWindowsPatch = patchQuietWindows !== undefined;
  const hasLegacyPatch =
    patchLegacyStart !== undefined || patchLegacyEnd !== undefined;

  // Case 1: Caller edited `quiet_windows` (new Alarms/Quiet UI) -> mirror first enabled `sleep` window to legacy columns
  if (hasWindowsPatch) {
    const nextWindows = patchQuietWindows.map((w) => ({
      ...w,
      days_of_week: [...w.days_of_week],
    }));
    const activeSleep = nextWindows.find(
      (w) => w.kind === 'sleep' && w.enabled && w.start_hhmm !== w.end_hhmm,
    );
    return {
      ok: true,
      quiet_windows: nextWindows,
      quiet_start_hhmm: activeSleep ? activeSleep.start_hhmm : null,
      quiet_end_hhmm: activeSleep ? activeSleep.end_hhmm : null,
    };
  }

  // Case 2: Caller edited legacy `quiet_start_hhmm`/`quiet_end_hhmm` (existing ntfy/push UI) -> mirror into `quiet_windows`
  if (hasLegacyPatch) {
    const nextStart =
      patchLegacyStart !== undefined ? patchLegacyStart : existingLegacyStart;
    const nextEnd =
      patchLegacyEnd !== undefined ? patchLegacyEnd : existingLegacyEnd;
    const nextWindows = existingQuietWindows.map((w) => ({
      ...w,
      days_of_week: [...w.days_of_week],
    }));
    const enabledSleepIdx = nextWindows.findIndex(
      (w) => w.kind === 'sleep' && w.enabled,
    );
    const sleepIdx =
      enabledSleepIdx >= 0
        ? enabledSleepIdx
        : nextWindows.findIndex((w) => w.kind === 'sleep');

    if (nextStart && nextEnd && nextStart !== nextEnd) {
      if (sleepIdx >= 0) {
        nextWindows[sleepIdx] = {
          ...nextWindows[sleepIdx]!,
          enabled: true,
          start_hhmm: nextStart,
          end_hhmm: nextEnd,
        };
        return {
          ok: true,
          quiet_windows: nextWindows,
          quiet_start_hhmm: nextStart,
          quiet_end_hhmm: nextEnd,
        };
      }
      if (nextWindows.length >= MAX_QUIET_WINDOWS_PER_USER) {
        return { ok: false, errorCode: 'QUIET_WINDOWS_LIMIT_REACHED' };
      }
      const existingIds = new Set(nextWindows.map((w) => w.id));
      let id = generateId?.();
      if (!id || existingIds.has(id)) {
        id = pickNonCollidingSleepUuid(existingIds);
      }
      nextWindows.unshift({
        id,
        label: 'ساعات هدوء النوم',
        kind: 'sleep',
        enabled: true,
        start_hhmm: nextStart,
        end_hhmm: nextEnd,
        days_of_week: [...ALL_DAYS_OF_WEEK],
        behavior: 'skip',
      });
      return {
        ok: true,
        quiet_windows: nextWindows,
        quiet_start_hhmm: nextStart,
        quiet_end_hhmm: nextEnd,
      };
    }

    // Legacy quiet cleared, half-null, or equal -> disable sleep windows & normalize legacy columns to null
    for (let i = 0; i < nextWindows.length; i++) {
      if (nextWindows[i]!.kind === 'sleep') {
        nextWindows[i] = { ...nextWindows[i]!, enabled: false };
      }
    }
    return {
      ok: true,
      quiet_windows: nextWindows,
      quiet_start_hhmm: null,
      quiet_end_hhmm: null,
    };
  }

  return {
    ok: true,
    quiet_windows: existingQuietWindows.map((w) => ({
      ...w,
      days_of_week: [...w.days_of_week],
    })),
    quiet_start_hhmm: existingLegacyStart,
    quiet_end_hhmm: existingLegacyEnd,
  };
}

/**
 * Normalizes a potentially pre-v2.2 cached settings object from IndexedDB or DB rows:
 * parses `quiet_windows` element-by-element (deduping IDs and capping at 20 so one
 * malformed entry never wipes the user's remaining quiet windows) and seeds a `sleep`
 * window from legacy `quiet_start_hhmm`/`quiet_end_hhmm` on offline pre-v2.2 cold starts.
 */
export function normalizeQuietSettingsFields(raw: {
  prayer_quiet_enabled?: unknown;
  prayer_quiet_windows?: unknown;
  quiet_windows?: unknown;
  quiet_start_hhmm?: unknown;
  quiet_end_hhmm?: unknown;
}): {
  prayer_quiet_enabled: boolean;
  prayer_quiet_windows: PrayerQuietWindows;
  quiet_windows: QuietWindow[];
} {
  const parsedPrayerQuiet = PrayerQuietWindowsSchema.safeParse(
    raw.prayer_quiet_windows,
  );

  let quietWindows: QuietWindow[] = [];
  if (Array.isArray(raw.quiet_windows)) {
    const seenIds = new Set<string>();
    for (const entry of raw.quiet_windows) {
      if (quietWindows.length >= MAX_QUIET_WINDOWS_PER_USER) break;
      const parsed = QuietWindowSchema.safeParse(entry);
      if (parsed.success && !seenIds.has(parsed.data.id)) {
        seenIds.add(parsed.data.id);
        quietWindows.push(parsed.data);
      }
    }
  } else if (raw.quiet_windows === undefined) {
    // Offline pre-v2.2 cold-start migration: seed sleep window from legacy columns
    const startParsed = SchedulerHhmmSchema.safeParse(raw.quiet_start_hhmm);
    const endParsed = SchedulerHhmmSchema.safeParse(raw.quiet_end_hhmm);
    if (
      startParsed.success &&
      endParsed.success &&
      startParsed.data !== endParsed.data
    ) {
      quietWindows = [
        {
          id: pickNonCollidingSleepUuid(new Set()),
          label: 'ساعات هدوء النوم',
          kind: 'sleep',
          enabled: true,
          start_hhmm: startParsed.data,
          end_hhmm: endParsed.data,
          days_of_week: [...ALL_DAYS_OF_WEEK],
          behavior: 'skip',
        },
      ];
    }
  }

  return {
    prayer_quiet_enabled:
      raw.prayer_quiet_enabled === undefined ||
      raw.prayer_quiet_enabled === null
        ? true
        : Boolean(raw.prayer_quiet_enabled),
    prayer_quiet_windows: parsedPrayerQuiet.success
      ? parsedPrayerQuiet.data
      : cloneDefaultPrayerQuietWindows(),
    quiet_windows: quietWindows,
  };
}

/**
 * Full client-side IDB hydration normalizer for `AppSettings` snapshots (handles pre-v2.2
 * cached settings missing v2.2 quiet fields without throwing offline).
 */
export function normalizeClientAppSettingsDefaults<
  T extends {
    prayer_quiet_enabled?: unknown;
    prayer_quiet_windows?: unknown;
    quiet_windows?: unknown;
    quiet_start_hhmm?: string | null;
    quiet_end_hhmm?: string | null;
  },
>(raw: T): T & {
  prayer_quiet_enabled: boolean;
  prayer_quiet_windows: PrayerQuietWindows;
  quiet_windows: QuietWindow[];
} {
  return {
    ...raw,
    ...normalizeQuietSettingsFields(raw),
  };
}

/**
 * Full client-side IDB hydration normalizer for `AlarmRule` snapshots (handles pre-v2.3
 * cached rules missing `target_devices`, `max_snoozes`, or `follow_up_check_min` offline).
 */
export function normalizeClientAlarmRuleDefaults<
  T extends {
    alert_style?: AlarmAlertStyle;
    target_devices?: AlarmTargetDevices;
    max_snoozes?: number | null;
    follow_up_check_min?: number | null;
  },
>(raw: T): T & {
  target_devices: AlarmTargetDevices;
  max_snoozes: number | null;
  follow_up_check_min: number | null;
} {
  const alertStyle = raw.alert_style === 'alarm' ? 'alarm' : 'gentle';
  const targetDevices: AlarmTargetDevices =
    raw.target_devices === 'desktop' || raw.target_devices === 'mobile'
      ? raw.target_devices
      : 'all';
  const maxSnoozes: number | null =
    raw.max_snoozes === undefined
      ? DEFAULT_ALARM_MAX_SNOOZES
      : raw.max_snoozes;
  const followUpCheckMin: number | null =
    alertStyle === 'alarm' ? (raw.follow_up_check_min ?? null) : null;

  return {
    ...raw,
    target_devices: targetDevices,
    max_snoozes: maxSnoozes,
    follow_up_check_min: followUpCheckMin,
  };
}

export type ScheduledAlarmSource =
  | 'custom_rule'
  | 'period_legacy'
  | 'nightly_digest';

export interface ScheduledAlarmEvent {
  /** Deterministic dedupe & OS PendingIntent / Rust timer cancellation key. */
  alarmKey: string;
  source: ScheduledAlarmSource;
  ruleId: string | null;
  periodId: string | null;
  /** Canonical `"${islamicDate}:${periodId}"` (or `"${islamicDate}:__nightly_digest__"`), matching `computeCompletedPeriodKeys()`. */
  periodKey: string | null;
  islamicDate: string;
  triggerInstantMs: number;
  originalTriggerInstantMs: number;
  deferredByQuiet: boolean;
  deferredReason: string | null;
  windowEndInstantMs: number | null;
  alertStyle: AlarmAlertStyle;
  snoozeMin: number;
  soundId: AlarmSoundId;
  titleAr: string;
  bodyAr: string;
  deepLinkUrl: string;
  onlyIfUnlogged: boolean;
  targetDevices: AlarmTargetDevices;
  maxSnoozes: number | null;
  followUpCheckMin: number | null;
}

/**
 * Canonical period completion key shared across `computeCompletedPeriodKeys()`,
 * Rust Desktop daemon (`completed_period_keys`), server `/api/alarms/ack`, and Kotlin Android.
 */
export function makePeriodKey(islamicDate: string, periodId: string): string {
  return `${islamicDate}:${periodId}`;
}

/**
 * Snooze-scoped canonical alarm acknowledgement key shared across Android Kotlin,
 * Desktop Rust daemon, and `/api/alarms/ack` so an earlier snooze ack never
 * self-silences a subsequent snoozed re-fire.
 */
export function formatAlarmAckKey(
  baseAlarmKey: string,
  snoozeIndex: number = 0,
): string {
  const normalizedIndex = Number.isFinite(snoozeIndex)
    ? Math.max(0, Math.floor(snoozeIndex))
    : 0;
  return normalizedIndex > 0
    ? `${baseAlarmKey}|snooze:${normalizedIndex}`
    : baseAlarmKey;
}

export interface TrayPeriodWindowSummary {
  periodId: string;
  title: string;
  islamicDate: string;
  startInstantMs: number;
  endInstantMs: number;
}

export interface WidgetWindowSummary {
  periodId: string;
  title: string;
  islamicDate: string;
  startInstantMs: number;
  endInstantMs: number;
  remainingCount: number;
}

export interface WidgetSnapshot {
  islamicDate: string;
  hijriLabel: string | null;
  isWhiteDay: boolean;
  activeWindow: WidgetWindowSummary | null;
  nextWindow: {
    periodId: string;
    title: string;
    islamicDate: string;
    startInstantMs: number;
    endInstantMs: number;
  } | null;
  todayRemainingCount: number;
  openQadaaCount: number;
  badgeCount: number;
  computedAtMs: number;
}

export interface NativeSchedulerSnapshot {
  version: 1;
  generatedAtMs: number;
  horizonDays: number;
  ianaTimezone: string;
  rolloverMode: 'FAJR' | 'MAGHRIB' | 'MIDNIGHT';
  workspaceEpoch: number;
  alarms: ScheduledAlarmEvent[];
  widgetSnapshot: WidgetSnapshot;
}
