import { ANDROID_DEFAULT_PREFS } from '@/domain';
import { setCapacitorHapticsEnabled } from './capacitor-haptics';
import {
  getMohasbaAlarmSchedulerPlugin,
  isCapacitorNativeRuntime,
  type AndroidReliabilitySettingTarget,
  type NativeAndroidAlarmPrefs,
  type NativeAndroidReliabilityStatus,
} from './capacitor-plugins';

export const DEFAULT_ANDROID_ALARM_PREFS: Readonly<NativeAndroidAlarmPrefs> = {
  autoSilenceSec: ANDROID_DEFAULT_PREFS.autoSilenceSec,
  gentleVolumeRampEnabled: ANDROID_DEFAULT_PREFS.gentleVolumeRampEnabled,
  desktopPriorityDelaySec: ANDROID_DEFAULT_PREFS.desktopPriorityDelaySec,
  alarmVolume: ANDROID_DEFAULT_PREFS.alarmVolume,
  alarmVibrate: ANDROID_DEFAULT_PREFS.alarmVibrate,
  hapticsEnabled: ANDROID_DEFAULT_PREFS.hapticsEnabled,
  mutedUntilMs: ANDROID_DEFAULT_PREFS.mutedUntilMs,
  alarmPrivacyMode: ANDROID_DEFAULT_PREFS.widgetPrivacyMode,
};

export async function getAndroidAlarmPrefs(): Promise<NativeAndroidAlarmPrefs> {
  if (!isCapacitorNativeRuntime()) {
    return { ...DEFAULT_ANDROID_ALARM_PREFS };
  }
  const prefs = await getMohasbaAlarmSchedulerPlugin().getAlarmPrefs();
  setCapacitorHapticsEnabled(prefs.hapticsEnabled);
  return prefs;
}

export async function updateAndroidAlarmPrefs(
  patch: Partial<NativeAndroidAlarmPrefs>,
): Promise<NativeAndroidAlarmPrefs> {
  if (!isCapacitorNativeRuntime()) {
    const merged = { ...DEFAULT_ANDROID_ALARM_PREFS, ...patch };
    setCapacitorHapticsEnabled(merged.hapticsEnabled);
    return merged;
  }
  const updated = await getMohasbaAlarmSchedulerPlugin().updateAlarmPrefs(patch);
  setCapacitorHapticsEnabled(updated.hapticsEnabled);
  return updated;
}

export async function rescheduleAndroidAlarms(): Promise<number> {
  if (!isCapacitorNativeRuntime()) return 0;
  const res = await getMohasbaAlarmSchedulerPlugin().rescheduleAlarms();
  return res.scheduledCount;
}

export async function cancelAllAndroidAlarms(): Promise<void> {
  if (!isCapacitorNativeRuntime()) return;
  await getMohasbaAlarmSchedulerPlugin().cancelAllAlarms();
}

export async function testAndroidNaturalSound(
  soundId: string,
  volume?: number,
): Promise<void> {
  if (!isCapacitorNativeRuntime()) return;
  await getMohasbaAlarmSchedulerPlugin().testNaturalSound({ soundId, volume });
}

export async function getAndroidReliabilityStatus(): Promise<NativeAndroidReliabilityStatus | null> {
  if (!isCapacitorNativeRuntime()) return null;
  return getMohasbaAlarmSchedulerPlugin().getReliabilityStatus();
}

export async function openAndroidReliabilitySetting(
  target: AndroidReliabilitySettingTarget,
): Promise<void> {
  if (!isCapacitorNativeRuntime()) return;
  await getMohasbaAlarmSchedulerPlugin().openReliabilitySetting({ target });
}
