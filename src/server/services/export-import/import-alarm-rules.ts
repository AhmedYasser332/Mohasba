import type { SupabaseClient } from '@supabase/supabase-js';
import {
  cloneDefaultPrayerQuietWindows,
  mirrorSleepQuietWithLegacy,
  normalizeAlarmRuleDefaults,
  type AlarmRule,
} from '@/domain/scheduler';
import { fetchAppSettings } from '../../db/normalizers';
import { ServiceError } from '../../errors';
import { MAX_ALARM_RULES_PER_USER } from '../crud-service';
import type { ImportChunkInput } from './import-schemas';

export async function buildImportedSettingsUpdate(params: {
  supabase: SupabaseClient;
  userId: string;
  incoming: NonNullable<ImportChunkInput['settings']>;
  replaceExisting: boolean;
  serverNow: string;
}): Promise<Record<string, unknown>> {
  const { supabase, userId, incoming, replaceExisting, serverNow } = params;
  const updatePayload: Record<string, unknown> = {
    ...incoming,
    updated_at: serverNow,
  };

  if (replaceExisting) {
    if (incoming.exclude_percentage_from_bulk_done === undefined) {
      updatePayload.exclude_percentage_from_bulk_done = false;
    }
    if (incoming.exclude_multi_bound_from_bulk_done === undefined) {
      updatePayload.exclude_multi_bound_from_bulk_done = false;
    }
    if (incoming.ntfy_multi_bound_last_only === undefined) {
      updatePayload.ntfy_multi_bound_last_only = false;
    }
  }

  const hasV22QuietFields =
    incoming.prayer_quiet_enabled !== undefined ||
    incoming.prayer_quiet_windows !== undefined ||
    incoming.quiet_windows !== undefined;
  const hasLegacyQuietFields =
    incoming.quiet_start_hhmm !== undefined ||
    incoming.quiet_end_hhmm !== undefined;

  // Legacy v2.1 full restore: reset prayer quiet to defaults & backfill sleep quiet cleanly
  if (replaceExisting && !hasV22QuietFields) {
    updatePayload.prayer_quiet_enabled = true;
    updatePayload.prayer_quiet_windows = cloneDefaultPrayerQuietWindows();
    const start = incoming.quiet_start_hhmm ?? null;
    const end = incoming.quiet_end_hhmm ?? null;
    const mirrored = mirrorSleepQuietWithLegacy({
      existingQuietWindows: [],
      existingLegacyStart: null,
      existingLegacyEnd: null,
      patchLegacyStart: start,
      patchLegacyEnd: end,
    });
    if (mirrored.ok) {
      updatePayload.quiet_start_hhmm = mirrored.quiet_start_hhmm;
      updatePayload.quiet_end_hhmm = mirrored.quiet_end_hhmm;
      updatePayload.quiet_windows = mirrored.quiet_windows;
    } else {
      updatePayload.quiet_windows = [];
    }
    return updatePayload;
  }

  if (hasV22QuietFields || hasLegacyQuietFields) {
    const existing = await fetchAppSettings(supabase, userId);
    const mirrored = mirrorSleepQuietWithLegacy({
      existingQuietWindows: existing.quiet_windows,
      existingLegacyStart: existing.quiet_start_hhmm,
      existingLegacyEnd: existing.quiet_end_hhmm,
      patchQuietWindows: incoming.quiet_windows,
      patchLegacyStart: incoming.quiet_start_hhmm,
      patchLegacyEnd: incoming.quiet_end_hhmm,
    });
    if (!mirrored.ok) {
      throw new ServiceError(
        409,
        mirrored.errorCode,
        'Import would exceed maximum of 20 quiet windows.',
      );
    }
    updatePayload.quiet_start_hhmm = mirrored.quiet_start_hhmm;
    updatePayload.quiet_end_hhmm = mirrored.quiet_end_hhmm;
    updatePayload.quiet_windows = mirrored.quiet_windows;
  }

  return updatePayload;
}

export async function prepareImportedAlarmRules(params: {
  supabase: SupabaseClient;
  userId: string;
  incomingAlarmRules: readonly AlarmRule[];
  mapId: (rawId: string) => string;
  periodSideById: Map<string, string>;
  replaceExisting: boolean;
}): Promise<AlarmRule[]> {
  const {
    supabase,
    userId,
    incomingAlarmRules,
    mapId,
    periodSideById,
    replaceExisting,
  } = params;

  if (incomingAlarmRules.length === 0) {
    return [];
  }

  const effectiveAlarmRules: AlarmRule[] = incomingAlarmRules.map((rule) => {
    const mappedPeriodId =
      rule.anchor_type === 'period' && rule.period_id
        ? mapId(rule.period_id)
        : null;
    return normalizeAlarmRuleDefaults({
      ...rule,
      id: mapId(rule.id),
      period_id: mappedPeriodId,
      days_of_week: Array.from(new Set(rule.days_of_week)).sort((a, b) => a - b),
    });
  });

  for (const rule of effectiveAlarmRules) {
    if (rule.anchor_type === 'period') {
      if (!rule.period_id || !periodSideById.has(rule.period_id)) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          `Imported alarm rule ${rule.id} references unknown period_id ${rule.period_id ?? 'null'}.`,
        );
      }
      if (periodSideById.get(rule.period_id) !== 'TIME_BOUND') {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          `Imported alarm rule ${rule.id} binds non-TIME_BOUND period ${rule.period_id}.`,
        );
      }
    }
  }

  if (!replaceExisting) {
    const { data: existingAlarmRows, error: existingErr } = await supabase
      .from('alarm_rules')
      .select('id')
      .eq('user_id', userId);
    if (existingErr) {
      throw new Error(
        `Import failed verifying alarm_rules limit: ${existingErr.message}`,
      );
    }
    const union = new Set<string>(
      (existingAlarmRows ?? []).map((r) =>
        String((r as Record<string, unknown>).id),
      ),
    );
    for (const rule of effectiveAlarmRules) {
      union.add(rule.id);
    }
    if (union.size > MAX_ALARM_RULES_PER_USER) {
      throw new ServiceError(
        409,
        'ALARM_RULE_LIMIT_REACHED',
        `Import would exceed maximum of ${MAX_ALARM_RULES_PER_USER} alarm rules per account.`,
      );
    }
  } else if (effectiveAlarmRules.length > MAX_ALARM_RULES_PER_USER) {
    throw new ServiceError(
      409,
      'ALARM_RULE_LIMIT_REACHED',
      `Import would exceed maximum of ${MAX_ALARM_RULES_PER_USER} alarm rules per account.`,
    );
  }

  return effectiveAlarmRules;
}
