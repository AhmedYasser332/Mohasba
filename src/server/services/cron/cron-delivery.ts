import type { SupabaseClient } from '@supabase/supabase-js';
import { computeAppBadgeCount, type AppBadgeMode } from '@/domain/badge';
import { computeRemainingCountsForBadge } from '@/domain/badge-counts';
import { getOpenQadaaQueue } from '@/domain/qadaa';
import type { Action, AppSettings, DailyLog, Period } from '@/domain/types';
import type { RuntimeConfig } from '../../config';
import { chunkArray, fetchAllDailyLogsKeyset } from '../../db/pagination';
import { writeAuditLog } from '../../observability/logger';
import {
  scrubNtfyError,
  scrubNtfySecrets,
  validateNtfyTopicUrlWithDns,
} from '../../security/ntfy-url';
import { pinnedHttpsPost } from '../../security/ssrf';
import {
  recordPushDeliveryOutcome,
  recordPushDeliveryOutcomesBatch,
  sendPushToSubscription,
  type DnsLookupFn,
  type PushOutcomeBatchEntry,
  type SendNotificationFn,
} from '../web-push-service';
import type { CronPushSubscription, PendingDispatch } from './cron-types';

export async function computePushBadgeCountForUser(params: {
  supabase: SupabaseClient;
  userId: string;
  appBadgeMode: AppBadgeMode;
  nowMs: number;
  todayIslamicDate: string;
  settings: AppSettings;
  periods: Period[];
  actions: Action[];
  logsByKey: Map<string, DailyLog>;
  requestId: string | null;
}): Promise<number> {
  const {
    supabase,
    userId,
    appBadgeMode,
    nowMs,
    todayIslamicDate,
    settings,
    periods,
    actions,
    logsByKey,
    requestId,
  } = params;

  let openQadaaCount = 0;

  if (appBadgeMode === 'open_qadaa') {
    const qadaaActionIds = actions
      .filter((a) => a.is_qadaa_eligible)
      .map((a) => a.id);

    if (qadaaActionIds.length === 0) {
      openQadaaCount = 0;
    } else {
      try {
        const allMissedLogs: DailyLog[] = [];
        for (const idChunk of chunkArray(qadaaActionIds, 100)) {
          const chunkRows = await fetchAllDailyLogsKeyset(
            supabase,
            userId,
            (q) => {
              let filtered = q
                .eq('status', 'MISSED')
                .is('qadaa_dismissed_at', null)
                .in('action_id', idChunk)
                .lte('log_date', todayIslamicDate);
              // Match partial index `daily_logs_user_open_qadaa_idx` predicate
              // (`availability_override IS DISTINCT FROM 'DISABLED'`) via `isdistinct`
              // without colliding with keyset pagination's `.or()` cursor.
              if (typeof filtered.filter === 'function') {
                filtered = filtered.filter(
                  'availability_override',
                  'isdistinct',
                  'DISABLED',
                );
              } else if (typeof filtered.or === 'function') {
                filtered = filtered.or(
                  'availability_override.is.null,availability_override.neq.DISABLED',
                );
              }
              return filtered;
            },
          );
          allMissedLogs.push(...chunkRows);
        }
        openQadaaCount = getOpenQadaaQueue({
          actions,
          periods,
          targetVersions: [],
          logs: allMissedLogs,
          todayIslamicDate,
        }).length;
      } catch (qadaaErr) {
        await writeAuditLog(supabase, {
          user_id: userId,
          level: 'WARN',
          category: 'CRON',
          event_name: 'open_qadaa_badge_query_failed',
          request_id: requestId,
          summary: `Failed querying open Qadaa count for push badge: ${qadaaErr instanceof Error ? qadaaErr.message : String(qadaaErr)}`,
          error: qadaaErr,
        });
      }
    }
  }

  const { activePeriodRemaining, todayTotalRemaining } =
    appBadgeMode === 'current_period' || appBadgeMode === 'today_remaining'
      ? computeRemainingCountsForBadge({
          nowMs,
          todayIslamicDate,
          settings,
          periods,
          actions,
          logsByKey,
        })
      : { activePeriodRemaining: 0, todayTotalRemaining: 0 };

  return computeAppBadgeCount({
    mode: appBadgeMode,
    activePeriodRemaining,
    todayTotalRemaining,
    openQadaaCount,
  });
}

