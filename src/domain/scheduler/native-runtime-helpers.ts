import {
  getActionBoundPeriodIds,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '../lifecycle';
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

export type NeutralTrayStatusKind = 'locked' | 'idle' | 'complete' | 'pending';

export interface NeutralTrayState {
  state: NeutralTrayStatusKind;
  unloggedCount: number;
  periodEndMs: number | null;
}

const NEUTRAL_TRAY_BASE = 'جدول المحاسبة';

/**
 * Computes strictly neutral, anti-riyaa System Tray state from today's live Islamic date.
 * Contains ZERO action titles, ZERO period names, and ZERO personal notes.
 */
export function computeNeutralTrayState(params: {
  authUnlocked: boolean;
  periods: readonly Period[];
  actions: readonly Action[];
  dailyLogs: readonly DailyLog[];
  settings: AppSettings | null;
  nowMs: number;
}): NeutralTrayState {
  const { authUnlocked, periods, actions, dailyLogs, settings, nowMs } = params;
  if (!authUnlocked || !settings) {
    return { state: 'locked', unloggedCount: 0, periodEndMs: null };
  }

  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  const yesterdayIslamicDate = addDaysIso(todayIslamicDate, -1);
  const mutablePeriods = [...periods];
  // Check both yesterday and today so cross-midnight windows (e.g. Isha/Qiyam under
  // MIDNIGHT rollover between 00:00 and Fajr) stay live and accurate.
  const openWindows: ResolvedPeriodWindow[] = [];
  const seenOpenKeys = new Set<string>();
  for (const islamicDate of [yesterdayIslamicDate, todayIslamicDate]) {
    const dayWindows = resolvePeriodWindowsForDay(
      islamicDate,
      mutablePeriods,
      settings,
      nowMs,
    );
    for (const w of dayWindows) {
      if (
        w.startInstant <= nowMs &&
        w.endInstant > nowMs &&
        isPeriodActiveOnDate(w.period, w.islamicDate)
      ) {
        const key = `${w.islamicDate}:${w.periodId}`;
        if (!seenOpenKeys.has(key)) {
          seenOpenKeys.add(key);
          openWindows.push(w);
        }
      }
    }
  }
  if (openWindows.length === 0) {
    return { state: 'idle', unloggedCount: 0, periodEndMs: null };
  }

  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const logsByKey = new Map(
    dailyLogs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
  );
  const openWindowsByDate = new Map<string, Set<string>>();
  for (const w of openWindows) {
    let set = openWindowsByDate.get(w.islamicDate);
    if (!set) {
      set = new Set<string>();
      openWindowsByDate.set(w.islamicDate, set);
    }
    set.add(w.periodId);
  }

  const countedKeys = new Set<string>();
  let unloggedCount = 0;

  for (const [winDate, openWindowIds] of openWindowsByDate.entries()) {
    for (const action of actions) {
      const dedupeKey = `${winDate}:${action.id}`;
      if (countedKeys.has(dedupeKey)) continue;
      const parentPeriod = periodsById.get(action.period_id);
      if (!parentPeriod || !isPeriodActiveOnDate(parentPeriod, winDate)) {
        continue;
      }
      const belongs =
        openWindowIds.has(action.period_id) ||
        getActionBoundPeriodIds(action).some((id) => openWindowIds.has(id));
      if (!belongs) continue;
      if (!isActionActiveOnDate(action, winDate)) continue;

      const log = logsByKey.get(makeCellKey(action.id, winDate)) ?? null;
      if (log?.status != null) continue;

      const avail = resolveCellAvailability(action, log, winDate);
      if (!avail.isActive || !avail.isEnabled) continue;

      countedKeys.add(dedupeKey);
      unloggedCount += 1;
    }
  }

  let nearestEndMs = openWindows[0]!.endInstant;
  for (const w of openWindows) {
    if (w.endInstant < nearestEndMs) {
      nearestEndMs = w.endInstant;
    }
  }

  if (unloggedCount === 0) {
    return { state: 'complete', unloggedCount: 0, periodEndMs: nearestEndMs };
  }
  return {
    state: 'pending',
    unloggedCount,
    periodEndMs: nearestEndMs,
  };
}

/**
 * Formats a strictly neutral Arabic tray summary (`<= 80` chars) matching Rust's
 * `format_neutral_tray_label` 1:1 with zero deed or period titles.
 */
export function formatNeutralTraySummary(
  payload: NeutralTrayState,
  nowMs: number,
): string {
  if (payload.state === 'locked') {
    return NEUTRAL_TRAY_BASE;
  }
  if (payload.state === 'complete') {
    return payload.periodEndMs !== null && payload.periodEndMs > nowMs
      ? `${NEUTRAL_TRAY_BASE} — الفترة مكتملة`
      : `${NEUTRAL_TRAY_BASE} — جاهز`;
  }
  if (payload.state === 'idle') {
    return `${NEUTRAL_TRAY_BASE} — جاهز`;
  }
  if (payload.unloggedCount <= 0) {
    return payload.periodEndMs !== null && payload.periodEndMs > nowMs
      ? `${NEUTRAL_TRAY_BASE} — الفترة مكتملة`
      : `${NEUTRAL_TRAY_BASE} — جاهز`;
  }
  if (payload.periodEndMs !== null && payload.periodEndMs > nowMs) {
    const remMins = Math.max(1, Math.floor((payload.periodEndMs - nowMs) / 60_000));
    const timePart =
      remMins >= 60
        ? remMins % 60 === 0
          ? `${Math.floor(remMins / 60)} س`
          : `${Math.floor(remMins / 60)} س ${remMins % 60} د`
        : `${remMins} د`;
    return `${NEUTRAL_TRAY_BASE} — متبقي ${payload.unloggedCount} مهام · باقي ${timePart}`;
  }
  return `${NEUTRAL_TRAY_BASE} — جاهز`;
}
