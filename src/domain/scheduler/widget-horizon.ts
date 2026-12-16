import { formatHijriDateAr, isWhiteDayHijri } from '../hijri';
import {
  getActionBoundPeriodIds,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  resolveCellAvailability,
} from '../lifecycle';
import {
  addDaysIso,
  resolveIslamicDate,
  resolveIslamicDayEndInstant,
  resolvePeriodWindowsForDay,
  type PrayerSettingsInput,
  type ResolvedPeriodWindow,
} from '../prayer-engine';
import { getOpenQadaaQueue } from '../qadaa';
import { resolveActiveTargetVersion } from '../targets';
import {
  makeCellKey,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type TargetVersion,
} from '../types';
import { makePeriodKey } from './alarm-types';
import { computeCompletedPeriodKeys } from './native-runtime-helpers';
import {
  WIDGET_ACTION_FLAG_BULK_MOSQUE,
  WIDGET_ACTION_FLAG_BULK_PERIOD,
  WIDGET_ACTION_FLAG_COMPLETION_REQUIRED,
  type PendingWidgetCellMutation,
  type ResolvedWidgetActionItem,
  type ResolvedWidgetHorizonState,
  type WidgetActionMeta,
  type WidgetCellLog,
  type WidgetHorizonSnapshot,
  type WidgetHorizonWindow,
} from './widget-horizon-types';

const MAX_TRANSITION_HORIZON_MS = 6 * 60 * 60_000;

export interface BuildWidgetHorizonSnapshotParams {
  nowMs: number;
  horizonDays?: number;
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  dailyLogs: readonly DailyLog[];
}

function resolveLastBoundPeriodId(
  boundIds: readonly string[],
  sortedActiveTimePeriodIds: readonly string[],
  windowByPeriodId: ReadonlyMap<string, ResolvedPeriodWindow>,
): string | undefined {
  const orderedBounds =
    sortedActiveTimePeriodIds.length > 0
      ? sortedActiveTimePeriodIds.filter((id) => boundIds.includes(id))
      : [...boundIds];
  let lastBoundId = orderedBounds[orderedBounds.length - 1];
  let latestEnd = -Infinity;
  for (const bid of orderedBounds) {
    const win = windowByPeriodId.get(bid);
    if (win && win.endInstant >= latestEnd) {
      latestEnd = win.endInstant;
      lastBoundId = bid;
    }
  }
  return lastBoundId;
}

/**
 * Pure-TS builder for the compact indexed 14-day `WidgetHorizonSnapshot` (`version: 2`)
 * consumed by Android Jetpack Glance widgets and offline alarm completion checks.
 *
 * Precomputes all Islamic calendar rollover, prayer windows, weekday availability,
 * `planMosqueDone`, `planPeriodDone`, and `computeCompletedPeriodKeys()` requirements
 * into compact `[actionIdx, flagsBitmask]` tuples so Kotlin performs 100% pure O(1)
 * lookup with zero duplicated domain logic and `~12–16 KiB` raw payload size.
 */
