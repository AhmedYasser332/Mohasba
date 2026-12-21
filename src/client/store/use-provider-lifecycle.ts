'use client';

import { useCallback, useEffect, useRef } from 'react';
import { apiFetch } from '../api/api-client';
import { resetClientDbHandle } from '../db/idb';
import { isIosNonStandalone, registerServiceWorker } from '../pwa/register-sw';
import { recoverColdBootCapacitorOAuth } from '../runtime/capacitor/capacitor-oauth-bridge';
import { syncAndroidPendingLogoutMirror } from '../runtime/capacitor/capacitor-push';
import { isNativeRuntime } from '../runtime/platform';
import { hydrateServerOriginFromIdb } from '../runtime/server-config';
import { clearStoredDeviceToken } from '../runtime/token-storage';
import {
  SYNC_BROADCAST_CHANNEL,
  type FlushResult,
  type OutboxEngine,
  type SyncBroadcastMessage,
} from '../sync/outbox-engine';
import { applyAuthenticatedUserToLocalState } from './auth-local-session';
import {
  MAX_DELTA_BOOTSTRAP_AGE_MS,
  VISIBILITY_PULL_THROTTLE_MS,
} from './mohasba-store-helpers';
import type {
  AuthStatus,
  ProviderCoreRefs,
  RefreshBootstrapFn,
} from './mohasba-store-types';

interface UseProviderLifecycleParams {
  engine: OutboxEngine;
  refs: ProviderCoreRefs;
  bootNonce: number;
  setBootNonce: React.Dispatch<React.SetStateAction<number>>;
  setHydrated: React.Dispatch<React.SetStateAction<boolean>>;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
  setStorageErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
  setIsOnline: React.Dispatch<React.SetStateAction<boolean>>;
  setIsIosA2hsPromptVisible: React.Dispatch<React.SetStateAction<boolean>>;
  setSwRegistration: React.Dispatch<
    React.SetStateAction<ServiceWorkerRegistration | null>
  >;
  setSwUpdateAvailable: React.Dispatch<React.SetStateAction<boolean>>;
  setNowMs: React.Dispatch<React.SetStateAction<number>>;
  syncStateFromIdb: (options?: {
    allowDuringPostSync?: boolean;
  }) => Promise<Awaited<ReturnType<OutboxEngine['readHydrationState']>>>;
  resetClientSessionState: () => void;
  resetOptimisticSchemaQueueState: () => void;
  flushOutbox: () => Promise<FlushResult>;
  refreshBootstrap: RefreshBootstrapFn;
}

