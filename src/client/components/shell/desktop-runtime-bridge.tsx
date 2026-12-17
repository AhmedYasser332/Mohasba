'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { computeNeutralTrayState } from '@/domain';
import type { AppView } from './shell-nav-config';
import {
  getThemeServerSnapshot,
  getThemeSnapshot,
  subscribeThemeChange,
} from './shell-nav-config';
import { getConfiguredServerOrigin } from '../../runtime/server-config';
import {
  getDesktopPrefs,
  setDesktopPrefsTheme,
  takePendingDesktopAction,
  type DesktopAction,
  type DesktopPrefs,
} from '../../runtime/tauri/tauri-desktop-prefs';
import {
  isTauriDesktopRuntime,
  tauriListen,
} from '../../runtime/tauri/tauri-invoke';
import {
  clearDesktopSchedulerState,
  setDesktopSchedulerServerOrigin,
  syncDesktopSchedulerSnapshot,
} from '../../runtime/tauri/tauri-scheduler-bridge';
import { initDesktopUpdaterBridge } from '../../runtime/tauri/tauri-updater';
import { updateNeutralTrayState } from '../../runtime/tauri/tauri-window-controls';
import { useMohasba, useMohasbaClock } from '../../store/mohasba-provider';
import {
  requestNowFocusFirstUnlogged,
  requestNowLiveReset,
} from '../views/now-view/now-focus-settle';

function executeDesktopAction(
  action: DesktopAction,
  callbacks: {
    onNavigate: (view: AppView) => void;
    onSetOneGlanceMode: (enabled: boolean) => void;
    onNavigateInternalHref: (href: string) => void;
  },
): void {
  if (action.kind === 'open_now') {
    requestNowLiveReset();
    requestNowFocusFirstUnlogged();
    callbacks.onNavigate('now');
    window.dispatchEvent(new CustomEvent('mohasba:now-reset-live'));
    return;
  }
  if (action.kind === 'open_one_glance') {
    callbacks.onSetOneGlanceMode(true);
    callbacks.onNavigate('week');
    return;
  }
  if (action.kind === 'open_qadaa') {
    callbacks.onSetOneGlanceMode(false);
    callbacks.onNavigate('qadaa');
    return;
  }
  if (action.kind === 'open_deep_link' && action.deepLinkUrl) {
    callbacks.onNavigateInternalHref(action.deepLinkUrl);
    const targetsNowView =
      !action.deepLinkUrl.includes('view=week') &&
      !action.deepLinkUrl.includes('view=qadaa') &&
      !action.deepLinkUrl.includes('view=analytics') &&
      !action.deepLinkUrl.includes('view=settings');
    if (targetsNowView) {
      const hasExplicitTarget =
        action.deepLinkUrl.includes('date=') ||
        action.deepLinkUrl.includes('period=');
      if (!hasExplicitTarget) {
        requestNowLiveReset();
        window.dispatchEvent(new CustomEvent('mohasba:now-reset-live'));
      }
      requestNowFocusFirstUnlogged();
    }
  }
}

interface DesktopRuntimeBridgeProps {
  onNavigate: (view: AppView) => void;
  onSetOneGlanceMode: (enabled: boolean) => void;
  onNavigateInternalHref: (href: string) => void;
}

const SNAPSHOT_SYNC_DEBOUNCE_MS = 500;
const PRE_FIRE_REFRESH_COOLDOWN_MS = 25_000;

/**
 * Headless runtime bridge active strictly inside the Tauri v2 Desktop shell.
 * Keeps `app-shell.tsx` clean while orchestrating:
 * - Cold-boot `pending_desktop_action` drain + live Tray/Hotkey action routing
 * - `mohasba://pre-fire-refresh` hidden-Tray delta sync before `onlyIfUnlogged` alarms
 * - Light/Dark theme mirror to Rust `DesktopPrefs` (so `alarm-popup` matches live)
 * - Debounced 14-day scheduler snapshot + `completedPeriodKeys` + `trayWindows` sync
 * - Complete Rust scheduler wipe on `authStatus === 'locked'` (logout or 401) or account switch
 * - Optional `Esc`-to-Tray hiding when no modal/dialog or editable control is active
 */