export function buildWidgetHorizonSnapshot(
  params: BuildWidgetHorizonSnapshotParams,
): WidgetHorizonSnapshot {
  const {
    nowMs,
    horizonDays = 14,
    settings,
    periods,
    actions,
    targetVersions,
    dailyLogs,
  } = params;

  const clampedHorizonDays = Math.max(1, Math.min(14, Math.floor(horizonDays)));
  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  const minIslamicDate = addDaysIso(todayIslamicDate, -1);
  const maxIslamicDate = addDaysIso(todayIslamicDate, clampedHorizonDays);

  const periodsById = new Map(periods.map((p) => [p.id, p]));
  const logsByKey = new Map(
    dailyLogs.map((l) => [makeCellKey(l.action_id, l.log_date), l]),
  );

  const sortedActions = [...actions].sort((a, b) => {
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.id.localeCompare(b.id);
  });

  const mutablePeriods = [...periods];
  const showHijri = settings.show_hijri_date !== false;
  const excludePercentageFromBulkDone = Boolean(
    settings.exclude_percentage_from_bulk_done,
  );
  const excludeMultiBoundFromBulkDone = Boolean(
    settings.exclude_multi_bound_from_bulk_done,
  );
  const ntfyMultiBoundLastOnly = Boolean(settings.ntfy_multi_bound_last_only);

  const seenWindowKeys = new Set<string>();
  const windowsWithOrder: Array<{
    sortOrder: number;
    window: Omit<WidgetHorizonWindow, 'actions'>;
    rawActions: Array<[actionId: string, flags: number]>;
  }> = [];
  const referencedActionIds = new Set<string>();

  for (let offset = -1; offset <= clampedHorizonDays; offset += 1) {
    const islamicDate = addDaysIso(todayIslamicDate, offset);
    const dayWindows = resolvePeriodWindowsForDay(
      islamicDate,
      mutablePeriods,
      settings,
      nowMs,
    );
    const windowByPeriodId = new Map<string, ResolvedPeriodWindow>(
      dayWindows.map((w) => [w.periodId, w]),
    );
    const sortedActiveTimePeriodIds = periods
      .filter(
        (p) => p.side === 'TIME_BOUND' && isPeriodActiveOnDate(p, islamicDate),
      )
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((p) => p.id);

    const hijriLabel = showHijri ? formatHijriDateAr(islamicDate) : null;
    const isWhiteDay = showHijri ? isWhiteDayHijri(islamicDate) : false;

    for (const win of dayWindows) {
      if (!isPeriodActiveOnDate(win.period, win.islamicDate)) continue;
      if (win.endInstant <= nowMs) continue;

      const periodKey = makePeriodKey(win.islamicDate, win.periodId);
      if (seenWindowKeys.has(periodKey)) continue;
      seenWindowKeys.add(periodKey);

      const rawWindowActions: Array<[actionId: string, flags: number]> = [];

      for (const action of sortedActions) {
        const parentPeriod = periodsById.get(action.period_id);
        if (!parentPeriod || !isPeriodActiveOnDate(parentPeriod, win.islamicDate)) {
          continue;
        }
        if (!isActionActiveOnDate(action, win.islamicDate)) continue;

        const isDirect = action.period_id === win.periodId;
        const boundIds = isDirect
          ? []
          : getActionBoundPeriodIds(action).filter((id) =>
              sortedActiveTimePeriodIds.includes(id),
            );
        const isBoundToWindow = !isDirect && boundIds.includes(win.periodId);
        if (!isDirect && !isBoundToWindow) continue;

        const log =
          logsByKey.get(makeCellKey(action.id, win.islamicDate)) ?? null;
        const avail = resolveCellAvailability(action, log, win.islamicDate);
        if (!avail.isActive || !avail.isEnabled) continue;

        const lastBoundId =
          isBoundToWindow && boundIds.length >= 2
            ? resolveLastBoundPeriodId(
                boundIds,
                sortedActiveTimePeriodIds,
                windowByPeriodId,
              )
            : undefined;

        let flags = 0;

        // Bit 1: exact parity with `hasUnloggedItemForDueWindow` / `computeCompletedPeriodKeys`
        const requiredForCompletion =
          isDirect ||
          !ntfyMultiBoundLastOnly ||
          boundIds.length < 2 ||
          lastBoundId === win.periodId;
        if (requiredForCompletion) {
          flags |= WIDGET_ACTION_FLAG_COMPLETION_REQUIRED;
        }

        // Bit 2: exact parity with `planMosqueDone`
        if (isDirect && action.is_mosque_action && !action.supports_percentage) {
          flags |= WIDGET_ACTION_FLAG_BULK_MOSQUE;
        }

        // Bit 4: exact parity with `planPeriodDone`
        const eligibleForBulkPeriod =
          !(excludePercentageFromBulkDone && action.supports_percentage) &&
          (isDirect ||
            !excludeMultiBoundFromBulkDone ||
            boundIds.length < 2 ||
            lastBoundId === win.periodId);
        if (eligibleForBulkPeriod) {
          flags |= WIDGET_ACTION_FLAG_BULK_PERIOD;
        }

        rawWindowActions.push([action.id, flags]);
        referencedActionIds.add(action.id);
      }

      windowsWithOrder.push({
        sortOrder: win.period.sort_order,
        rawActions: rawWindowActions,
        window: {
          periodId: win.periodId,
          periodKey,
          title: win.period.title,
          sortOrder: win.period.sort_order,
          islamicDate: win.islamicDate,
          hijriLabel,
          isWhiteDay,
          startInstantMs: win.startInstant,
          endInstantMs: win.endInstant,
        },
      });
    }
  }

  windowsWithOrder.sort((a, b) => {
    if (a.window.startInstantMs !== b.window.startInstantMs) {
      return a.window.startInstantMs - b.window.startInstantMs;
    }
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.window.periodId.localeCompare(b.window.periodId);
  });

  // Build compact catalog containing ONLY actions referenced by at least one horizon window
  // so long-archived actions never bloat payload size toward the 64 KiB cap.
  const actionIndexById = new Map<string, number>();
  const actionsCatalog: WidgetActionMeta[] = [];
  for (const action of sortedActions) {
    if (!referencedActionIds.has(action.id)) continue;
    const activeTarget = resolveActiveTargetVersion(
      targetVersions,
      action.id,
      todayIslamicDate,
    );
    actionIndexById.set(action.id, actionsCatalog.length);
    actionsCatalog.push({
      actionId: action.id,
      periodId: action.period_id,
      title: action.title,
      sortOrder: action.sort_order,
      isMosqueAction: action.is_mosque_action,
      supportsPercentage: action.supports_percentage,
      activeTargetVersionId: activeTarget?.id ?? null,
      targetLabel: activeTarget?.target_label ?? null,
    });
  }

  const windows: WidgetHorizonWindow[] = windowsWithOrder.map((entry) => {
    const mappedActions: Array<[actionIdx: number, flags: number]> = [];
    for (const [actionId, flags] of entry.rawActions) {
      const idx = actionIndexById.get(actionId);
      if (idx !== undefined) {
        mappedActions.push([idx, flags]);
      }
    }
    return {
      ...entry.window,
      actions: mappedActions,
    };
  });

  // Include only cell logs within the horizon date window to keep payload compact
  const logsByCell: Record<string, WidgetCellLog> = {};
  for (const log of dailyLogs) {
    if (log.log_date < minIslamicDate || log.log_date > maxIslamicDate) {
      continue;
    }
    if (!referencedActionIds.has(log.action_id)) {
      continue;
    }
    const updatedMs = log.updated_at ? Date.parse(log.updated_at) : NaN;
    logsByCell[makeCellKey(log.action_id, log.log_date)] = {
      status: log.status,
      availabilityOverride: log.availability_override,
      percentValue: log.percent_value,
      rowVersion: log.row_version,
      note: log.note,
      noteUpdatedAt: log.note_updated_at,
      updatedAtMs: Number.isFinite(updatedMs) ? updatedMs : nowMs,
    };
  }

  const completedPeriodKeys = computeCompletedPeriodKeys({
    nowMs,
    settings,
    periods,
    actions,
    targetVersions,
    dailyLogs,
  });

  const openQadaaCount = getOpenQadaaQueue({
    actions,
    periods,
    targetVersions,
    logs: dailyLogs,
    todayIslamicDate,
  }).length;

  const dayRollovers: Array<[islamicDate: string, startInstantMs: number]> = [];
  for (let offset = -1; offset <= clampedHorizonDays + 1; offset += 1) {
    const islamicDate = addDaysIso(todayIslamicDate, offset);
    const startInstantMs = resolveIslamicDayEndInstant(
      addDaysIso(islamicDate, -1),
      settings,
    );
    dayRollovers.push([islamicDate, startInstantMs]);
  }

  return {
    version: 2,
    generatedAtMs: nowMs,
    horizonDays: clampedHorizonDays,
    ianaTimezone: settings.iana_timezone,
    workspaceEpoch: settings.workspace_epoch,
    excludePercentageFromBulkDone,
    excludeMultiBoundFromBulkDone,
    showHijriDate: showHijri,
    appBadgeMode: settings.app_badge_mode,
    openQadaaCount,
    completedPeriodKeys,
    dayRollovers,
    actionsCatalog,
    windows,
    logsByCell,
  };
}

