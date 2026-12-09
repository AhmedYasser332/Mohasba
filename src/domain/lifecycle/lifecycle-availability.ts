import {
  addDaysIso,
  getIsoDayOfWeek,
  type ResolvedPeriodWindow,
} from '../prayer-engine';
import type {
  Action,
  DailyLog,
  DisabledDaysScheduleEntry,
  EffectiveCellState,
  Period,
} from '../types';
import type { CellAvailability } from './lifecycle-types';

export function isActionActiveOnDate(
  action: Pick<Action, 'active_from' | 'archived_at'>,
  logDate: string,
): boolean {
  if (logDate < action.active_from) return false;
  if (action.archived_at !== null && logDate > action.archived_at) return false;
  return true;
}

export function isPeriodActiveOnDate(
  period: Pick<Period, 'active_from' | 'archived_at'>,
  logDate: string,
): boolean {
  if (logDate < period.active_from) return false;
  if (period.archived_at !== null && logDate > period.archived_at) return false;
  return true;
}

export function isActionArchivedOnDate(
  action: Pick<Action, 'archived_at'>,
  logDate: string,
): boolean {
  return action.archived_at !== null && logDate > action.archived_at;
}

export function isPeriodArchivedOnDate(
  period: Pick<Period, 'archived_at'>,
  logDate: string,
): boolean {
  return period.archived_at !== null && logDate > period.archived_at;
}

export function getActionBoundPeriodIds(
  action: Pick<Action, 'bound_time_period_id' | 'bound_time_period_ids'>,
): string[] {
  const raw =
    Array.isArray(action.bound_time_period_ids) &&
    action.bound_time_period_ids.length > 0
      ? action.bound_time_period_ids
      : action.bound_time_period_id
        ? [action.bound_time_period_id]
        : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of raw) {
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function normalizeDisabledDaysList(days: readonly number[]): number[] {
  return Array.from(
    new Set(
      days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
    ),
  ).sort((a, b) => a - b);
}

/**
 * Resolves the effective disabled weekdays for `action` on `logDate`.
 * - If `disabled_days_schedule` is empty/absent, falls back to `default_disabled_days`.
 * - Otherwise picks the latest schedule entry whose `effective_from <= logDate`.
 * - Dates strictly earlier than every schedule entry return `[]` (no retroactive disabling).
 */
export function resolveDisabledDaysForDate(
  action: Pick<Action, 'default_disabled_days' | 'disabled_days_schedule'>,
  logDate: string,
): number[] {
  const schedule = action.disabled_days_schedule;
  if (!schedule || schedule.length === 0) {
    return action.default_disabled_days;
  }

  let best: DisabledDaysScheduleEntry | null = null;
  for (const entry of schedule) {
    if (entry.effective_from <= logDate) {
      if (!best || entry.effective_from > best.effective_from) {
        best = entry;
      }
    }
  }
  return best ? best.disabled_days : [];
}

/**
 * Computes the next `default_disabled_days` and `disabled_days_schedule` when a user edits
 * an action's default disabled days with an optional effective start date.
 */
export function applyDisabledDaysScheduleUpdate(params: {
  currentDefaultDisabledDays: readonly number[];
  currentSchedule?: readonly DisabledDaysScheduleEntry[];
  nextDisabledDays: readonly number[];
  effectiveFrom: string;
  applyFromStart?: boolean;
}): {
  default_disabled_days: number[];
  disabled_days_schedule: DisabledDaysScheduleEntry[];
} {
  const nextDays = normalizeDisabledDaysList(params.nextDisabledDays);
  if (params.applyFromStart) {
    return {
      default_disabled_days: nextDays,
      disabled_days_schedule: [],
    };
  }

  const byDate = new Map<string, number[]>();
  const existingSchedule = params.currentSchedule ?? [];
  if (existingSchedule.length > 0) {
    for (const entry of existingSchedule) {
      byDate.set(
        entry.effective_from,
        normalizeDisabledDaysList(entry.disabled_days),
      );
    }
  } else {
    const legacyDays = normalizeDisabledDaysList(
      params.currentDefaultDisabledDays,
    );
    if (legacyDays.length > 0 && params.effectiveFrom > '1970-01-01') {
      byDate.set('1970-01-01', legacyDays);
    }
  }

  byDate.set(params.effectiveFrom, nextDays);

  const sortedSchedule: DisabledDaysScheduleEntry[] = Array.from(
    byDate.entries(),
  )
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([effective_from, disabled_days]) => ({
      effective_from,
      disabled_days,
    }));

  const latest = sortedSchedule[sortedSchedule.length - 1];
  return {
    default_disabled_days: latest ? latest.disabled_days : nextDays,
    disabled_days_schedule: sortedSchedule,
  };
}