export function DesktopRuntimeBridge({
  onNavigate,
  onSetOneGlanceMode,
  onNavigateInternalHref,
}: DesktopRuntimeBridgeProps) {
  const {
    hydrated,
    authStatus,
    currentUser,
    settings,
    periods,
    actions,
    targetVersions,
    alarmRules,
    logs,
    refreshBootstrap,
  } = useMohasba();
  const { nowMs } = useMohasbaClock();

  const theme = useSyncExternalStore(
    subscribeThemeChange,
    getThemeSnapshot,
    getThemeServerSnapshot,
  );

  const prefsRef = useRef<DesktopPrefs | null>(null);
  const [prefsReady, setPrefsReady] = useState(false);
  const [customAudioRev, setCustomAudioRev] = useState(0);
  const lastUserIdRef = useRef<string | null>(null);
  const lastPreFireRefreshRef = useRef<number>(0);
  const lastNeutralTrayJsonRef = useRef<string>('');

  const dispatchDesktopAction = useRef((action: DesktopAction) => {
    executeDesktopAction(action, {
      onNavigate,
      onSetOneGlanceMode,
      onNavigateInternalHref,
    });
  });

  useEffect(() => {
    dispatchDesktopAction.current = (action: DesktopAction) => {
      executeDesktopAction(action, {
        onNavigate,
        onSetOneGlanceMode,
        onNavigateInternalHref,
      });
    };
  }, [onNavigate, onNavigateInternalHref, onSetOneGlanceMode]);

  // 1. Hydrate desktop prefs + drain pending desktop action + register Tauri event listeners
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    let active = true;
    const unlisteners: Array<() => void> = [];
    unlisteners.push(initDesktopUpdaterBridge());

    void getDesktopPrefs()
      .then((loaded) => {
        if (!active) return;
        prefsRef.current = loaded;
        setPrefsReady(true);
        if (loaded.customSoundFile) {
          setCustomAudioRev((r) => r + 1);
        }
      })
      .catch(() => {
        if (active) setPrefsReady(true);
      });

    void takePendingDesktopAction()
      .then((pending) => {
        if (active && pending) {
          dispatchDesktopAction.current(pending);
        }
      })
      .catch(() => {});

    void tauriListen<DesktopAction>('mohasba://desktop-action', (action) => {
      if (active && action) {
        // Drain Rust's pending_action slot immediately so later WebView reloads never replay it
        void takePendingDesktopAction().catch(() => {});
        dispatchDesktopAction.current(action);
      }
    }).then((fn) => {
      if (active) unlisteners.push(fn);
      else fn();
    });

    void tauriListen<unknown>('mohasba://pre-fire-refresh', () => {
      if (!active) return;
      const now = Date.now();
      if (now - lastPreFireRefreshRef.current < PRE_FIRE_REFRESH_COOLDOWN_MS) {
        return;
      }
      lastPreFireRefreshRef.current = now;
      void refreshBootstrap({ full: false }).catch(() => {});
    }).then((fn) => {
      if (active) unlisteners.push(fn);
      else fn();
    });

    const onPrefsUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<DesktopPrefs>).detail;
      if (detail) {
        const customChanged =
          (prefsRef.current?.customSoundFile ?? null) !==
          (detail.customSoundFile ?? null);
        prefsRef.current = detail;
        if (customChanged) {
          setCustomAudioRev((r) => r + 1);
        }
      }
    };
    window.addEventListener('mohasba:desktop-prefs-updated', onPrefsUpdated);

    return () => {
      active = false;
      window.removeEventListener('mohasba:desktop-prefs-updated', onPrefsUpdated);
      for (const fn of unlisteners) fn();
    };
  }, [refreshBootstrap]);

  // 2. Sync Light/Dark theme via narrow theme-only command (never clobbers other prefs)
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    let cancelled = false;
    void setDesktopPrefsTheme(theme)
      .then((savedTheme) => {
        if (cancelled) return;
        if (prefsRef.current) {
          prefsRef.current = { ...prefsRef.current, theme: savedTheme };
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [theme]);

  // 3. Wipe Rust scheduler state on logout / 401 lock / account switch & keep serverOrigin synced
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    if (authStatus === 'locked') {
      lastUserIdRef.current = null;
      void clearDesktopSchedulerState();
      return;
    }
    if (authStatus === 'unlocked' && currentUser?.id) {
      if (lastUserIdRef.current && lastUserIdRef.current !== currentUser.id) {
        void clearDesktopSchedulerState();
      }
      lastUserIdRef.current = currentUser.id;
      void setDesktopSchedulerServerOrigin(getConfiguredServerOrigin());
    }
  }, [authStatus, currentUser?.id]);

  // 4. Debounced 500ms snapshot sync into Rust offline alarm daemon (waits for initial prefs so hasLocalCustomAudio never races)
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    if (
      !prefsReady ||
      !hydrated ||
      authStatus !== 'unlocked' ||
      !settings ||
      !currentUser?.id
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      const origin = getConfiguredServerOrigin();
      if (!origin) return;
      const hasLocalCustomAudio = Boolean(prefsRef.current?.customSoundFile);
      void syncDesktopSchedulerSnapshot({
        settings,
        periods,
        actions,
        targetVersions,
        dailyLogs: logs,
        alarmRules,
        hasLocalCustomAudio,
        userId: currentUser.id,
        serverOrigin: origin,
      });
    }, SNAPSHOT_SYNC_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [
    hydrated,
    authStatus,
    currentUser?.id,
    settings,
    periods,
    actions,
    targetVersions,
    alarmRules,
    logs,
    prefsReady,
    customAudioRev,
  ]);

  // 5. Push strictly neutral anti-riyaa tray state to Rust (Rust's unthrottled 60s loop
  //    keeps the countdown fresh even while `main` WebView is hidden in Tray).
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    if (!hydrated && authStatus === 'checking') return;
    const neutral = computeNeutralTrayState({
      authUnlocked: authStatus === 'unlocked',
      periods,
      actions,
      dailyLogs: logs,
      settings,
      nowMs,
    });
    const sig = JSON.stringify(neutral);
    if (sig === lastNeutralTrayJsonRef.current) return;
    lastNeutralTrayJsonRef.current = sig;
    void updateNeutralTrayState(neutral).catch(() => {});
  }, [actions, authStatus, hydrated, logs, nowMs, periods, settings]);

  return null;
}
