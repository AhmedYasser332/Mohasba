import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { addDaysIso, resolveIslamicDate } from '@/domain/prayer-engine';
import {
  computeCompletedPeriodKeys,
  computeNextIslamicRolloverMs,
} from '@/domain/scheduler';
import type { AuthenticatedUser } from '../access/guard';
import {
  fetchAppSettings,
  normalizeActionRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import { fetchAllDailyLogsKeyset } from '../db/pagination';
import { ServiceError } from '../errors';
import {
  commitAlarmAckReadCache,
  commitUserCompletedPeriodKeysCache,
  getAlarmAckCache,
  getAlarmAckWriteSeq,
  getOrCreateUserWidgetEntry,
  setAlarmAckCache,
  type AlarmAckAction,
} from './widget-cache';

export const ALARM_ACK_GET_RATE_LIMIT = {
  limit: 240,
  windowMs: 5 * 60_000,
} as const;

export const ALARM_ACK_POST_RATE_LIMIT = {
  limit: 60,
  windowMs: 5 * 60_000,
} as const;

const NEGATIVE_ACK_CACHE_TTL_MS = 10_000;
const POSITIVE_ACK_FALLBACK_TTL_MS = 24 * 60 * 60_000;

export const AlarmAckActionSchema = z.enum([
  'dismissed',
  'snoozed',
  'completed',
]);

export const AlarmAckKeySchema = z
  .string()
  .trim()
  .min(1, 'alarm_key is required')
  .max(160, 'alarm_key must be at most 160 characters');

export const AlarmPeriodKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(120);

export const AlarmAckPostBodySchema = z.object({
  alarm_key: AlarmAckKeySchema,
  action: AlarmAckActionSchema,
});

export interface AlarmAckStatusResult {
  acked: boolean;
  ackedByOtherDevice: boolean;
  periodCompleted: boolean;
  action: AlarmAckAction | null;
  ackedAt: string | null;
}

export async function recordAlarmAck(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  alarmKey: string;
  action: AlarmAckAction;
  nowMs?: number;
}): Promise<{ ok: true; ackedAt: string }> {
  const { supabase, user, alarmKey, action } = params;
  const nowMs = params.nowMs ?? Date.now();
  const sourceDeviceId = user.deviceTokenId ?? null;

  const { data, error } = await supabase.rpc('upsert_alarm_ack_atomic', {
    p_user_id: user.id,
    p_alarm_key: alarmKey,
    p_action: action,
    p_source_device_id: sourceDeviceId,
  });

  if (error) {
    throw new Error(`Failed recording alarm ack: ${error.message}`);
  }

  const res = (data ?? {}) as {
    outcome?: string;
    acked_at?: string;
    expires_at?: string;
    source_device_id?: string | null;
  };
  if (res.outcome !== 'ok') {
    throw new ServiceError(
      400,
      'INVALID_ALARM_ACK',
      `Alarm acknowledgement rejected (${res.outcome ?? 'unknown'}).`,
    );
  }

  const ackedAt =
    typeof res.acked_at === 'string' && res.acked_at.length > 0
      ? res.acked_at
      : new Date(nowMs).toISOString();
  const parsedExpiresMs =
    typeof res.expires_at === 'string' ? Date.parse(res.expires_at) : NaN;
  const expiresAtMs = Number.isFinite(parsedExpiresMs)
    ? parsedExpiresMs
    : nowMs + POSITIVE_ACK_FALLBACK_TTL_MS;

  setAlarmAckCache(user.id, alarmKey, {
    acked: true,
    action,
    sourceDeviceId:
      typeof res.source_device_id === 'string' ? res.source_device_id : null,
    ackedAt,
    expiresAtMs,
  });

  return { ok: true, ackedAt };
}

