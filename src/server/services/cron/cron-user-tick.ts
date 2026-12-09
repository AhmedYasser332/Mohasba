import type { SupabaseClient } from '@supabase/supabase-js';
import type { AppBadgeMode } from '@/domain/badge';
import { AR_STRINGS } from '@/domain/i18n/ar';
import {
  addDaysIso,
  diffDaysIso,
  formatLocalIsoDate,
  isTimeInQuietHours,
  resolveActiveWindow,
  resolveIslamicDate,
} from '@/domain/prayer-engine';
import {
  isPeriodReminderDue,
  isWithinDispatchWindow,
  resolveNightlyDigestWindow,
} from '@/domain/reminders';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type ReminderKind,
  type TargetVersion,
} from '@/domain/types';
import { isWebPushConfigured, type RuntimeConfig } from '../../config';
import {
  normalizeActionRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../../db/normalizers';
import {
  fetchAllDailyLogsKeyset,
  normalizeDailyLogRow,
} from '../../db/pagination';
import { writeAuditLog } from '../../observability/logger';
import {
  formatNtfyTopicHint,
  validateNtfyTopicUrl,
} from '../../security/ntfy-url';
import type { DnsLookupFn, SendNotificationFn } from '../web-push-service';
import {
  computePushBadgeCountForUser,
  executeMultiChannelDispatches,
} from './cron-delivery';
import {
  makeDispatchDedupeKey,
  type CronPushSubscription,
  type PendingDispatch,
  type PerUserCronStats,
} from './cron-types';
import {
  buildNightlyDigestNotification,
  hasUnloggedItemForDueWindow,
} from './cron-window-eval';

export async function processUserCronTick(params: {
  config: RuntimeConfig;
  userId: string;
  userSessionVersion: number;
  settings: AppSettings;
  webPushEnabled: boolean;
  appBadgeMode: AppBadgeMode;
  ntfyTopicUrlDb: string | null;
  ntfyAccessTokenDb: string | null;
  pushSubscriptions: CronPushSubscription[];
  appBaseUrl: string | null;
  supabase: SupabaseClient;
  nowMs: number;
  nowIso: string;
  fetchImpl: typeof fetch;
  dnsLookupImpl?: DnsLookupFn;
  sendNotificationImpl?: SendNotificationFn;
  requestId: string | null;
  prefetchedPeriods?: Period[];
  prefetchedLastBackupIslamicDate?: string | null;
  prefetchedDispatchedKeys?: ReadonlySet<string>;
}): Promise<PerUserCronStats> {
  const {
    config,
    userId,
    userSessionVersion,
    settings,
    webPushEnabled,
    appBadgeMode,
    ntfyTopicUrlDb,
    ntfyAccessTokenDb,
    pushSubscriptions,
    appBaseUrl,
    supabase,
    nowMs,
    nowIso,
    fetchImpl,
    dnsLookupImpl,
    sendNotificationImpl,
    requestId,
    prefetchedPeriods,
    prefetchedLastBackupIslamicDate,
    prefetchedDispatchedKeys,
  } = params;

  // 1. Filter & prune stale session_version push subscriptions BEFORE eligibility check or tryClaimDispatch
  const activePushSubs: CronPushSubscription[] = [];
  const stalePushSubIds: string[] = [];
  for (const sub of pushSubscriptions) {
    if (Number(sub.session_version) === userSessionVersion) {
      activePushSubs.push({ ...sub });
    } else {
      stalePushSubIds.push(sub.id);
    }
  }

  if (stalePushSubIds.length > 0) {
    const { error: staleErr } = await supabase
      .from('push_subscriptions')
      .delete()
      .eq('user_id', userId)
      .in('id', stalePushSubIds);
    if (staleErr) {
      await writeAuditLog(supabase, {
        user_id: userId,
        level: 'WARN',
        category: 'CRON',
        event_name: 'stale_push_prune_failed',
        request_id: requestId,
        summary: `Failed pruning stale session_version push subscriptions: ${staleErr.message}`,
        error: staleErr,
      });
    }
  }

  // 2. Validate ntfy URL if configured
  const ntfyUrlCheck = ntfyTopicUrlDb
    ? validateNtfyTopicUrl(ntfyTopicUrlDb)
    : null;
  if (ntfyUrlCheck && !ntfyUrlCheck.ok && ntfyTopicUrlDb) {
    await writeAuditLog(supabase, {
      user_id: userId,
      level: 'ERROR',
      category: 'CRON',
      event_name: 'ntfy_url_rejected',
      request_id: requestId,
      summary:
        'Skipped cron ntfy dispatch because stored ntfy_topic_url failed validation.',
      context: {
        reason: ntfyUrlCheck.reason,
        topic_hint: formatNtfyTopicHint(ntfyTopicUrlDb),
      },
    });
  }

  // 3. Explicit per-channel flags
  const hasValidNtfy = Boolean(ntfyUrlCheck && ntfyUrlCheck.ok);
  const hasValidPush =
    isWebPushConfigured(config) &&
    webPushEnabled &&
    activePushSubs.length > 0;

  const sendPeriodViaNtfy = hasValidNtfy && settings.ntfy_master_enabled;
  const sendPeriodViaPush = hasValidPush;
  const sendBackupViaNtfy = hasValidNtfy && settings.backup_reminder_enabled;
  const sendBackupViaPush = hasValidPush && settings.backup_reminder_enabled;

  if (
    !sendPeriodViaNtfy &&
    !sendPeriodViaPush &&
    !sendBackupViaNtfy &&
    !sendBackupViaPush
  ) {
    return { dispatched: 0, skipped: 0, failed: 0 };
  }

  // 4. Quiet hours check BEFORE querying user periods/actions/logs
  if (isTimeInQuietHours(nowMs, settings)) {
    return { dispatched: 0, skipped: 0, failed: 0 };
  }

  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  let skipped = 0;
  const dispatchesToSend: PendingDispatch[] = [];

  async function tryClaimDispatch(claim: {
    periodId: string | null;
    islamicDate: string;
    reminderKind: ReminderKind;
  }): Promise<string | null> {
    const { data, error } = await supabase
      .from('reminder_dispatches')
      .insert({
        user_id: userId,
        period_id: claim.periodId,
        islamic_date: claim.islamicDate,
        reminder_kind: claim.reminderKind,
        dispatch_status: 'sending',
        dispatched_at: nowIso,
      })
      .select('id')
      .single();

    if (error) {
      if (error.code === '23505') {
        skipped += 1;
        return null;
      }
      throw new Error(`Failed claiming reminder_dispatch: ${error.message}`);
    }
    return String(data.id);
  }

  let loadedPeriods: Period[] | null = prefetchedPeriods ?? null;
  let loadedActionsAndLogs: {
    actions: Action[];
    logs: DailyLog[];
    logsByKey: Map<string, DailyLog>;
  } | null = null;
  let loadedTargetVersions: TargetVersion[] | null = null;

  async function ensurePeriodsLoaded(): Promise<Period[]> {
    if (loadedPeriods) {
      return loadedPeriods;
    }
    const { data, error } = await supabase
      .from('periods')
      .select('*')
      .eq('user_id', userId)
      .order('sort_order');
    if (error) {
      throw new Error(`Cron failed reading periods: ${error.message}`);
    }
    loadedPeriods = (data ?? []).map((r) =>
      normalizePeriodRow(r as Record<string, unknown>),
    );
    return loadedPeriods;
  }

  async function fetchFourDayLogs(
    minDate: string,
    maxDate: string,
  ): Promise<DailyLog[]> {
    const probeQuery = supabase
      .from('daily_logs')
      .select('*')
      .eq('user_id', userId);
    const supportsKeyset =
      typeof (probeQuery as unknown as { order?: unknown }).order ===
        'function' &&
      typeof (probeQuery as unknown as { limit?: unknown }).limit ===
        'function';

    if (supportsKeyset) {
      return fetchAllDailyLogsKeyset(supabase, userId, (q) =>
        q.gte('log_date', minDate).lte('log_date', maxDate),
      );
    }

    const { data, error } = await probeQuery
      .gte('log_date', minDate)
      .lte('log_date', maxDate);
    if (error) {
      throw new Error(`Cron failed reading daily_logs: ${error.message}`);
    }
    return (data ?? []).map((r) =>
      normalizeDailyLogRow(r as Record<string, unknown>),
    );
  }

  async function ensureActionsAndLogsLoaded(): Promise<{
    actions: Action[];
    logs: DailyLog[];
    logsByKey: Map<string, DailyLog>;
  }> {
    if (loadedActionsAndLogs) {
      return loadedActionsAndLogs;
    }

    const civilDate = formatLocalIsoDate(nowMs, settings.iana_timezone);
    const minDate = addDaysIso(civilDate, -2);
    const maxDate = addDaysIso(civilDate, 1);

    const [actionsRes, logs] = await Promise.all([
      supabase
        .from('actions')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order'),
      fetchFourDayLogs(minDate, maxDate),
    ]);

    if (actionsRes.error) {
      throw new Error(
        `Cron failed reading actions: ${actionsRes.error.message}`,
      );
    }

    const actions = (actionsRes.data ?? []).map((r) =>
      normalizeActionRow(r as Record<string, unknown>),
    );
    const logsByKey = new Map<string, DailyLog>(
      logs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
    );

    loadedActionsAndLogs = { actions, logs, logsByKey };
    return loadedActionsAndLogs;
  }

  async function ensureTargetVersionsLoaded(): Promise<TargetVersion[]> {
    if (loadedTargetVersions) {
      return loadedTargetVersions;
    }
    const { data, error } = await supabase
      .from('target_versions')
      .select('*')
      .eq('user_id', userId);
    if (error) {
      throw new Error(`Cron failed reading target_versions: ${error.message}`);
    }
    loadedTargetVersions = (data ?? []).map((r) =>
      normalizeTargetVersionRow(r as Record<string, unknown>),
    );
    return loadedTargetVersions;
  }

  // 5. Biweekly Backup Nudge (uses batch-prefetched date when available, or partial-index query)
  if (sendBackupViaNtfy || sendBackupViaPush) {
    let lastBackupDate: string | null = null;
    let backupQueryFailed = false;

    if (prefetchedLastBackupIslamicDate !== undefined) {
      lastBackupDate = prefetchedLastBackupIslamicDate;
    } else {
      const backupQueryBase = supabase
        .from('reminder_dispatches')
        .select('islamic_date')
        .eq('user_id', userId)
        .eq('reminder_kind', 'backup_nudge');
      const backupQuery =
        typeof (backupQueryBase as { is?: unknown }).is === 'function'
          ? backupQueryBase.is('period_id', null)
          : backupQueryBase;
      const { data: lastBackup, error: lastBackupErr } = await backupQuery
        .order('islamic_date', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (lastBackupErr) {
        backupQueryFailed = true;
        await writeAuditLog(supabase, {
          user_id: userId,
          level: 'ERROR',
          category: 'CRON',
          event_name: 'backup_nudge_query_failed',
          request_id: requestId,
          summary: `Skipped backup nudge because querying last backup_nudge failed: ${lastBackupErr.message}`,
          context: { islamic_date: todayIslamicDate },
          error: lastBackupErr,
        });
      } else {
        lastBackupDate = lastBackup ? String(lastBackup.islamic_date) : null;
      }
    }

    if (!backupQueryFailed) {
      const shouldNudge =
        !lastBackupDate || diffDaysIso(lastBackupDate, todayIslamicDate) >= 14;

      if (shouldNudge) {
        const claimId = await tryClaimDispatch({
          periodId: null,
          islamicDate: todayIslamicDate,
          reminderKind: 'backup_nudge',
        });
        if (claimId) {
          dispatchesToSend.push({
            claimId,
            periodId: null,
            islamicDate: todayIslamicDate,
            reminderKind: 'backup_nudge',
            titleAscii: 'Mohasba Tracker - Backup Reminder',
            titleAr: 'جدول المحاسبة — تذكير النسخ الاحتياطي',
            body: 'تذكير دوري: احفظ نسخة احتياطية كاملة (JSON) من جدول المحاسبة من الإعدادات.',
            relativeUrl: '/?view=settings',
            clickUrl: appBaseUrl ? `${appBaseUrl}/?view=settings` : undefined,
            pushTag: `mohasba-backup-${todayIslamicDate}`,
            viaNtfy: sendBackupViaNtfy,
            viaPush: sendBackupViaPush,
          });
        }
      }
    }
  }

  // 6. Period Reminders + Nightly Backlog Digest
  //    Load ONLY periods first (batch-prefetched), filter out windows/digest already claimed
  //    in `prefetchedDispatchedKeys`, and skip querying actions/daily_logs/target_versions
  //    whenever nothing unclaimed is due this tick.
  if (sendPeriodViaNtfy || sendPeriodViaPush) {
    const periods = await ensurePeriodsLoaded();
    const { windows3Day } = resolveActiveWindow(nowMs, periods, settings);

    const rawDueWindows = windows3Day.filter(
      (w) =>
        Boolean(w.period.ntfy_enabled && w.period.ntfy_mode) &&
        isPeriodReminderDue(w, nowMs),
    );
    const dueWindows = prefetchedDispatchedKeys
      ? rawDueWindows.filter((w) => {
          const dedupeKey = makeDispatchDedupeKey(
            w.periodId,
            w.islamicDate,
            w.period.ntfy_mode!,
          );
          if (prefetchedDispatchedKeys.has(dedupeKey)) {
            skipped += 1;
            return false;
          }
          return true;
        })
      : rawDueWindows;

    const digestWindow = resolveNightlyDigestWindow(todayIslamicDate, settings);
    const isDigestDue = Boolean(
      digestWindow &&
        isWithinDispatchWindow(
          nowMs,
          digestWindow.digestInstant,
          digestWindow.dayEndInstant,
        ),
    );
    const digestAlreadyDispatched = Boolean(
      isDigestDue &&
        prefetchedDispatchedKeys?.has(
          makeDispatchDedupeKey(null, todayIslamicDate, 'nightly_digest'),
        ),
    );
    if (digestAlreadyDispatched) {
      skipped += 1;
    }
    const shouldEvaluateDigest = isDigestDue && !digestAlreadyDispatched;

    if (dueWindows.length > 0) {
      const { actions, logsByKey } = await ensureActionsAndLogsLoaded();
      const periodsById = new Map(periods.map((p) => [p.id, p]));

      for (const w of dueWindows) {
        const hasUnloggedItem = hasUnloggedItemForDueWindow({
          window: w,
          windows3Day,
          periods,
          periodsById,
          actions,
          logsByKey,
          settings,
        });

        if (!hasUnloggedItem) {
          skipped += 1;
          continue;
        }

        const claimId = await tryClaimDispatch({
          periodId: w.periodId,
          islamicDate: w.islamicDate,
          reminderKind: w.period.ntfy_mode!,
        });

        if (!claimId) {
          continue;
        }

        const body =
          w.period.ntfy_mode === 'post_start'
            ? `بدأت فترة ${w.period.title} — تذكير بالمحاسبة (تجاهله إن كنت قد سجلت دون إنترنت)`
            : AR_STRINGS.settings.ntfyOfflineCopyTemplate.replace(
                '{{period}}',
                w.period.title,
              );
        const relativeUrl = `/?period=${encodeURIComponent(w.periodId)}&date=${encodeURIComponent(w.islamicDate)}`;

        dispatchesToSend.push({
          claimId,
          periodId: w.periodId,
          islamicDate: w.islamicDate,
          reminderKind: w.period.ntfy_mode!,
          titleAscii: 'Mohasba Tracker - Period Reminder',
          titleAr: `تذكير فترة ${w.period.title}`,
          body,
          relativeUrl,
          clickUrl: appBaseUrl ? `${appBaseUrl}${relativeUrl}` : undefined,
          pushTag: `mohasba-period-${w.periodId}-${w.islamicDate}`,
          viaNtfy: sendPeriodViaNtfy,
          viaPush: sendPeriodViaPush,
        });
      }
    }

    if (shouldEvaluateDigest) {
      const [{ actions, logs }, targetVersions] = await Promise.all([
        ensureActionsAndLogsLoaded(),
        ensureTargetVersionsLoaded(),
      ]);

      const digestCopy = buildNightlyDigestNotification({
        actions,
        periods,
        targetVersions,
        logs,
        settings,
        todayIslamicDate,
        nowMs,
      });

      if (digestCopy) {
        const claimId = await tryClaimDispatch({
          periodId: null,
          islamicDate: todayIslamicDate,
          reminderKind: 'nightly_digest',
        });

        if (claimId) {
          dispatchesToSend.push({
            claimId,
            periodId: null,
            islamicDate: todayIslamicDate,
            reminderKind: 'nightly_digest',
            titleAscii: 'Mohasba Tracker - Nightly Backlog Digest',
            titleAr: 'جدول المحاسبة — ختام اليوم',
            body: digestCopy.body,
            relativeUrl: digestCopy.relativeUrl,
            clickUrl: appBaseUrl
              ? `${appBaseUrl}${digestCopy.relativeUrl}`
              : undefined,
            pushTag: `mohasba-digest-${todayIslamicDate}`,
            viaNtfy: sendPeriodViaNtfy,
            viaPush: sendPeriodViaPush,
          });
        }
      }
    }
  }

  if (dispatchesToSend.length === 0) {
    return { dispatched: 0, skipped, failed: 0 };
  }

  // 7. Compute badgeCount once if any Web Push dispatch is pending and app_badge_mode !== 'off'
  let badgeCount: number | undefined;
  const hasPushDispatches = dispatchesToSend.some((d) => d.viaPush);

  if (hasPushDispatches && appBadgeMode !== 'off') {
    const [periods, { actions, logsByKey }] = await Promise.all([
      ensurePeriodsLoaded(),
      ensureActionsAndLogsLoaded(),
    ]);
    badgeCount = await computePushBadgeCountForUser({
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
    });
  }

  // 8. Execute multi-channel deliveries
  const deliveryStats = await executeMultiChannelDispatches({
    config,
    supabase,
    userId,
    dispatchesToSend,
    validNtfyUrl: ntfyUrlCheck && ntfyUrlCheck.ok ? ntfyUrlCheck.url : null,
    ntfyAccessTokenDb,
    activePushSubs,
    badgeCount,
    nowIso,
    fetchImpl,
    dnsLookupImpl,
    sendNotificationImpl,
    requestId,
  });

  return {
    dispatched: deliveryStats.dispatched,
    skipped,
    failed: deliveryStats.failed,
  };
}
