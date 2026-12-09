import {
  addDaysIso,
  getIsoDayOfWeek,
  resolveIslamicDayEndInstant,
  resolvePeriodWindowsForDay,
  type PrayerSettingsInput,
  type ResolvedPeriodWindow,
} from './prayer-engine';
import {
  makeCellKey,
  type Action,
  type AvailabilityOverride,
  type CellStatus,
  type DailyLog,
  type DisabledDaysScheduleEntry,
  type EffectiveCellState,
  type Period,
} from './types';

export class DomainRuleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DomainRuleError';
    this.code = code;
  }
}

export interface CellAvailability {
  isActive: boolean;
  isEnabled: boolean;
  reason:
    | 'inactive'
    | 'override_enabled'
    | 'override_disabled'
    | 'default_enabled'
    | 'default_disabled';
}

export interface CanonicalizedMutation {
  availability_override: AvailabilityOverride | null;
  status: CellStatus | null;
  percent_value: number | null;
  qadaa_resolved_at: string | null;
  qadaa_dismissed_at: string | null;
}

export interface PlannedCellMutation {
  action_id: string;
  log_date: string;
  availability_override: AvailabilityOverride | null;
  status: CellStatus | null;
  percent_value: null;
  qadaa_resolved_at: null;
  qadaa_dismissed_at?: null;
}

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

export function canonicalizeLogMutation(
  action: Pick<
    Action,
    | 'supports_percentage'
    | 'is_qadaa_eligible'
    | 'default_disabled_days'
    | 'disabled_days_schedule'
  >,
  input: {
    availability_override: AvailabilityOverride | null;
    status: CellStatus | null;
    percent_value: number | null;
    qadaa_resolved_at: string | null;
    qadaa_dismissed_at?: string | null;
  },
  nowIso: string,
  logDate?: string,
): CanonicalizedMutation {
  if (input.availability_override === 'DISABLED') {
    return {
      availability_override: 'DISABLED',
      status: null,
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
    };
  }

  let availabilityOverride = input.availability_override;
  if (
    logDate &&
    availabilityOverride === null &&
    input.status !== null &&
    resolveDisabledDaysForDate(action, logDate).includes(getIsoDayOfWeek(logDate))
  ) {
    availabilityOverride = 'ENABLED';
  }

  if (input.status === 'PERCENT') {
    if (
      input.percent_value === null ||
      input.percent_value === undefined ||
      !Number.isFinite(input.percent_value) ||
      input.percent_value < 0 ||
      input.percent_value > 100
    ) {
      throw new DomainRuleError(
        'INVALID_PERCENT_VALUE',
        'PERCENT status requires percent_value between 0 and 100.',
      );
    }

    const rounded = Math.round(input.percent_value);
    if (rounded === 100) {
      return {
        availability_override: availabilityOverride,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
      };
    }
    if (rounded === 0) {
      return {
        availability_override: availabilityOverride,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: input.qadaa_dismissed_at ?? null,
      };
    }
    if (!action.supports_percentage) {
      throw new DomainRuleError(
        'PERCENT_NOT_SUPPORTED',
        'Action does not support partial percentage values.',
      );
    }
    return {
      availability_override: availabilityOverride,
      status: 'PERCENT',
      percent_value: rounded,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
    };
  }

  if (input.status === 'QADAA_DONE') {
    if (!action.is_qadaa_eligible) {
      throw new DomainRuleError(
        'QADAA_NOT_ELIGIBLE',
        'Action is not eligible for Qadaa resolution.',
      );
    }
    return {
      availability_override: availabilityOverride,
      status: 'QADAA_DONE',
      percent_value: null,
      qadaa_resolved_at: input.qadaa_resolved_at ?? nowIso,
      qadaa_dismissed_at: null,
    };
  }

  return {
    availability_override: availabilityOverride,
    status: input.status,
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at:
      input.status === 'MISSED' ? (input.qadaa_dismissed_at ?? null) : null,
  };
}

export type WindowLookupCache = Map<string, Map<string, ResolvedPeriodWindow>>;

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
 * - For `DAILY_GROUP` periods: marks all remaining `EMPTY` enabled non-percentage items in `periodId` as `DONE`.
 * Never overwrites non-null/DISABLED cells.
 */
export function planPeriodDone(params: {
  periodId: string;
  logDate: string;
  actions: readonly Action[];
  periods?: readonly Period[];
  logsByKey: ReadonlyMap<string, DailyLog>;
  includeBoundActions?: boolean;
  effectiveBoundPeriodByActionId?: ReadonlyMap<string, string | null>;
  excludeMultiBoundFromBulkDone?: boolean;
  windowLookup?: ReadonlyMap<string, ResolvedPeriodWindow>;
}): PlannedCellMutation[] {
  const {
    periodId,
    logDate,
    actions,
    periods,
    logsByKey,
    includeBoundActions = false,
    effectiveBoundPeriodByActionId,
    excludeMultiBoundFromBulkDone = false,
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
    if (isDailyGroup) {
      if (action.period_id !== periodId) continue;
      if (action.supports_percentage) continue;
    } else {
      if (action.supports_percentage) continue;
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
        if (boundIds.length > 0 && !action.supports_percentage) {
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
