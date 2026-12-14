'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { AppView } from './shell-nav-config';
import {
  getThemeServerSnapshot,
  getThemeSnapshot,
  isEditableElement,
  subscribeThemeChange,
} from './shell-nav-config';
import { getConfiguredServerOrigin } from '../../runtime/server-config';
import {
  getDesktopPrefs,
  hideMainToTray,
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
  syncDesktopSchedulerSnapshot,
} from '../../runtime/tauri/tauri-scheduler-bridge';
import { initDesktopUpdaterBridge } from '../../runtime/tauri/tauri-updater';
import { useMohasba } from '../../store/mohasba-provider';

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

  const dispatchDesktopAction = useRef((action: DesktopAction) => {
    if (action.kind === 'open_now') {
      onNavigate('now');
      return;
    }
    if (action.kind === 'open_one_glance') {
      onSetOneGlanceMode(true);
      onNavigate('week');
      return;
    }
    if (action.kind === 'open_deep_link' && action.deepLinkUrl) {
      onNavigateInternalHref(action.deepLinkUrl);
    }
  });

  useEffect(() => {
    dispatchDesktopAction.current = (action: DesktopAction) => {
      if (action.kind === 'open_now') {
        onNavigate('now');
        return;
      }
      if (action.kind === 'open_one_glance') {
        onSetOneGlanceMode(true);
        onNavigate('week');
        return;
      }
      if (action.kind === 'open_deep_link' && action.deepLinkUrl) {
        onNavigateInternalHref(action.deepLinkUrl);
      }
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

  // 3. Wipe Rust scheduler state on logout / 401 lock / account switch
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

  // 5. Optional Esc-to-Tray shortcut when enabled and no modal/input is open
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (!prefsRef.current?.escHidesToTray) return;
      if (isEditableElement(e.target)) return;
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], .modal-backdrop, .dialog-backdrop',
        )
      ) {
        return;
      }
      e.preventDefault();
      void hideMainToTray();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return null;
}
