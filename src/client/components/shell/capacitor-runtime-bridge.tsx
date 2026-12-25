'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { App } from '@capacitor/app';
import type { PluginListenerHandle } from '@capacitor/core';
import type { AppView } from './shell-nav-config';
import { getAndroidAlarmPrefs } from '../../runtime/capacitor/capacitor-alarm-prefs';
import { setDefaultBackNavigationHandler } from '../../runtime/capacitor/capacitor-back-button';
import {
  getMohasbaWidgetBridgePlugin,
  isCapacitorNativeRuntime,
  type NativeDeepLinkPayload,
} from '../../runtime/capacitor/capacitor-plugins';
import { syncAndroidFcmTokenToServer } from '../../runtime/capacitor/capacitor-push';
import {
  clearCapacitorWidgetState,
  syncCapacitorWidgetSnapshot,
} from '../../runtime/capacitor/capacitor-scheduler-bridge';
import { reconcileNativeWidgetQueue } from '../../runtime/capacitor/capacitor-widget-reconciler';
import { getConfiguredServerOrigin } from '../../runtime/server-config';
import { useMohasba } from '../../store/mohasba-provider';

interface CapacitorRuntimeBridgeProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  onNavigateInternalHref: (href: string) => void;
}

const SNAPSHOT_SYNC_DEBOUNCE_MS = 500;

/**
 * Headless runtime bridge active strictly inside the Capacitor Android shell.
 * Mirrors `DesktopRuntimeBridge` without bloating `app-shell.tsx`:
 * - Drains cold-start `consumePendingDeepLink()` & listens to live `deepLinkReceived`
 *   (routing percentage widget taps cleanly to `NowView` via `mohasba:open-action-percent`).
 * - Runs two-phase `reconcileNativeWidgetQueue()` on unlock & app resume BEFORE flushing outbox.
 * - Debounces 500ms `syncCapacitorWidgetSnapshot()` pushing both 14-day `WidgetHorizonSnapshot`
 *   and `NativeSchedulerSnapshot` to Kotlin `SnapshotStore` -> instant Glance + AlarmManager updates.
 * - Clears widget + alarms on `authStatus === 'locked'` (logout / 401) or account switch.
 * - Wires hardware back-button fallback navigating secondary views back to `'now'`.
 */