/**
 * Computes the exact epoch millisecond instant of the next Islamic day rollover
 * (`MIDNIGHT` local 00:00 or `FAJR` prayer of the next Islamic day) strictly after `nowMs`.
 */
export function computeNextIslamicRolloverMs(
  settings: PrayerSettingsInput,
  nowMs: number,
): number {
  const todayIslamicDate = resolveIslamicDate(nowMs, settings);
  let nextRolloverMs = resolveIslamicDayEndInstant(todayIslamicDate, settings);
  if (nextRolloverMs <= nowMs) {
    nextRolloverMs = resolveIslamicDayEndInstant(
      addDaysIso(todayIslamicDate, 1),
      settings,
    );
  }
  return nextRolloverMs;
}

/**
 * Computes the earliest upcoming period boundary (`startInstantMs` or `endInstantMs` > `nowMs`)
 * or Islamic day rollover (`nextRolloverMs` > `nowMs`), capped at `nowMs + 6h`.
 * Server `304` freshness checks use `minLeadMs = 0` (exact boundary, zero stale-304 window);
 * client alarm schedulers may optionally pass `minLeadMs = 1_000`.
 */
export function computeNextWidgetTransitionMs(
  horizon: Pick<WidgetHorizonSnapshot, 'windows'> &
    Partial<Pick<WidgetHorizonSnapshot, 'dayRollovers'>>,
  nowMs: number,
  options?: { nextRolloverMs?: number; minLeadMs?: number },
): number {
  let earliest = nowMs + MAX_TRANSITION_HORIZON_MS;
  if (
    options?.nextRolloverMs !== undefined &&
    options.nextRolloverMs > nowMs &&
    options.nextRolloverMs < earliest
  ) {
    earliest = options.nextRolloverMs;
  }
  if (horizon.dayRollovers) {
    for (const [, rolloverStartMs] of horizon.dayRollovers) {
      if (rolloverStartMs > nowMs && rolloverStartMs < earliest) {
        earliest = rolloverStartMs;
      }
    }
  }
  for (const win of horizon.windows) {
    if (win.startInstantMs > nowMs && win.startInstantMs < earliest) {
      earliest = win.startInstantMs;
    }
    if (win.endInstantMs > nowMs && win.endInstantMs < earliest) {
      earliest = win.endInstantMs;
    }
  }
  const minLeadMs = options?.minLeadMs ?? 0;
  return minLeadMs > 0 ? Math.max(nowMs + minLeadMs, earliest) : earliest;
}

