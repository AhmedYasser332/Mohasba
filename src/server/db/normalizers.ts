import type { SupabaseClient } from '@supabase/supabase-js';
import { AppBadgeModeSchema } from '@/domain/badge';
import {
  AlarmRuleSchema,
  normalizeAlarmRuleDefaults,
  normalizeQuietSettingsFields,
  type AlarmRule,
} from '@/domain/scheduler';
import {
  DefaultHomeViewSchema,
  DefaultWeekModeSchema,
  DisabledDaysScheduleEntrySchema,
  EnterKeyModeSchema,
  KeyboardShortcutsMapSchema,
  type Action,
  type AppSettings,
  type DisabledDaysScheduleEntry,
  type NtfyStatusMeta,
  type Period,
  type TargetVersion,
} from '@/domain/types';
import { formatNtfyTopicHint } from '../security/ntfy-url';

export function normalizeAppSettingsRow(
  row: Record<string, unknown>,
): AppSettings {
  const parsedHomeView = DefaultHomeViewSchema.safeParse(row.default_home_view);
  const parsedWeekMode = DefaultWeekModeSchema.safeParse(row.default_week_mode);
  const parsedEnterKeyMode = EnterKeyModeSchema.safeParse(row.enter_key_mode);
  const parsedShortcuts = KeyboardShortcutsMapSchema.safeParse(
    row.keyboard_shortcuts ?? {},
  );
  const parsedBadgeMode = AppBadgeModeSchema.safeParse(row.app_badge_mode);
  const rawEpoch = Number(row.workspace_epoch);
  const workspaceEpoch =
    Number.isInteger(rawEpoch) && rawEpoch >= 1 ? rawEpoch : 1;

  return {
    id: 1,
    rollover_mode: row.rollover_mode as AppSettings['rollover_mode'],
    iana_timezone: String(row.iana_timezone),
    city_name: String(row.city_name),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    calc_method: row.calc_method as AppSettings['calc_method'],
    asr_madhhab: row.asr_madhhab as AppSettings['asr_madhhab'],
    prayer_offsets: row.prayer_offsets as AppSettings['prayer_offsets'],
    week_start_day: Number(row.week_start_day),
    ntfy_master_enabled: Boolean(row.ntfy_master_enabled),
    quiet_start_hhmm:
      row.quiet_start_hhmm === null || row.quiet_start_hhmm === undefined
        ? null
        : String(row.quiet_start_hhmm),
    quiet_end_hhmm:
      row.quiet_end_hhmm === null || row.quiet_end_hhmm === undefined
        ? null
        : String(row.quiet_end_hhmm),
    digest_enabled: Boolean(row.digest_enabled),
    digest_hhmm: String(row.digest_hhmm),
    backup_reminder_enabled: Boolean(row.backup_reminder_enabled),
    onboarding_completed: Boolean(row.onboarding_completed),
    last_pruned_date:
      row.last_pruned_date === null || row.last_pruned_date === undefined
        ? null
        : String(row.last_pruned_date),
    show_catchup_banner:
      row.show_catchup_banner === undefined || row.show_catchup_banner === null
        ? true
        : Boolean(row.show_catchup_banner),
    show_normal_day_badge:
      row.show_normal_day_badge === undefined || row.show_normal_day_badge === null
        ? true
        : Boolean(row.show_normal_day_badge),
    show_hijri_date:
      row.show_hijri_date === undefined || row.show_hijri_date === null
        ? true
        : Boolean(row.show_hijri_date),
    exclude_multi_bound_from_bulk_done: Boolean(
      row.exclude_multi_bound_from_bulk_done,
    ),
    exclude_percentage_from_bulk_done: Boolean(
      row.exclude_percentage_from_bulk_done,
    ),
    ntfy_multi_bound_last_only: Boolean(row.ntfy_multi_bound_last_only),
    tutorial_completed_at: (() => {
      if (
        row.tutorial_completed_at === null ||
        row.tutorial_completed_at === undefined
      ) {
        return null;
      }
      const raw = String(row.tutorial_completed_at);
      const parsedMs = Date.parse(raw);
      return Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : raw;
    })(),
    default_home_view: parsedHomeView.success ? parsedHomeView.data : 'now',
    default_week_mode: parsedWeekMode.success ? parsedWeekMode.data : 'standard',
    enter_key_mode: parsedEnterKeyMode.success
      ? parsedEnterKeyMode.data
      : 'editor',
    keyboard_shortcuts: parsedShortcuts.success ? parsedShortcuts.data : {},
    workspace_epoch: workspaceEpoch,
    web_push_enabled:
      row.web_push_enabled === undefined || row.web_push_enabled === null
        ? true
        : Boolean(row.web_push_enabled),
    app_badge_mode: parsedBadgeMode.success
      ? parsedBadgeMode.data
      : 'current_period',
    last_seen_changelog_version:
      row.last_seen_changelog_version === null ||
      row.last_seen_changelog_version === undefined ||
      String(row.last_seen_changelog_version).trim() === ''
        ? null
        : String(row.last_seen_changelog_version).trim(),
    ...normalizeQuietSettingsFields(row),
    created_at:
      row.created_at === undefined ? undefined : String(row.created_at),
    updated_at:
      row.updated_at === undefined ? undefined : String(row.updated_at),
  };
}

