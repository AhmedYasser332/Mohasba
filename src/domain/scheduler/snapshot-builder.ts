import { isPeriodActiveOnDate } from '../lifecycle';
import {
  addDaysIso,
  computePrayerTimesForDay,
  formatLocalIsoDate,
  getIsoDayOfWeek,
  resolveIslamicDate,
  resolvePeriodWindowsForDay,
  zonedWallClockToUtc,
  type ResolvedPeriodWindow,
} from '../prayer-engine';
import {
  resolveNightlyDigestWindow,
  resolvePeriodReminderTriggerInstant,
} from '../reminders';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '../types';
import {
  DEFAULT_ALARM_MAX_SNOOZES,
  makePeriodKey,
  type AlarmDeviceClass,
  type AlarmPrayerAnchor,
  type AlarmRule,
  type AlarmTargetDevices,
  type NativeSchedulerSnapshot,
  type ScheduledAlarmEvent,
} from './alarm-types';
import {
  DEFAULT_ALARM_SOUND_ID,
  resolvePlayableSoundId,
} from './audio-catalog';
import {
  materializeQuietIntervals,
  resolveTriggerAgainstQuietWindows,
} from './quiet-resolver';
import {
  buildNightlyDigestNotificationDomain,
  hasAnyUnloggedActiveActionForDay,
  hasUnloggedItemForDueWindow,
} from './reminder-eligibility';
import { buildWidgetSnapshot } from './widget-snapshot';

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

const PRAYER_ANCHOR_TO_KEY: Record<
  AlarmPrayerAnchor,
  'fajr' | 'sunrise' | 'dhuhr' | 'asr' | 'maghrib' | 'isha'
> = {
  FAJR: 'fajr',
  SUNRISE: 'sunrise',
  DHUHR: 'dhuhr',
  ASR: 'asr',
  MAGHRIB: 'maghrib',
  ISHA: 'isha',
};

const PRAYER_ANCHOR_LABEL_AR: Record<AlarmPrayerAnchor, string> = {
  FAJR: 'صلاة الفجر',
  SUNRISE: 'الشروق',
  DHUHR: 'صلاة الظهر',
  ASR: 'صلاة العصر',
  MAGHRIB: 'صلاة المغرب',
  ISHA: 'صلاة العشاء',
};

export interface BuildNativeSchedulerSnapshotParams {
  nowMs: number;
  horizonDays?: number;
  maxAlarms?: number;
  includeLegacyPeriodReminders?: boolean;
  hasLocalCustomAudio?: boolean;
  deviceClass?: AlarmDeviceClass;
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  dailyLogs: readonly DailyLog[];
  alarmRules: readonly AlarmRule[];
}

export function doesAlarmRuleMatchDeviceClass(
  targetDevices: AlarmTargetDevices | undefined,
  deviceClass: AlarmDeviceClass,
): boolean {
  const normalizedTarget: AlarmTargetDevices = targetDevices ?? 'all';
  if (deviceClass === 'all' || normalizedTarget === 'all') {
    return true;
  }
  return normalizedTarget === deviceClass;
}

/**
 * Pure-TS deterministic N-day offline alarm & widget snapshot builder shared across
 * Web preview, Tauri v2 Desktop (Rust wall-clock UTC scheduler), and Android Capacitor 8
 * (AlarmManager + Jetpack Glance WidgetSnapshot). Zero Node/DOM/React imports.
 */
