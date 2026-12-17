import { isTauriDesktopRuntime, tauriInvoke } from './tauri-invoke';

export type DesktopPresenceMode = 'active_only' | 'always' | 'off';

export interface DesktopHotkeysConfig {
  toggleWindow: string | null;
  openNow: string | null;
  openOneGlance: string | null;
  openQadaa: string | null;
}

export interface DesktopPrefs {
  theme: 'light' | 'dark';
  closeToTray: boolean;
  autostartEnabled: boolean;
  autostartHidden: boolean;
  escHidesToTray: boolean;
  presenceMode: DesktopPresenceMode;
  idleThresholdMin: number;
  downgradeAlarmToGentle: boolean;
  volumePercent: number;
  fadeInSec: number;
  customSoundFile: string | null;
  hotkeys: DesktopHotkeysConfig;
  autoDownloadUpdates: boolean;
  autoInstallOnQuit: boolean;
  zoomPercent: number;
  nowCompactMode: boolean;
  compactAlwaysOnTop: boolean;
  compactHideOnBlur: boolean;
}

export interface HotkeySlotStatus {
  slot: 'toggleWindow' | 'openNow' | 'openOneGlance' | 'openQadaa' | string;
  shortcut: string | null;
  registered: boolean;
  error: string | null;
}

export interface HotkeysStatusResponse {
  config: DesktopHotkeysConfig;
  slots: HotkeySlotStatus[];
  waylandWarning: boolean;
}

export interface DesktopAction {
  kind:
    | 'open_now'
    | 'open_one_glance'
    | 'open_qadaa'
    | 'open_deep_link'
    | string;
  deepLinkUrl: string | null;
}

export interface QuickAlarmEntry {
  quickId: string;
  label: string;
  dueMs: number;
  soundId: string;
}

export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  theme: 'light',
  closeToTray: true,
  autostartEnabled: false,
  autostartHidden: true,
  escHidesToTray: false,
  presenceMode: 'active_only',
  idleThresholdMin: 5,
  downgradeAlarmToGentle: false,
  volumePercent: 80,
  fadeInSec: 4,
  customSoundFile: null,
  hotkeys: {
    toggleWindow: 'Ctrl+Alt+M',
    openNow: 'Ctrl+Alt+N',
    openOneGlance: 'Ctrl+Alt+G',
    openQadaa: 'Ctrl+Alt+,',
  },
  autoDownloadUpdates: true,
  autoInstallOnQuit: true,
  zoomPercent: 100,
  nowCompactMode: true,
  compactAlwaysOnTop: true,
  compactHideOnBlur: false,
};

export async function getDesktopPrefs(): Promise<DesktopPrefs> {
  if (!isTauriDesktopRuntime()) return DEFAULT_DESKTOP_PREFS;
  return tauriInvoke<DesktopPrefs>('desktop_prefs_get');
}

export async function setDesktopPrefs(prefs: DesktopPrefs): Promise<DesktopPrefs> {
  if (!isTauriDesktopRuntime()) return prefs;
  return tauriInvoke<DesktopPrefs>('desktop_prefs_set', { prefs });
}

export async function setDesktopPrefsTheme(
  theme: 'light' | 'dark',
): Promise<'light' | 'dark'> {
  if (!isTauriDesktopRuntime()) return theme;
  return tauriInvoke<'light' | 'dark'>('desktop_prefs_set_theme', { theme });
}

export async function getHotkeysStatus(): Promise<HotkeysStatusResponse> {
  if (!isTauriDesktopRuntime()) {
    return {
      config: DEFAULT_DESKTOP_PREFS.hotkeys,
      slots: [],
      waylandWarning: false,
    };
  }
  return tauriInvoke<HotkeysStatusResponse>('hotkeys_get_status');
}

export async function rebindHotkeys(
  config: DesktopHotkeysConfig,
): Promise<HotkeysStatusResponse> {
  if (!isTauriDesktopRuntime()) {
    return { config, slots: [], waylandWarning: false };
  }
  return tauriInvoke<HotkeysStatusResponse>('hotkeys_rebind', { config });
}

export async function hideMainToTray(): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await tauriInvoke<void>('hide_main_to_tray');
}

export async function takePendingDesktopAction(): Promise<DesktopAction | null> {
  if (!isTauriDesktopRuntime()) return null;
  return tauriInvoke<DesktopAction | null>('take_pending_desktop_action');
}

export async function updateTraySummary(label: string): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await tauriInvoke<void>('tray_update_summary', { label });
}

export async function pickCustomDesktopSound(): Promise<string | null> {
  if (!isTauriDesktopRuntime()) return null;
  return tauriInvoke<string | null>('custom_sound_pick');
}

export async function clearCustomDesktopSound(): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await tauriInvoke<void>('custom_sound_clear');
}

export async function triggerTestDesktopAlarm(
  alertStyle: 'gentle' | 'alarm',
  soundId: string,
): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await tauriInvoke<void>('test_alarm_trigger', { alertStyle, soundId });
}

export async function addQuickDesktopAlarm(
  minutes: number,
  label?: string | null,
): Promise<QuickAlarmEntry | null> {
  if (!isTauriDesktopRuntime()) return null;
  return tauriInvoke<QuickAlarmEntry>('quick_alarm_add', {
    minutes,
    label: label?.trim() || null,
  });
}

export async function cancelQuickDesktopAlarm(quickId: string): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  return tauriInvoke<boolean>('quick_alarm_cancel', { quickId });
}

export async function listQuickDesktopAlarms(): Promise<QuickAlarmEntry[]> {
  if (!isTauriDesktopRuntime()) return [];
  return tauriInvoke<QuickAlarmEntry[]>('quick_alarm_list');
}