export interface AppSettingsWithNtfySecrets {
  settings: AppSettings;
  ntfyTopicUrlDb: string | null;
  ntfyAccessTokenDb: string | null;
}

export function extractNtfySecretsFromRow(row: Record<string, unknown>): {
  ntfyTopicUrlDb: string | null;
  ntfyAccessTokenDb: string | null;
} {
  const rawUrl = row.ntfy_topic_url;
  const rawToken = row.ntfy_access_token;
  const ntfyTopicUrlDb =
    typeof rawUrl === 'string' && rawUrl.trim().length > 0
      ? rawUrl.trim()
      : null;
  const ntfyAccessTokenDb =
    typeof rawToken === 'string' && rawToken.length > 0 ? rawToken : null;

  return { ntfyTopicUrlDb, ntfyAccessTokenDb };
}

export function buildNtfyStatusMeta(params: {
  ntfyTopicUrlDb: string | null;
  ntfyAccessTokenDb: string | null;
}): NtfyStatusMeta {
  const ntfy_source = params.ntfyTopicUrlDb ? 'db' : 'none';
  return {
    ntfy_configured: Boolean(params.ntfyTopicUrlDb),
    ntfy_source,
    ntfy_topic_hint: formatNtfyTopicHint(params.ntfyTopicUrlDb),
    ntfy_has_token: Boolean(params.ntfyAccessTokenDb),
  };
}

export function normalizePeriodRow(row: Record<string, unknown>): Period {
  return {
    id: String(row.id),
    title: String(row.title),
    side: row.side as Period['side'],
    sort_order: Number(row.sort_order),
    start_anchor:
      (row.start_anchor as Period['start_anchor']) ?? null,
    start_offset_min: Number(row.start_offset_min ?? 0),
    start_fixed_hhmm:
      row.start_fixed_hhmm === null || row.start_fixed_hhmm === undefined
        ? null
        : String(row.start_fixed_hhmm),
    end_anchor: (row.end_anchor as Period['end_anchor']) ?? null,
    end_offset_min: Number(row.end_offset_min ?? 0),
    end_fixed_hhmm:
      row.end_fixed_hhmm === null || row.end_fixed_hhmm === undefined
        ? null
        : String(row.end_fixed_hhmm),
    ntfy_enabled: Boolean(row.ntfy_enabled),
    ntfy_mode: (row.ntfy_mode as Period['ntfy_mode']) ?? null,
    ntfy_offset_min: Number(row.ntfy_offset_min ?? 25),
    active_from: String(row.active_from),
    archived_at:
      row.archived_at === null || row.archived_at === undefined
        ? null
        : String(row.archived_at),
    created_at:
      row.created_at === undefined ? undefined : String(row.created_at),
    updated_at:
      row.updated_at === undefined ? undefined : String(row.updated_at),
  };
}

