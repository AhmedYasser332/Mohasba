import {
  buildNightlyDigestNotificationDomain,
  hasUnloggedItemForDueWindow as hasUnloggedItemForDueWindowDomain,
} from '@/domain/scheduler/reminder-eligibility';
import type { ResolvedPeriodWindow } from '@/domain/prayer-engine';
import type {
  Action,
  AppSettings,
  DailyLog,
  Period,
  TargetVersion,
} from '@/domain/types';

export function hasUnloggedItemForDueWindow(params: {
  window: ResolvedPeriodWindow;
  windows3Day: ResolvedPeriodWindow[];
  periods: Period[];
  periodsById: ReadonlyMap<string, Period>;
  actions: Action[];
  logsByKey: ReadonlyMap<string, DailyLog>;
  settings: AppSettings;
}): boolean {
  const windowsForDate = new Map(
    params.windows3Day
      .filter((win) => win.islamicDate === params.window.islamicDate)
      .map((win) => [win.periodId, win]),
  );
  return hasUnloggedItemForDueWindowDomain({
    window: params.window,
    windowsForDate,
    periods: params.periods,
    periodsById: params.periodsById,
    actions: params.actions,
    logsByKey: params.logsByKey,
    settings: params.settings,
  });
}

export function buildNightlyDigestNotification(params: {
  actions: Action[];
  periods: Period[];
  targetVersions: TargetVersion[];
  logs: DailyLog[];
  settings: AppSettings;
  todayIslamicDate: string;
  nowMs: number;
}): { body: string; relativeUrl: string } | null {
  return buildNightlyDigestNotificationDomain(params);
}
