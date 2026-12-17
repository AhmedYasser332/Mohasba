import {
  isTauriDesktopRuntime,
  tauriInvoke,
  tauriListen,
} from './tauri-invoke';
import type { NeutralTrayState } from '@/domain';

export type DesktopWindowMode = 'full' | 'compact_now';

export interface DesktopWindowState {
  mode: DesktopWindowMode;
  isFullscreen: boolean;
  zoomPercent: number;
  effectiveZoomPercent: number;
  maxEffectiveZoomPercent: number;
}

export const DEFAULT_DESKTOP_WINDOW_STATE: DesktopWindowState = {
  mode: 'full',
  isFullscreen: false,
  zoomPercent: 100,
  effectiveZoomPercent: 100,
  maxEffectiveZoomPercent: 175,
};

export type DesktopEscapeOutcome =
  | 'exited_fullscreen'
  | 'hidden_compact'
  | 'hidden_tray'
  | 'noop';

export const EVENT_WINDOW_STATE_CHANGED = 'mohasba://window-state-changed';

export async function getDesktopWindowState(): Promise<DesktopWindowState> {
  if (!isTauriDesktopRuntime()) return DEFAULT_DESKTOP_WINDOW_STATE;
  return tauriInvoke<DesktopWindowState>('window_get_state');
}

export async function setDesktopZoom(
  zoomPercent: number,
): Promise<DesktopWindowState> {
  const clamped = Math.max(70, Math.min(175, Math.round(zoomPercent)));
  if (!isTauriDesktopRuntime()) {
    return {
      ...DEFAULT_DESKTOP_WINDOW_STATE,
      zoomPercent: clamped,
      effectiveZoomPercent: clamped,
    };
  }
  return tauriInvoke<DesktopWindowState>('window_set_zoom', {
    zoomPercent: clamped,
  });
}

export async function toggleDesktopFullscreen(): Promise<boolean> {
  if (!isTauriDesktopRuntime()) return false;
  return tauriInvoke<boolean>('window_toggle_fullscreen');
}

export async function handleDesktopEscape(): Promise<DesktopEscapeOutcome> {
  if (!isTauriDesktopRuntime()) return 'noop';
  return tauriInvoke<DesktopEscapeOutcome>('window_handle_escape');
}

export async function reportDesktopViewContext(
  authenticated: boolean,
  view: string,
  oneGlanceActive: boolean,
): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await tauriInvoke<void>('window_report_view_context', {
    authenticated,
    view,
    oneGlanceActive,
  });
}

export async function enterCompactNow(
  persistPref: boolean,
): Promise<DesktopWindowState> {
  if (!isTauriDesktopRuntime()) return DEFAULT_DESKTOP_WINDOW_STATE;
  return tauriInvoke<DesktopWindowState>('window_enter_compact_now', {
    persistPref,
  });
}

export async function exitCompactNow(
  persistPref: boolean,
): Promise<DesktopWindowState> {
  if (!isTauriDesktopRuntime()) return DEFAULT_DESKTOP_WINDOW_STATE;
  return tauriInvoke<DesktopWindowState>('window_exit_compact_now', {
    persistPref,
  });
}

export async function updateNeutralTrayState(
  payload: NeutralTrayState,
): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await tauriInvoke<void>('tray_update_neutral_state', { payload });
}

export function listenDesktopWindowState(
  handler: (state: DesktopWindowState) => void,
): Promise<() => void> {
  if (!isTauriDesktopRuntime()) {
    return Promise.resolve(() => {});
  }
  return tauriListen<DesktopWindowState>(EVENT_WINDOW_STATE_CHANGED, (next) => {
    if (next) handler(next);
  });
}