export function normalizeActionRow(row: Record<string, unknown>): Action {
  const disabledRaw = Array.isArray(row.default_disabled_days)
    ? row.default_disabled_days.map((d) => Number(d))
    : [];
  const legacyBoundId =
    row.bound_time_period_id === null || row.bound_time_period_id === undefined
      ? null
      : String(row.bound_time_period_id);
  const rawBoundIds = Array.isArray(row.bound_time_period_ids)
    ? row.bound_time_period_ids
        .map((id) => String(id))
        .filter((id) => id.length > 0)
    : [];
  const boundIds = Array.from(
    new Set(
      rawBoundIds.length > 0
        ? rawBoundIds
        : legacyBoundId
          ? [legacyBoundId]
          : [],
    ),
  );
  const parsedSchedule: DisabledDaysScheduleEntry[] = [];
  if (Array.isArray(row.disabled_days_schedule)) {
    for (const item of row.disabled_days_schedule) {
      const parsed = DisabledDaysScheduleEntrySchema.safeParse(item);
      if (parsed.success) {
        parsedSchedule.push({
          effective_from: parsed.data.effective_from,
          disabled_days: Array.from(new Set(parsed.data.disabled_days)).sort(
            (a, b) => a - b,
          ),
        });
      }
    }
    parsedSchedule.sort((a, b) =>
      a.effective_from.localeCompare(b.effective_from),
    );
  }

  return {
    id: String(row.id),
    period_id: String(row.period_id),
    bound_time_period_id: boundIds[0] ?? null,
    bound_time_period_ids: boundIds,
    title: String(row.title),
    sort_order: Number(row.sort_order),
    is_mosque_action: Boolean(row.is_mosque_action),
    is_qadaa_eligible: Boolean(row.is_qadaa_eligible),
    supports_percentage: Boolean(row.supports_percentage),
    include_in_normal_day_preset: Boolean(row.include_in_normal_day_preset),
    analytics_role: row.analytics_role as Action['analytics_role'],
    default_disabled_days: disabledRaw,
    disabled_days_schedule: parsedSchedule,
    active_from: String(row.active_from),
    archived_at:
      row.archived_at === null || row.archived_at === undefined
        ? null
        : String(row.archived_at),
    created_at:
      row.created_at === undefined ? undefined : String(row.created_at),
    updated_at:
      row.updated_at === undefined ? undefined : String(row.updated_at),
  };
}

export function normalizeTargetVersionRow(
  row: Record<string, unknown>,
): TargetVersion {
  return {
    id: String(row.id),
    action_id: String(row.action_id),
    effective_from: String(row.effective_from),
    target_label: String(row.target_label),
    target_value:
      row.target_value === null || row.target_value === undefined
        ? null
        : Number(row.target_value),
    target_unit:
      row.target_unit === null || row.target_unit === undefined
        ? null
        : String(row.target_unit),
    direction: row.direction as TargetVersion['direction'],
    created_at:
      row.created_at === undefined ? undefined : String(row.created_at),
  };
}