export function CapacitorRuntimeBridge({
  activeView,
  onNavigate,
  onNavigateInternalHref,
}: CapacitorRuntimeBridgeProps) {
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
    flushOutbox,
    refreshBootstrap,
  } = useMohasba();

  const currentUserId = currentUser?.id ?? null;
  const workspaceReady =
    hydrated &&
    authStatus === 'unlocked' &&
    Boolean(currentUserId) &&
    Boolean(settings?.onboarding_completed);

  const [readySessionGen, setReadySessionGen] = useState<number>(0);
  const activeSessionGenRef = useRef<number>(0);
  const lastUserIdRef = useRef<string | null>(null);
  const reconcileInFlightRef = useRef(false);
  const lifecycleChainRef = useRef<Promise<void>>(Promise.resolve());
  const activeViewRef = useRef<AppView>(activeView);
  const workspaceReadyRef = useRef<boolean>(workspaceReady);
  const currentUserIdRef = useRef<string | null>(currentUserId);
  const bufferedDeepLinkRef = useRef<NativeDeepLinkPayload | null>(null);
  const handleDeepLinkRef = useRef<(link: NativeDeepLinkPayload) => void>(() => {});
  const runReconcileRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);

  useEffect(() => {
    workspaceReadyRef.current = workspaceReady;
  }, [workspaceReady]);

  const handleDeepLink = useCallback(
    (link: NativeDeepLinkPayload) => {
      if (!link?.appUrl) return;
      onNavigateInternalHref(link.appUrl);
      if (link.view === 'now' && link.actionId && link.openPercent) {
        window.setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('mohasba:open-action-percent', {
              detail: { actionId: link.actionId },
            }),
          );
        }, 60);
      }
    },
    [onNavigateInternalHref],
  );

  const runWidgetReconciliation = useCallback(async () => {
    if (!isCapacitorNativeRuntime() || reconcileInFlightRef.current) return;
    if (authStatus !== 'unlocked' || !currentUserId) return;
    const origin = getConfiguredServerOrigin();
    if (!origin) return;

    reconcileInFlightRef.current = true;
    try {
      const outcome = await reconcileNativeWidgetQueue({
        serverOrigin: origin,
        userId: currentUserId,
      });
      if (outcome.needsDeltaRefresh) {
        await refreshBootstrap({ full: false }).catch(() => {});
      }
      if (outcome.needsFlush) {
        await flushOutbox().catch(() => {});
      }
    } catch {
      // Non-fatal: next resume or WorkManager cycle will retry
    } finally {
      reconcileInFlightRef.current = false;
    }
  }, [authStatus, currentUserId, flushOutbox, refreshBootstrap]);

  useEffect(() => {
    handleDeepLinkRef.current = handleDeepLink;
  }, [handleDeepLink]);

  useEffect(() => {
    runReconcileRef.current = runWidgetReconciliation;
  }, [runWidgetReconciliation]);

  // 1. Register default hardware back-button navigation (secondary views -> 'now', 'now' -> minimize)
  useEffect(() => {
    if (!isCapacitorNativeRuntime()) return;
    setDefaultBackNavigationHandler(() => {
      if (activeViewRef.current !== 'now') {
        onNavigate('now');
        return true;
      }
      return false;
    });
    return () => {
      setDefaultBackNavigationHandler(null);
    };
  }, [onNavigate]);

  // 2. Register native listeners ONCE (`[]`) so auth transitions never tear down/drop live deep links
  useEffect(() => {
    if (!isCapacitorNativeRuntime()) return;
    let active = true;
    const handles: Array<{ remove: () => Promise<void> }> = [];
    const bridge = getMohasbaWidgetBridgePlugin();

    void getAndroidAlarmPrefs().catch(() => {});

    if (typeof bridge.addListener === 'function') {
      void bridge
        .addListener('deepLinkReceived', (payload) => {
          if (!active || !payload) return;
          if (workspaceReadyRef.current) {
            handleDeepLinkRef.current(payload);
          } else {
            bufferedDeepLinkRef.current = payload;
          }
        })
        .then((handle) => {
          if (active) handles.push(handle);
          else void handle.remove().catch(() => {});
        })
        .catch(() => {});
    }

    let appStateHandle: PluginListenerHandle | null = null;
    void App.addListener('appStateChange', ({ isActive }) => {
      if (active && isActive) {
        lifecycleChainRef.current = lifecycleChainRef.current.then(
          () => runReconcileRef.current(),
          () => runReconcileRef.current(),
        );
        if (workspaceReadyRef.current && currentUserIdRef.current) {
          void syncAndroidFcmTokenToServer({
            userId: currentUserIdRef.current,
          });
        }
        if (workspaceReadyRef.current) {
          void bridge
            .consumePendingDeepLink()
            .then((res) => {
              if (active && res?.deepLink) {
                handleDeepLinkRef.current(res.deepLink);
              }
            })
            .catch(() => {});
        }
      }
    })
      .then((handle) => {
        if (active) appStateHandle = handle;
        else void handle.remove().catch(() => {});
      })
      .catch(() => {});

    const onVisibility = () => {
      if (active && document.visibilityState === 'visible') {
        lifecycleChainRef.current = lifecycleChainRef.current.then(
          () => runReconcileRef.current(),
          () => runReconcileRef.current(),
        );
      }
    };
    const onOnline = () => {
      if (active && workspaceReadyRef.current && currentUserIdRef.current) {
        void syncAndroidFcmTokenToServer({
          userId: currentUserIdRef.current,
        });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      if (appStateHandle) {
        void appStateHandle.remove().catch(() => {});
      }
      for (const h of handles) {
        void h.remove().catch(() => {});
      }
    };
  }, []);

  // 2b. Drain cold-start / buffered deep link ONLY once workspace is hydrated & unlocked so NowView is mounted
  useEffect(() => {
    if (!isCapacitorNativeRuntime() || !workspaceReady) return;
    let active = true;
    const buffered = bufferedDeepLinkRef.current;
    if (buffered) {
      bufferedDeepLinkRef.current = null;
      handleDeepLinkRef.current(buffered);
    }
    void getMohasbaWidgetBridgePlugin()
      .consumePendingDeepLink()
      .then((res) => {
        if (active && res?.deepLink) {
          handleDeepLinkRef.current(res.deepLink);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [workspaceReady]);

  // 3. Serialize ALL logout wipes & login reconciliations through one FIFO promise chain with monotonic sessionGen
  useEffect(() => {
    if (!isCapacitorNativeRuntime()) return;
    let cancelled = false;
    const myGen = activeSessionGenRef.current + 1;
    activeSessionGenRef.current = myGen;

    if (authStatus === 'locked') {
      lastUserIdRef.current = null;
      const step = async () => {
        await clearCapacitorWidgetState();
        if (!cancelled && activeSessionGenRef.current === myGen) {
          setReadySessionGen(0);
        }
      };
      lifecycleChainRef.current = lifecycleChainRef.current.then(step, step);
      return () => {
        cancelled = true;
      };
    }

    if (authStatus === 'unlocked' && currentUserId) {
      const switchedAccount =
        lastUserIdRef.current !== null &&
        lastUserIdRef.current !== currentUserId;
      lastUserIdRef.current = currentUserId;

      const step = async () => {
        if (switchedAccount) {
          await clearCapacitorWidgetState();
          if (cancelled || activeSessionGenRef.current !== myGen) return;
        }
        await runReconcileRef.current();
        if (!cancelled && activeSessionGenRef.current === myGen) {
          setReadySessionGen(myGen);
        }
      };
      lifecycleChainRef.current = lifecycleChainRef.current.then(step, step);
    }

    return () => {
      cancelled = true;
    };
  }, [authStatus, currentUserId]);

  // 4. Debounced 500ms snapshot push serialized onto lifecycleChainRef & gated by exact monotonic sessionGen
  useEffect(() => {
    if (!isCapacitorNativeRuntime()) return;
    const expectedGen = activeSessionGenRef.current;
    if (
      !hydrated ||
      authStatus !== 'unlocked' ||
      !settings ||
      !currentUserId ||
      readySessionGen === 0 ||
      readySessionGen !== expectedGen
    ) {
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const origin = getConfiguredServerOrigin();
      if (!origin) return;
      const step = async () => {
        if (cancelled || activeSessionGenRef.current !== expectedGen) return;
        await syncCapacitorWidgetSnapshot({
          settings,
          periods,
          actions,
          targetVersions,
          dailyLogs: logs,
          alarmRules,
          userId: currentUserId,
          serverOrigin: origin,
        });
      };
      lifecycleChainRef.current = lifecycleChainRef.current.then(step, step);
    }, SNAPSHOT_SYNC_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    hydrated,
    authStatus,
    currentUserId,
    readySessionGen,
    settings,
    periods,
    actions,
    targetVersions,
    alarmRules,
    logs,
  ]);

  // 5. Keep Android status/navigation bar icon contrast aligned with active app theme (light/dark)
  useEffect(() => {
    if (!isCapacitorNativeRuntime() || typeof document === 'undefined') return;
    const syncBars = () => {
      const isDark = document.documentElement.dataset.theme === 'dark';
      const systemBars = (
        window as unknown as {
          Capacitor?: {
            Plugins?: {
              SystemBars?: {
                setStyle?: (opts: { style: 'DARK' | 'LIGHT' }) => Promise<void>;
              };
            };
          };
        }
      ).Capacitor?.Plugins?.SystemBars;
      void systemBars?.setStyle?.({ style: isDark ? 'DARK' : 'LIGHT' })?.catch(() => {});
    };
    syncBars();
    const observer = new MutationObserver(syncBars);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      observer.disconnect();
    };
  }, []);

  return null;
}