export function buildNativeSchedulerSnapshot(
  params: BuildNativeSchedulerSnapshotParams,
): NativeSchedulerSnapshot {
  const {
    nowMs,
    horizonDays = 14,
    maxAlarms = 400,
    includeLegacyPeriodReminders = true,
    hasLocalCustomAudio = false,
    deviceClass = 'all',
    settings,
    periods,
    actions,
    targetVersions,
    dailyLogs,
    alarmRules,
  } = params;

  const clampedHorizonDays = Math.max(1, Math.min(30, Math.floor(horizonDays)));
  const clampedMaxAlarms = Math.max(1, Math.min(450, Math.floor(maxAlarms)));
  const horizonEndMs = nowMs + clampedHorizonDays * MS_PER_DAY;

  const startCivilDate = formatLocalIsoDate(nowMs, settings.iana_timezone);
  const endCivilDate = addDaysIso(startCivilDate, clampedHorizonDays);
  const todayIslamicDate = resolveIslamicDate(nowMs, settings);

  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const logsByKey = new Map(
    dailyLogs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
  );

  const quietIntervals = materializeQuietIntervals({
    startCivilDate,
    endCivilDate,
    settings,
  });

  // Track per-weekday coverage of ALL enabled custom period rules (even those targeting
  // another device class) so scoping a period rule to mobile-only never re-enables legacy
  // period reminders on desktop.
  const periodsWithCustomRulesByDay = new Map<string, Set<number>>();
  const allEnabledRules = alarmRules.filter((r) => r.enabled);
  for (const rule of allEnabledRules) {
    if (rule.anchor_type === 'period' && rule.period_id) {
      let daySet = periodsWithCustomRulesByDay.get(rule.period_id);
      if (!daySet) {
        daySet = new Set<number>();
        periodsWithCustomRulesByDay.set(rule.period_id, daySet);
      }
      for (const d of rule.days_of_week) {
        daySet.add(d);
      }
    }
  }
  const enabledRules = allEnabledRules.filter((r) =>
    doesAlarmRuleMatchDeviceClass(r.target_devices, deviceClass),
  );

  const alarmMap = new Map<string, ScheduledAlarmEvent>();
  const firstAnchorDate = addDaysIso(startCivilDate, -1);
  const lastAnchorDate = addDaysIso(endCivilDate, 1);

  const pushCandidate = (candidate: {
    alarmKey: string;
    source: ScheduledAlarmEvent['source'];
    ruleId: string | null;
    periodId: string | null;
    islamicDate: string;
    originalTriggerInstantMs: number;
    windowEndInstantMs: number | null;
    respectPrayerQuiet: boolean;
    bypassSleepQuiet: boolean;
    alertStyle: ScheduledAlarmEvent['alertStyle'];
    snoozeMin: number;
    soundId: string;
    titleAr: string;
    bodyAr: string;
    deepLinkUrl: string;
    onlyIfUnlogged: boolean;
    targetDevices: AlarmTargetDevices;
    maxSnoozes: number | null;
    followUpCheckMin: number | null;
  }) => {
    const resolved = resolveTriggerAgainstQuietWindows({
      triggerInstantMs: candidate.originalTriggerInstantMs,
      windowEndInstantMs: candidate.windowEndInstantMs,
      respectPrayerQuiet: candidate.respectPrayerQuiet,
      bypassSleepQuiet: candidate.bypassSleepQuiet,
      intervals: quietIntervals,
    });

    if (resolved.status !== 'scheduled') return;
    if (
      resolved.triggerInstantMs < nowMs ||
      resolved.triggerInstantMs > horizonEndMs
    ) {
      return;
    }
    if (alarmMap.has(candidate.alarmKey)) return;

    alarmMap.set(candidate.alarmKey, {
      alarmKey: candidate.alarmKey,
      source: candidate.source,
      ruleId: candidate.ruleId,
      periodId: candidate.periodId,
      periodKey: candidate.periodId
        ? makePeriodKey(candidate.islamicDate, candidate.periodId)
        : candidate.source === 'nightly_digest'
          ? makePeriodKey(candidate.islamicDate, '__nightly_digest__')
          : null,
      islamicDate: candidate.islamicDate,
      triggerInstantMs: resolved.triggerInstantMs,
      originalTriggerInstantMs: resolved.originalTriggerInstantMs,
      deferredByQuiet: resolved.deferredByQuiet,
      deferredReason: resolved.deferredReason,
      windowEndInstantMs: candidate.windowEndInstantMs,
      alertStyle: candidate.alertStyle,
      snoozeMin: candidate.snoozeMin,
      soundId: resolvePlayableSoundId(candidate.soundId, hasLocalCustomAudio),
      titleAr: candidate.titleAr,
      bodyAr: candidate.bodyAr,
      deepLinkUrl: candidate.deepLinkUrl,
      onlyIfUnlogged: candidate.onlyIfUnlogged,
      targetDevices: candidate.targetDevices,
      maxSnoozes: candidate.maxSnoozes,
      followUpCheckMin:
        candidate.alertStyle === 'alarm' ? candidate.followUpCheckMin : null,
    });
  };

  const mutablePeriods = [...periods];

  for (
    let anchorDate = firstAnchorDate;
    anchorDate <= lastAnchorDate;
    anchorDate = addDaysIso(anchorDate, 1)
  ) {
    const weekday = getIsoDayOfWeek(anchorDate);
    const prayerTimes = computePrayerTimesForDay(anchorDate, settings);
    const dayWindows = resolvePeriodWindowsForDay(
      anchorDate,
      mutablePeriods,
      settings,
      nowMs,
    );
    const windowByPeriodId = new Map<string, ResolvedPeriodWindow>(
      dayWindows.map((w) => [w.periodId, w]),
    );

    // 1. Custom Alarm Rules (`prayer`, `period`, `fixed_time`)
    for (const rule of enabledRules) {
      if (!rule.days_of_week.includes(weekday)) continue;

      if (rule.anchor_type === 'prayer' && rule.prayer_anchor) {
        const key = PRAYER_ANCHOR_TO_KEY[rule.prayer_anchor];
        const anchorInstantMs = prayerTimes[key];
        const triggerMs = anchorInstantMs + rule.offset_min * MS_PER_MINUTE;
        const islamicDate = resolveIslamicDate(anchorInstantMs, settings);

        pushCandidate({
          alarmKey: `custom:${rule.id}:${anchorDate}`,
          source: 'custom_rule',
          ruleId: rule.id,
          periodId: null,
          islamicDate,
          originalTriggerInstantMs: triggerMs,
          windowEndInstantMs: null,
          respectPrayerQuiet: rule.respect_prayer_quiet,
          bypassSleepQuiet: rule.bypass_sleep_quiet,
          alertStyle: rule.alert_style,
          snoozeMin: rule.snooze_min,
          soundId: rule.sound_id,
          titleAr: rule.title,
          bodyAr: `منبّه مرتبط بوقت ${PRAYER_ANCHOR_LABEL_AR[rule.prayer_anchor]}`,
          deepLinkUrl: `/?view=now&date=${islamicDate}`,
          onlyIfUnlogged: false,
          targetDevices: rule.target_devices ?? 'all',
          maxSnoozes:
            rule.max_snoozes === undefined
              ? DEFAULT_ALARM_MAX_SNOOZES
              : rule.max_snoozes,
          followUpCheckMin:
            rule.alert_style === 'alarm' ? (rule.follow_up_check_min ?? null) : null,
        });
      } else if (
        rule.anchor_type === 'period' &&
        rule.period_id &&
        rule.period_edge
      ) {
        const win = windowByPeriodId.get(rule.period_id);
        if (!win || !isPeriodActiveOnDate(win.period, win.islamicDate)) continue;

        if (rule.only_if_unlogged) {
          const hasUnlogged = hasUnloggedItemForDueWindow({
            window: win,
            windowsForDate: windowByPeriodId,
            periods,
            periodsById,
            actions,
            logsByKey,
            settings,
          });
          if (!hasUnlogged) continue;
        }

        const edgeMs =
          rule.period_edge === 'start' ? win.startInstant : win.endInstant;
        pushCandidate({
          alarmKey: `custom:${rule.id}:${win.islamicDate}`,
          source: 'custom_rule',
          ruleId: rule.id,
          periodId: win.periodId,
          islamicDate: win.islamicDate,
          originalTriggerInstantMs: edgeMs + rule.offset_min * MS_PER_MINUTE,
          windowEndInstantMs: win.endInstant,
          respectPrayerQuiet: rule.respect_prayer_quiet,
          bypassSleepQuiet: rule.bypass_sleep_quiet,
          alertStyle: rule.alert_style,
          snoozeMin: rule.snooze_min,
          soundId: rule.sound_id,
          titleAr: rule.title,
          bodyAr: `فترة ${win.period.title}`,
          deepLinkUrl: `/?view=now&date=${win.islamicDate}&period=${win.periodId}`,
          onlyIfUnlogged: rule.only_if_unlogged,
          targetDevices: rule.target_devices ?? 'all',
          maxSnoozes:
            rule.max_snoozes === undefined
              ? DEFAULT_ALARM_MAX_SNOOZES
              : rule.max_snoozes,
          followUpCheckMin:
            rule.alert_style === 'alarm' ? (rule.follow_up_check_min ?? null) : null,
        });
      } else if (rule.anchor_type === 'fixed_time' && rule.fixed_hhmm) {
        const triggerMs = zonedWallClockToUtc(
          anchorDate,
          rule.fixed_hhmm,
          settings.iana_timezone,
        );
        const islamicDate = resolveIslamicDate(triggerMs, settings);

        pushCandidate({
          alarmKey: `custom:${rule.id}:${anchorDate}`,
          source: 'custom_rule',
          ruleId: rule.id,
          periodId: null,
          islamicDate,
          originalTriggerInstantMs: triggerMs,
          windowEndInstantMs: null,
          respectPrayerQuiet: rule.respect_prayer_quiet,
          bypassSleepQuiet: rule.bypass_sleep_quiet,
          alertStyle: rule.alert_style,
          snoozeMin: rule.snooze_min,
          soundId: rule.sound_id,
          titleAr: rule.title,
          bodyAr: `تذكير مجدول الساعة ${rule.fixed_hhmm}`,
          deepLinkUrl: `/?view=now&date=${islamicDate}`,
          onlyIfUnlogged: false,
          targetDevices: rule.target_devices ?? 'all',
          maxSnoozes:
            rule.max_snoozes === undefined
              ? DEFAULT_ALARM_MAX_SNOOZES
              : rule.max_snoozes,
          followUpCheckMin:
            rule.alert_style === 'alarm' ? (rule.follow_up_check_min ?? null) : null,
        });
      }
    }

    // 2. Legacy Period Reminders (auto-suppressed ONLY on weekdays covered by custom period rules)
    if (includeLegacyPeriodReminders) {
      for (const win of dayWindows) {
        if (periodsWithCustomRulesByDay.get(win.periodId)?.has(weekday)) continue;
        if (!isPeriodActiveOnDate(win.period, win.islamicDate)) continue;

        const triggerMs = resolvePeriodReminderTriggerInstant(win);
        if (triggerMs === null) continue;

        const hasUnlogged = hasUnloggedItemForDueWindow({
          window: win,
          windowsForDate: windowByPeriodId,
          periods,
          periodsById,
          actions,
          logsByKey,
          settings,
        });
        if (!hasUnlogged) continue;

        const bodyAr =
          win.period.ntfy_mode === 'pre_expiry'
            ? `تبقى ${win.period.ntfy_offset_min} دقيقة على انتهاء فترة ${win.period.title}`
            : `بدأت فترة ${win.period.title} — راجع أعمالك`;

        pushCandidate({
          alarmKey: `period_legacy:${win.periodId}:${win.islamicDate}`,
          source: 'period_legacy',
          ruleId: null,
          periodId: win.periodId,
          islamicDate: win.islamicDate,
          originalTriggerInstantMs: triggerMs,
          windowEndInstantMs: win.endInstant,
          respectPrayerQuiet: true,
          bypassSleepQuiet: false,
          alertStyle: 'gentle',
          snoozeMin: 5,
          soundId: DEFAULT_ALARM_SOUND_ID,
          titleAr: `تذكير: ${win.period.title}`,
          bodyAr,
          deepLinkUrl: `/?view=now&date=${win.islamicDate}&period=${win.periodId}`,
          onlyIfUnlogged: true,
          targetDevices: 'all',
          maxSnoozes: DEFAULT_ALARM_MAX_SNOOZES,
          followUpCheckMin: null,
        });
      }
    }

    // 3. Nightly Digest (exact parity with server cron for <= todayIslamicDate; unlogged check for future days)
    const digest = resolveNightlyDigestWindow(anchorDate, settings);
    if (digest) {
      let digestBody: string | null = null;
      let digestUrl: string | null = null;

      if (anchorDate <= todayIslamicDate) {
        const evaluated = buildNightlyDigestNotificationDomain({
          actions,
          periods,
          targetVersions,
          logs: dailyLogs,
          settings,
          todayIslamicDate: anchorDate,
          nowMs: Math.max(nowMs, digest.digestInstant),
        });
        if (evaluated) {
          digestBody = evaluated.body;
          digestUrl = evaluated.relativeUrl;
        }
      } else if (
        hasAnyUnloggedActiveActionForDay({
          islamicDate: anchorDate,
          periodsById,
          actions,
          logsByKey,
        })
      ) {
        digestBody = 'راجع أعمال اليوم والأعمال المعلّقة قبل إغلاق اليوم';
        digestUrl = `/?view=now&period=__daily_wrapup__&date=${encodeURIComponent(anchorDate)}`;
      }

      if (digestBody && digestUrl) {
        pushCandidate({
          alarmKey: `nightly_digest:global:${anchorDate}`,
          source: 'nightly_digest',
          ruleId: null,
          periodId: null,
          islamicDate: anchorDate,
          originalTriggerInstantMs: digest.digestInstant,
          windowEndInstantMs: digest.dayEndInstant,
          respectPrayerQuiet: true,
          bypassSleepQuiet: false,
          alertStyle: 'gentle',
          snoozeMin: 5,
          soundId: DEFAULT_ALARM_SOUND_ID,
          titleAr: 'مراجعة المحاسبة المسائية',
          bodyAr: digestBody,
          deepLinkUrl: digestUrl,
          onlyIfUnlogged: true,
          targetDevices: 'all',
          maxSnoozes: DEFAULT_ALARM_MAX_SNOOZES,
          followUpCheckMin: null,
        });
      }
    }
  }

  const alarms = Array.from(alarmMap.values())
    .sort((a, b) => {
      if (a.triggerInstantMs !== b.triggerInstantMs) {
        return a.triggerInstantMs - b.triggerInstantMs;
      }
      return a.alarmKey.localeCompare(b.alarmKey);
    })
    .slice(0, clampedMaxAlarms);

  const widgetSnapshot = buildWidgetSnapshot({
    nowMs,
    todayIslamicDate,
    settings,
    periods,
    actions,
    targetVersions,
    dailyLogs,
    logsByKey,
  });

  return {
    version: 1,
    generatedAtMs: nowMs,
    horizonDays: clampedHorizonDays,
    ianaTimezone: settings.iana_timezone,
    rolloverMode: settings.rollover_mode,
    workspaceEpoch: settings.workspace_epoch,
    alarms,
    widgetSnapshot,
  };
}

/**
 * Slices a rolling window of upcoming alarms from a full `NativeSchedulerSnapshot`
 * (default: next 3 days, max 150 alarms) so Android `AlarmManager` stays comfortably
 * below its 500-alarm per-UID ceiling while `WorkManager`/mutations replenish it.
 */
export function sliceRollingAlarmWindow(
  snapshot: NativeSchedulerSnapshot,
  rollingDays: number = 3,
  maxCount: number = 150,
): ScheduledAlarmEvent[] {
  const days = Math.max(1, Math.min(30, Math.floor(rollingDays)));
  const limit = Math.max(1, Math.min(450, Math.floor(maxCount)));
  const cutoffMs = snapshot.generatedAtMs + days * MS_PER_DAY;
  return snapshot.alarms
    .filter(
      (a) =>
        a.triggerInstantMs >= snapshot.generatedAtMs &&
        a.triggerInstantMs <= cutoffMs,
    )
    .slice(0, limit);
}