export function useProviderLifecycle({
  engine,
  refs,
  bootNonce,
  setBootNonce,
  setHydrated,
  setAuthStatus,
  setStorageErrorMessage,
  setEpochMismatch,
  setIsOnline,
  setIsIosA2hsPromptVisible,
  setSwRegistration,
  setSwUpdateAvailable,
  setNowMs,
  syncStateFromIdb,
  resetClientSessionState,
  resetOptimisticSchemaQueueState,
  flushOutbox,
  refreshBootstrap,
}: UseProviderLifecycleParams) {
  const {
    mountedRef,
    sessionEpochRef,
    retryTimerRef,
    bootstrapRetryTimerRef,
    bootstrapAbortRef,
    inFlightBootstrapRef,
    authStatusRef,
    lastBootstrapPullAtRef,
  } = refs;
  // Persists across React StrictMode double-invoke & guards `handleOnline` until bootstrap confirms 200 OK
  const freshGoogleLoginRef = useRef(false);
  useEffect(() => {
    let effectCancelled = false;
    mountedRef.current = true;

    let swHandle: { dispose: () => void } | null = null;
    let swDeferCancel: (() => void) | null = null;

    const startSwRegistration = () => {
      void registerServiceWorker({
        onUpdateAvailable: (reg) => {
          if (!mountedRef.current) return;
          setSwRegistration(reg);
          setSwUpdateAvailable(true);
        },
        onControllerChange: () => {
          if (typeof window !== 'undefined') {
            window.location.reload();
          }
        },
        onNotificationNavigate: (url) => {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mohasba:notification-navigate', {
                detail: { url },
              }),
            );
          }
        },
      }).then((handle) => {
        if (!mountedRef.current) {
          handle.dispose();
          return;
        }
        swHandle = handle;
        if (handle.registration) {
          setSwRegistration(handle.registration);
        }
      });
    };

    if (typeof window !== 'undefined' && !isNativeRuntime()) {
      const scheduleIdle = () => {
        if (typeof window.requestIdleCallback === 'function') {
          const idleId = window.requestIdleCallback(
            () => startSwRegistration(),
            { timeout: 2_500 },
          );
          swDeferCancel = () => window.cancelIdleCallback?.(idleId);
        } else {
          const tId = window.setTimeout(startSwRegistration, 1_500);
          swDeferCancel = () => window.clearTimeout(tId);
        }
      };
      if (document.readyState === 'complete') {
        scheduleIdle();
      } else {
        const onLoad = () => scheduleIdle();
        window.addEventListener('load', onLoad, { once: true });
        swDeferCancel = () => window.removeEventListener('load', onLoad);
      }
    }

    const boot = async () => {
      try {
        if (isNativeRuntime()) {
          await hydrateServerOriginFromIdb(engine.dbName);
          if (effectCancelled) return;
        }

        // Web fresh Google OAuth login (`/?google_login=1`): record in ref before scrubbing URL
        // so StrictMode double-mount and concurrent `handleOnline` cannot fire a stale /api/logout.
        if (typeof window !== 'undefined' && !isNativeRuntime()) {
          try {
            const url = new URL(window.location.href);
            if (url.searchParams.get('google_login') === '1') {
              freshGoogleLoginRef.current = true;
              url.searchParams.delete('google_login');
              const cleanSearch = url.searchParams.toString();
              window.history.replaceState(
                null,
                '',
                `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${url.hash}`,
              );
            }
          } catch {
            // ignore URL manipulation issues
          }
        }

        // Capacitor Android cold-boot OAuth recovery (runs strictly AFTER hydrateServerOriginFromIdb)
        const recoveredOAuth = isNativeRuntime()
          ? await recoverColdBootCapacitorOAuth().catch(() => null)
          : null;
        if (effectCancelled) return;
        if (recoveredOAuth?.outcome === 'authenticated') {
          freshGoogleLoginRef.current = true;
          await applyAuthenticatedUserToLocalState({
            engine,
            user: recoveredOAuth.user,
            resetClientSessionState,
          });
          if (effectCancelled) return;
        } else if (
          recoveredOAuth?.outcome === 'needs_invite' ||
          (recoveredOAuth?.outcome === 'error' &&
            recoveredOAuth.purpose === 'login')
        ) {
          await syncStateFromIdb();
          if (!effectCancelled && mountedRef.current) {
            setStorageErrorMessage(null);
            setIsOnline(
              typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
            );
            setIsIosA2hsPromptVisible(isIosNonStandalone());
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
          return;
        }
        const isFreshGoogleLogin = freshGoogleLoginRef.current;

        const initialState = await syncStateFromIdb();
        if (effectCancelled) return;
        const onlineNow =
          typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
        if (mountedRef.current) {
          setStorageErrorMessage(null);
          setIsOnline(onlineNow);
          setIsIosA2hsPromptVisible(isIosNonStandalone());
        }

        if (initialState.pendingLogout && !isFreshGoogleLogin) {
          if (onlineNow) {
            try {
              const logoutRes = await apiFetch(
                isNativeRuntime() ? '/api/auth/native/logout' : '/api/logout',
                { method: 'POST' },
              );
              if (logoutRes.ok || logoutRes.status === 401) {
                if (isNativeRuntime()) {
                  await clearStoredDeviceToken().catch(() => {});
                }
                await engine.setPendingLogout(false);
                await syncAndroidPendingLogoutMirror(false).catch(() => {});
              }
            } catch {
              // Keep pending_logout=true until next online boot
            }
          }
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
          return;
        }

        const promotedCount = await engine.promoteExpiredHolds();
        if (promotedCount > 0) {
          await syncStateFromIdb();
        }

        const canUnlockOffline =
          !isFreshGoogleLogin &&
          !initialState.hasAuthError &&
          !initialState.pendingLogout &&
          initialState.currentUser !== null &&
          initialState.settings !== null;

        if (canUnlockOffline && mountedRef.current) {
          setAuthStatus('unlocked');
          if (onlineNow) {
            void (async () => {
              const ok = await refreshBootstrap({
                full: recoveredOAuth?.outcome === 'linked_or_reauth',
              });
              if (ok) {
                const flushRes = await flushOutbox();
                if (flushRes.reason === 'user_mismatch') {
                  await refreshBootstrap({ full: true });
                }
              }
            })();
          }
          return;
        }

        const ok = await refreshBootstrap({
          full: true,
          bypassPendingLogout: isFreshGoogleLogin,
        });
        if (effectCancelled) return;
        if (isFreshGoogleLogin && (ok || authStatusRef.current === 'locked')) {
          freshGoogleLoginRef.current = false;
        }
        if (ok) {
          const flushRes = await flushOutbox();
          if (!effectCancelled && flushRes.reason === 'user_mismatch') {
            await refreshBootstrap({ full: true });
          }
        } else if (mountedRef.current) {
          setAuthStatus((prev) => (prev === 'checking' ? 'locked' : prev));
        }
      } catch (err) {
        resetClientDbHandle(engine.dbName);
        if (mountedRef.current) {
          const detail =
            err instanceof Error && err.message
              ? err.message
              : 'تعذر فتح التخزين المحلي (IndexedDB).';
          setStorageErrorMessage(detail);
          setAuthStatus('storage_error');
          setHydrated(true);
        }
      }
    };
    void boot();

    const handleOnline = () => {
      setIsOnline(true);
      void (async () => {
        const state = await engine.readHydrationState();
        if (state.pendingLogout && !freshGoogleLoginRef.current) {
          try {
            const res = await apiFetch(
              isNativeRuntime() ? '/api/auth/native/logout' : '/api/logout',
              { method: 'POST' },
            );
            if (res.ok || res.status === 401) {
              if (isNativeRuntime()) {
                await clearStoredDeviceToken().catch(() => {});
              }
              await engine.setPendingLogout(false);
              await syncAndroidPendingLogoutMirror(false).catch(() => {});
            }
          } catch {
            // keep pendingLogout
          }
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
          return;
        }
        await engine.promoteExpiredHolds();
        const wasFreshGoogleLogin = freshGoogleLoginRef.current;
        const ok = await refreshBootstrap(
          wasFreshGoogleLogin
            ? { full: true, bypassPendingLogout: true }
            : undefined,
        );
        if (
          wasFreshGoogleLogin &&
          !effectCancelled &&
          (ok || authStatusRef.current === 'locked')
        ) {
          freshGoogleLoginRef.current = false;
        }
        if (ok && !effectCancelled) {
          const flushRes = await flushOutbox();
          if (flushRes.reason === 'user_mismatch') {
            await refreshBootstrap({ full: true });
          }
        }
      })();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
        void (async () => {
          if (authStatusRef.current !== 'unlocked') return;
          await engine.promoteExpiredHolds();
          const flushRes = await flushOutbox();
          if (flushRes.reason === 'user_mismatch') {
            await refreshBootstrap({ full: true });
            return;
          }
          if (
            authStatusRef.current === 'unlocked' &&
            !inFlightBootstrapRef.current &&
            flushRes.reason !== 'auth_required' &&
            Date.now() - lastBootstrapPullAtRef.current >=
              VISIBILITY_PULL_THROTTLE_MS
          ) {
            const needsFullPull =
              lastBootstrapPullAtRef.current === 0 ||
              Date.now() - lastBootstrapPullAtRef.current >=
                MAX_DELTA_BOOTSTRAP_AGE_MS;
            await refreshBootstrap(needsFullPull ? { full: true } : {});
          }
        })();
      }
    };
    const handlePageHide = () => {
      void engine.promoteExpiredHolds();
    };

    const bc =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(SYNC_BROADCAST_CHANNEL)
        : null;
    const handleBroadcast = (ev: MessageEvent<SyncBroadcastMessage>) => {
      if (!ev.data || ev.data.senderId === engine.senderId) {
        return;
      }
      if (ev.data.type === 'idb_updated') {
        void syncStateFromIdb();
      } else if (ev.data.type === 'auth_changed') {
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        if (ev.data.reason === 'logout') {
          resetClientSessionState();
          if (mountedRef.current) {
            setAuthStatus('locked');
          }
        } else {
          if (ev.data.reason === 'user_switched') {
            resetClientSessionState();
          }
          void refreshBootstrap({ full: true });
        }
      } else if (ev.data.type === 'workspace_reset') {
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        resetClientSessionState();
        void refreshBootstrap({ full: true });
      }
    };
    bc?.addEventListener('message', handleBroadcast);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);

    const clockInterval = setInterval(() => {
      if (mountedRef.current) {
        setNowMs(Date.now());
      }
    }, 60_000);

    const clearScheduledTimers = () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (bootstrapRetryTimerRef.current) {
        clearTimeout(bootstrapRetryTimerRef.current);
      }
    };

    return () => {
      effectCancelled = true;
      mountedRef.current = false;
      clearScheduledTimers();
      clearInterval(clockInterval);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      bc?.removeEventListener('message', handleBroadcast);
      bc?.close();
      swDeferCancel?.();
      swHandle?.dispose();
    };
  }, [
    bootNonce,
    engine,
    flushOutbox,
    authStatusRef,
    bootstrapAbortRef,
    bootstrapRetryTimerRef,
    inFlightBootstrapRef,
    lastBootstrapPullAtRef,
    mountedRef,
    retryTimerRef,
    sessionEpochRef,
    refreshBootstrap,
    resetClientSessionState,
    resetOptimisticSchemaQueueState,
    setAuthStatus,
    setEpochMismatch,
    setHydrated,
    setIsIosA2hsPromptVisible,
    setIsOnline,
    setNowMs,
    setStorageErrorMessage,
    setSwRegistration,
    setSwUpdateAvailable,
    syncStateFromIdb,
  ]);

  const retryBoot = useCallback(() => {
    resetClientDbHandle(engine.dbName);
    setStorageErrorMessage(null);
    setAuthStatus('checking');
    setBootNonce((n) => n + 1);
  }, [engine.dbName, setAuthStatus, setBootNonce, setStorageErrorMessage]);

  useEffect(() => {
    const engineToDispose = engine;
    return () => {
      engineToDispose.dispose();
    };
  }, [engine]);

  return { retryBoot };
}
