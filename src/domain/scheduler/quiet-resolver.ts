import {
  addDaysIso,
  computePrayerTimesForDay,
  getIsoDayOfWeek,
  zonedWallClockToUtc,
  type PrayerSettingsInput,
} from '../prayer-engine';
import {
  QUIET_PRAYER_KEYS,
  type PrayerQuietWindows,
  type QuietBehavior,
  type QuietPrayerKey,
  type QuietWindow,
} from './alarm-types';

const MS_PER_MINUTE = 60_000;

export type QuietIntervalSource = 'prayer' | 'sleep' | 'custom';

export interface QuietInterval {
  startMs: number;
  endMs: number;
  source: QuietIntervalSource;
  behavior: QuietBehavior;
  label: string;
  prayerKey?: QuietPrayerKey;
}

const PRAYER_LABELS_AR: Record<QuietPrayerKey, string> = {
  fajr: 'هدوء صلاة الفجر',
  dhuhr: 'هدوء صلاة الظهر',
  asr: 'هدوء صلاة العصر',
  maghrib: 'هدوء صلاة المغرب',
  isha: 'هدوء صلاة العشاء',
};

export type QuietSettingsInput = PrayerSettingsInput & {
  prayer_quiet_enabled: boolean;
  prayer_quiet_windows: PrayerQuietWindows;
  quiet_windows: readonly QuietWindow[];
};

/**
 * Materializes deterministic UTC quiet intervals `[startMs, endMs)` across
 * `[startCivilDate - 1 .. endCivilDate + 1]` for all enabled prayer quiet windows
 * and custom/sleep quiet windows. Drops collapsed DST intervals (`endMs <= startMs`).
 */
export function materializeQuietIntervals(params: {
  startCivilDate: string;
  endCivilDate: string;
  settings: QuietSettingsInput;
}): QuietInterval[] {
  const { startCivilDate, endCivilDate, settings } = params;
  const intervals: QuietInterval[] = [];

  const firstDay = addDaysIso(startCivilDate, -1);
  const lastDay = addDaysIso(endCivilDate, 1);

  for (
    let civilDate = firstDay;
    civilDate <= lastDay;
    civilDate = addDaysIso(civilDate, 1)
  ) {
    // 1. Prayer-Time Quiet Windows
    if (settings.prayer_quiet_enabled) {
      const prayerTimes = computePrayerTimesForDay(civilDate, settings);
      for (const prayerKey of QUIET_PRAYER_KEYS) {
        const rule = settings.prayer_quiet_windows[prayerKey];
        if (!rule.enabled) continue;
        const baseMs = prayerTimes[prayerKey];
        const startMs = baseMs + rule.start_offset_min * MS_PER_MINUTE;
        const endMs = startMs + rule.duration_min * MS_PER_MINUTE;
        if (endMs > startMs) {
          intervals.push({
            startMs,
            endMs,
            source: 'prayer',
            behavior: rule.behavior,
            label: PRAYER_LABELS_AR[prayerKey],
            prayerKey,
          });
        }
      }
    }

    // 2. Custom & Sleep Quiet Windows (evaluated by local civil weekday of start date)
    const weekday = getIsoDayOfWeek(civilDate);
    for (const win of settings.quiet_windows) {
      if (!win.enabled) continue;
      if (!win.days_of_week.includes(weekday)) continue;
      if (win.start_hhmm === win.end_hhmm) continue;

      const startMs = zonedWallClockToUtc(
        civilDate,
        win.start_hhmm,
        settings.iana_timezone,
      );
      const endDate =
        win.end_hhmm < win.start_hhmm ? addDaysIso(civilDate, 1) : civilDate;
      const endMs = zonedWallClockToUtc(
        endDate,
        win.end_hhmm,
        settings.iana_timezone,
      );

      // Guard against DST spring-forward collapsing an interval
      if (endMs > startMs) {
        intervals.push({
          startMs,
          endMs,
          source: win.kind === 'sleep' ? 'sleep' : 'custom',
          behavior: win.behavior,
          label: win.label,
        });
      }
    }
  }

  intervals.sort((a, b) => {
    if (a.startMs !== b.startMs) return a.startMs - b.startMs;
    return a.endMs - b.endMs;
  });

  return intervals;
}

