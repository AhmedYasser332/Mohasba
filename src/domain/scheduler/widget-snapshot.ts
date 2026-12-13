import { computeAppBadgeCount } from '../badge';
import { computeRemainingCountsForBadge } from '../badge-counts';
import { formatHijriDateAr, isWhiteDayHijri } from '../hijri';
import { resolveActiveWindow } from '../prayer-engine';
import { getOpenQadaaQueue } from '../qadaa';
import type {
  Action,
  AppSettings,
  DailyLog,
  Period,
  TargetVersion,
} from '../types';
import type { WidgetSnapshot } from './alarm-types';

/**
 * Pure-TS builder for the cross-platform `WidgetSnapshot` consumed by Tauri tray/mini-widget
 * (`v2.3`) and Android Jetpack Glance widgets (`v2.4`). Reuses `prayer-engine`, `badge-counts`,
 * `qadaa`, and `hijri` with zero duplicated domain math.
 */
export function buildWidgetSnapshot(params: {
  nowMs: number;
  todayIslamicDate: string;
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  dailyLogs: readonly DailyLog[];
  logsByKey: ReadonlyMap<string, DailyLog>;
}): WidgetSnapshot {
  const {
    nowMs,
    todayIslamicDate,
    settings,
    periods,
    actions,
    targetVersions,
    dailyLogs,
    logsByKey,
  } = params;

  const { primaryWindow, windows3Day } = resolveActiveWindow(
    nowMs,
    [...periods],
    settings,
  );

  const { activePeriodRemaining, todayTotalRemaining } =
    computeRemainingCountsForBadge({
      nowMs,
      todayIslamicDate,
      settings,
      periods,
      actions,
      logsByKey,
    });

  const openQadaaCount = getOpenQadaaQueue({
    actions,
    periods,
    targetVersions,
    logs: dailyLogs,
    todayIslamicDate,
  }).length;

  const badgeCount = computeAppBadgeCount({
    mode: settings.app_badge_mode,
    activePeriodRemaining,
    todayTotalRemaining,
    openQadaaCount,
  });

  const nextWindowRaw =
    windows3Day
      .filter((w) => w.startInstant > nowMs)
      .sort((a, b) => {
        if (a.startInstant !== b.startInstant) {
          return a.startInstant - b.startInstant;
        }
        return a.period.sort_order - b.period.sort_order;
      })[0] ?? null;

  return {
    islamicDate: todayIslamicDate,
    hijriLabel:
      settings.show_hijri_date !== false
        ? formatHijriDateAr(todayIslamicDate)
        : null,
    isWhiteDay:
      settings.show_hijri_date !== false
        ? isWhiteDayHijri(todayIslamicDate)
        : false,
    activeWindow: primaryWindow
      ? {
          periodId: primaryWindow.periodId,
          title: primaryWindow.period.title,
          islamicDate: primaryWindow.islamicDate,
          startInstantMs: primaryWindow.startInstant,
          endInstantMs: primaryWindow.endInstant,
          remainingCount: activePeriodRemaining,
        }
      : null,
    nextWindow: nextWindowRaw
      ? {
          periodId: nextWindowRaw.periodId,
          title: nextWindowRaw.period.title,
          islamicDate: nextWindowRaw.islamicDate,
          startInstantMs: nextWindowRaw.startInstant,
          endInstantMs: nextWindowRaw.endInstant,
        }
      : null,
    todayRemainingCount: todayTotalRemaining,
    openQadaaCount,
    badgeCount,
    computedAtMs: nowMs,
  };
}