/**
 * Resolves the single active TIME_BOUND period where a DAILY_GROUP action with one or more
 * bound periods should be displayed on `dateIso` (zero duplication across periods).
 */
export function resolveActionEffectiveBoundPeriodId(params: {
  action: Pick<Action, 'period_id' | 'bound_time_period_id' | 'bound_time_period_ids'>;
  activeTimePeriods: readonly Period[];
  windowLookup?: ReadonlyMap<string, ResolvedPeriodWindow>;
  liveOpenPeriodIds?: ReadonlySet<string>;
  log?: Pick<DailyLog, 'status' | 'client_updated_at'> | null;
  isToday: boolean;
  isPastDay: boolean;
  nowMs: number;
}): string | null {
  const {
    action,
    activeTimePeriods,
    windowLookup,
    liveOpenPeriodIds,
    log,
    isToday,
    isPastDay,
    nowMs,
  } = params;

  const rawBoundIds = getActionBoundPeriodIds(action);
  if (rawBoundIds.length === 0) return null;

  const boundSet = new Set(rawBoundIds);
  const orderedBoundIds = activeTimePeriods
    .filter((p) => p.side === 'TIME_BOUND' && boundSet.has(p.id))
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((p) => p.id);

  if (orderedBoundIds.length === 0) return null;
  if (orderedBoundIds.length === 1) return orderedBoundIds[0]!;

  const pickLatestEndBoundId = (): string => {
    let bestId = orderedBoundIds[orderedBoundIds.length - 1]!;
    if (!windowLookup) return bestId;
    let latestEnd = -Infinity;
    for (const pid of orderedBoundIds) {
      const w = windowLookup.get(pid);
      if (w && w.endInstant >= latestEnd) {
        latestEnd = w.endInstant;
        bestId = pid;
      }
    }
    return bestId;
  };

  const pickLatestStartedBy = (refMs: number): string | null => {
    if (!windowLookup) return null;
    let bestId: string | null = null;
    let latestStart = -Infinity;
    for (const pid of orderedBoundIds) {
      const w = windowLookup.get(pid);
      if (w && w.startInstant <= refMs && w.startInstant >= latestStart) {
        latestStart = w.startInstant;
        bestId = pid;
      }
    }
    return bestId;
  };

  const pickBestOpenBoundId = (candidateIds: readonly string[]): string | null => {
    if (candidateIds.length === 0) return null;
    if (candidateIds.length === 1) return candidateIds[0]!;
    // When multiple bound periods are simultaneously open (e.g., العصر+المساء or العشاء+الليل),
    // prefer the latest-ending open bound period (tie-breaking by later sort_order) so
    // logged/unlogged NowView rendering, planPeriodDone, and ntfy-dispatcher agree (UX-P2-01).
    let bestId = candidateIds[candidateIds.length - 1]!;
    if (windowLookup) {
      let latestEnd = -Infinity;
      for (const pid of candidateIds) {
        const w = windowLookup.get(pid);
        if (w && w.endInstant >= latestEnd) {
          latestEnd = w.endInstant;
          bestId = pid;
        }
      }
    }
    return bestId;
  };

  const isLogged = log?.status != null;
  if (isLogged) {
    const loggedAtMs = log?.client_updated_at
      ? Date.parse(log.client_updated_at)
      : Number.NaN;
    if (Number.isFinite(loggedAtMs) && windowLookup) {
      const matchingWindows = orderedBoundIds.filter((pid) => {
        const w = windowLookup.get(pid);
        return Boolean(
          w && loggedAtMs >= w.startInstant && loggedAtMs < w.endInstant,
        );
      });
      const bestLoggedWindow = pickBestOpenBoundId(matchingWindows);
      if (bestLoggedWindow) return bestLoggedWindow;
      // Logged outside all bound windows: anchor to the latest bound period started by loggedAtMs
      // (never nowMs) so an already-logged item never teleports forward when later periods open.
      const lastStartedAtLog = pickLatestStartedBy(loggedAtMs);
      if (lastStartedAtLog) return lastStartedAtLog;
      return orderedBoundIds[0]!;
    }
    if (isToday) {
      if (liveOpenPeriodIds) {
        const openMatches = orderedBoundIds.filter((pid) =>
          liveOpenPeriodIds.has(pid),
        );
        const bestOpen = pickBestOpenBoundId(openMatches);
        if (bestOpen) return bestOpen;
      }
      return orderedBoundIds[0]!;
    }
    return pickLatestEndBoundId();
  }

  if (isToday) {
    if (liveOpenPeriodIds) {
      const openMatches = orderedBoundIds.filter((pid) =>
        liveOpenPeriodIds.has(pid),
      );
      const bestOpen = pickBestOpenBoundId(openMatches);
      if (bestOpen) return bestOpen;
    }
    if (windowLookup) {
      const openByTime = orderedBoundIds.filter((pid) => {
        const w = windowLookup.get(pid);
        return Boolean(w && nowMs >= w.startInstant && nowMs < w.endInstant);
      });
      const bestByTime = pickBestOpenBoundId(openByTime);
      if (bestByTime) return bestByTime;

      const lastPassed = pickLatestStartedBy(nowMs);
      if (lastPassed) return lastPassed;
    }
    return orderedBoundIds[0]!;
  }

  if (isPastDay) {
    return pickLatestEndBoundId();
  }

  return orderedBoundIds[0]!;
}

