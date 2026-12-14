import { isPeriodActiveOnDate } from '../lifecycle';
import {
  addDaysIso,
  resolveIslamicDate,
  resolvePeriodWindowsForDay,
  type ResolvedPeriodWindow,
} from '../prayer-engine';
import { resolveNightlyDigestWindow } from '../reminders';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '../types';
import type { TrayPeriodWindowSummary } from './alarm-types';
import {
  buildNightlyDigestNotificationDomain,
  hasUnloggedItemForDueWindow,
} from './reminder-eligibility';

/**
 * Single source of truth for explicit positive `completedPeriodKeys` (`"${islamicDate}:${periodId}"`
 * plus `"${islamicDate}:__nightly_digest__"`) sent to native offline schedulers so snoozes,
 * follow-ups, and active ringing `onlyIfUnlogged` alarms are suppressed ONLY when a period
 * (or nightly digest) is genuinely complete — never deleting future or pre-hydration alarms on absence.
 */
export function computeCompletedPeriodKeys(params: {
  nowMs: number;
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  dailyLogs: readonly DailyLog[];
}): string[] {
  const { nowMs, settings, periods, actions, targetVersions, dailyLogs } = params;
  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  const yesterdayIslamicDate = addDaysIso(todayIslamicDate, -1);
  const datesToCheck = [yesterdayIslamicDate, todayIslamicDate];

  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const logsByKey = new Map(
    dailyLogs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
  );
  const mutablePeriods = [...periods];
  const completedKeys = new Set<string>();

  for (const islamicDate of datesToCheck) {
    const dayWindows = resolvePeriodWindowsForDay(
      islamicDate,
      mutablePeriods,
      settings,
      nowMs,
    );
    const windowByPeriodId = new Map<string, ResolvedPeriodWindow>(
      dayWindows.map((w) => [w.periodId, w]),
    );

    for (const win of dayWindows) {
      if (!isPeriodActiveOnDate(win.period, win.islamicDate)) continue;
      const hasUnlogged = hasUnloggedItemForDueWindow({
        window: win,
        windowsForDate: windowByPeriodId,
        periods,
        periodsById,
        actions,
        logsByKey,
        settings,
      });
      if (!hasUnlogged) {
        completedKeys.add(`${win.islamicDate}:${win.periodId}`);
      }
    }

    const digest = resolveNightlyDigestWindow(islamicDate, settings);
    const digestEvalNowMs = digest ? Math.max(nowMs, digest.digestInstant) : nowMs;
    const digestNeeded = buildNightlyDigestNotificationDomain({
      actions,
      periods,
      targetVersions,
      logs: dailyLogs,
      settings,
      todayIslamicDate: islamicDate,
      nowMs: digestEvalNowMs,
    });
    if (digestNeeded === null) {
      completedKeys.add(`${islamicDate}:__nightly_digest__`);
    }
  }

  return Array.from(completedKeys).sort();
}

/**
 * Computes sorted `TIME_BOUND` period windows covering yesterday (for cross-midnight
 * windows active under `MIDNIGHT` rollover) through `horizonDays` ahead (default 7 days)
 * so native System Tray menus refresh the active period label across prayer boundaries
 * even when the main WebView stays hidden for days offline.
 */
export function computeTrayPeriodWindows(params: {
  nowMs: number;
  horizonDays?: number;
  settings: AppSettings;
  periods: readonly Period[];
}): TrayPeriodWindowSummary[] {
  const { nowMs, horizonDays = 7, settings, periods } = params;
  const clampedDays = Math.max(1, Math.min(14, Math.floor(horizonDays)));
  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  const mutablePeriods = [...periods];
  const seen = new Set<string>();
  const out: TrayPeriodWindowSummary[] = [];

  for (let offset = -1; offset <= clampedDays; offset += 1) {
    const islamicDate = addDaysIso(todayIslamicDate, offset);
    const dayWindows = resolvePeriodWindowsForDay(
      islamicDate,
      mutablePeriods,
      settings,
      nowMs,
    );
    for (const win of dayWindows) {
      if (!isPeriodActiveOnDate(win.period, win.islamicDate)) continue;
      if (win.endInstant <= nowMs) continue;
      const key = `${win.islamicDate}:${win.periodId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        periodId: win.periodId,
        title: win.period.title,
        islamicDate: win.islamicDate,
        startInstantMs: win.startInstant,
        endInstantMs: win.endInstant,
      });
    }
  }

  out.sort((a, b) => a.startInstantMs - b.startInstantMs);
  return out;
}
