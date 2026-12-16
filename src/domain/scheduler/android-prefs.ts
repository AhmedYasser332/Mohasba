import { z } from 'zod';

export const ANDROID_AUTO_SILENCE_OPTIONS = [30, 60, 120, 180, 300] as const;
export type AndroidAutoSilenceSec = (typeof ANDROID_AUTO_SILENCE_OPTIONS)[number];

export const ANDROID_DESKTOP_PRIORITY_DELAY_OPTIONS = [0, 10, 15, 30] as const;
export type AndroidDesktopPriorityDelaySec =
  (typeof ANDROID_DESKTOP_PRIORITY_DELAY_OPTIONS)[number];

export const AndroidAutoSilenceSecSchema = z.union([
  z.literal(30),
  z.literal(60),
  z.literal(120),
  z.literal(180),
  z.literal(300),
]);

export const AndroidDesktopPriorityDelaySecSchema = z.union([
  z.literal(0),
  z.literal(10),
  z.literal(15),
  z.literal(30),
]);

export const AndroidRuntimePrefsSchema = z.object({
  autoSilenceSec: AndroidAutoSilenceSecSchema.default(120),
  gentleVolumeRampEnabled: z.boolean().default(true),
  desktopPriorityDelaySec: AndroidDesktopPriorityDelaySecSchema.default(15),
  alarmVolume: z.number().min(0.1).max(1.0).default(0.85),
  alarmVibrate: z.boolean().default(true),
  mutedUntilMs: z.number().int().positive().nullable().default(null),
  widgetPrivacyMode: z.boolean().default(false),
  hapticsEnabled: z.boolean().default(true),
});

export type AndroidRuntimePrefs = z.infer<typeof AndroidRuntimePrefsSchema>;

export const ANDROID_COMPACT_WIDGET_DEFAULT_PRIVACY = true;

export const ANDROID_DEFAULT_PREFS: Readonly<AndroidRuntimePrefs> = {
  autoSilenceSec: 120,
  gentleVolumeRampEnabled: true,
  desktopPriorityDelaySec: 15,
  alarmVolume: 0.85,
  alarmVibrate: true,
  mutedUntilMs: null,
  widgetPrivacyMode: false,
  hapticsEnabled: true,
};

/**
 * Resilient field-by-field normalizer for Android runtime preferences persisted
 * in Jetpack DataStore or JS storage so one malformed field never resets the rest.
 */
export function normalizeAndroidRuntimePrefs(raw: unknown): AndroidRuntimePrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...ANDROID_DEFAULT_PREFS };
  }
  const obj = raw as Record<string, unknown>;

  const autoSilence = AndroidAutoSilenceSecSchema.safeParse(obj.autoSilenceSec);
  const priorityDelay = AndroidDesktopPriorityDelaySecSchema.safeParse(
    obj.desktopPriorityDelaySec,
  );
  const rawVolume =
    typeof obj.alarmVolume === 'number' && Number.isFinite(obj.alarmVolume)
      ? Math.max(0.1, Math.min(1.0, obj.alarmVolume))
      : ANDROID_DEFAULT_PREFS.alarmVolume;
  const rawMuted =
    typeof obj.mutedUntilMs === 'number' &&
    Number.isFinite(obj.mutedUntilMs) &&
    obj.mutedUntilMs > 0
      ? Math.floor(obj.mutedUntilMs)
      : null;

  return {
    autoSilenceSec: autoSilence.success
      ? autoSilence.data
      : ANDROID_DEFAULT_PREFS.autoSilenceSec,
    gentleVolumeRampEnabled:
      typeof obj.gentleVolumeRampEnabled === 'boolean'
        ? obj.gentleVolumeRampEnabled
        : ANDROID_DEFAULT_PREFS.gentleVolumeRampEnabled,
    desktopPriorityDelaySec: priorityDelay.success
      ? priorityDelay.data
      : ANDROID_DEFAULT_PREFS.desktopPriorityDelaySec,
    alarmVolume: Math.round(rawVolume * 100) / 100,
    alarmVibrate:
      typeof obj.alarmVibrate === 'boolean'
        ? obj.alarmVibrate
        : ANDROID_DEFAULT_PREFS.alarmVibrate,
    mutedUntilMs: rawMuted,
    widgetPrivacyMode:
      typeof obj.widgetPrivacyMode === 'boolean'
        ? obj.widgetPrivacyMode
        : ANDROID_DEFAULT_PREFS.widgetPrivacyMode,
    hapticsEnabled:
      typeof obj.hapticsEnabled === 'boolean'
        ? obj.hapticsEnabled
        : ANDROID_DEFAULT_PREFS.hapticsEnabled,
  };
}
