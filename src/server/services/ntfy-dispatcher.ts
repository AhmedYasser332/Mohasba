import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AppBadgeModeSchema,
  computeAppBadgeCount,
  type AppBadgeMode,
} from '@/domain/badge';
import {
  DAILY_WRAPUP_TAB_ID,
  countUnloggedDailyGroupActions,
} from '@/domain/daily-wrapup';
import { AR_STRINGS } from '@/domain/i18n/ar';
import {
  getActionBoundPeriodIds,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveActionEffectiveBoundPeriodId,
  resolveCellAvailability,
} from '@/domain/lifecycle';
import {
  addDaysIso,
  computePrayerTimesForDay,
  diffDaysIso,
  formatLocalIsoDate,
  isTimeInQuietHours,
  resolveActiveWindow,
  resolveIslamicDate,
  resolveIslamicDayEndInstant,
  zonedWallClockToUtc,
} from '@/domain/prayer-engine';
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
import { isWebPushConfigured, type RuntimeConfig } from '../config';
import {
  extractNtfySecretsFromRow,
  fetchAppSettingsWithNtfySecrets,
  normalizeActionRow,
  normalizeAppSettingsRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import { normalizeDailyLogRow } from '../db/pagination';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';
import {
  formatNtfyTopicHint,
  scrubNtfyError,
  scrubNtfySecrets,
  validateNtfyTopicUrl,
} from '../security/ntfy-url';
import {
  recordPushDeliveryOutcome,
  sendPushToSubscription,
  type DnsLookupFn,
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
  fetchImpl: typeof fetch = fetch,
): Promise<NtfyTestResult> {
  const { ntfyTopicUrlDb, ntfyAccessTokenDb } =
    await fetchAppSettingsWithNtfySecrets(supabase, userId);

  if (!ntfyTopicUrlDb) {
    throw new ServiceError(
      400,
      'NTFY_NOT_CONFIGURED',
      'ntfy topic URL is not configured for this account.',
    );
  }

  const urlCheck = validateNtfyTopicUrl(ntfyTopicUrlDb);
  if (!urlCheck.ok) {
    throw new ServiceError(400, 'VALIDATION_ERROR', urlCheck.reason);
  }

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
    const res = await fetchImpl(urlCheck.url, {
      method: 'POST',
      headers,
      body: 'تنبيه تجريبي من جدول المحاسبة — الاتصال يعمل بنجاح.',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });

    return {
      ok: res.ok,
      status: res.status,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const scrubbedMsg = scrubNtfySecrets(
      rawMsg,
      urlCheck.url,
      ntfyAccessTokenDb,
    );
    throw new ServiceError(
      502,
      'NTFY_DISPATCH_FAILED',
      `Failed sending ntfy test notification: ${scrubbedMsg}`,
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

function computeRemainingCountsForBadge(params: {
  nowMs: number;
  todayIslamicDate: string;
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  logsByKey: ReadonlyMap<string, DailyLog>;
}): { activePeriodRemaining: number; todayTotalRemaining: number } {
  const { nowMs, todayIslamicDate, settings, periods, actions, logsByKey } =
    params;

  const { primaryWindow, activeWindows, windows3Day } = resolveActiveWindow(
    nowMs,
    [...periods],
    settings,
  );

  const activeTimePeriods = periods
    .filter(
      (p) =>
        p.side === 'TIME_BOUND' && isPeriodActiveOnDate(p, todayIslamicDate),
    )
    .sort((a, b) => a.sort_order - b.sort_order);

  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const windowLookup = new Map(
    windows3Day
      .filter((w) => w.islamicDate === todayIslamicDate)
      .map((w) => [w.periodId, w]),
  );
  const liveOpenPeriodIds = new Set(activeWindows.map((w) => w.periodId));

  let todayTotalRemaining = 0;
  let activePeriodRemaining = 0;

  for (const action of actions) {
    if (!isActionActiveOnDate(action, todayIslamicDate)) continue;
    const parentPeriod = periodsById.get(action.period_id);
    if (!parentPeriod || !isPeriodActiveOnDate(parentPeriod, todayIslamicDate)) {
      continue;
    }

    const log = logsByKey.get(makeCellKey(action.id, todayIslamicDate)) ?? null;
    const avail = resolveCellAvailability(action, log, todayIslamicDate);
    if (!avail.isActive || !avail.isEnabled) continue;
    if (log?.status != null) continue;

    todayTotalRemaining += 1;

    if (primaryWindow) {
      const targetDate = primaryWindow.islamicDate;
      const windowLog =
        targetDate === todayIslamicDate
          ? log
          : (logsByKey.get(makeCellKey(action.id, targetDate)) ?? null);
      if (windowLog?.status != null) continue;
      if (!isActionActiveOnDate(action, targetDate)) continue;
      if (!isPeriodActiveOnDate(parentPeriod, targetDate)) continue;
      const windowAvail = resolveCellAvailability(action, windowLog, targetDate);
      if (!windowAvail.isActive || !windowAvail.isEnabled) continue;

      let belongsToPrimary = action.period_id === primaryWindow.periodId;
      if (!belongsToPrimary) {
        const boundPeriodId = resolveActionEffectiveBoundPeriodId({
          action,
          activeTimePeriods,
          windowLookup,
          liveOpenPeriodIds,
          log: windowLog,
          isToday: targetDate === todayIslamicDate,
          isPastDay: targetDate < todayIslamicDate,
          nowMs,
        });
        belongsToPrimary = boundPeriodId === primaryWindow.periodId;
      }

      if (belongsToPrimary) {
        activePeriodRemaining += 1;
      }
    }
  }

  return { activePeriodRemaining, todayTotalRemaining };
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

  let loadedSchedule: {
    periods: Period[];
    actions: Action[];
    targetVersions: TargetVersion[];
    logs: DailyLog[];
    logsByKey: Map<string, DailyLog>;
  } | null = null;

  async function ensureScheduleLoaded() {
    if (loadedSchedule) {
      return loadedSchedule;
    }

    const civilDate = formatLocalIsoDate(nowMs, settings.iana_timezone);
    const minDate = addDaysIso(civilDate, -2);
    const maxDate = addDaysIso(civilDate, 1);

    const [periodsRes, actionsRes, targetsRes, logsRes] = await Promise.all([
      supabase
        .from('periods')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order'),
      supabase
        .from('actions')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order'),
      supabase.from('target_versions').select('*').eq('user_id', userId),
      supabase
        .from('daily_logs')
        .select('*')
        .eq('user_id', userId)
        .gte('log_date', minDate)
        .lte('log_date', maxDate),
    ]);

    if (periodsRes.error) {
      throw new Error(
        `Cron failed reading periods: ${periodsRes.error.message}`,
      );
    }
    if (actionsRes.error) {
      throw new Error(
        `Cron failed reading actions: ${actionsRes.error.message}`,
      );
    }
    if (targetsRes.error) {
      throw new Error(
        `Cron failed reading target_versions: ${targetsRes.error.message}`,
      );
    }
    if (logsRes.error) {
      throw new Error(
        `Cron failed reading daily_logs: ${logsRes.error.message}`,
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
    const logs = (logsRes.data ?? []).map((r) =>
      normalizeDailyLogRow(r as Record<string, unknown>),
    );
    const logsByKey = new Map<string, DailyLog>(
      logs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
    );

    loadedSchedule = { periods, actions, targetVersions, logs, logsByKey };
    return loadedSchedule;
  }

  // 5. Biweekly Backup Nudge
  if (sendBackupViaNtfy || sendBackupViaPush) {
    const { data: lastBackup, error: lastBackupErr } = await supabase
      .from('reminder_dispatches')
      .select('islamic_date')
      .eq('user_id', userId)
      .eq('reminder_kind', 'backup_nudge')
      .order('islamic_date', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (lastBackupErr) {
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
      const shouldNudge =
        !lastBackup ||
        diffDaysIso(String(lastBackup.islamic_date), todayIslamicDate) >= 14;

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
  if (sendPeriodViaNtfy || sendPeriodViaPush) {
    const { periods, actions, targetVersions, logs, logsByKey } =
      await ensureScheduleLoaded();

    const { windows3Day } = resolveActiveWindow(nowMs, periods, settings);

    for (const w of windows3Day) {
      if (!w.period.ntfy_enabled || !w.period.ntfy_mode) {
        continue;
      }

      const triggerInstant =
        w.period.ntfy_mode === 'pre_expiry'
          ? w.endInstant - w.period.ntfy_offset_min * 60_000
          : w.startInstant + w.period.ntfy_offset_min * 60_000;

      if (!(triggerInstant <= nowMs && nowMs < w.endInstant)) {
        continue;
      }

      const periodsById = new Map(periods.map((p) => [p.id, p]));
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
        reminderKind: w.period.ntfy_mode,
      });

      if (!claimId) {
        continue;
      }

      const body = AR_STRINGS.settings.ntfyOfflineCopyTemplate.replace(
        '{{period}}',
        w.period.title,
      );
      const relativeUrl = `/?period=${encodeURIComponent(w.periodId)}&date=${encodeURIComponent(w.islamicDate)}`;

      dispatchesToSend.push({
        claimId,
        periodId: w.periodId,
        islamicDate: w.islamicDate,
        reminderKind: w.period.ntfy_mode,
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

    if (settings.digest_enabled && settings.digest_hhmm) {
      let digestInstant = zonedWallClockToUtc(
        todayIslamicDate,
        settings.digest_hhmm,
        settings.iana_timezone,
      );
      if (
        settings.rollover_mode === 'FAJR' &&
        digestInstant < computePrayerTimesForDay(todayIslamicDate, settings).fajr
      ) {
        digestInstant = zonedWallClockToUtc(
          addDaysIso(todayIslamicDate, 1),
          settings.digest_hhmm,
          settings.iana_timezone,
        );
      }
      const dayEndInstant = resolveIslamicDayEndInstant(
        todayIslamicDate,
        settings,
      );

      if (nowMs >= digestInstant && nowMs < dayEndInstant) {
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
  }

  if (dispatchesToSend.length === 0) {
    return { dispatched, skipped, failed };
  }

  // 7. Compute badgeCount once if any Web Push dispatch is pending and app_badge_mode !== 'off'
  let badgeCount: number | undefined;
  const hasPushDispatches = dispatchesToSend.some((d) => d.viaPush);

  if (hasPushDispatches && appBadgeMode !== 'off') {
    const { periods, actions, logsByKey } = await ensureScheduleLoaded();
    let openQadaaCount = 0;

    if (appBadgeMode === 'open_qadaa') {
      const { data: missedRows, error: qadaaErr } = await supabase
        .from('daily_logs')
        .select(
          'action_id, log_date, availability_override, status, qadaa_dismissed_at',
        )
        .eq('user_id', userId)
        .eq('status', 'MISSED')
        .is('qadaa_dismissed_at', null)
        .lte('log_date', todayIslamicDate);

      if (qadaaErr) {
        await writeAuditLog(supabase, {
          user_id: userId,
          level: 'WARN',
          category: 'CRON',
          event_name: 'open_qadaa_badge_query_failed',
          request_id: requestId,
          summary: `Failed querying open Qadaa count for push badge: ${qadaaErr.message}`,
          error: qadaaErr,
        });
      } else {
        const missedLogs = (missedRows ?? []).map((r) =>
          normalizeDailyLogRow(r as Record<string, unknown>),
        );
        openQadaaCount = getOpenQadaaQueue({
          actions,
          periods,
          targetVersions: [],
          logs: missedLogs,
          todayIslamicDate,
        }).length;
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
      const PUSH_CONCURRENCY = 5;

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
            const outcome = await recordPushDeliveryOutcome({
              supabase,
              subscriptionId: sub.id,
              currentFailureCount: sub.failure_count,
              result,
              nowIso,
            });
            return { sub, result, pruned: outcome.pruned };
          }),
        );

        for (const entry of subResults) {
          if (entry.result.ok) {
            successCount += 1;
            entry.sub.failure_count = 0;
          } else {
            failureReasons.push(
              `push(${entry.result.statusCode ?? 'err'}): ${entry.result.errorMessage ?? 'failed'}`,
            );
            if (entry.pruned) {
              prunedIds.add(entry.sub.id);
            } else {
              entry.sub.failure_count += 1;
            }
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

  // 2. Global daily prune once per UTC day
  let pruned = false;
  if (lastPrunedDate !== todayUtcDate) {
    const cutoff90dIso = new Date(nowMs - 90 * 86_400_000).toISOString();
    const cutoff90dDate = addDaysIso(todayUtcDate, -90);
    const cutoff24hIso = new Date(nowMs - 24 * 3_600_000).toISOString();

    const [
      pruneMutationsRes,
      pruneDispatchesRes,
      pruneRateLimitsRes,
      pruneResetTokensRes,
      pruneNotificationsRes,
      trimAuditRes,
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
      supabase.rpc('trim_audit_logs_if_needed', {
        p_max_rows: 35000,
        p_emergency_bytes: 104857600,
        p_batch_limit: 1000,
      }),
    ]);

    const pruneFailures: Array<{ step: string; message: string }> = [];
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
    if (trimAuditRes.error) {
      pruneFailures.push({
        step: 'trim_audit_logs_if_needed',
        message: trimAuditRes.error.message,
      });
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

  // 3. Load candidates via TWO parallel PostgREST queries merged by user_id:
  //    (a) active app_settings with ntfy_topic_url IS NOT NULL
  //    (b) push_subscriptions (grouped by distinct user_id)
  const [ntfyCandRes, pushSubsRes] = await Promise.all([
    supabase
      .from('app_settings')
      .select('*, users!inner(id, is_active, session_version)')
      .eq('users.is_active', true)
      .not('ntfy_topic_url', 'is', null)
      .or('ntfy_master_enabled.eq.true,backup_reminder_enabled.eq.true'),
    supabase
      .from('push_subscriptions')
      .select(
        'id, user_id, endpoint, p256dh, auth, device_label, session_version, failure_count',
      ),
  ]);

  if (ntfyCandRes.error) {
    throw new Error(
      `Cron failed loading ntfy candidates: ${ntfyCandRes.error.message}`,
    );
  }
  if (pushSubsRes.error) {
    throw new Error(
      `Cron failed loading push_subscriptions: ${pushSubsRes.error.message}`,
    );
  }

  const pushSubsByUserId = new Map<string, CronPushSubscription[]>();
  for (const rawSub of (pushSubsRes.data ?? []) as Array<
    Record<string, unknown>
  >) {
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
  for (const row of (ntfyCandRes.data ?? []) as Array<
    Record<string, unknown>
  >) {
    candidateMap.set(String(row.user_id), row);
  }

  const missingPushUserIds = Array.from(pushSubsByUserId.keys()).filter(
    (uid) => !candidateMap.has(uid),
  );

  if (missingPushUserIds.length > 0) {
    const { data: pushSettingsRows, error: pushSettingsErr } = await supabase
      .from('app_settings')
      .select('*, users!inner(id, is_active, session_version)')
      .eq('users.is_active', true)
      .in('user_id', missingPushUserIds);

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

  let dispatchedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let failedUsersCount = 0;
  const BATCH_SIZE = 5;

  for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
    const batch = candidates.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map(async (row) => {
        const userId = String(row.user_id);
        const userSessionVersion = resolveUserSessionVersion(row);
        const { ntfyTopicUrlDb, ntfyAccessTokenDb } =
          extractNtfySecretsFromRow(row);
        const settings = normalizeAppSettingsRow(row);
        const webPushEnabled = resolveWebPushEnabled(settings, row);
        const appBadgeMode = resolveAppBadgeMode(settings, row);
        const pushSubscriptions = pushSubsByUserId.get(userId) ?? [];

        return processUserCronTick({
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
          dnsLookupImpl: options?.dnsLookupImpl,
          sendNotificationImpl: options?.sendNotificationImpl,
          requestId,
        });
      }),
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
}