export function resolveCellAvailability(
  action: Pick<
    Action,
    'active_from' | 'archived_at' | 'default_disabled_days' | 'disabled_days_schedule'
  >,
  log: Pick<DailyLog, 'availability_override'> | null | undefined,
  logDate: string,
  parentPeriod?: Pick<Period, 'active_from' | 'archived_at'> | null,
): CellAvailability {
  if (
    !isActionActiveOnDate(action, logDate) ||
    (parentPeriod != null && !isPeriodActiveOnDate(parentPeriod, logDate))
  ) {
    return { isActive: false, isEnabled: false, reason: 'inactive' };
  }

  if (log?.availability_override === 'ENABLED') {
    return { isActive: true, isEnabled: true, reason: 'override_enabled' };
  }
  if (log?.availability_override === 'DISABLED') {
    return { isActive: true, isEnabled: false, reason: 'override_disabled' };
  }

  const weekday = getIsoDayOfWeek(logDate);
  const effectiveDisabledDays = resolveDisabledDaysForDate(action, logDate);
  if (effectiveDisabledDays.includes(weekday)) {
    return { isActive: true, isEnabled: false, reason: 'default_disabled' };
  }
  return { isActive: true, isEnabled: true, reason: 'default_enabled' };
}

export function getEffectiveCellState(
  action: Pick<
    Action,
    'active_from' | 'archived_at' | 'default_disabled_days' | 'disabled_days_schedule'
  >,
  log: Pick<DailyLog, 'availability_override' | 'status'> | null | undefined,
  logDate: string,
  isExpired: boolean,
  parentPeriod?: Pick<Period, 'active_from' | 'archived_at'> | null,
): EffectiveCellState {
  const availability = resolveCellAvailability(
    action,
    log,
    logDate,
    parentPeriod,
  );
  if (!availability.isActive) return 'INACTIVE';
  if (!availability.isEnabled) return 'DISABLED';
  if (log?.status) return log.status;
  return isExpired ? 'UNLOGGED_EXPIRED' : 'PENDING';
}

/**
 * Computes a history-safe `archived_at` date that preserves past logs while hiding
 * the entity from `todayIso` onward whenever `activeFrom < todayIso`, and always
 * honors SQL `CHECK (archived_at IS NULL OR archived_at >= active_from)`.
 */
export function computeHistorySafeArchiveDate(
  activeFrom: string,
  todayIso: string,
): string {
  if (activeFrom < todayIso) {
    const prevDay = addDaysIso(todayIso, -1);
    return prevDay >= activeFrom ? prevDay : activeFrom;
  }
  return activeFrom;
}