async function resolvePeriodCompletedWithCasCache(params: {
  supabase: SupabaseClient;
  userId: string;
  periodKey: string;
  nowMs: number;
}): Promise<boolean> {
  const { supabase, userId, periodKey, nowMs } = params;
  const entry = getOrCreateUserWidgetEntry(userId);

  if (
    entry.completedPeriodKeys !== null &&
    entry.completedRevision === entry.revision &&
    entry.completedExpiresAtMs !== null &&
    nowMs < entry.completedExpiresAtMs
  ) {
    return entry.completedPeriodKeys.has(periodKey);
  }

  // Capture revision BEFORE DB reads for CAS commit
  const rev0 = entry.revision;

  const [settings, periodsRes, actionsRes, targetsRes] = await Promise.all([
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

  const periods = (periodsRes.data ?? []).map((r) =>
    normalizePeriodRow(r as Record<string, unknown>),
  );
  const actions = (actionsRes.data ?? []).map((r) =>
    normalizeActionRow(r as Record<string, unknown>),
  );
  const targetVersions = (targetsRes.data ?? []).map((r) =>
    normalizeTargetVersionRow(r as Record<string, unknown>),
  );

  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  const recentCutoff = addDaysIso(todayIslamicDate, -2);
  const dailyLogs = await fetchAllDailyLogsKeyset(supabase, userId, (q) =>
    q.gte('log_date', recentCutoff),
  );

  const completedKeys = new Set(
    computeCompletedPeriodKeys({
      nowMs,
      settings,
      periods,
      actions,
      targetVersions,
      dailyLogs,
    }),
  );

  const nextRolloverMs = computeNextIslamicRolloverMs(settings, nowMs);
  commitUserCompletedPeriodKeysCache({
    userId,
    expectedRevision: rev0,
    completedPeriodKeys: completedKeys,
    completedExpiresAtMs: nextRolloverMs,
  });

  return completedKeys.has(periodKey);
}

export async function checkAlarmAckStatus(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  alarmKey: string;
  periodKey?: string | null;
  nowMs?: number;
}): Promise<AlarmAckStatusResult> {
  const { supabase, user, alarmKey, periodKey } = params;
  const nowMs = params.nowMs ?? Date.now();

  let ackEntry = getAlarmAckCache(user.id, alarmKey, nowMs);
  if (!ackEntry) {
    // Capture authoritative write sequence BEFORE DB SELECT so a slower GET
    // cannot overwrite a concurrent POST ack with a stale negative cache entry.
    const ackWriteSeq0 = getAlarmAckWriteSeq();
    const { data, error } = await supabase
      .from('alarm_acks')
      .select('action, source_device_id, acked_at, expires_at')
      .eq('user_id', user.id)
      .eq('alarm_key', alarmKey)
      .gt('expires_at', new Date(nowMs).toISOString())
      .maybeSingle();

    if (error) {
      throw new Error(`Failed checking alarm ack: ${error.message}`);
    }

    if (data) {
      const parsedAction = AlarmAckActionSchema.safeParse(data.action);
      const parsedExpiresMs = Date.parse(String(data.expires_at ?? ''));
      ackEntry = {
        acked: parsedAction.success,
        action: parsedAction.success ? parsedAction.data : null,
        sourceDeviceId:
          typeof data.source_device_id === 'string'
            ? data.source_device_id
            : null,
        ackedAt:
          typeof data.acked_at === 'string' ? data.acked_at : null,
        expiresAtMs: Number.isFinite(parsedExpiresMs)
          ? parsedExpiresMs
          : nowMs + POSITIVE_ACK_FALLBACK_TTL_MS,
      };
    } else {
      ackEntry = {
        acked: false,
        action: null,
        sourceDeviceId: null,
        ackedAt: null,
        expiresAtMs: nowMs + NEGATIVE_ACK_CACHE_TTL_MS,
      };
    }
    commitAlarmAckReadCache(user.id, alarmKey, ackEntry, ackWriteSeq0);
  }

  let periodCompleted = false;
  if (periodKey) {
    periodCompleted = await resolvePeriodCompletedWithCasCache({
      supabase,
      userId: user.id,
      periodKey,
      nowMs,
    });
  }

  const acked = ackEntry.acked;
  const callerDeviceId = user.deviceTokenId ?? null;
  const ackedByOtherDevice = Boolean(
    acked &&
      (ackEntry.sourceDeviceId === null ||
        callerDeviceId === null ||
        ackEntry.sourceDeviceId !== callerDeviceId),
  );

  return {
    acked,
    ackedByOtherDevice,
    periodCompleted,
    action: acked ? ackEntry.action : null,
    ackedAt: acked ? ackEntry.ackedAt : null,
  };
}
