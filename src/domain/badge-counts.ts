import {
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveActionEffectiveBoundPeriodId,
  resolveCellAvailability,
} from './lifecycle';
import {
  resolveActiveWindow,
  type PrayerSettingsInput,
} from './prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
} from './types';

/**
 * Shared pure domain computation for both client PWA badge and server Web Push badgeCount.
 * Evaluates today's remaining count and the live primary window's remaining count independently
 * so cross-midnight windows under MIDNIGHT rollover count the active window's own date accurately.
 */
export function computeRemainingCountsForBadge(params: {
  nowMs: number;
  todayIslamicDate: string;
  settings: PrayerSettingsInput;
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

  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const primaryDate = primaryWindow?.islamicDate ?? todayIslamicDate;

  const primaryTimePeriods = periods
    .filter(
      (p) =>
        p.side === 'TIME_BOUND' && isPeriodActiveOnDate(p, primaryDate),
    )
    .sort((a, b) => a.sort_order - b.sort_order);

  const windowLookup = new Map(
    windows3Day
      .filter((w) => w.islamicDate === primaryDate)
      .map((w) => [w.periodId, w]),
  );
  const liveOpenPeriodIds = new Set(activeWindows.map((w) => w.periodId));

  let todayTotalRemaining = 0;
  let activePeriodRemaining = 0;

  for (const action of actions) {
    const parentPeriod = periodsById.get(action.period_id);
    if (!parentPeriod) continue;

    // 1. Today's remaining count
    if (
      isActionActiveOnDate(action, todayIslamicDate) &&
      isPeriodActiveOnDate(parentPeriod, todayIslamicDate)
    ) {
      const todayLog =
        logsByKey.get(makeCellKey(action.id, todayIslamicDate)) ?? null;
      const todayAvail = resolveCellAvailability(
        action,
        todayLog,
        todayIslamicDate,
      );
      if (todayAvail.isActive && todayAvail.isEnabled && todayLog?.status == null) {
        todayTotalRemaining += 1;
      }
    }

    // 2. Primary active window's remaining count (may belong to yesterday under MIDNIGHT rollover)
    if (primaryWindow) {
      if (
        !isActionActiveOnDate(action, primaryDate) ||
        !isPeriodActiveOnDate(parentPeriod, primaryDate)
      ) {
        continue;
      }
      const windowLog =
        logsByKey.get(makeCellKey(action.id, primaryDate)) ?? null;
      if (windowLog?.status != null) continue;

      const windowAvail = resolveCellAvailability(action, windowLog, primaryDate);
      if (!windowAvail.isActive || !windowAvail.isEnabled) continue;

      let belongsToPrimary = action.period_id === primaryWindow.periodId;
      if (!belongsToPrimary) {
        const boundPeriodId = resolveActionEffectiveBoundPeriodId({
          action,
          activeTimePeriods: primaryTimePeriods,
          windowLookup,
          liveOpenPeriodIds,
          log: windowLog,
          isToday: primaryDate === todayIslamicDate,
          isPastDay: primaryDate < todayIslamicDate,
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
