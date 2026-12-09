import {
  resolveIslamicDayEndInstant,
  resolvePeriodWindowsForDay,
  type PrayerSettingsInput,
  type ResolvedPeriodWindow,
} from '../prayer-engine';
import type { Action, Period } from '../types';
import {
  getActionBoundPeriodIds,
  isPeriodActiveOnDate,
} from './lifecycle-availability';
import type { WindowLookupCache } from './lifecycle-types';

export function buildWindowLookupForDate(
  isoDate: string,
  periods: readonly Period[],
  settings: PrayerSettingsInput,
  now: Date | number,
  cache?: WindowLookupCache,
): Map<string, ResolvedPeriodWindow> {
  const existing = cache?.get(isoDate);
  if (existing) return existing;

  const resolved = resolvePeriodWindowsForDay(
    isoDate,
    [...periods],
    settings,
    now,
    { includeInactive: true },
  );
  const byPeriodId = new Map<string, ResolvedPeriodWindow>();
  for (const w of resolved) {
    byPeriodId.set(w.periodId, w);
  }
  cache?.set(isoDate, byPeriodId);
  return byPeriodId;
}

export function getGoverningWindowForAction(
  action: Pick<Action, 'period_id' | 'bound_time_period_id' | 'bound_time_period_ids'>,
  logDate: string,
  periodsById: ReadonlyMap<string, Period>,
  periods: readonly Period[],
  settings: PrayerSettingsInput,
  now: Date | number,
  cache?: WindowLookupCache,
): ResolvedPeriodWindow | null {
  const mainPeriod = periodsById.get(action.period_id);
  const dateWindows = buildWindowLookupForDate(
    logDate,
    periods,
    settings,
    now,
    cache,
  );

  if (mainPeriod?.side === 'TIME_BOUND') {
    return dateWindows.get(mainPeriod.id) ?? null;
  }

  const boundIds = getActionBoundPeriodIds(action);
  if (boundIds.length === 0) return null;

  let latestWindow: ResolvedPeriodWindow | null = null;
  for (const pid of boundIds) {
    const bound = periodsById.get(pid);
    if (
      !bound ||
      bound.side !== 'TIME_BOUND' ||
      !isPeriodActiveOnDate(bound, logDate)
    ) {
      continue;
    }
    const w = dateWindows.get(bound.id);
    if (!w) continue;
    if (!latestWindow || w.endInstant > latestWindow.endInstant) {
      latestWindow = w;
    }
  }
  return latestWindow;
}

/**
 * Day-1 Grace Cutoff (`NEW-02`):
 * If `logDate === action.active_from` and the action has a valid `created_at`
 * timestamp (or an explicit `graceCutoffMs` is passed), windows that already
 * closed before the user created the action/account are NOT treated as expired.
 */
function resolveDay1GraceCutoffMs(
  action: Pick<Action, 'active_from' | 'created_at'>,
  logDate: string,
  explicitGraceCutoffMs?: number | null,
): number | null {
  if (action.active_from && logDate !== action.active_from) {
    return null;
  }
  if (
    typeof explicitGraceCutoffMs === 'number' &&
    Number.isFinite(explicitGraceCutoffMs)
  ) {
    return explicitGraceCutoffMs;
  }
  if (typeof action.created_at === 'string' && action.created_at.length > 0) {
    const parsed = Date.parse(action.created_at);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

export function isActionCellExpired(
  action: Pick<
    Action,
    'period_id' | 'bound_time_period_id' | 'bound_time_period_ids'
  > &
    Partial<Pick<Action, 'active_from' | 'created_at'>>,
  logDate: string,
  periodsById: ReadonlyMap<string, Period>,
  periods: readonly Period[],
  settings: PrayerSettingsInput,
  now: Date | number,
  cache?: WindowLookupCache,
  graceCutoffMs?: number | null,
): boolean {
  const nowMs = typeof now === 'number' ? now : now.getTime();
  const window = getGoverningWindowForAction(
    action,
    logDate,
    periodsById,
    periods,
    settings,
    nowMs,
    cache,
  );
  const windowEnd = window
    ? window.endInstant
    : resolveIslamicDayEndInstant(logDate, settings);

  if (nowMs < windowEnd) {
    return false;
  }

  // Day-1 Grace: never shame a newly created deed/account for windows that closed before creation
  if (action.active_from) {
    const cutoff = resolveDay1GraceCutoffMs(
      { active_from: action.active_from, created_at: action.created_at },
      logDate,
      graceCutoffMs,
    );
    if (cutoff !== null && windowEnd <= cutoff) {
      return false;
    }
  }

  return true;
}
