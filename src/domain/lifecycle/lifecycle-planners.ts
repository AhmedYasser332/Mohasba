import type {
  PrayerSettingsInput,
  ResolvedPeriodWindow,
} from '../prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
} from '../types';
import {
  getActionBoundPeriodIds,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from './lifecycle-availability';
import { isActionCellExpired } from './lifecycle-expiration';
import type {
  PlannedCellMutation,
  WindowLookupCache,
} from './lifecycle-types';

function isEmptyEnabledCell(
  action: Action,
  log: DailyLog | undefined,
  logDate: string,
  periodsById?: ReadonlyMap<string, Period>,
): boolean {
  if (periodsById) {
    const period = periodsById.get(action.period_id);
    if (!period || !isPeriodActiveOnDate(period, logDate)) {
      return false;
    }
  }
  const availability = resolveCellAvailability(action, log, logDate);
  if (!availability.isActive || !availability.isEnabled) {
    return false;
  }
  return log?.status == null;
}

/**
 * Bulk Planner 1: `تم ما في المسجد`
 * Strictly marks `DONE` ONLY on `EMPTY` enabled cells belonging to a `TIME_BOUND` period
 * where `is_mosque_action === true` AND `supports_percentage === false`
 * (never Left-side `DAILY_GROUP` actions even if bound to the period, never `ملئ جدول المحاسبة`,
 * and never overwriting any existing status or `DISABLED` cell).
 */
export function planMosqueDone(params: {
  periodId: string;
  logDate: string;
  actions: readonly Action[];
  periods?: readonly Period[];
  logsByKey: ReadonlyMap<string, DailyLog>;
}): PlannedCellMutation[] {
  const { periodId, logDate, actions, periods, logsByKey } = params;
  const periodsById = periods
    ? new Map(periods.map((p) => [p.id, p]))
    : undefined;

  if (periodsById) {
    const period = periodsById.get(periodId);
    if (
      !period ||
      period.side !== 'TIME_BOUND' ||
      !isPeriodActiveOnDate(period, logDate)
    ) {
      return [];
    }
  }

  const planned: PlannedCellMutation[] = [];
  const sorted = [...actions].sort((a, b) => a.sort_order - b.sort_order);

  for (const action of sorted) {
    if (action.period_id !== periodId) continue;
    if (!action.is_mosque_action || action.supports_percentage) continue;

    const log = logsByKey.get(makeCellKey(action.id, logDate));
    if (!isEmptyEnabledCell(action, log, logDate, periodsById)) continue;

    planned.push({
      action_id: action.id,
      log_date: logDate,
      availability_override: log?.availability_override ?? null,
      status: 'DONE',
      percent_value: null,
      qadaa_resolved_at: null,
    });
  }

  return planned;
}

/**
 * Bulk Planner 2: `تم الفترة / المجموعة بالكامل`
 * - For `TIME_BOUND` periods: marks all remaining `EMPTY` enabled Right-side items in `periodId` as `DONE`,
 *   and optionally includes bound `DAILY_GROUP` items currently assigned to `periodId` (respecting
 *   `excludeMultiBoundFromBulkDone` for multi-bound items before their final bound period).
 * - For `DAILY_GROUP` periods: marks all remaining `EMPTY` enabled items in `periodId` as `DONE`.
 * - Includes `supports_percentage` items by default (`excludePercentageFromBulkDone = false`), emitting
 *   canonical `DONE` (`percent_value: null`). When `excludePercentageFromBulkDone = true`, skips
 *   `supports_percentage` items consistently across `TIME_BOUND` (direct & bound) and `DAILY_GROUP`.
 * Never overwrites non-null/DISABLED cells.
 */
export interface PlanPeriodDoneParams {
  periodId: string;
  logDate: string;
  actions: readonly Action[];
  periods?: readonly Period[];
  logsByKey: ReadonlyMap<string, DailyLog>;
  includeBoundActions?: boolean;
  effectiveBoundPeriodByActionId?: ReadonlyMap<string, string | null>;
  excludeMultiBoundFromBulkDone?: boolean;
  excludePercentageFromBulkDone?: boolean;
  windowLookup?: ReadonlyMap<string, ResolvedPeriodWindow>;
}

export function planPeriodDone(params: PlanPeriodDoneParams): PlannedCellMutation[] {
  const {
    periodId,
    logDate,
    actions,
    periods,
    logsByKey,
    includeBoundActions = false,
    effectiveBoundPeriodByActionId,
    excludeMultiBoundFromBulkDone = false,
    excludePercentageFromBulkDone = false,
    windowLookup,
  } = params;
  const periodsById = periods
    ? new Map(periods.map((p) => [p.id, p]))
    : undefined;

  const targetPeriod = periodsById?.get(periodId);
  if (periodsById) {
    if (!targetPeriod || !isPeriodActiveOnDate(targetPeriod, logDate)) {
      return [];
    }
  }

  const isDailyGroup = targetPeriod?.side === 'DAILY_GROUP';
  const sortedActiveTimePeriodIds = periods
    ? periods
        .filter(
          (p) => p.side === 'TIME_BOUND' && isPeriodActiveOnDate(p, logDate),
        )
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((p) => p.id)
    : [];

  const planned: PlannedCellMutation[] = [];
  const sorted = [...actions].sort((a, b) => a.sort_order - b.sort_order);

  for (const action of sorted) {
    if (excludePercentageFromBulkDone && action.supports_percentage) continue;

    if (isDailyGroup) {
      if (action.period_id !== periodId) continue;
    } else {
      const isDirect = action.period_id === periodId;
      let isEligibleBound = false;

      if (!isDirect && includeBoundActions) {
        const boundIds = getActionBoundPeriodIds(action).filter((id) => {
          if (!periodsById) return true;
          const p = periodsById.get(id);
          return Boolean(
            p && p.side === 'TIME_BOUND' && isPeriodActiveOnDate(p, logDate),
          );
        });
        if (boundIds.length > 0) {
          const effectiveBoundId = effectiveBoundPeriodByActionId
            ? effectiveBoundPeriodByActionId.get(action.id)
            : boundIds.includes(periodId)
              ? periodId
              : null;

          if (effectiveBoundId === periodId) {
            if (excludeMultiBoundFromBulkDone && boundIds.length >= 2) {
              const orderedBounds =
                sortedActiveTimePeriodIds.length > 0
                  ? sortedActiveTimePeriodIds.filter((id) =>
                      boundIds.includes(id),
                    )
                  : boundIds;
              let lastBoundId = orderedBounds[orderedBounds.length - 1];
              if (windowLookup) {
                let latestEnd = -Infinity;
                for (const bid of orderedBounds) {
                  const win = windowLookup.get(bid);
                  if (win && win.endInstant >= latestEnd) {
                    latestEnd = win.endInstant;
                    lastBoundId = bid;
                  }
                }
              }
              isEligibleBound = periodId === lastBoundId;
            } else {
              isEligibleBound = true;
            }
          }
        }
      }

      if (!isDirect && !isEligibleBound) continue;
    }

    const log = logsByKey.get(makeCellKey(action.id, logDate));
    if (!isEmptyEnabledCell(action, log, logDate, periodsById)) continue;

    planned.push({
      action_id: action.id,
      log_date: logDate,
      availability_override: log?.availability_override ?? null,
      status: 'DONE',
      percent_value: null,
      qadaa_resolved_at: null,
    });
  }

  return planned;
}

/**
 * Computes how many eligible empty actions in a period/group are currently excluded
 * specifically due to `excludePercentageFromBulkDone = true`, under the identical
 * multi-bound and bound-action filters.
 */
export function countExcludedPercentageInPeriod(
  params: Omit<PlanPeriodDoneParams, 'excludePercentageFromBulkDone'>,
): number {
  const withPercentage = planPeriodDone({
    ...params,
    excludePercentageFromBulkDone: false,
  }).length;
  const withoutPercentage = planPeriodDone({
    ...params,
    excludePercentageFromBulkDone: true,
  }).length;
  return Math.max(0, withPercentage - withoutPercentage);
}

/**
 * Bulk Planner 3: `يوم اعتيادي`
 * Fills only `EMPTY` enabled cells for `logDate` where `include_in_normal_day_preset === true`.
 * Never overwrites existing statuses or `DISABLED` cells.
 */
export function planNormalDay(params: {
  logDate: string;
  actions: readonly Action[];
  periods?: readonly Period[];
  logsByKey: ReadonlyMap<string, DailyLog>;
}): PlannedCellMutation[] {
  const { logDate, actions, periods, logsByKey } = params;
  const periodsById = periods
    ? new Map(periods.map((p) => [p.id, p]))
    : undefined;

  const planned: PlannedCellMutation[] = [];
  const sorted = [...actions].sort((a, b) => a.sort_order - b.sort_order);

  for (const action of sorted) {
    if (!action.include_in_normal_day_preset) continue;

    const log = logsByKey.get(makeCellKey(action.id, logDate));
    if (!isEmptyEnabledCell(action, log, logDate, periodsById)) continue;

    planned.push({
      action_id: action.id,
      log_date: logDate,
      availability_override: log?.availability_override ?? null,
      status: 'DONE',
      percent_value: null,
      qadaa_resolved_at: null,
    });
  }

  return planned;
}

/**
 * Bulk Planner 4: `ترحيل للقضاء`
 * Converts ONLY already-expired `EMPTY` enabled cells for `logDate` into `MISSED`.
 * Never overwrites existing statuses, `DISABLED` cells, or still-open windows.
 */
export function planDeferToQadaa(params: {
  logDate: string;
  actions: readonly Action[];
  periods: readonly Period[];
  settings: PrayerSettingsInput;
  logsByKey: ReadonlyMap<string, DailyLog>;
  now: Date | number;
}): PlannedCellMutation[] {
  const { logDate, actions, periods, settings, logsByKey, now } = params;
  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const windowCache: WindowLookupCache = new Map();

  const planned: PlannedCellMutation[] = [];
  const sorted = [...actions].sort((a, b) => a.sort_order - b.sort_order);

  for (const action of sorted) {
    const log = logsByKey.get(makeCellKey(action.id, logDate));
    if (!isEmptyEnabledCell(action, log, logDate, periodsById)) continue;

    if (
      !isActionCellExpired(
        action,
        logDate,
        periodsById,
        periods,
        settings,
        now,
        windowCache,
      )
    ) {
      continue;
    }

    planned.push({
      action_id: action.id,
      log_date: logDate,
      availability_override: log?.availability_override ?? null,
      status: 'MISSED',
      percent_value: null,
      qadaa_resolved_at: null,
    });
  }

  return planned;
}

/**
 * Bulk Planner 5: `إعذار اليوم` (Sick / Travel Day Recovery — `M-13`)
 * Marks active cells on `logDate` as `availability_override = 'DISABLED'` (excused)
 * with `status = null`.
 * - When `onlyUnlogged` is true (default) and `includeMissed` is false (default):
 *   excuses EMPTY cells only, preserving all already-logged cells.
 * - When `onlyUnlogged` is true and `includeMissed` is true:
 *   excuses EMPTY and `MISSED` cells while preserving `DONE` / `PERCENT` / `QADAA_DONE`.
 * - When `onlyUnlogged` is false: excuses all active enabled cells on `logDate`.
 */
export function planExcuseDay(params: {
  logDate: string;
  actions: readonly Action[];
  periods: readonly Period[];
  logsByKey: ReadonlyMap<string, DailyLog>;
  onlyUnlogged?: boolean;
  includeMissed?: boolean;
}): PlannedCellMutation[] {
  const {
    logDate,
    actions,
    periods,
    logsByKey,
    onlyUnlogged = true,
    includeMissed = false,
  } = params;
  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const planned: PlannedCellMutation[] = [];
  const sorted = [...actions].sort((a, b) => a.sort_order - b.sort_order);

  for (const action of sorted) {
    const period = periodsById.get(action.period_id);
    if (!period || !isPeriodActiveOnDate(period, logDate)) continue;
    const log = logsByKey.get(makeCellKey(action.id, logDate));
    const availability = resolveCellAvailability(action, log, logDate);
    if (!availability.isActive || !availability.isEnabled) continue;

    if (onlyUnlogged && log?.status != null) {
      if (!(includeMissed && log.status === 'MISSED')) {
        continue;
      }
    }

    planned.push({
      action_id: action.id,
      log_date: logDate,
      availability_override: 'DISABLED',
      status: null,
      percent_value: null,
      qadaa_resolved_at: null,
    });
  }

  return planned;
}
