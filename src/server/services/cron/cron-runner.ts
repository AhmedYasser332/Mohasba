import type { SupabaseClient } from '@supabase/supabase-js';
import { addDaysIso, isTimeInQuietHours } from '@/domain/prayer-engine';
import { isWebPushConfigured, type RuntimeConfig } from '../../config';
import {
  extractNtfySecretsFromRow,
  normalizeAppSettingsRow,
} from '../../db/normalizers';
import { chunkArray } from '../../db/pagination';
import { writeAuditLog } from '../../observability/logger';
import { validateNtfyTopicUrl } from '../../security/ntfy-url';
import type { DnsLookupFn, SendNotificationFn } from '../web-push-service';
import {
  acquireCronLease,
  releaseCronLease,
  runDailyMaintenanceIfNeeded,
} from './cron-maintenance';
import {
  fetchPaginatedNtfyCandidates,
  fetchPaginatedPushSubs,
  prefetchBatchPeriods,
  prefetchBatchRecentBackupDispatches,
  prefetchBatchRecentDispatches,
} from './cron-prefetch';
import {
  resolveAppBadgeMode,
  resolveUserSessionVersion,
  resolveWebPushEnabled,
  type CronPushSubscription,
  type CronTickSummary,
} from './cron-types';
import { processUserCronTick } from './cron-user-tick';

