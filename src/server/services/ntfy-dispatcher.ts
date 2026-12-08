import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AppBadgeModeSchema,
  computeAppBadgeCount,
  type AppBadgeMode,
} from '@/domain/badge';
import { computeRemainingCountsForBadge } from '@/domain/badge-counts';
import {
  DAILY_WRAPUP_TAB_ID,
  countUnloggedDailyGroupActions,
} from '@/domain/daily-wrapup';
import { AR_STRINGS } from '@/domain/i18n/ar';
import {
  getActionBoundPeriodIds,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '@/domain/lifecycle';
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
import { get48hCatchUpItems, getOpenQadaaQueue } from '@/domain/qadaa';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type ReminderKind,
  type TargetVersion,
} from '@/domain/types';
import {
  checkRateLimitBucket,
  hashRateLimitInput,
  RATE_LIMIT_POLICIES,
  recordRateLimitFailure,
} from '../access/guard';
import { isWebPushConfigured, type RuntimeConfig } from '../config';
import {
  extractNtfySecretsFromRow,
  fetchAppSettingsWithNtfySecrets,
  normalizeActionRow,
  normalizeAppSettingsRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import {
  chunkArray,
  fetchAllDailyLogsKeyset,
  fetchAllRangePages,
  normalizeDailyLogRow,
} from '../db/pagination';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';
import {
  formatNtfyTopicHint,
  scrubNtfyError,
  scrubNtfySecrets,
  validateNtfyTopicUrl,
  validateNtfyTopicUrlWithDns,
} from '../security/ntfy-url';
import { pinnedHttpsPost } from '../security/ssrf';
import {
  recordPushDeliveryOutcome,
  recordPushDeliveryOutcomesBatch,
  sendPushToSubscription,
  type DnsLookupFn,
  type PushOutcomeBatchEntry,
  type SendNotificationFn,
} from './web-push-service';

export interface NtfyTestResult {
  ok: boolean;
  status: number;
}

export interface NtfyRevealResult {
  url: string;
  source: 'db';
}

export async function revealNtfyTopicUrl(
  supabase: SupabaseClient,
  userId: string,
): Promise<NtfyRevealResult> {
  const { ntfyTopicUrlDb } = await fetchAppSettingsWithNtfySecrets(
    supabase,
    userId,
  );

  if (ntfyTopicUrlDb) {
    return { url: ntfyTopicUrlDb, source: 'db' };
  }

  throw new ServiceError(
    400,
    'NTFY_NOT_CONFIGURED',
    'ntfy topic URL is not configured for this account.',
  );
}

export async function sendTestNtfy(
  config: RuntimeConfig,
  supabase: SupabaseClient,
  userId: string,
  fetchImpl?: typeof fetch,
  dnsLookupImpl?: DnsLookupFn,
): Promise<NtfyTestResult> {
  const nowMs = Date.now();
  const rateBucketKey = await hashRateLimitInput(
    `ntfy-test:${userId}`,
    config.sessionSecret,
  );
  const bucket = await checkRateLimitBucket(supabase, rateBucketKey, nowMs);
  if (bucket.locked) {
    throw new ServiceError(
      429,
      'RATE_LIMITED',
      'Too many test ntfy requests. Please wait before trying again.',
      { retry_after_sec: bucket.retryAfterSec },
      { 'Retry-After': String(bucket.retryAfterSec) },
    );
  }

  const { ntfyTopicUrlDb, ntfyAccessTokenDb } =
    await fetchAppSettingsWithNtfySecrets(supabase, userId);

  if (!ntfyTopicUrlDb) {
    throw new ServiceError(
      400,
      'NTFY_NOT_CONFIGURED',
      'ntfy topic URL is not configured for this account.',
    );
  }

  const urlCheck = await validateNtfyTopicUrlWithDns(
    ntfyTopicUrlDb,
    dnsLookupImpl,
  );
  if (!urlCheck.ok) {
    throw new ServiceError(400, 'VALIDATION_ERROR', urlCheck.reason);
  }

  await recordRateLimitFailure(
    supabase,
    rateBucketKey,
    RATE_LIMIT_POLICIES.ntfyTestUser,
    nowMs,
  );

  const clickUrl = config.appUrl
    ? `${config.appUrl.replace(/\/+$/, '')}/?view=settings`
    : undefined;

  const headers: Record<string, string> = {
    Title: 'Mohasba Tracker - Test Notification',
    Tags: 'mosque',
  };
  if (clickUrl) {
    headers.Click = clickUrl;
  }
  if (ntfyAccessTokenDb) {
    headers.Authorization = `Bearer ${ntfyAccessTokenDb}`;
  }

  try {
    if (fetchImpl && fetchImpl !== fetch) {
      const res = await fetchImpl(urlCheck.url, {
        method: 'POST',
        headers,
        body: 'تنبيه تجريبي من جدول المحاسبة — الاتصال يعمل بنجاح.',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      return { ok: res.ok, status: res.status };
    }

    const res = await pinnedHttpsPost({
      url: urlCheck.url,
      resolved: urlCheck.resolved,
      headers,
      body: 'تنبيه تجريبي من جدول المحاسبة — الاتصال يعمل بنجاح.',
      timeoutMs: 5000,
    });
    return { ok: res.ok, status: res.status };
  } catch {
    throw new ServiceError(
      502,
      'NTFY_DISPATCH_FAILED',
      'Failed sending ntfy test notification. Please verify the topic URL and server connectivity.',
    );
  }
}

export interface CronTickSummary {
  ok: true;
  utc_date: string;
  pruned: boolean;
  users_evaluated: number;
  dispatched_count: number;
  skipped_count: number;
  failed_count: number;
  failed_users_count: number;
}

interface CronPushSubscription {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_label: string;
  session_version: number;
  failure_count: number;
}

interface PendingDispatch {
  claimId: string;
  periodId: string | null;
  islamicDate: string;
  reminderKind: ReminderKind;
  titleAscii: string;
  titleAr: string;
  body: string;
  clickUrl?: string;
  relativeUrl: string;
  pushTag: string;
  viaNtfy: boolean;
  viaPush: boolean;
}

interface PerUserCronStats {
  dispatched: number;
  skipped: number;
  failed: number;
}

function resolveUserSessionVersion(row: Record<string, unknown>): number {
  const rawUsers = row.users;
  const userObj = Array.isArray(rawUsers) ? rawUsers[0] : rawUsers;
  if (userObj && typeof userObj === 'object' && 'session_version' in userObj) {
    const ver = Number((userObj as { session_version?: unknown }).session_version);
    if (Number.isInteger(ver) && ver >= 1) {
      return ver;
    }
  }
  return 1;
}

function resolveWebPushEnabled(
  settings: AppSettings,
  row: Record<string, unknown>,
): boolean {
  if (typeof settings.web_push_enabled === 'boolean') {
    return settings.web_push_enabled;
  }
  return row.web_push_enabled === undefined || row.web_push_enabled === null
    ? true
    : Boolean(row.web_push_enabled);
}

function resolveAppBadgeMode(
  settings: AppSettings,
  row: Record<string, unknown>,
): AppBadgeMode {
  const fromSettings = AppBadgeModeSchema.safeParse(settings.app_badge_mode);
  if (fromSettings.success) {
    return fromSettings.data;
  }
  const fromRow = AppBadgeModeSchema.safeParse(row.app_badge_mode);
  return fromRow.success ? fromRow.data : 'current_period';
}

async function processUserCronTick(params: {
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
  let dispatched = 0;
  let skipped = 0;
  let failed = 0;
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
    const probeQuery = supabase.from('daily_logs').select('*').eq('user_id', userId);
    const supportsKeyset =
      typeof (probeQuery as unknown as { order?: unknown }).order === 'function' &&
      typeof (probeQuery as unknown as { limit?: unknown }).limit === 'function';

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
  //    Load ONLY periods first (batch-prefetched in runCronTick), compute due windows in memory,
  //    and skip querying actions/daily_logs/target_versions entirely when nothing is due this tick.
  if (sendPeriodViaNtfy || sendPeriodViaPush) {
    const periods = await ensurePeriodsLoaded();
    const { windows3Day } = resolveActiveWindow(nowMs, periods, settings);

    const dueWindows = windows3Day.filter(
      (w) =>
        Boolean(w.period.ntfy_enabled && w.period.ntfy_mode) &&
        isPeriodReminderDue(w, nowMs),
    );

    const digestWindow = resolveNightlyDigestWindow(todayIslamicDate, settings);
    const isDigestDue = Boolean(
      digestWindow &&
        isWithinDispatchWindow(
          nowMs,
          digestWindow.digestInstant,
          digestWindow.dayEndInstant,
        ),
    );

    if (dueWindows.length > 0) {
      const { actions, logsByKey } = await ensureActionsAndLogsLoaded();
      const periodsById = new Map(periods.map((p) => [p.id, p]));

      for (const w of dueWindows) {
        const windowsForDate = new Map(
          windows3Day
            .filter((win) => win.islamicDate === w.islamicDate)
            .map((win) => [win.periodId, win]),
        );
        const sortedActiveTimePeriodIds = periods
          .filter(
            (p) =>
              p.side === 'TIME_BOUND' && isPeriodActiveOnDate(p, w.islamicDate),
          )
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((p) => p.id);

        const hasUnloggedItem = actions.some((action) => {
          const parentPeriod = periodsById.get(action.period_id);
          if (!parentPeriod || !isPeriodActiveOnDate(parentPeriod, w.islamicDate)) {
            return false;
          }
          let belongsToPeriod = action.period_id === w.periodId;
          if (!belongsToPeriod) {
            const boundIds = getActionBoundPeriodIds(action).filter((id) =>
              sortedActiveTimePeriodIds.includes(id),
            );
            if (boundIds.includes(w.periodId)) {
              if (settings.ntfy_multi_bound_last_only && boundIds.length >= 2) {
                const orderedBounds = sortedActiveTimePeriodIds.filter((id) =>
                  boundIds.includes(id),
                );
                let lastBoundId = orderedBounds[orderedBounds.length - 1];
                let latestEnd = -Infinity;
                for (const bid of orderedBounds) {
                  const win = windowsForDate.get(bid);
                  if (win && win.endInstant >= latestEnd) {
                    latestEnd = win.endInstant;
                    lastBoundId = bid;
                  }
                }
                belongsToPeriod = lastBoundId === w.periodId;
              } else {
                belongsToPeriod = true;
              }
            }
          }
          if (!belongsToPeriod) return false;
          if (!isActionActiveOnDate(action, w.islamicDate)) return false;
          const log = logsByKey.get(makeCellKey(action.id, w.islamicDate));
          if (log?.status != null) return false;
          const avail = resolveCellAvailability(action, log, w.islamicDate);
          return avail.isActive && avail.isEnabled;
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

    if (isDigestDue) {
      const [{ actions, logs }, targetVersions] = await Promise.all([
        ensureActionsAndLogsLoaded(),
        ensureTargetVersionsLoaded(),
      ]);

      const catchUp = get48hCatchUpItems({
        actions,
        periods,
        targetVersions,
        logs,
        settings,
        now: nowMs,
      });
      const todayCatchUpActionIds = new Set(
        catchUp
          .filter((item) => item.logDate === todayIslamicDate)
          .map((item) => item.action.id),
      );
      const unloggedDailyCount = countUnloggedDailyGroupActions({
        actions,
        periods,
        logs,
        dateIso: todayIslamicDate,
        excludeActionIds: todayCatchUpActionIds,
      });

      if (catchUp.length > 0 || unloggedDailyCount > 0) {
        const claimId = await tryClaimDispatch({
          periodId: null,
          islamicDate: todayIslamicDate,
          reminderKind: 'nightly_digest',
        });

        if (claimId) {
          let body: string;
          let relativeUrl: string;

          if (unloggedDailyCount > 0 && catchUp.length > 0) {
            body = `متبقي ${unloggedDailyCount} أعمال يومية مرنة اليوم و ${catchUp.length} عناصر استدراك — راجع ختام اليوم.`;
            relativeUrl = `/?view=now&period=${encodeURIComponent(DAILY_WRAPUP_TAB_ID)}&date=${encodeURIComponent(todayIslamicDate)}`;
          } else if (unloggedDailyCount > 0) {
            body = `متبقي ${unloggedDailyCount} أعمال يومية مرنة غير مسجّلة اليوم — افتح ختام اليوم لإتمامها.`;
            relativeUrl = `/?view=now&period=${encodeURIComponent(DAILY_WRAPUP_TAB_ID)}&date=${encodeURIComponent(todayIslamicDate)}`;
          } else {
            body = `يوجد ${catchUp.length} عناصر منتهية غير مسجّلة في آخر 48 ساعة — راجع الاستدراك متى تيسر.`;
            relativeUrl = '/?view=qadaa&tab=catchup';
          }

          dispatchesToSend.push({
            claimId,
            periodId: null,
            islamicDate: todayIslamicDate,
            reminderKind: 'nightly_digest',
            titleAscii: 'Mohasba Tracker - Nightly Backlog Digest',
            titleAr: 'جدول المحاسبة — ختام اليوم',
            body,
            relativeUrl,
            clickUrl: appBaseUrl ? `${appBaseUrl}${relativeUrl}` : undefined,
            pushTag: `mohasba-digest-${todayIslamicDate}`,
            viaNtfy: sendPeriodViaNtfy,
            viaPush: sendPeriodViaPush,
          });
        }
      }
    }
  }

  if (dispatchesToSend.length === 0) {
    return { dispatched, skipped, failed };
  }

  // 7. Compute badgeCount once if any Web Push dispatch is pending and app_badge_mode !== 'off'
  let badgeCount: number | undefined;
  const hasPushDispatches = dispatchesToSend.some((d) => d.viaPush);

  if (hasPushDispatches && appBadgeMode !== 'off') {
    const [periods, { actions, logsByKey }] = await Promise.all([
      ensurePeriodsLoaded(),
      ensureActionsAndLogsLoaded(),
    ]);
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

    badgeCount = computeAppBadgeCount({
      mode: appBadgeMode,
      activePeriodRemaining,
      todayTotalRemaining,
      openQadaaCount,
    });
  }

  // 8. Execute multi-channel deliveries
  for (const item of dispatchesToSend) {
    let successCount = 0;
    const failureReasons: string[] = [];

    if (item.viaNtfy && ntfyUrlCheck && ntfyUrlCheck.ok) {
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
          const res = await fetchImpl(ntfyUrlCheck.url, {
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
            ntfyUrlCheck.url,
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
          ntfyUrlCheck.url,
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
          error: scrubNtfyError(err, ntfyUrlCheck.url, ntfyAccessTokenDb),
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
          // Fallback for minimal test mocks lacking `.in()`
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

  return { dispatched, skipped, failed };
}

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
  let leaseAcquired = false;

  // 0. Claim atomic DB lease to prevent overlapping cron storms across ticks/restarts.
  // Fail-closed in production (and on any real RPC error) so DB hiccups NEVER trigger double fan-out.
  if (typeof (supabase as { rpc?: unknown }).rpc !== 'function') {
    if (config.isProduction) {
      throw new ServiceError(
        503,
        'CRON_LEASE_UNAVAILABLE',
        'Cron lease RPC client is unavailable in production.',
      );
    }
  } else {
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
    if (leaseData?.acquired === true) {
      leaseAcquired = true;
    } else if (config.isProduction) {
      throw new ServiceError(
        503,
        'CRON_LEASE_UNAVAILABLE',
        'Cron lease RPC returned an unexpected empty payload.',
      );
    }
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

  const { error: tickStampErr } = await supabase
    .from('system_state')
    .upsert(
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
    sysState?.last_pruned_date != null ? String(sysState.last_pruned_date) : null;

  // 2. Global daily prune once per UTC day (chunked RPC with per-step error isolation)
  let pruned = false;
  if (lastPrunedDate !== todayUtcDate) {
    const pruneFailures: Array<{ step: string; message: string }> = [];

    // Try chunked maintenance RPC first (0009); fall back to legacy individual deletes for mocks
    const MAINT_BATCH_LIMIT = 5000;
    const AUDIT_BATCH_LIMIT = 5000;
    const AUDIT_MAX_DRAIN_PER_CALL = AUDIT_BATCH_LIMIT * 10;
    let usedMaintenanceRpc = false;
    let moreBacklogRemains = false;
    try {
      const maintRes = await supabase.rpc('run_daily_maintenance_batch', {
        p_batch_limit: MAINT_BATCH_LIMIT,
      });
      if (!maintRes.error && maintRes.data !== undefined && maintRes.data !== null) {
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
        supabase.from('applied_mutations').delete().lt('applied_at', cutoff90dIso),
        supabase.from('reminder_dispatches').delete().lt('islamic_date', cutoff90dDate),
        supabase
          .from('unlock_rate_limits')
          .delete()
          .lt('updated_at', cutoff24hIso)
          .or(`locked_until.is.null,locked_until.lt.${nowIso}`),
        supabase.from('password_reset_tokens').delete().lt('expires_at', cutoff24hIso),
        supabase.from('user_notifications').delete().lt('created_at', cutoff90dIso),
      ]);

      if (pruneMutationsRes.error) {
        pruneFailures.push({ step: 'applied_mutations', message: pruneMutationsRes.error.message });
      }
      if (pruneDispatchesRes.error) {
        pruneFailures.push({ step: 'reminder_dispatches', message: pruneDispatchesRes.error.message });
      }
      if (pruneRateLimitsRes.error) {
        pruneFailures.push({ step: 'unlock_rate_limits', message: pruneRateLimitsRes.error.message });
      }
      if (pruneResetTokensRes.error) {
        pruneFailures.push({ step: 'password_reset_tokens', message: pruneResetTokensRes.error.message });
      }
      if (pruneNotificationsRes.error) {
        pruneFailures.push({ step: 'user_notifications', message: pruneNotificationsRes.error.message });
      }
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
    } else if (moreBacklogRemains) {
      // At least one table hit its chunk ceiling — leave last_pruned_date unstamped
      // so the next 10-minute cron tick naturally drains the remaining backlog.
      pruned = true;
    } else {
      const { error: stampErr } = await supabase
        .from('system_state')
        .upsert(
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
      } else {
        pruned = true;
      }
    }
  }

  // 3. Load ALL candidates with pagination (bypasses PostgREST 1,000-row cap)
  //    and chunked `.in('user_id', ...)` (prevents 414 URI Too Long)
  const PAGE_SIZE = 500;

  async function fetchPaginatedNtfyCandidates(): Promise<Array<Record<string, unknown>>> {
    const all: Array<Record<string, unknown>> = [];
    let offset = 0;
    while (true) {
      const baseQuery = supabase
        .from('app_settings')
        .select('*, users!inner(id, is_active, session_version)')
        .eq('users.is_active', true)
        .not('ntfy_topic_url', 'is', null)
        .or('ntfy_master_enabled.eq.true,backup_reminder_enabled.eq.true');

      const hasRange =
        typeof (baseQuery as { order?: unknown }).order === 'function' &&
        typeof (baseQuery as { range?: unknown }).range === 'function';
      const query = hasRange
        ? baseQuery.order('user_id', { ascending: true }).range(offset, offset + PAGE_SIZE - 1)
        : baseQuery;

      const res = await query;
      if (res.error) {
        throw new Error(`Cron failed loading ntfy candidates: ${res.error.message}`);
      }
      const rows = (res.data ?? []) as Array<Record<string, unknown>>;
      all.push(...rows);
      if (!hasRange || rows.length < PAGE_SIZE) {
        break;
      }
      offset += PAGE_SIZE;
    }
    return all;
  }

  async function fetchPaginatedPushSubs(): Promise<Array<Record<string, unknown>>> {
    if (!isWebPushConfigured(config)) {
      return [];
    }
    const all: Array<Record<string, unknown>> = [];
    let offset = 0;
    while (true) {
      const selectedQuery = supabase
        .from('push_subscriptions')
        .select(
          'id, user_id, endpoint, p256dh, auth, device_label, session_version, failure_count, users!inner(is_active)',
        );
      const baseQuery =
        typeof (selectedQuery as unknown as { eq?: unknown }).eq === 'function'
          ? selectedQuery.eq('users.is_active', true)
          : selectedQuery;

      const hasRange =
        typeof (baseQuery as { order?: unknown }).order === 'function' &&
        typeof (baseQuery as { range?: unknown }).range === 'function';
      const query = hasRange
        ? baseQuery.order('id', { ascending: true }).range(offset, offset + PAGE_SIZE - 1)
        : baseQuery;

      const res = await query;
      if (res.error) {
        throw new Error(`Cron failed loading push_subscriptions: ${res.error.message}`);
      }
      const rows = (res.data ?? []) as Array<Record<string, unknown>>;
      all.push(...rows);
      if (!hasRange || rows.length < PAGE_SIZE) {
        break;
      }
      offset += PAGE_SIZE;
    }
    return all;
  }

  const [ntfyCandRows, pushSubRows] = await Promise.all([
    fetchPaginatedNtfyCandidates(),
    fetchPaginatedPushSubs(),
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

  async function prefetchBatchPeriods(
    userIds: string[],
  ): Promise<Map<string, Period[]> | null> {
    if (userIds.length === 0) return new Map();
    const probe = supabase.from('periods').select('*');
    if (typeof (probe as unknown as { in?: unknown }).in !== 'function') {
      return null;
    }
    const rows = await fetchAllRangePages<Record<string, unknown>>(
      async (from, to) => {
        const q = supabase
          .from('periods')
          .select('*')
          .in('user_id', userIds);
        const ordered =
          typeof (q as unknown as { order?: unknown }).order === 'function'
            ? q
                .order('user_id', { ascending: true })
                .order('sort_order', { ascending: true })
                .order('id', { ascending: true })
            : q;
        if (typeof (ordered as unknown as { range?: unknown }).range === 'function') {
          return (await ordered.range(from, to)) as {
            data: Record<string, unknown>[] | null;
            error: { message: string } | null;
          };
        }
        return (await ordered) as {
          data: Record<string, unknown>[] | null;
          error: { message: string } | null;
        };
      },
      { pageSize: 500, label: 'cron.batchPeriods' },
    );
    const byUser = new Map<string, Period[]>();
    for (const uid of userIds) {
      byUser.set(uid, []);
    }
    for (const r of rows) {
      const uid = String(r.user_id ?? '');
      const list = byUser.get(uid);
      if (list) {
        list.push(normalizePeriodRow(r));
      }
    }
    return byUser;
  }

  async function prefetchBatchRecentBackupDispatches(
    userIds: string[],
  ): Promise<Map<string, string | null> | null> {
    if (userIds.length === 0) return new Map();
    const probe = supabase.from('reminder_dispatches').select('user_id, islamic_date');
    if (
      typeof (probe as unknown as { in?: unknown }).in !== 'function' ||
      typeof (probe as unknown as { gte?: unknown }).gte !== 'function'
    ) {
      return null;
    }
    const rows = await fetchAllRangePages<Record<string, unknown>>(
      async (from, to) => {
        let q = supabase
          .from('reminder_dispatches')
          .select('user_id, islamic_date')
          .in('user_id', userIds)
          .eq('reminder_kind', 'backup_nudge')
          .gte('islamic_date', recentBackupCutoffIso);
        if (typeof (q as unknown as { is?: unknown }).is === 'function') {
          q = q.is('period_id', null);
        }
        if (typeof (q as unknown as { order?: unknown }).order === 'function') {
          q = q
            .order('user_id', { ascending: true })
            .order('islamic_date', { ascending: false })
            .order('id', { ascending: true });
        }
        if (typeof (q as unknown as { range?: unknown }).range === 'function') {
          return (await q.range(from, to)) as {
            data: Record<string, unknown>[] | null;
            error: { message: string } | null;
          };
        }
        return (await q) as {
          data: Record<string, unknown>[] | null;
          error: { message: string } | null;
        };
      },
      { pageSize: 500, label: 'cron.batchBackupDispatches' },
    );
    const latestByUser = new Map<string, string | null>();
    for (const uid of userIds) {
      latestByUser.set(uid, null);
    }
    for (const r of rows) {
      const uid = String(r.user_id ?? '');
      const dateStr = String(r.islamic_date ?? '');
      if (!dateStr) continue;
      const prev = latestByUser.get(uid);
      if (prev === undefined) continue;
      if (prev === null || dateStr > prev) {
        latestByUser.set(uid, dateStr);
      }
    }
    return latestByUser;
  }

  let dispatchedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let failedUsersCount = 0;
  const BATCH_SIZE = 20;

  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    const batch = candidates.slice(i, i + BATCH_SIZE);
    const preparedBatch = batch.map((row) => {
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

    const batchPeriodUserIds = preparedBatch
      .filter((item) => item.needsPeriods)
      .map((item) => item.userId);
    const batchBackupUserIds = preparedBatch
      .filter((item) => item.needsBackup)
      .map((item) => item.userId);

    const [batchPeriodsByUser, batchBackupByUser] = await Promise.all([
      prefetchBatchPeriods(batchPeriodUserIds).catch(async (err) => {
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
      }),
      prefetchBatchRecentBackupDispatches(batchBackupUserIds).catch(
        async (err) => {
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
        },
      ),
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
        }),
      ),
    );

    for (let j = 0; j < settled.length; j += 1) {
      const outcome = settled[j]!;
      const row = batch[j]!;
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

  // Stamp completion health at the END of runCronTick (best-effort for backwards-compat)
  try {
    await supabase
      .from('system_state')
      .upsert(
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
    if (leaseAcquired) {
      try {
        await supabase.rpc('release_cron_lease_atomic', {
          p_holder: leaseHolder,
        });
      } catch {
        // lease TTL expires cleanly on error
      }
    }
  }
}