/**
 * Pure-TS reference implementation of Kotlin `WidgetStateResolver.kt` — performs strictly
 * O(1)/linear lookup over `WidgetHorizonSnapshot` + `pendingQueue` with zero calendar or
 * lifecycle recomputation. Used in unit tests to guarantee exact TS <-> Kotlin parity.
 */
export function resolveWidgetStateAtInstant(
  horizon: WidgetHorizonSnapshot,
  nowMs: number,
  pendingQueue: readonly PendingWidgetCellMutation[] = [],
): ResolvedWidgetHorizonState {
  const pendingByCell = new Map<string, PendingWidgetCellMutation>();
  for (const mut of pendingQueue) {
    const key = makeCellKey(mut.actionId, mut.logDate);
    const prev = pendingByCell.get(key);
    if (!prev || mut.updatedAtMs >= prev.updatedAtMs) {
      pendingByCell.set(key, mut);
    }
  }

  const openWindows: WidgetHorizonWindow[] = [];
  let nextWindow: WidgetHorizonWindow | null = null;

  for (const win of horizon.windows) {
    if (win.endInstantMs <= nowMs) continue;
    if (win.startInstantMs <= nowMs && nowMs < win.endInstantMs) {
      openWindows.push(win);
    } else if (win.startInstantMs > nowMs) {
      if (nextWindow === null) {
        nextWindow = win;
      }
    }
  }

  // Match authoritative `resolveActiveWindow()` precedence 1:1 without calendar math:
  // 1) determine `currentIslamicDate` from precomputed `dayRollovers` (latest entry <= nowMs),
  // 2) prefer open windows matching `currentIslamicDate` (falling back to all open windows),
  // 3) pick earliest `endInstantMs` (expiring soonest), tie-breaking by `sortOrder` then `periodId`.
  let activeWindow: WidgetHorizonWindow | null = null;
  if (openWindows.length > 0) {
    let currentIslamicDate: string | null = null;
    if (horizon.dayRollovers && horizon.dayRollovers.length > 0) {
      for (const [isoDate, startMs] of horizon.dayRollovers) {
        if (startMs <= nowMs) {
          currentIslamicDate = isoDate;
        } else {
          break;
        }
      }
    }
    const matchingCurrentDay = currentIslamicDate
      ? openWindows.filter((w) => w.islamicDate === currentIslamicDate)
      : [];
    const pool =
      matchingCurrentDay.length > 0 ? matchingCurrentDay : [...openWindows];
    pool.sort((a, b) => {
      if (a.endInstantMs !== b.endInstantMs) {
        return a.endInstantMs - b.endInstantMs;
      }
      if (a.sortOrder !== b.sortOrder) {
        return a.sortOrder - b.sortOrder;
      }
      return a.periodId.localeCompare(b.periodId);
    });
    activeWindow = pool[0] ?? null;
  }

  const items: ResolvedWidgetActionItem[] = [];
  const remainingItems: ResolvedWidgetActionItem[] = [];
  const remainingBulkMosqueActionIds: string[] = [];
  const remainingBulkPeriodActionIds: string[] = [];
  let allRequiredCompleted = true;

  if (activeWindow) {
    for (const [actionIdx, flags] of activeWindow.actions) {
      const action = horizon.actionsCatalog[actionIdx];
      if (!action) continue;

      const cellKey = makeCellKey(action.actionId, activeWindow.islamicDate);
      const baseLog = horizon.logsByCell[cellKey] ?? null;
      const pending = pendingByCell.get(cellKey) ?? null;

      const effectiveLog: WidgetCellLog | null = pending
        ? {
            status: pending.status,
            availabilityOverride: baseLog?.availabilityOverride ?? null,
            percentValue: pending.percentValue,
            rowVersion: baseLog?.rowVersion ?? null,
            note: baseLog?.note ?? null,
            noteUpdatedAt: baseLog?.noteUpdatedAt ?? null,
            updatedAtMs: pending.updatedAtMs,
          }
        : baseLog;

      const isCompleted = effectiveLog?.status != null;

      const item: ResolvedWidgetActionItem = {
        action,
        flags,
        log: effectiveLog,
        isCompleted,
      };
      items.push(item);

      if (!isCompleted) {
        remainingItems.push(item);
        if ((flags & WIDGET_ACTION_FLAG_COMPLETION_REQUIRED) !== 0) {
          allRequiredCompleted = false;
        }
        if ((flags & WIDGET_ACTION_FLAG_BULK_MOSQUE) !== 0) {
          remainingBulkMosqueActionIds.push(action.actionId);
        }
        if ((flags & WIDGET_ACTION_FLAG_BULK_PERIOD) !== 0) {
          remainingBulkPeriodActionIds.push(action.actionId);
        }
      }
    }
  } else {
    allRequiredCompleted = false;
  }

  return {
    activeWindow,
    nextWindow,
    items,
    remainingItems,
    remainingBulkMosqueActionIds,
    remainingBulkPeriodActionIds,
    isActivePeriodCompletedOffline: activeWindow !== null && allRequiredCompleted,
    nextTransitionMs: computeNextWidgetTransitionMs(horizon, nowMs),
  };
}