export async function runCronTick(
  config: RuntimeConfig,
  supabase: SupabaseClient,
  options?: {
    now?: Date | number;
    fetchImpl?: typeof fetch;
    requestId?: string;
    dnsLookupImpl?: DnsLookupFn;
    sendNotificationImpl?: SendNotificationFn;
  },
): Promise<CronTickSummary> {
  const nowMs =
    options?.now !== undefined
      ? typeof options.now === 'number'
        ? options.now
        : options.now.getTime()
      : Date.now();
  const fetchImpl = options?.fetchImpl ?? fetch;
  const requestId = options?.requestId ?? null;
  const nowIso = new Date(nowMs).toISOString();
  const todayUtcDate = nowIso.slice(0, 10);

  const leaseHolder = `cron-${crypto.randomUUID()}`;
  const lease = await acquireCronLease({ config, supabase, leaseHolder });
  if (lease.alreadyHeldByOther) {
    return {
      ok: true,
      utc_date: todayUtcDate,
      pruned: false,
      users_evaluated: 0,
      dispatched_count: 0,
      skipped_count: 0,
      failed_count: 0,
      failed_users_count: 0,
    };
  }

  try {
    // 1. Read system_state singleton & stamp last_cron_tick_at on every tick
    const { data: sysState, error: sysErr } = await supabase
      .from('system_state')
      .select('last_pruned_date')
      .eq('id', 1)
      .maybeSingle();

    if (sysErr) {
      throw new Error(`Cron failed reading system_state: ${sysErr.message}`);
    }

    const { error: tickStampErr } = await supabase.from('system_state').upsert(
      {
        id: 1,
        last_cron_tick_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'id' },
    );

    if (tickStampErr) {
      await writeAuditLog(supabase, {
        level: 'ERROR',
        category: 'CRON',
        event_name: 'cron_tick_stamp_failed',
        request_id: requestId,
        summary: `Failed stamping system_state.last_cron_tick_at: ${tickStampErr.message}`,
        context: { utc_date: todayUtcDate },
        error: tickStampErr,
      });
    }

    const lastPrunedDate =
      sysState?.last_pruned_date != null
        ? String(sysState.last_pruned_date)
        : null;

    // 2. Global daily prune once per UTC day
    const pruned = await runDailyMaintenanceIfNeeded({
      supabase,
      lastPrunedDate,
      todayUtcDate,
      nowMs,
      nowIso,
      requestId,
    });

    // 3. Load ALL active candidates with pagination & chunked `.in('user_id', ...)`
    const [ntfyCandRows, pushSubRows] = await Promise.all([
      fetchPaginatedNtfyCandidates(supabase),
      fetchPaginatedPushSubs(config, supabase),
    ]);

    const pushSubsByUserId = new Map<string, CronPushSubscription[]>();
    for (const rawSub of pushSubRows) {
      const uid = String(rawSub.user_id);
      const sub: CronPushSubscription = {
        id: String(rawSub.id),
        user_id: uid,
        endpoint: String(rawSub.endpoint),
        p256dh: String(rawSub.p256dh),
        auth: String(rawSub.auth),
        device_label: String(rawSub.device_label ?? 'جهاز غير مسمى'),
        session_version: Number(rawSub.session_version ?? 1),
        failure_count: Number(rawSub.failure_count ?? 0),
      };
      const list = pushSubsByUserId.get(uid);
      if (list) {
        list.push(sub);
      } else {
        pushSubsByUserId.set(uid, [sub]);
      }
    }

    const candidateMap = new Map<string, Record<string, unknown>>();
    for (const row of ntfyCandRows) {
      candidateMap.set(String(row.user_id), row);
    }

    const missingPushUserIds = Array.from(pushSubsByUserId.keys()).filter(
      (uid) => !candidateMap.has(uid),
    );

    for (const idChunk of chunkArray(missingPushUserIds, 100)) {
      const { data: pushSettingsRows, error: pushSettingsErr } = await supabase
        .from('app_settings')
        .select('*, users!inner(id, is_active, session_version)')
        .eq('users.is_active', true)
        .eq('web_push_enabled', true)
        .in('user_id', idChunk);

      if (pushSettingsErr) {
        throw new Error(
          `Cron failed loading push user settings: ${pushSettingsErr.message}`,
        );
      }

      for (const row of (pushSettingsRows ?? []) as Array<
        Record<string, unknown>
      >) {
        candidateMap.set(String(row.user_id), row);
      }
    }

    const candidates = Array.from(candidateMap.values());
    const appBaseUrl = config.appUrl?.replace(/\/+$/, '') ?? null;
    const recentBackupCutoffIso = addDaysIso(todayUtcDate, -15);
    // 3 days prior to UTC date safely spans [yesterday..tomorrow] across UTC-12..UTC+14
    const recentDispatchCutoffIso = addDaysIso(todayUtcDate, -3);

    const preparedCandidates = candidates.map((row) => {
      const userId = String(row.user_id);
      const userSessionVersion = resolveUserSessionVersion(row);
      const { ntfyTopicUrlDb, ntfyAccessTokenDb } =
        extractNtfySecretsFromRow(row);
      const settings = normalizeAppSettingsRow(row);
      const webPushEnabled = resolveWebPushEnabled(settings, row);
      const appBadgeMode = resolveAppBadgeMode(settings, row);
      const pushSubscriptions = pushSubsByUserId.get(userId) ?? [];
      const hasActivePush =
        isWebPushConfigured(config) &&
        webPushEnabled &&
        pushSubscriptions.some(
          (sub) => Number(sub.session_version) === userSessionVersion,
        );
      const hasValidNtfy = Boolean(
        ntfyTopicUrlDb && validateNtfyTopicUrl(ntfyTopicUrlDb).ok,
      );
      const inQuiet = isTimeInQuietHours(nowMs, settings);
      const needsPeriods =
        !inQuiet &&
        ((hasValidNtfy && settings.ntfy_master_enabled) || hasActivePush);
      const needsBackup =
        !inQuiet &&
        settings.backup_reminder_enabled &&
        (hasValidNtfy || hasActivePush);
      return {
        row,
        userId,
        userSessionVersion,
        settings,
        webPushEnabled,
        appBadgeMode,
        ntfyTopicUrlDb,
        ntfyAccessTokenDb,
        pushSubscriptions,
        needsPeriods,
        needsBackup,
      };
    });

    const allPeriodUserIds = preparedCandidates
      .filter((item) => item.needsPeriods)
      .map((item) => item.userId);
    const allRecentDispatchesByUser = await prefetchBatchRecentDispatches(
      supabase,
      allPeriodUserIds,
      recentDispatchCutoffIso,
    ).catch(async (err) => {
      await writeAuditLog(supabase, {
        level: 'WARN',
        category: 'CRON',
        event_name: 'cron_batch_dispatches_prefetch_failed',
        request_id: requestId,
        summary:
          'Recent reminder_dispatches prefetch failed; falling back to per-user DB claim checks.',
        error: err,
      });
      return null;
    });

    let dispatchedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    let failedUsersCount = 0;
    const BATCH_SIZE = 20;

    for (let i = 0; i < preparedCandidates.length; i += BATCH_SIZE) {
      const preparedBatch = preparedCandidates.slice(i, i + BATCH_SIZE);

      const batchPeriodUserIds = preparedBatch
        .filter((item) => item.needsPeriods)
        .map((item) => item.userId);
      const batchBackupUserIds = preparedBatch
        .filter((item) => item.needsBackup)
        .map((item) => item.userId);

      const [batchPeriodsByUser, batchBackupByUser] = await Promise.all([
        prefetchBatchPeriods(supabase, batchPeriodUserIds).catch(
          async (err) => {
            await writeAuditLog(supabase, {
              level: 'WARN',
              category: 'CRON',
              event_name: 'cron_batch_periods_prefetch_failed',
              request_id: requestId,
              summary:
                'Batch periods prefetch failed; falling back to per-user isolated queries.',
              error: err,
            });
            return null;
          },
        ),
        prefetchBatchRecentBackupDispatches(
          supabase,
          batchBackupUserIds,
          recentBackupCutoffIso,
        ).catch(async (err) => {
          await writeAuditLog(supabase, {
            level: 'WARN',
            category: 'CRON',
            event_name: 'cron_batch_backup_prefetch_failed',
            request_id: requestId,
            summary:
              'Batch backup_nudge prefetch failed; falling back to per-user isolated queries.',
            error: err,
          });
          return null;
        }),
      ]);

      const settled = await Promise.allSettled(
        preparedBatch.map(async (item) =>
          processUserCronTick({
            config,
            userId: item.userId,
            userSessionVersion: item.userSessionVersion,
            settings: item.settings,
            webPushEnabled: item.webPushEnabled,
            appBadgeMode: item.appBadgeMode,
            ntfyTopicUrlDb: item.ntfyTopicUrlDb,
            ntfyAccessTokenDb: item.ntfyAccessTokenDb,
            pushSubscriptions: item.pushSubscriptions,
            appBaseUrl,
            supabase,
            nowMs,
            nowIso,
            fetchImpl,
            dnsLookupImpl: options?.dnsLookupImpl,
            sendNotificationImpl: options?.sendNotificationImpl,
            requestId,
            prefetchedPeriods: batchPeriodsByUser?.get(item.userId),
            prefetchedLastBackupIslamicDate: batchBackupByUser
              ? (batchBackupByUser.get(item.userId) ?? null)
              : undefined,
            prefetchedDispatchedKeys: allRecentDispatchesByUser?.get(
              item.userId,
            ),
          }),
        ),
      );

      for (let j = 0; j < settled.length; j += 1) {
        const outcome = settled[j]!;
        const row = preparedBatch[j]!.row;
        if (outcome.status === 'fulfilled') {
          dispatchedCount += outcome.value.dispatched;
          skippedCount += outcome.value.skipped;
          failedCount += outcome.value.failed;
        } else {
          failedUsersCount += 1;
          const userId = row.user_id ? String(row.user_id) : null;
          await writeAuditLog(supabase, {
            user_id: userId,
            level: 'ERROR',
            category: 'CRON',
            event_name: 'cron_user_tick_failed',
            request_id: requestId,
            summary: 'Per-user cron tick failed; other users unaffected.',
            error: outcome.reason,
          });
        }
      }
    }

    // Stamp completion health at the END of runCronTick (best-effort)
    try {
      await supabase.from('system_state').upsert(
        {
          id: 1,
          last_cron_ok_at: new Date().toISOString(),
          last_cron_failed_count: failedUsersCount + failedCount,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'id' },
      );
    } catch {
      // non-fatal
    }

    return {
      ok: true,
      utc_date: todayUtcDate,
      pruned,
      users_evaluated: candidates.length,
      dispatched_count: dispatchedCount,
      skipped_count: skippedCount,
      failed_count: failedCount,
      failed_users_count: failedUsersCount,
    };
  } finally {
    if (lease.acquired) {
      await releaseCronLease(supabase, leaseHolder);
    }
  }
}