export function normalizeAlarmRuleRow(row: Record<string, unknown>): AlarmRule {
  const daysRaw = Array.isArray(row.days_of_week)
    ? row.days_of_week
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    : [0, 1, 2, 3, 4, 5, 6];
  const uniqueDays =
    daysRaw.length > 0
      ? Array.from(new Set(daysRaw)).sort((a, b) => a - b)
      : [0, 1, 2, 3, 4, 5, 6];

  const soundRaw = String(row.sound_id ?? 'water_drop');
  const alertStyle: AlarmRule['alert_style'] =
    row.alert_style === 'alarm' ? 'alarm' : 'gentle';
  const rawTargetDevices = String(row.target_devices ?? 'all');
  const targetDevices: AlarmRule['target_devices'] =
    rawTargetDevices === 'desktop' || rawTargetDevices === 'mobile'
      ? rawTargetDevices
      : 'all';
  const rawMaxSnoozes = row.max_snoozes;
  const maxSnoozes: number | null =
    rawMaxSnoozes === null
      ? null
      : rawMaxSnoozes === undefined
        ? 3
        : Number.isInteger(Number(rawMaxSnoozes))
          ? Math.min(10, Math.max(0, Number(rawMaxSnoozes)))
          : 3;
  const rawFollowUp = row.follow_up_check_min;
  const followUpCheckMin: number | null =
    alertStyle !== 'alarm' || rawFollowUp === null || rawFollowUp === undefined
      ? null
      : Number.isInteger(Number(rawFollowUp)) &&
          Number(rawFollowUp) >= 3 &&
          Number(rawFollowUp) <= 30
        ? Number(rawFollowUp)
        : null;

  const candidate = {
    id: String(row.id),
    title: String(row.title ?? '').trim() || 'منبه',
    enabled: row.enabled === undefined ? true : Boolean(row.enabled),
    anchor_type: row.anchor_type as AlarmRule['anchor_type'],
    prayer_anchor:
      row.prayer_anchor === null || row.prayer_anchor === undefined
        ? null
        : (String(row.prayer_anchor) as AlarmRule['prayer_anchor']),
    period_id:
      row.period_id === null || row.period_id === undefined
        ? null
        : String(row.period_id),
    period_edge:
      row.period_edge === null || row.period_edge === undefined
        ? null
        : (String(row.period_edge) as AlarmRule['period_edge']),
    offset_min: Number(row.offset_min ?? 0),
    fixed_hhmm:
      row.fixed_hhmm === null || row.fixed_hhmm === undefined
        ? null
        : String(row.fixed_hhmm),
    days_of_week: uniqueDays,
    alert_style: alertStyle,
    snooze_min: Number.isInteger(Number(row.snooze_min))
      ? Math.min(30, Math.max(1, Number(row.snooze_min)))
      : 5,
    sound_id: soundRaw as AlarmRule['sound_id'],
    only_if_unlogged: Boolean(row.only_if_unlogged),
    bypass_sleep_quiet: Boolean(row.bypass_sleep_quiet),
    respect_prayer_quiet:
      typeof row.respect_prayer_quiet === 'boolean'
        ? row.respect_prayer_quiet
        : undefined,
    target_devices: targetDevices,
    max_snoozes: maxSnoozes,
    follow_up_check_min: followUpCheckMin,
    sort_order: Number(row.sort_order ?? 0),
    created_at:
      row.created_at === undefined ? undefined : String(row.created_at),
    updated_at:
      row.updated_at === undefined ? undefined : String(row.updated_at),
  };

  try {
    return normalizeAlarmRuleDefaults(candidate);
  } catch {
    return AlarmRuleSchema.parse({
      ...candidate,
      sound_id: 'water_drop',
      respect_prayer_quiet:
        candidate.respect_prayer_quiet ?? candidate.anchor_type !== 'prayer',
    });
  }
}

export async function fetchAppSettings(
  supabase: SupabaseClient,
  userId: string,
): Promise<AppSettings> {
  const { data, error } = await supabase
    .from('app_settings')
    .select('*')
    .eq('user_id', userId)
    .single();

  if (error || !data) {
    throw new Error(
      `Failed loading app_settings: ${error?.message ?? 'missing user settings row'}`,
    );
  }
  return normalizeAppSettingsRow(data as Record<string, unknown>);
}

export async function fetchAppSettingsWithNtfySecrets(
  supabase: SupabaseClient,
  userId: string,
): Promise<AppSettingsWithNtfySecrets> {
  const { data, error } = await supabase
    .from('app_settings')
    .select('*')
    .eq('user_id', userId)
    .single();

  if (error || !data) {
    throw new Error(
      `Failed loading app_settings: ${error?.message ?? 'missing user settings row'}`,
    );
  }

  const row = data as Record<string, unknown>;
  const { ntfyTopicUrlDb, ntfyAccessTokenDb } = extractNtfySecretsFromRow(row);
  return {
    settings: normalizeAppSettingsRow(row),
    ntfyTopicUrlDb,
    ntfyAccessTokenDb,
  };
}
