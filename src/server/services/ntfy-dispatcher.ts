import type { SupabaseClient } from '@supabase/supabase-js';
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
  computePrayerTimesForDay,
  diffDaysIso,
  formatLocalIsoDate,
  isTimeInQuietHours,
  resolveActiveWindow,
  resolveIslamicDate,
  resolveIslamicDayEndInstant,
  zonedWallClockToUtc,
} from '@/domain/prayer-engine';
import { get48hCatchUpItems } from '@/domain/qadaa';
import {
  makeCellKey,
  type AppSettings,
  type DailyLog,
  type ReminderKind,
} from '@/domain/types';
import type { RuntimeConfig } from '../config';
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

interface PendingDispatch {
  claimId: string;
  periodId: string | null;
  islamicDate: string;
  reminderKind: ReminderKind;
  titleAscii: string;
  body: string;
  clickUrl?: string;
}

interface PerUserCronStats {
  dispatched: number;
  skipped: number;
  failed: number;
}

async function processUserCronTick(params: {
  userId: string;
  settings: AppSettings;
  ntfyTopicUrlDb: string;
  ntfyAccessTokenDb: string | null;
  appBaseUrl: string | null;
  supabase: SupabaseClient;
  nowMs: number;
  nowIso: string;
  fetchImpl: typeof fetch;
  requestId: string | null;
}): Promise<PerUserCronStats> {
  const {
    userId,
    settings,
    ntfyTopicUrlDb,
    ntfyAccessTokenDb,
    appBaseUrl,
    supabase,
    nowMs,
    nowIso,
    fetchImpl,
    requestId,
  } = params;

  const urlCheck = validateNtfyTopicUrl(ntfyTopicUrlDb);
  if (!urlCheck.ok) {
    await writeAuditLog(supabase, {
      user_id: userId,
      level: 'ERROR',
      category: 'CRON',
      event_name: 'ntfy_url_rejected',
      request_id: requestId,
      summary:
        'Skipped cron ntfy dispatch because stored ntfy_topic_url failed validation.',
      context: {
        reason: urlCheck.reason,
        topic_hint: formatNtfyTopicHint(ntfyTopicUrlDb),
      },
    });
    return { dispatched: 0, skipped: 0, failed: 0 };
  }

  // Quiet hours check BEFORE querying user periods/actions/logs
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

  // Biweekly Backup Nudge
  if (settings.backup_reminder_enabled) {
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
            body: 'تذكير دوري: احفظ نسخة احتياطية كاملة (JSON) من جدول المحاسبة من الإعدادات.',
            clickUrl: appBaseUrl ? `${appBaseUrl}/?view=settings` : undefined,
          });
        }
      }
    }
  }

  // Period Reminders + Nightly Backlog Digest
  if (settings.ntfy_master_enabled) {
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
      throw new Error(`Cron failed reading periods: ${periodsRes.error.message}`);
    }
    if (actionsRes.error) {
      throw new Error(`Cron failed reading actions: ${actionsRes.error.message}`);
    }
    if (targetsRes.error) {
      throw new Error(
        `Cron failed reading target_versions: ${targetsRes.error.message}`,
      );
    }
    if (logsRes.error) {
      throw new Error(`Cron failed reading daily_logs: ${logsRes.error.message}`);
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

      dispatchesToSend.push({
        claimId,
        periodId: w.periodId,
        islamicDate: w.islamicDate,
        reminderKind: w.period.ntfy_mode,
        titleAscii: 'Mohasba Tracker - Period Reminder',
        body,
        clickUrl: appBaseUrl
          ? `${appBaseUrl}/?period=${encodeURIComponent(w.periodId)}&date=${encodeURIComponent(w.islamicDate)}`
          : undefined,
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
            let clickUrl: string | undefined;

            if (unloggedDailyCount > 0 && catchUp.length > 0) {
              body = `متبقي ${unloggedDailyCount} أعمال يومية مرنة اليوم و ${catchUp.length} عناصر استدراك — راجع ختام اليوم.`;
              clickUrl = appBaseUrl
                ? `${appBaseUrl}/?view=now&period=${encodeURIComponent(DAILY_WRAPUP_TAB_ID)}&date=${encodeURIComponent(todayIslamicDate)}`
                : undefined;
            } else if (unloggedDailyCount > 0) {
              body = `متبقي ${unloggedDailyCount} أعمال يومية مرنة غير مسجّلة اليوم — افتح ختام اليوم لإتمامها.`;
              clickUrl = appBaseUrl
                ? `${appBaseUrl}/?view=now&period=${encodeURIComponent(DAILY_WRAPUP_TAB_ID)}&date=${encodeURIComponent(todayIslamicDate)}`
                : undefined;
            } else {
              body = `يوجد ${catchUp.length} عناصر منتهية غير مسجّلة في آخر 48 ساعة — راجع الاستدراك متى تيسر.`;
              clickUrl = appBaseUrl
                ? `${appBaseUrl}/?view=qadaa&tab=catchup`
                : undefined;
            }

            dispatchesToSend.push({
              claimId,
              periodId: null,
              islamicDate: todayIslamicDate,
              reminderKind: 'nightly_digest',
              titleAscii: 'Mohasba Tracker - Nightly Backlog Digest',
              body,
              clickUrl,
            });
          }
        }
      }
    }
  }

  if (dispatchesToSend.length > 0) {
    const results = await Promise.allSettled(
      dispatchesToSend.map(async (item) => {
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

        const res = await fetchImpl(urlCheck.url, {
          method: 'POST',
          headers,
          body: item.body,
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });

        if (!res.ok) {
          throw new Error(`ntfy HTTP ${res.status}`);
        }
        return item;
      }),
    );

    for (let i = 0; i < results.length; i += 1) {
      const outcome = results[i]!;
      const item = dispatchesToSend[i]!;
      if (outcome.status === 'fulfilled') {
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
        const rawErrMsg =
          outcome.reason instanceof Error
            ? outcome.reason.message
            : String(outcome.reason);
        const scrubbedErrMsg = scrubNtfySecrets(
          rawErrMsg,
          urlCheck.url,
          ntfyAccessTokenDb,
        );
        const { error: failedUpdateErr } = await supabase
          .from('reminder_dispatches')
          .update({
            dispatch_status: 'failed',
            error_message: scrubbedErrMsg.slice(0, 500),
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
          error: scrubNtfyError(outcome.reason, urlCheck.url, ntfyAccessTokenDb),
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

  // 1. Read system_state singleton (also keeps Supabase active even with 0 ntfy users)
  const { data: sysState, error: sysErr } = await supabase
    .from('system_state')
    .select('last_pruned_date')
    .eq('id', 1)
    .maybeSingle();

  if (sysErr) {
    throw new Error(`Cron failed reading system_state: ${sysErr.message}`);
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

  // 3. Query active users with per-user ntfy configured and reminders or backup nudge enabled
  const { data: candidateRows, error: candErr } = await supabase
    .from('app_settings')
    .select('*, users!inner(id, is_active)')
    .eq('users.is_active', true)
    .not('ntfy_topic_url', 'is', null)
    .or('ntfy_master_enabled.eq.true,backup_reminder_enabled.eq.true');

  if (candErr) {
    throw new Error(`Cron failed loading ntfy candidates: ${candErr.message}`);
  }

  const candidates = (candidateRows ?? []) as Array<Record<string, unknown>>;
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
        const { ntfyTopicUrlDb, ntfyAccessTokenDb } =
          extractNtfySecretsFromRow(row);
        if (!ntfyTopicUrlDb) {
          return { dispatched: 0, skipped: 0, failed: 0 };
        }
        const settings = normalizeAppSettingsRow(row);
        return processUserCronTick({
          userId,
          settings,
          ntfyTopicUrlDb,
          ntfyAccessTokenDb,
          appBaseUrl,
          supabase,
          nowMs,
          nowIso,
          fetchImpl,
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
