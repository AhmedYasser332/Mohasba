import {
  addDaysIso,
  computePrayerTimesForDay,
  resolveIslamicDayEndInstant,
  zonedWallClockToUtc,
  type ResolvedPeriodWindow,
} from './prayer-engine';
import type { AppSettings } from './types';

/**
 * Pure reminder scheduling primitives shared across server cron (Web Push)
 * and offline local-notification shells (Tauri / Capacitor).
 * Zero Node.js, DOM, React, or Supabase dependencies.
 */

export function resolvePeriodReminderTriggerInstant(
  window: Pick<ResolvedPeriodWindow, 'startInstant' | 'endInstant' | 'period'>,
): number | null {
  if (!window.period.ntfy_enabled || !window.period.ntfy_mode) {
    return null;
  }
  const offsetMs = window.period.ntfy_offset_min * 60_000;
  return window.period.ntfy_mode === 'pre_expiry'
    ? window.endInstant - offsetMs
    : window.startInstant + offsetMs;
}

export function isWithinDispatchWindow(
  nowMs: number,
  triggerInstant: number,
  endInstant: number,
): boolean {
  return triggerInstant <= nowMs && nowMs < endInstant;
}

export function isPeriodReminderDue(
  window: Pick<ResolvedPeriodWindow, 'startInstant' | 'endInstant' | 'period'>,
  nowMs: number,
): boolean {
  const triggerInstant = resolvePeriodReminderTriggerInstant(window);
  if (triggerInstant === null) return false;
  return isWithinDispatchWindow(nowMs, triggerInstant, window.endInstant);
}

export interface NightlyDigestWindow {
  digestInstant: number;
  dayEndInstant: number;
}

export function resolveNightlyDigestWindow(
  todayIslamicDate: string,
  settings: AppSettings,
): NightlyDigestWindow | null {
  if (!settings.digest_enabled || !settings.digest_hhmm) {
    return null;
  }

  let digestInstant = zonedWallClockToUtc(
    todayIslamicDate,
    settings.digest_hhmm,
    settings.iana_timezone,
  );

  if (settings.rollover_mode === 'MAGHRIB') {
    const prayers = computePrayerTimesForDay(todayIslamicDate, settings);
    // Under MAGHRIB rollover, `todayIslamicDate` is the civil date being summarized:
    // - Post-midnight digest (e.g. 00:30, before Fajr(D)) closes civil day D on the
    //   following civil morning D+1 during [digest(D+1), Fajr(D+1)).
    // - Afternoon pre-Maghrib digest ([Fajr(D), Maghrib(D))) fires during [digest(D), Maghrib(D)).
    // - Post-Maghrib evening digest (>= Maghrib(D), e.g. default 22:00) fires during
    //   [digest(D), Midnight(D+1)) summarizing the civil daytime D just completed.
    if (digestInstant < prayers.fajr) {
      const nextCivilDate = addDaysIso(todayIslamicDate, 1);
      digestInstant = zonedWallClockToUtc(
        nextCivilDate,
        settings.digest_hhmm,
        settings.iana_timezone,
      );
      const dayEndInstant = computePrayerTimesForDay(
        nextCivilDate,
        settings,
      ).fajr;
      return { digestInstant, dayEndInstant };
    }
    const dayEndInstant =
      digestInstant < prayers.maghrib
        ? prayers.maghrib
        : zonedWallClockToUtc(
            addDaysIso(todayIslamicDate, 1),
            '00:00',
            settings.iana_timezone,
          );
    return { digestInstant, dayEndInstant };
  }

  if (
    settings.rollover_mode === 'FAJR' &&
    digestInstant < computePrayerTimesForDay(todayIslamicDate, settings).fajr
  ) {
    digestInstant = zonedWallClockToUtc(
      addDaysIso(todayIslamicDate, 1),
      settings.digest_hhmm,
      settings.iana_timezone,
    );
  }

  const dayEndInstant = resolveIslamicDayEndInstant(todayIslamicDate, settings);
  return { digestInstant, dayEndInstant };
}
