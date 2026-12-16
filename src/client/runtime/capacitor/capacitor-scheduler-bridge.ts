import type {
  Action,
  AlarmRule,
  AppSettings,
  DailyLog,
  Period,
  TargetVersion,
} from '@/domain';
import {
  buildNativeSchedulerSnapshot,
  buildWidgetHorizonSnapshot,
} from '@/domain/scheduler';
import {
  getMohasbaWidgetBridgePlugin,
  isCapacitorNativeRuntime,
} from './capacitor-plugins';

export interface CapacitorSnapshotSyncInput {
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  dailyLogs: readonly DailyLog[];
  alarmRules: readonly AlarmRule[];
  userId: string;
  serverOrigin: string;
  nowMs?: number;
}

let syncChain: Promise<void> = Promise.resolve();

/**
 * Clears all native Android widget & scheduler snapshot files (and bumps `sessionEpoch`)
 * serialized through `syncChain` so concurrent pushes can never overwrite a logout/origin-switch wipe.
 */
export function clearCapacitorWidgetState(): Promise<void> {
  if (!isCapacitorNativeRuntime()) return Promise.resolve();
  const run = async () => {
    try {
      await getMohasbaWidgetBridgePlugin().clearWidgetState();
    } catch {
      // ignore if native bridge unavailable
    }
  };
  syncChain = syncChain.then(run, run);
  return syncChain;
}

/**
 * Builds and serializes both the compact 14-day `WidgetHorizonSnapshot` (`version: 2`)
 * and `NativeSchedulerSnapshot` (`deviceClass: 'mobile'`) into Kotlin `SnapshotStore`,
 * triggering immediate `0ms` Glance widget & alarm reschedule updates.
 */
export function syncCapacitorWidgetSnapshot(
  input: CapacitorSnapshotSyncInput,
): Promise<void> {
  if (!isCapacitorNativeRuntime()) return Promise.resolve();
  const run = async () => {
    const nowMs = input.nowMs ?? Date.now();
    const widgetHorizon = buildWidgetHorizonSnapshot({
      nowMs,
      horizonDays: 14,
      settings: input.settings,
      periods: input.periods,
      actions: input.actions,
      targetVersions: input.targetVersions,
      dailyLogs: input.dailyLogs,
    });
    const schedulerSnapshot = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 14,
      deviceClass: 'mobile',
      settings: input.settings,
      periods: input.periods,
      actions: input.actions,
      targetVersions: input.targetVersions,
      dailyLogs: input.dailyLogs,
      alarmRules: input.alarmRules,
    });

    try {
      await getMohasbaWidgetBridgePlugin().syncWidgetHorizon({
        serverOrigin: input.serverOrigin,
        userId: input.userId,
        widgetHorizonJson: JSON.stringify(widgetHorizon),
        schedulerSnapshotJson: JSON.stringify(schedulerSnapshot),
      });
    } catch {
      // Non-fatal: background worker or next WebView mutation will resync
    }
  };
  syncChain = syncChain.then(run, run);
  return syncChain;
}
