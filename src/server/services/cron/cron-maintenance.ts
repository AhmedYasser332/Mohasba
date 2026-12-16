import type { SupabaseClient } from '@supabase/supabase-js';
import { addDaysIso } from '@/domain/prayer-engine';
import type { RuntimeConfig } from '../../config';
import { ServiceError } from '../../errors';
import { writeAuditLog } from '../../observability/logger';

export async function acquireCronLease(params: {
  config: RuntimeConfig;
  supabase: SupabaseClient;
  leaseHolder: string;
}): Promise<{ acquired: boolean; alreadyHeldByOther: boolean }> {
  const { config, supabase, leaseHolder } = params;

  if (typeof (supabase as { rpc?: unknown }).rpc !== 'function') {
    if (config.isProduction) {
      throw new ServiceError(
        503,
        'CRON_LEASE_UNAVAILABLE',
        'Cron lease RPC client is unavailable in production.',
      );
    }
    return { acquired: false, alreadyHeldByOther: false };
  }

  let leaseRes: { data: unknown; error: { message?: string } | null };
  try {
    leaseRes = await supabase.rpc('claim_cron_lease_atomic', {
      p_holder: leaseHolder,
      p_ttl_seconds: 540,
    });
  } catch (err) {
    throw new ServiceError(
      503,
      'CRON_LEASE_UNAVAILABLE',
      `Cron lease acquisition failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (leaseRes.error) {
    throw new ServiceError(
      503,
      'CRON_LEASE_UNAVAILABLE',
      `Cron lease RPC error: ${leaseRes.error.message ?? 'unknown error'}`,
    );
  }

  const leaseData = leaseRes.data as { acquired?: boolean } | null;
  if (leaseData && leaseData.acquired === false) {
    return { acquired: false, alreadyHeldByOther: true };
  }
  if (leaseData?.acquired === true) {
    return { acquired: true, alreadyHeldByOther: false };
  }
  if (config.isProduction) {
    throw new ServiceError(
      503,
      'CRON_LEASE_UNAVAILABLE',
      'Cron lease RPC returned an unexpected empty payload.',
    );
  }
  return { acquired: false, alreadyHeldByOther: false };
}

export async function releaseCronLease(
  supabase: SupabaseClient,
  leaseHolder: string,
): Promise<void> {
  try {
    await supabase.rpc('release_cron_lease_atomic', {
      p_holder: leaseHolder,
    });
  } catch {
    // lease TTL expires cleanly on error
  }
}

export async function runDailyMaintenanceIfNeeded(params: {
  supabase: SupabaseClient;
  lastPrunedDate: string | null;
  todayUtcDate: string;
  nowMs: number;
  nowIso: string;
  requestId: string | null;
}): Promise<boolean> {
  const { supabase, lastPrunedDate, todayUtcDate, nowMs, nowIso, requestId } =
    params;

  if (lastPrunedDate === todayUtcDate) {
    return false;
  }

  const pruneFailures: Array<{ step: string; message: string }> = [];
  const MAINT_BATCH_LIMIT = 5000;
  const AUDIT_BATCH_LIMIT = 5000;
  const AUDIT_MAX_DRAIN_PER_CALL = AUDIT_BATCH_LIMIT * 10;
  let usedMaintenanceRpc = false;
  let moreBacklogRemains = false;

  try {
    const maintRes = await supabase.rpc('run_daily_maintenance_batch', {
      p_batch_limit: MAINT_BATCH_LIMIT,
    });
    if (
      !maintRes.error &&
      maintRes.data !== undefined &&
      maintRes.data !== null
    ) {
      usedMaintenanceRpc = true;
      if (typeof maintRes.data === 'object' && maintRes.data !== null) {
        const counts = maintRes.data as Record<string, unknown>;
        for (const val of Object.values(counts)) {
          if (typeof val === 'number' && val >= MAINT_BATCH_LIMIT) {
            moreBacklogRemains = true;
            break;
          }
        }
      }
    } else if (
      maintRes.error &&
      !maintRes.error.message.toLowerCase().includes('unknown rpc')
    ) {
      pruneFailures.push({
        step: 'run_daily_maintenance_batch',
        message: maintRes.error.message,
      });
      usedMaintenanceRpc = true;
    }
  } catch {
    usedMaintenanceRpc = false;
  }

  if (!usedMaintenanceRpc) {
    const cutoff90dIso = new Date(nowMs - 90 * 86_400_000).toISOString();
    const cutoff90dDate = addDaysIso(todayUtcDate, -90);
    const cutoff24hIso = new Date(nowMs - 24 * 3_600_000).toISOString();

    const [
      pruneMutationsRes,
      pruneDispatchesRes,
      pruneRateLimitsRes,
      pruneResetTokensRes,
      pruneNotificationsRes,
    ] = await Promise.all([
      supabase
        .from('applied_mutations')
        .delete()
        .lt('applied_at', cutoff90dIso),
      supabase
        .from('reminder_dispatches')
        .delete()
        .lt('islamic_date', cutoff90dDate),
      supabase
        .from('unlock_rate_limits')
        .delete()
        .lt('updated_at', cutoff24hIso)
        .or(`locked_until.is.null,locked_until.lt.${nowIso}`),
      supabase
        .from('password_reset_tokens')
        .delete()
        .lt('expires_at', cutoff24hIso),
      supabase
        .from('user_notifications')
        .delete()
        .lt('created_at', cutoff90dIso),
    ]);

    if (pruneMutationsRes.error) {
      pruneFailures.push({
        step: 'applied_mutations',
        message: pruneMutationsRes.error.message,
      });
    }
    if (pruneDispatchesRes.error) {
      pruneFailures.push({
        step: 'reminder_dispatches',
        message: pruneDispatchesRes.error.message,
      });
    }
    if (pruneRateLimitsRes.error) {
      pruneFailures.push({
        step: 'unlock_rate_limits',
        message: pruneRateLimitsRes.error.message,
      });
    }
    if (pruneResetTokensRes.error) {
      pruneFailures.push({
        step: 'password_reset_tokens',
        message: pruneResetTokensRes.error.message,
      });
    }
    if (pruneNotificationsRes.error) {
      pruneFailures.push({
        step: 'user_notifications',
        message: pruneNotificationsRes.error.message,
      });
    }
  }

  // Daily prune of expired native OAuth flows (>1h), stale/revoked device tokens (>7d), & expired alarm_acks
  const nativeOAuthCutoffIso = new Date(nowMs - 60 * 60_000).toISOString();
  const staleDeviceCutoffIso = new Date(nowMs - 7 * 86_400_000).toISOString();
  try {
    const [oauthPruneRes, expiredDeviceRes, revokedDeviceRes, alarmAcksPruneRes] =
      await Promise.all([
        supabase
          .from('oauth_native_flows')
          .delete()
          .lt('expires_at', nativeOAuthCutoffIso),
        supabase
          .from('device_tokens')
          .delete()
          .lt('expires_at', staleDeviceCutoffIso),
        supabase
          .from('device_tokens')
          .delete()
          .lt('revoked_at', staleDeviceCutoffIso),
        supabase.rpc('cleanup_expired_alarm_acks_atomic', {
          p_batch_limit: MAINT_BATCH_LIMIT,
        }),
      ]);
    if (
      !alarmAcksPruneRes?.error &&
      typeof alarmAcksPruneRes?.data === 'number' &&
      alarmAcksPruneRes.data >= MAINT_BATCH_LIMIT
    ) {
      moreBacklogRemains = true;
    }
    for (const [step, res] of [
      ['oauth_native_flows', oauthPruneRes],
      ['device_tokens_expired', expiredDeviceRes],
      ['device_tokens_revoked', revokedDeviceRes],
      ['alarm_acks_expired', alarmAcksPruneRes],
    ] as const) {
      if (
        res?.error &&
        res.error.code !== 'PGRST205' &&
        res.error.code !== 'PGRST202'
      ) {
        await writeAuditLog(supabase, {
          level: 'WARN',
          category: 'CRON',
          event_name: 'native_table_prune_warn',
          request_id: requestId,
          summary: `Non-fatal maintenance prune error on ${step}: ${res.error.message}`,
          context: { step, code: res.error.code ?? null },
        });
      }
    }
  } catch {
    // Non-fatal on pre-0014/0017 test mocks without native tables/RPCs
  }

  const trimAuditRes = await supabase.rpc('trim_audit_logs_if_needed', {
    p_max_rows: 35000,
    p_emergency_bytes: 104857600,
    p_batch_limit: AUDIT_BATCH_LIMIT,
  });
  if (trimAuditRes.error) {
    pruneFailures.push({
      step: 'trim_audit_logs_if_needed',
      message: trimAuditRes.error.message,
    });
  } else if (
    trimAuditRes.data &&
    typeof trimAuditRes.data === 'object' &&
    Number((trimAuditRes.data as Record<string, unknown>).deleted_count ?? 0) >=
      AUDIT_MAX_DRAIN_PER_CALL
  ) {
    moreBacklogRemains = true;
  }

  if (pruneFailures.length > 0) {
    await writeAuditLog(supabase, {
      level: 'ERROR',
      category: 'CRON',
      event_name: 'daily_prune_failed',
      request_id: requestId,
      summary: `Daily prune encountered ${pruneFailures.length} failure(s); last_pruned_date not advanced.`,
      context: {
        utc_date: todayUtcDate,
        failures: pruneFailures,
      },
    });
    return false;
  }

  if (moreBacklogRemains) {
    return true;
  }

  const { error: stampErr } = await supabase.from('system_state').upsert(
    {
      id: 1,
      last_pruned_date: todayUtcDate,
      last_cron_tick_at: nowIso,
      updated_at: nowIso,
    },
    { onConflict: 'id' },
  );

  if (stampErr) {
    await writeAuditLog(supabase, {
      level: 'ERROR',
      category: 'CRON',
      event_name: 'daily_prune_stamp_failed',
      request_id: requestId,
      summary: `Failed stamping system_state.last_pruned_date: ${stampErr.message}`,
      context: { utc_date: todayUtcDate },
      error: stampErr,
    });
    return false;
  }

  return true;
}
