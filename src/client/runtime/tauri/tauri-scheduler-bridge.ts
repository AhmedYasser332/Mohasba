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
  computeCompletedPeriodKeys,
  computeTrayPeriodWindows,
} from '@/domain/scheduler';
import { isTauriDesktopRuntime, tauriInvoke } from './tauri-invoke';

let knownSessionEpoch: number | null = null;
let syncQueue: Promise<void> = Promise.resolve();

export interface DesktopSchedulerSyncInput {
  settings: AppSettings;
  periods: readonly Period[];
  actions: readonly Action[];
  targetVersions: readonly TargetVersion[];
  dailyLogs: readonly DailyLog[];
  alarmRules: readonly AlarmRule[];
  hasLocalCustomAudio: boolean;
  userId: string;
  serverOrigin: string;
  nowMs?: number;
}

async function clearSchedulerStateDirect(): Promise<number | null> {
  try {
    const nextEpoch = await tauriInvoke<number>('clear_scheduler_state');
    knownSessionEpoch = nextEpoch;
    return nextEpoch;
  } catch {
    return null;
  }
}

/**
 * Clears all Rust-side account-scoped scheduler state (`scheduler-snapshot.json`,
 * `fired-ledger.json`, snooze/follow-up/quick queues, active audio & popup) and bumps
 * the monotonic `session_epoch`, serialized through `syncQueue` so concurrent syncs
 * cannot interleave or overwrite the wipe.
 */
export function clearDesktopSchedulerState(): Promise<void> {
  if (!isTauriDesktopRuntime()) return Promise.resolve();
  const run = async () => {
    await clearSchedulerStateDirect();
  };
  syncQueue = syncQueue.then(run, run);
  return syncQueue;
}

/**
 * Serializes and pushes a fresh 14-day desktop scheduler snapshot + positive
 * `completedPeriodKeys` + Tray `trayWindows` to the Rust alarm daemon.
 */
export function syncDesktopSchedulerSnapshot(
  input: DesktopSchedulerSyncInput,
): Promise<void> {
  if (!isTauriDesktopRuntime()) return Promise.resolve();

  const run = async () => {
    const nowMs = input.nowMs ?? Date.now();
    if (knownSessionEpoch === null) {
      knownSessionEpoch = await tauriInvoke<number>('get_scheduler_session_epoch');
    }

    const snapshot = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 14,
      deviceClass: 'desktop',
      hasLocalCustomAudio: input.hasLocalCustomAudio,
      settings: input.settings,
      periods: input.periods,
      actions: input.actions,
      targetVersions: input.targetVersions,
      dailyLogs: input.dailyLogs,
      alarmRules: input.alarmRules,
    });

    const completedPeriodKeys = computeCompletedPeriodKeys({
      nowMs,
      settings: input.settings,
      periods: input.periods,
      actions: input.actions,
      targetVersions: input.targetVersions,
      dailyLogs: input.dailyLogs,
    });

    const trayWindows = computeTrayPeriodWindows({
      nowMs,
      horizonDays: 14,
      settings: input.settings,
      periods: input.periods,
    });

    const sendWithEpoch = async (sessionEpoch: number) =>
      tauriInvoke<number>('sync_scheduler_snapshot', {
        payload: {
          sessionEpoch,
          serverOrigin: input.serverOrigin,
          userId: input.userId,
          completedPeriodKeys,
          trayWindows,
          snapshot,
        },
      });

    try {
      knownSessionEpoch = await sendWithEpoch(knownSessionEpoch);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Stale scheduler session_epoch')) {
        knownSessionEpoch = await tauriInvoke<number>('get_scheduler_session_epoch').catch(
          () => null,
        );
        return;
      }
      if (
        msg.includes('server_origin mismatch') ||
        msg.includes('user_id mismatch')
      ) {
        const freshEpoch = await clearSchedulerStateDirect();
        if (freshEpoch !== null) {
          try {
            knownSessionEpoch = await sendWithEpoch(freshEpoch);
          } catch {
            // Leave cleared on secondary failure
          }
        }
      }
    }
  };

  syncQueue = syncQueue.then(run, run);
  return syncQueue;
}
