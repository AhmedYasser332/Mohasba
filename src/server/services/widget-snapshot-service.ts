import type { SupabaseClient } from '@supabase/supabase-js';
import { addDaysIso, resolveIslamicDate } from '@/domain/prayer-engine';
import {
  buildNativeSchedulerSnapshot,
  buildWidgetHorizonSnapshot,
  computeNextIslamicRolloverMs,
  computeNextWidgetTransitionMs,
  resolveWidgetStateAtInstant,
  type NativeSchedulerSnapshot,
  type WidgetHorizonSnapshot,
} from '@/domain/scheduler';
import { makeCellKey, type DailyLog } from '@/domain/types';
import {
  fetchAppSettings,
  normalizeActionRow,
  normalizeAlarmRuleRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import { chunkArray, fetchAllDailyLogsKeyset } from '../db/pagination';
import {
  commitUserWidgetSnapshotCache,
  getOrCreateUserWidgetEntry,
  getWidgetCacheBootId,
  weakEtagMatches,
} from './widget-cache';

export const WIDGET_SNAPSHOT_RATE_LIMIT = {
  limit: 120,
  windowMs: 15 * 60_000,
} as const;

export type WidgetSnapshot304Result =
  | { hit: true; etag: string; nextTransitionMs: number }
  | { hit: false };

/**
 * True zero-DB-hit `304 Not Modified` fast path:
 * succeeds ONLY when the user's cached weak ETag matches `If-None-Match` (RFC 9110 weak comparison)
 * AND the current wall clock has not crossed `nextTransitionMs`.
 */
export function tryResolveWidgetSnapshot304(params: {
  userId: string;
  ifNoneMatchHeader: string | null;
  nowMs?: number;
}): WidgetSnapshot304Result {
  const nowMs = params.nowMs ?? Date.now();
  const entry = getOrCreateUserWidgetEntry(params.userId);
  if (
    entry.etag !== null &&
    nowMs < entry.nextTransitionMs &&
    weakEtagMatches(params.ifNoneMatchHeader, entry.etag)
  ) {
    return {
      hit: true,
      etag: entry.etag,
      nextTransitionMs: entry.nextTransitionMs,
    };
  }
  return { hit: false };
}

export interface UnifiedWidgetSnapshotPayload {
  serverRevision: number;
  etag: string;
  nextTransitionMs: number;
  widgetHorizon: WidgetHorizonSnapshot;
  schedulerSnapshot: NativeSchedulerSnapshot;
}

/**
 * Loads workspace entities and computes the unified single-ETag payload
 * (`widgetHorizon` + `schedulerSnapshot` for `deviceClass: 'mobile'`).
 * Captures `rev0` BEFORE any DB query and commits cache via Compare-And-Set
 * (`entry.revision === rev0`) so concurrent mutations never get overwritten by stale reads.
 */
export async function loadUnifiedWidgetSnapshot(params: {
  supabase: SupabaseClient;
  userId: string;
  nowMs?: number;
  horizonDays?: number;
}): Promise<UnifiedWidgetSnapshotPayload> {
  const { supabase, userId, horizonDays = 14 } = params;
  const nowMs = params.nowMs ?? Date.now();

  // Capture monotonic revision BEFORE any DB I/O for compare-and-set commit
  const rev0 = getOrCreateUserWidgetEntry(userId).revision;

  const [settings, periodsRes, actionsRes, targetsRes, alarmRulesRes] =
    await Promise.all([
      fetchAppSettings(supabase, userId),
      supabase
        .from('periods')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('actions')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .order('effective_from', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('alarm_rules')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
    ]);

  if (periodsRes.error) {
    throw new Error(`Failed loading periods: ${periodsRes.error.message}`);
  }
  if (actionsRes.error) {
    throw new Error(`Failed loading actions: ${actionsRes.error.message}`);
  }
  if (targetsRes.error) {
    throw new Error(
      `Failed loading target_versions: ${targetsRes.error.message}`,
    );
  }
  if (alarmRulesRes.error) {
    throw new Error(
      `Failed loading alarm_rules: ${alarmRulesRes.error.message}`,
    );
  }

  const periods = (periodsRes.data ?? []).map((r) =>
    normalizePeriodRow(r as Record<string, unknown>),
  );
  const actions = (actionsRes.data ?? []).map((r) =>
    normalizeActionRow(r as Record<string, unknown>),
  );
  const targetVersions = (targetsRes.data ?? []).map((r) =>
    normalizeTargetVersionRow(r as Record<string, unknown>),
  );
  const alarmRules = (alarmRulesRes.data ?? []).map((r) =>
    normalizeAlarmRuleRow(r as Record<string, unknown>),
  );

  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  const recentCutoff = addDaysIso(todayIslamicDate, -7);
  const qadaaActionIds = actions
    .filter((a) => a.is_qadaa_eligible)
    .map((a) => a.id);

  const [recentLogs, openQadaaLogs] = await Promise.all([
    fetchAllDailyLogsKeyset(supabase, userId, (q) =>
      q.gte('log_date', recentCutoff),
    ),
    qadaaActionIds.length > 0
      ? (async () => {
          const chunks = chunkArray(qadaaActionIds, 100);
          const results = await Promise.all(
            chunks.map((idChunk) =>
              fetchAllDailyLogsKeyset(supabase, userId, (q) =>
                q
                  .eq('status', 'MISSED')
                  .is('qadaa_dismissed_at', null)
                  .in('action_id', idChunk)
                  .or(
                    'availability_override.is.null,availability_override.neq.DISABLED',
                  ),
              ),
            ),
          );
          return results.flat();
        })()
      : Promise.resolve([] as DailyLog[]),
  ]);

  const dedup = new Map<string, DailyLog>();
  for (const log of recentLogs) {
    dedup.set(makeCellKey(log.action_id, log.log_date), log);
  }
  for (const log of openQadaaLogs) {
    dedup.set(makeCellKey(log.action_id, log.log_date), log);
  }
  const dailyLogs = Array.from(dedup.values());

  const widgetHorizon = buildWidgetHorizonSnapshot({
    nowMs,
    horizonDays,
    settings,
    periods,
    actions,
    targetVersions,
    dailyLogs,
  });

  const schedulerSnapshot = buildNativeSchedulerSnapshot({
    nowMs,
    horizonDays,
    deviceClass: 'mobile',
    settings,
    periods,
    actions,
    targetVersions,
    dailyLogs,
    alarmRules,
  });

  const nextRolloverMs = computeNextIslamicRolloverMs(settings, nowMs);
  const nextTransitionMs = computeNextWidgetTransitionMs(widgetHorizon, nowMs, {
    nextRolloverMs,
  });
  const resolvedNow = resolveWidgetStateAtInstant(widgetHorizon, nowMs);
  const activePeriodId = resolvedNow.activeWindow?.periodId ?? 'none';
  const activeDate = resolvedNow.activeWindow?.islamicDate ?? todayIslamicDate;
  const etag = `W/"v2:${getWidgetCacheBootId()}:${settings.workspace_epoch}:${rev0}:${activePeriodId}:${activeDate}"`;

  commitUserWidgetSnapshotCache({
    userId,
    expectedRevision: rev0,
    etag,
    nextTransitionMs,
    completedPeriodKeys: new Set(widgetHorizon.completedPeriodKeys),
    completedExpiresAtMs: nextRolloverMs,
    rolloverMode: settings.rollover_mode,
  });

  return {
    serverRevision: rev0,
    etag,
    nextTransitionMs,
    widgetHorizon,
    schedulerSnapshot,
  };
}