export type QuietResolutionResult =
  | {
      status: 'scheduled';
      triggerInstantMs: number;
      originalTriggerInstantMs: number;
      deferredByQuiet: boolean;
      deferredReason: string | null;
    }
  | {
      status: 'skipped';
      reason: string;
    };

/**
 * Resolves a single candidate alarm trigger instant against applicable quiet windows:
 * - Respects `respectPrayerQuiet` (prayer windows) and `bypassSleepQuiet` (ONLY `kind === 'sleep'`).
 * - `'skip'` windows drop the alarm immediately.
 * - `'defer'` windows shift trigger to `maxOverlappingEndMs + 60_000` (`+1m`) and re-evaluate
 *   up to `maxChainedHops` times (default `8`) to handle chained windows (e.g., Maghrib quiet -> lecture quiet).
 * - Period-bound alarms that started before `windowEndInstantMs` and got deferred past
 *   `windowEndInstantMs` are dropped (never killing intentional `period_edge === 'end'` positive-offset alarms).
 */
export function resolveTriggerAgainstQuietWindows(params: {
  triggerInstantMs: number;
  windowEndInstantMs: number | null;
  respectPrayerQuiet: boolean;
  bypassSleepQuiet: boolean;
  intervals: readonly QuietInterval[];
  maxChainedHops?: number;
}): QuietResolutionResult {
  const {
    triggerInstantMs,
    windowEndInstantMs,
    respectPrayerQuiet,
    bypassSleepQuiet,
    intervals,
    maxChainedHops = 8,
  } = params;

  const applicable = intervals.filter((interval) => {
    if (interval.source === 'prayer' && !respectPrayerQuiet) return false;
    if (interval.source === 'sleep' && bypassSleepQuiet) return false;
    return true;
  });

  let currentMs = triggerInstantMs;
  let deferredByQuiet = false;
  let deferredReason: string | null = null;

  for (let hop = 0; hop < maxChainedHops; hop++) {
    const overlapping = applicable.filter(
      (iv) => iv.startMs <= currentMs && currentMs < iv.endMs,
    );
    if (overlapping.length === 0) {
      break;
    }

    const skipWindow = overlapping.find((iv) => iv.behavior === 'skip');
    if (skipWindow) {
      return { status: 'skipped', reason: skipWindow.label };
    }

    let maxEndMs = overlapping[0]!.endMs;
    let maxLabel = overlapping[0]!.label;
    for (let i = 1; i < overlapping.length; i++) {
      if (overlapping[i]!.endMs > maxEndMs) {
        maxEndMs = overlapping[i]!.endMs;
        maxLabel = overlapping[i]!.label;
      }
    }

    currentMs = maxEndMs + MS_PER_MINUTE;
    deferredByQuiet = true;
    deferredReason = maxLabel;
  }

  // If still inside a quiet interval after maxChainedHops, drop safely to prevent unbounded deferral
  const stillOverlapping = applicable.some(
    (iv) => iv.startMs <= currentMs && currentMs < iv.endMs,
  );
  if (stillOverlapping) {
    return { status: 'skipped', reason: 'quiet_chain_limit' };
  }

  if (
    deferredByQuiet &&
    windowEndInstantMs !== null &&
    triggerInstantMs < windowEndInstantMs &&
    currentMs >= windowEndInstantMs
  ) {
    return { status: 'skipped', reason: 'expired_after_defer' };
  }

  return {
    status: 'scheduled',
    triggerInstantMs: currentMs,
    originalTriggerInstantMs: triggerInstantMs,
    deferredByQuiet,
    deferredReason,
  };
}