/**
 * Pure lookup checking whether any specific `periodKey` in the horizon is completed offline
 * (combining precomputed `completedPeriodKeys` with live `logsByCell` + `pendingQueue`
 * overlay over bit `1` `COMPLETION_REQUIRED`). Mirrors `AlarmTriggerReceiver` offline suppression.
 */
export function isPeriodCompletedOfflineInHorizon(
  horizon: WidgetHorizonSnapshot,
  periodKey: string,
  pendingQueue: readonly PendingWidgetCellMutation[] = [],
): boolean {
  if (horizon.completedPeriodKeys.includes(periodKey)) {
    return true;
  }
  const targetWindow = horizon.windows.find((w) => w.periodKey === periodKey);
  if (!targetWindow) {
    return false;
  }

  const pendingByCell = new Map<string, PendingWidgetCellMutation>();
  for (const mut of pendingQueue) {
    const key = makeCellKey(mut.actionId, mut.logDate);
    const prev = pendingByCell.get(key);
    if (!prev || mut.updatedAtMs >= prev.updatedAtMs) {
      pendingByCell.set(key, mut);
    }
  }

  for (const [actionIdx, flags] of targetWindow.actions) {
    if ((flags & WIDGET_ACTION_FLAG_COMPLETION_REQUIRED) === 0) continue;
    const action = horizon.actionsCatalog[actionIdx];
    if (!action) continue;
    const cellKey = makeCellKey(action.actionId, targetWindow.islamicDate);
    const pending = pendingByCell.get(cellKey);
    const baseLog = horizon.logsByCell[cellKey];
    const effectiveStatus = pending ? pending.status : (baseLog?.status ?? null);
    if (effectiveStatus == null) {
      return false;
    }
  }
  return true;
}
