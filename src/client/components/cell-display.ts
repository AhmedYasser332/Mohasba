import {
  AR_STRINGS,
  getEffectiveCellState,
  getIsoDayOfWeek,
  getLocalTimeParts,
  isActionCellExpired,
  makeCellKey,
  parseIsoDateParts,
  resolveActiveTargetVersion,
  resolveCellAvailability,
  type Action,
  type AppSettings,
  type CellAvailability,
  type EffectiveCellState,
  type Period,
  type TargetVersion,
  type WindowLookupCache,
} from '@/domain';
import type { LocalDailyLog } from '../db/idb';

const ARABIC_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
] as const;

export interface CellDisplayInfo {
  state: EffectiveCellState;
  percentValue: number | null;
  note: string;
  availability: CellAvailability;
  log: LocalDailyLog | undefined;
  targetVersion: TargetVersion | null;
}

export function resolveCellDisplay(params: {
  action: Action;
  logDate: string;
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  periodsById: ReadonlyMap<string, Period>;
  periods: readonly Period[];
  targetVersions: readonly TargetVersion[];
  targetVersionsById: ReadonlyMap<string, TargetVersion>;
  settings: AppSettings;
  nowMs: number;
  windowCache?: WindowLookupCache;
}): CellDisplayInfo {
  const {
    action,
    logDate,
    logsByKey,
    periodsById,
    periods,
    targetVersions,
    targetVersionsById,
    settings,
    nowMs,
    windowCache,
  } = params;

  const log = logsByKey.get(makeCellKey(action.id, logDate));
  const availability = resolveCellAvailability(action, log, logDate);
  // Short-circuit window expiry calculation whenever cell is already logged or inactive/disabled (PERF-05)
  const needsExpiryCheck =
    availability.isActive && availability.isEnabled && !log?.status;
  const expired = needsExpiryCheck
    ? isActionCellExpired(
        action,
        logDate,
        periodsById,
        periods,
        settings,
        nowMs,
        windowCache,
      )
    : false;
  const state = getEffectiveCellState(action, log, logDate, expired);

  let targetVersion: TargetVersion | null = null;
  if (log?.target_version_id) {
    const exact = targetVersionsById.get(log.target_version_id);
    if (exact && exact.action_id === action.id) {
      targetVersion = exact;
    }
  }
  if (!targetVersion) {
    targetVersion = resolveActiveTargetVersion(targetVersions, action.id, logDate);
  }

  return {
    state,
    percentValue: log?.status === 'PERCENT' ? (log.percent_value ?? null) : null,
    note: log?.note ?? '',
    availability,
    log,
    targetVersion,
  };
}

export function computeCellScore(
  state: EffectiveCellState,
  percentValue: number | null,
): number | null {
  switch (state) {
    case 'DONE':
      return 1;
    case 'QADAA_DONE':
      return 0.85;
    case 'PERCENT':
      return (percentValue ?? 0) / 100;
    case 'MISSED':
      return 0;
    default:
      return null;
  }
}

export function getCellStateClass(state: EffectiveCellState): string {
  switch (state) {
    case 'DONE':
      return 'st-done';
    case 'MISSED':
      return 'st-missed';
    case 'QADAA_DONE':
      return 'st-qadaa';
    case 'PERCENT':
      return 'st-percent';
    case 'DISABLED':
      return 'st-disabled';
    case 'UNLOGGED_EXPIRED':
      return 'st-expired';
    case 'INACTIVE':
      return 'st-inactive';
    case 'PENDING':
    default:
      return 'st-pending';
  }
}

export function getWeekDotClass(state: EffectiveCellState): string {
  switch (state) {
    case 'DONE':
      return 'done';
    case 'MISSED':
      return 'missed';
    case 'QADAA_DONE':
      return 'qadaa';
    case 'PERCENT':
      return 'percent';
    case 'DISABLED':
    case 'INACTIVE':
      return 'disabled';
    case 'UNLOGGED_EXPIRED':
      return 'expired';
    default:
      return '';
  }
}

export function formatHhmmInTz(instantMs: number, ianaTimezone: string): string {
  if (!Number.isFinite(instantMs)) return '--:--';
  try {
    const parts = getLocalTimeParts(instantMs, ianaTimezone);
    const meridiem = parts.hour >= 12 ? 'PM' : 'AM';
    const hour12 = parts.hour % 12 === 0 ? 12 : parts.hour % 12;
    return `${hour12}:${String(parts.minute).padStart(2, '0')} ${meridiem}`;
  } catch {
    return '--:--';
  }
}

export function formatArabicDateFull(isoDate: string): string {
  const { month, day } = parseIsoDateParts(isoDate);
  const dow = getIsoDayOfWeek(isoDate);
  const weekdayName = AR_STRINGS.week.weekdaysAr[dow] ?? '';
  const monthName = ARABIC_MONTHS[month - 1] ?? String(month);
  return `${weekdayName} ${day} ${monthName}`;
}

export function formatArabicDateRange(
  startIso: string,
  endIso: string,
  referenceYear?: number,
): string {
  const s = parseIsoDateParts(startIso);
  const e = parseIsoDateParts(endIso);
  const sMonth = ARABIC_MONTHS[s.month - 1] ?? String(s.month);
  const eMonth = ARABIC_MONTHS[e.month - 1] ?? String(e.month);
  const showYear =
    s.year !== e.year ||
    (referenceYear !== undefined &&
      (s.year !== referenceYear || e.year !== referenceYear));
  if (s.year !== e.year) {
    return `${s.day} ${sMonth} ${s.year} إلى ${e.day} ${eMonth} ${e.year}`;
  }
  const yearSuffix = showYear ? ` ${e.year}` : '';
  if (s.month === e.month) {
    return `${s.day} إلى ${e.day} ${eMonth}${yearSuffix}`;
  }
  return `${s.day} ${sMonth} إلى ${e.day} ${eMonth}${yearSuffix}`;
}

/** Live countdown clock text: `H:MM` or `H:MM:SS` (floored, never negative). */
export function formatCountdownClock(remainingMs: number, withSeconds: boolean): string {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const hm = `${hours}:${String(minutes).padStart(2, '0')}`;
  return withSeconds ? `${hm}:${String(seconds).padStart(2, '0')}` : hm;
}