export async function executeMultiChannelDispatches(params: {
  config: RuntimeConfig;
  supabase: SupabaseClient;
  userId: string;
  dispatchesToSend: PendingDispatch[];
  validNtfyUrl: string | null;
  ntfyAccessTokenDb: string | null;
  activePushSubs: CronPushSubscription[];
  badgeCount: number | undefined;
  nowIso: string;
  fetchImpl: typeof fetch;
  dnsLookupImpl?: DnsLookupFn;
  sendNotificationImpl?: SendNotificationFn;
  requestId: string | null;
}): Promise<{ dispatched: number; failed: number }> {
  const {
    config,
    supabase,
    userId,
    dispatchesToSend,
    validNtfyUrl,
    ntfyAccessTokenDb,
    activePushSubs,
    badgeCount,
    nowIso,
    fetchImpl,
    dnsLookupImpl,
    sendNotificationImpl,
    requestId,
  } = params;

  let dispatched = 0;
  let failed = 0;

  for (const item of dispatchesToSend) {
    let successCount = 0;
    const failureReasons: string[] = [];

    if (item.viaNtfy && validNtfyUrl) {
      try {
        const headers: Record<string, string> = {
          Title: item.titleAscii,
          Tags: 'mosque',
        };
        if (item.clickUrl) {
          headers.Click = item.clickUrl;
        }
        if (ntfyAccessTokenDb) {
          headers.Authorization = `Bearer ${ntfyAccessTokenDb}`;
        }

        if (fetchImpl !== fetch) {
          const res = await fetchImpl(validNtfyUrl, {
            method: 'POST',
            headers,
            body: item.body,
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          });
          if (!res.ok) {
            throw new Error(`ntfy HTTP ${res.status}`);
          }
        } else {
          const dnsCheck = await validateNtfyTopicUrlWithDns(
            validNtfyUrl,
            dnsLookupImpl,
          );
          if (!dnsCheck.ok) {
            throw new Error(dnsCheck.reason);
          }
          const res = await pinnedHttpsPost({
            url: dnsCheck.url,
            resolved: dnsCheck.resolved,
            headers,
            body: item.body,
            timeoutMs: 5000,
          });
          if (!res.ok) {
            throw new Error(`ntfy HTTP ${res.status}`);
          }
        }
        successCount += 1;
      } catch (err) {
        const rawErrMsg = err instanceof Error ? err.message : String(err);
        const scrubbedErrMsg = scrubNtfySecrets(
          rawErrMsg,
          validNtfyUrl,
          ntfyAccessTokenDb,
        );
        failureReasons.push(`ntfy: ${scrubbedErrMsg}`);

        await writeAuditLog(supabase, {
          user_id: userId,
          level: 'WARN',
          category: 'CRON',
          event_name: 'ntfy_dispatch_failed',
          request_id: requestId,
          entity_type: 'reminder_dispatch',
          entity_id: item.claimId,
          summary: `ntfy dispatch failed for ${item.reminderKind}.`,
          context: {
            reminder_kind: item.reminderKind,
            period_id: item.periodId,
            islamic_date: item.islamicDate,
          },
          error: scrubNtfyError(err, validNtfyUrl, ntfyAccessTokenDb),
        });
      }
    }

    if (item.viaPush && activePushSubs.length > 0) {
      const prunedIds = new Set<string>();
      const batchOutcomeEntries: PushOutcomeBatchEntry[] = [];
      const PUSH_CONCURRENCY = 10;

      for (let i = 0; i < activePushSubs.length; i += PUSH_CONCURRENCY) {
        const subBatch = activePushSubs.slice(i, i + PUSH_CONCURRENCY);
        const subResults = await Promise.all(
          subBatch.map(async (sub) => {
            const result = await sendPushToSubscription({
              config,
              subscription: {
                endpoint: sub.endpoint,
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
              payload: {
                title: item.titleAr,
                body: item.body,
                url: item.relativeUrl,
                tag: item.pushTag,
                ...(badgeCount !== undefined ? { badgeCount } : {}),
              },
              dnsLookupImpl,
              sendNotificationImpl,
            });
            return { sub, result };
          }),
        );

        for (const entry of subResults) {
          batchOutcomeEntries.push({
            subscriptionId: entry.sub.id,
            currentFailureCount: entry.sub.failure_count,
            result: entry.result,
          });
          if (entry.result.ok) {
            successCount += 1;
            entry.sub.failure_count = 0;
          } else {
            failureReasons.push(
              `push(${entry.result.statusCode ?? 'err'}): ${entry.result.errorMessage ?? 'failed'}`,
            );
            if (entry.result.gone || entry.sub.failure_count + 1 >= 10) {
              prunedIds.add(entry.sub.id);
            } else {
              entry.sub.failure_count += 1;
            }
          }
        }
      }

      if (batchOutcomeEntries.length > 0) {
        try {
          const batchRes = await recordPushDeliveryOutcomesBatch({
            supabase,
            entries: batchOutcomeEntries,
            nowIso,
          });
          for (const pid of batchRes.prunedIds) {
            prunedIds.add(pid);
          }
        } catch {
          for (const entry of batchOutcomeEntries) {
            const single = await recordPushDeliveryOutcome({
              supabase,
              subscriptionId: entry.subscriptionId,
              currentFailureCount: entry.currentFailureCount,
              result: entry.result,
              nowIso,
            });
            if (single.pruned) prunedIds.add(entry.subscriptionId);
          }
        }
      }

      if (prunedIds.size > 0) {
        for (let idx = activePushSubs.length - 1; idx >= 0; idx -= 1) {
          if (prunedIds.has(activePushSubs[idx]!.id)) {
            activePushSubs.splice(idx, 1);
          }
        }
      }
    }

    if (successCount >= 1) {
      dispatched += 1;
      const { error: sentUpdateErr } = await supabase
        .from('reminder_dispatches')
        .update({ dispatch_status: 'sent' })
        .eq('id', item.claimId)
        .eq('user_id', userId);
      if (sentUpdateErr) {
        await writeAuditLog(supabase, {
          user_id: userId,
          level: 'ERROR',
          category: 'CRON',
          event_name: 'ntfy_status_update_failed',
          request_id: requestId,
          entity_type: 'reminder_dispatch',
          entity_id: item.claimId,
          summary: `Failed updating reminder_dispatch status to sent: ${sentUpdateErr.message}`,
          context: {
            reminder_kind: item.reminderKind,
            target_status: 'sent',
          },
          error: sentUpdateErr,
        });
      }
    } else {
      failed += 1;
      const combinedError =
        failureReasons.join('; ') || 'All reminder channels failed.';
      const { error: failedUpdateErr } = await supabase
        .from('reminder_dispatches')
        .update({
          dispatch_status: 'failed',
          error_message: combinedError.slice(0, 500),
        })
        .eq('id', item.claimId)
        .eq('user_id', userId);
      if (failedUpdateErr) {
        await writeAuditLog(supabase, {
          user_id: userId,
          level: 'ERROR',
          category: 'CRON',
          event_name: 'ntfy_status_update_failed',
          request_id: requestId,
          entity_type: 'reminder_dispatch',
          entity_id: item.claimId,
          summary: `Failed updating reminder_dispatch status to failed: ${failedUpdateErr.message}`,
          context: {
            reminder_kind: item.reminderKind,
            target_status: 'failed',
          },
          error: failedUpdateErr,
        });
      }
    }
  }

  return { dispatched, failed };
}
