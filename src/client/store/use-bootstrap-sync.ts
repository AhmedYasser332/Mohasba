'use client';

import { useCallback, useEffect } from 'react';
import type { AuthUser } from '@/domain';
import type { OutboxItem } from '../db/idb';
import {
  clearDebugEvents,
  parseServerTimingHeader,
  recordDebugEvent,
} from '../observability/debug-log';
import {
  computeBackoffMs,
  type BootstrapPayload,
  type FlushResult,
  type OutboxEngine,
} from '../sync/outbox-engine';
import { apiFetch } from '../api/api-client';
import {
  resetAndroidPushSyncMemo,
  syncAndroidFcmTokenToServer,
  syncAndroidPendingLogoutMirror,
} from '../runtime/capacitor/capacitor-push';
import { isNativeRuntime } from '../runtime/platform';
import { clearStoredDeviceToken } from '../runtime/token-storage';
import {
  MAX_DELTA_BOOTSTRAP_AGE_MS,
  WAKE_BOOTSTRAP_RETRY_MS,
  clearBrowserAppBadge,
  clearUiLocalStorageKeys,
  parseApiError,
  syncBrowserPushSubscriptionHygiene,
} from './mohasba-store-helpers';
import type {
  ActiveUndoToast,
  AuthStatus,
  ProviderCoreRefs,
} from './mohasba-store-types';

interface UseBootstrapSyncParams {
  engine: OutboxEngine;
  refs: ProviderCoreRefs;
  hydrated: boolean;
  authStatus: AuthStatus;
  outbox: OutboxItem[];
  activeUndoToast: ActiveUndoToast | null;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
  setCurrentUser: React.Dispatch<React.SetStateAction<AuthUser | null>>;
  onServerVersionDetected: (version: string | null | undefined) => void;
  setWebPushConfigured: React.Dispatch<React.SetStateAction<boolean>>;
  setFeedbackEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  setFeedbackChannels: React.Dispatch<
    React.SetStateAction<{ telegram: boolean; github: boolean; max_images: number }>
  >;
  setFeedbackUnreadCount: React.Dispatch<React.SetStateAction<number>>;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
  setIsSyncing: React.Dispatch<React.SetStateAction<boolean>>;
  setActiveUndoToast: React.Dispatch<
    React.SetStateAction<ActiveUndoToast | null>
  >;
  setNowMs: React.Dispatch<React.SetStateAction<number>>;
  syncStateFromIdb: (options?: {
    allowDuringPostSync?: boolean;
  }) => Promise<Awaited<ReturnType<OutboxEngine['readHydrationState']>>>;
  resetClientSessionState: () => void;
}

export function useBootstrapSync({
  engine,
  refs,
  hydrated,
  authStatus,
  outbox,
  activeUndoToast,
  setAuthStatus,
  setCurrentUser,
  onServerVersionDetected,
  setWebPushConfigured,
  setFeedbackEnabled,
  setFeedbackChannels,
  setFeedbackUnreadCount,
  setEpochMismatch,
  setIsSyncing,
  setActiveUndoToast,
  setNowMs,
  syncStateFromIdb,
  resetClientSessionState,
}: UseBootstrapSyncParams) {
  const {
    mountedRef,
    sessionEpochRef,
    retryTimerRef,
    bootstrapRetryTimerRef,
    schemaQueueRef,
    schemaPendingCountRef,
    bootstrapAbortRef,
    inFlightBootstrapRef,
    inFlightBootstrapIsFullRef,
    flushInFlightRef,
    reflushRequestedRef,
    flushPausedRef,
    deferredFlushWhilePausedRef,
    lastBootstrapPullAtRef,
    lastUndoTargetRef,
    flushOutboxRef,
    refreshBellRef,
    refreshBootstrapRef,
  } = refs;
  const flushOutbox = useCallback(async (): Promise<FlushResult> => {
    if (flushPausedRef.current > 0) {
      deferredFlushWhilePausedRef.current = true;
      return {
        ok: true,
        reason: 'locked',
        flushedCount: 0,
        appliedCount: 0,
        attentionCount: 0,
        remainingActiveCount: 0,
      };
    }

    if (flushInFlightRef.current) {
      reflushRequestedRef.current = true;
      return {
        ok: true,
        reason: 'locked',
        flushedCount: 0,
        appliedCount: 0,
        attentionCount: 0,
        remainingActiveCount: 0,
      };
    }

    flushInFlightRef.current = true;
    setIsSyncing(true);
    let lastResult: FlushResult = {
      ok: true,
      flushedCount: 0,
      appliedCount: 0,
      attentionCount: 0,
      remainingActiveCount: 0,
    };

    try {
      if (schemaPendingCountRef.current > 0) {
        await schemaQueueRef.current;
      }
      do {
        if (flushPausedRef.current > 0) {
          deferredFlushWhilePausedRef.current = true;
          break;
        }
        reflushRequestedRef.current = false;
        const flushEpoch = sessionEpochRef.current;
        const res = await engine.flushOutbox({
          releaseAllHolds: false,
          ifAvailableLock: true,
        });
        lastResult = res;
        if (flushEpoch !== sessionEpochRef.current) {
          break;
        }
        await syncStateFromIdb();
        if (flushEpoch !== sessionEpochRef.current) {
          break;
        }

        if (res.reason === 'auth_required') {
          setEpochMismatch(null);
          setAuthStatus('locked');
          break;
        }
        if (res.reason === 'client_update_required') {
          if (retryTimerRef.current) {
            clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
          }
          break;
        }
        if (res.reason === 'user_mismatch') {
          break;
        }
        if (res.reason === 'workspace_epoch_mismatch') {
          if (mountedRef.current) {
            setEpochMismatch({
              serverWorkspaceEpoch: res.serverWorkspaceEpoch ?? 1,
            });
          }
          break;
        }
        if (res.reason === 'offline') {
          break;
        }
        if (res.reason === 'locked' && res.remainingActiveCount > 0) {
          if (mountedRef.current && navigator.onLine !== false) {
            if (retryTimerRef.current) {
              clearTimeout(retryTimerRef.current);
            }
            retryTimerRef.current = setTimeout(() => {
              if (mountedRef.current && navigator.onLine !== false) {
                void flushOutboxRef.current();
              }
            }, 250);
          }
          break;
        }
        if (res.reason === 'network_error') {
          const state = await engine.readHydrationState();
          const delayMs = computeBackoffMs(state.consecutiveFailures);
          if (delayMs > 0 && mountedRef.current) {
            if (retryTimerRef.current) {
              clearTimeout(retryTimerRef.current);
            }
            retryTimerRef.current = setTimeout(() => {
              if (mountedRef.current && navigator.onLine !== false) {
                void flushOutboxRef.current();
              }
            }, delayMs);
          }
          break;
        }
      } while (reflushRequestedRef.current && mountedRef.current);

      return lastResult;
    } finally {
      flushInFlightRef.current = false;
      if (mountedRef.current) {
        setIsSyncing(false);
      }
    }
  }, [
    engine,
    deferredFlushWhilePausedRef,
    flushInFlightRef,
    flushOutboxRef,
    flushPausedRef,
    mountedRef,
    reflushRequestedRef,
    retryTimerRef,
    schemaPendingCountRef,
    schemaQueueRef,
    sessionEpochRef,
    setAuthStatus,
    setEpochMismatch,
    setIsSyncing,
    syncStateFromIdb,
  ]);

  useEffect(() => {
    if (!hydrated || authStatus !== 'unlocked') return;
    const heldItems = outbox.filter((i) => i.state === 'held');
    if (heldItems.length === 0) return;

    const earliest = Math.min(
      ...heldItems.map((i) => i.hold_until ?? Date.now()),
    );
    const delayMs = Math.max(0, earliest - Date.now()) + 30;
    const timer = setTimeout(() => {
      if (!mountedRef.current) return;
      void flushOutbox();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [authStatus, flushOutbox, hydrated, outbox, mountedRef]);

  useEffect(() => {
    if (!activeUndoToast) return;
    const remainingMs = Math.max(0, activeUndoToast.expiresAt - Date.now()) + 30;
    const timer = setTimeout(() => {
      setActiveUndoToast((prev) =>
        prev && prev.id === activeUndoToast.id ? null : prev,
      );
    }, remainingMs);
    return () => clearTimeout(timer);
  }, [activeUndoToast, setActiveUndoToast]);

  const refreshBootstrap = useCallback(
    async (
      options: {
        full?: boolean;
        flushAfter?: boolean;
        forceReplaceEpoch?: boolean;
        bypassPendingLogout?: boolean;
        _isWakeRetry?: boolean;
      } = {},
    ): Promise<boolean> => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return false;
      }
      if (
        !options.full &&
        inFlightBootstrapRef.current &&
        inFlightBootstrapIsFullRef.current
      ) {
        return inFlightBootstrapRef.current;
      }
      if (bootstrapRetryTimerRef.current) {
        clearTimeout(bootstrapRetryTimerRef.current);
        bootstrapRetryTimerRef.current = null;
      }
      const epoch = sessionEpochRef.current;
      bootstrapAbortRef.current?.abort();
      const controller = new AbortController();
      bootstrapAbortRef.current = controller;
      inFlightBootstrapIsFullRef.current = Boolean(options.full);

      const task = (async (): Promise<boolean> => {
        try {
          const state = await engine.readHydrationState();
          if (
            epoch !== sessionEpochRef.current ||
            controller.signal.aborted
          ) {
            return false;
          }
          const lastBootstrapMs = state.lastBootstrapAt
            ? Date.parse(state.lastBootstrapAt)
            : NaN;
          const isBootstrapWatermarkFresh =
            Number.isFinite(lastBootstrapMs) &&
            Date.now() - lastBootstrapMs <= MAX_DELTA_BOOTSTRAP_AGE_MS;
          const useDelta =
            !options.full &&
            state.settings !== null &&
            state.lastBootstrapAt !== null &&
            isBootstrapWatermarkFresh;
          inFlightBootstrapIsFullRef.current = !useDelta;
          const url = useDelta
            ? `/api/bootstrap?since=${encodeURIComponent(state.lastBootstrapAt!)}`
            : '/api/bootstrap';

          const handleBootstrapUnauthorized = async (
            res: Response,
            routeName: string,
            timingInfo?: {
              netMs: number;
              reqId?: string;
              timing?: ReturnType<typeof parseServerTimingHeader>;
            },
          ): Promise<false> => {
            const errInfo = await parseApiError(res);
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
            const authCode = errInfo.code || 'AUTH_REQUIRED';
            recordDebugEvent({
              level: 'warn',
              kind: 'api',
              name: routeName,
              status: 401,
              netMs: timingInfo?.netMs,
              ...(timingInfo?.timing ?? {}),
              reqId: timingInfo?.reqId,
              detail: authCode,
            });
            setEpochMismatch(null);
            const currentLocal = await engine.readHydrationState();
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
            if (currentLocal.outbox.length === 0) {
              resetAndroidPushSyncMemo();
              if (isNativeRuntime()) {
                await clearStoredDeviceToken().catch(() => {});
              }
              clearBrowserAppBadge();
              await engine.wipeForAccountSwitch({
                nextUser: null,
                pendingLogout: false,
                reason: 'logout',
              });
              if (
                epoch !== sessionEpochRef.current ||
                controller.signal.aborted
              ) {
                return false;
              }
              clearDebugEvents();
              clearUiLocalStorageKeys();
              resetClientSessionState();
            } else {
              await engine.markAuthRequired(authCode);
              if (
                epoch !== sessionEpochRef.current ||
                controller.signal.aborted
              ) {
                return false;
              }
              await syncStateFromIdb();
            }
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
            setAuthStatus('locked');
            return false;
          };

          const netStart = performance.now();
          const response = await apiFetch(
            url,
            {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            },
            15_000,
          );
          const netMs = performance.now() - netStart;
          const timing = parseServerTimingHeader(
            response.headers.get('server-timing'),
          );
          const reqId = response.headers.get('x-request-id') ?? undefined;

          if (
            epoch !== sessionEpochRef.current ||
            controller.signal.aborted
          ) {
            return false;
          }

          if (response.status === 401) {
            return handleBootstrapUnauthorized(
              response,
              useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              { netMs, reqId, timing },
            );
          }
          if (response.status === 503) {
            const errInfo = await parseApiError(response);
            const isSetupIncomplete = errInfo.code === 'SETUP_INCOMPLETE';
            recordDebugEvent({
              level: 'warn',
              kind: 'api',
              name: useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              status: 503,
              netMs,
              ...timing,
              reqId,
              detail: isSetupIncomplete
                ? 'Setup incomplete'
                : `Transient 503 (${errInfo.code})`,
            });
            if (isSetupIncomplete) {
              setAuthStatus('setup_incomplete');
            }
            return false;
          }
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            recordDebugEvent({
              level: 'error',
              kind: 'api',
              name: useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              status: response.status,
              netMs,
              ...timing,
              reqId,
              detail: `HTTP ${response.status}`,
            });
            return false;
          }

          let effectivePayload = (await response.json()) as BootstrapPayload;
          let effectiveIsDelta = useDelta;
          if (
            epoch !== sessionEpochRef.current ||
            controller.signal.aborted
          ) {
            return false;
          }

          // Strictly AFTER verified 200 OK from /api/bootstrap, clear any stale pending_logout flag
          if (options.bypassPendingLogout || state.pendingLogout) {
            await engine.setPendingLogout(false);
            void syncAndroidPendingLogoutMirror(false);
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
          }

          const hasLegacyUnattributedCache =
            state.currentUser === null &&
            (state.settings !== null ||
              state.logs.length > 0 ||
              state.outbox.length > 0);
          const isDifferentUser =
            state.currentUser !== null &&
            state.currentUser.id !== effectivePayload.user.id;

          if (isDifferentUser || hasLegacyUnattributedCache) {
            lastUndoTargetRef.current = null;
            if (mountedRef.current) {
              setActiveUndoToast(null);
            }
            clearDebugEvents();
            clearUiLocalStorageKeys();
            await engine.wipeForAccountSwitch({
              nextUser: effectivePayload.user,
              reason: isDifferentUser ? 'user_switched' : 'login',
            });
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
            if (effectiveIsDelta) {
              const fullRes = await apiFetch('/api/bootstrap', {
                method: 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                signal: controller.signal,
              });
              if (
                epoch !== sessionEpochRef.current ||
                controller.signal.aborted
              ) {
                return false;
              }
              if (fullRes.status === 401) {
                return handleBootstrapUnauthorized(
                  fullRes,
                  'GET /api/bootstrap (upgrade)',
                );
              }
              if (!fullRes.ok) {
                await fullRes.body?.cancel().catch(() => {});
                return false;
              }
              effectivePayload = (await fullRes.json()) as BootstrapPayload;
              effectiveIsDelta = false;
              if (
                epoch !== sessionEpochRef.current ||
                controller.signal.aborted
              ) {
                return false;
              }
            }
          }

          if (
            !isDifferentUser &&
            !hasLegacyUnattributedCache &&
            effectiveIsDelta &&
            state.workspaceEpoch !== null &&
            effectivePayload.settings.workspace_epoch !==
              state.workspaceEpoch &&
            state.outbox.length === 0
          ) {
            const fullRes = await apiFetch('/api/bootstrap', {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            });
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
            if (fullRes.status === 401) {
              return handleBootstrapUnauthorized(
                fullRes,
                'GET /api/bootstrap (upgrade)',
              );
            }
            if (!fullRes.ok) {
              await fullRes.body?.cancel().catch(() => {});
              return false;
            }
            effectivePayload = (await fullRes.json()) as BootstrapPayload;
            effectiveIsDelta = false;
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
          }

          let idbStart = performance.now();
          let mergeRes = await engine.mergeBootstrapIntoIdb(effectivePayload, {
            isDelta: effectiveIsDelta,
            forceReplaceEpoch: options.forceReplaceEpoch,
          });
          if (
            !mergeRes.applied &&
            mergeRes.reason === 'epoch_requires_full_bootstrap'
          ) {
            const fullRes = await apiFetch('/api/bootstrap', {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            });
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
            if (fullRes.status === 401) {
              return handleBootstrapUnauthorized(
                fullRes,
                'GET /api/bootstrap (upgrade)',
              );
            }
            if (!fullRes.ok) {
              await fullRes.body?.cancel().catch(() => {});
              return false;
            }
            effectivePayload = (await fullRes.json()) as BootstrapPayload;
            effectiveIsDelta = false;
            if (
              epoch !== sessionEpochRef.current ||
              controller.signal.aborted
            ) {
              return false;
            }
            idbStart = performance.now();
            mergeRes = await engine.mergeBootstrapIntoIdb(effectivePayload, {
              isDelta: false,
              forceReplaceEpoch: options.forceReplaceEpoch,
            });
          }
          const idbMs = performance.now() - idbStart;
          if (!mergeRes.applied) {
            if (mergeRes.reason === 'workspace_epoch_mismatch') {
              if (mountedRef.current) {
                setCurrentUser(effectivePayload.user);
                onServerVersionDetected(effectivePayload.app_version);
                setWebPushConfigured(
                  Boolean(effectivePayload.web_push_configured),
                );
                setFeedbackEnabled(Boolean(effectivePayload.feedback_enabled));
                setFeedbackChannels({
                  telegram: Boolean(
                    effectivePayload.feedback_channels?.telegram ??
                      effectivePayload.feedback_enabled,
                  ),
                  github: Boolean(effectivePayload.feedback_channels?.github),
                  max_images:
                    typeof effectivePayload.feedback_channels?.max_images ===
                    'number'
                      ? effectivePayload.feedback_channels.max_images
                      : 3,
                });
                if (typeof effectivePayload.feedback_unread_count === 'number') {
                  setFeedbackUnreadCount(effectivePayload.feedback_unread_count);
                }
                setAuthStatus('unlocked');
                setEpochMismatch({
                  serverWorkspaceEpoch:
                    mergeRes.serverWorkspaceEpoch ??
                    effectivePayload.settings.workspace_epoch ??
                    1,
                });
              }
              await syncStateFromIdb({ allowDuringPostSync: true });
            }
            return false;
          }
          recordDebugEvent({
            level: netMs > 1800 ? 'warn' : 'info',
            kind: 'api',
            name: effectiveIsDelta
              ? 'GET /api/bootstrap?since'
              : 'GET /api/bootstrap',
            status: response.status,
            netMs,
            idbMs,
            ...timing,
            reqId,
            detail: `logs=${effectivePayload.daily_logs.length} actions=${effectivePayload.actions.length}`,
          });
          if (epoch !== sessionEpochRef.current) {
            return false;
          }
          if (mountedRef.current) {
            setCurrentUser(effectivePayload.user);
            onServerVersionDetected(effectivePayload.app_version);
            setWebPushConfigured(Boolean(effectivePayload.web_push_configured));
            setFeedbackEnabled(Boolean(effectivePayload.feedback_enabled));
            setFeedbackChannels({
              telegram: Boolean(
                effectivePayload.feedback_channels?.telegram ??
                  effectivePayload.feedback_enabled,
              ),
              github: Boolean(effectivePayload.feedback_channels?.github),
              max_images:
                typeof effectivePayload.feedback_channels?.max_images === 'number'
                  ? effectivePayload.feedback_channels.max_images
                  : 3,
            });
            if (typeof effectivePayload.feedback_unread_count === 'number') {
              setFeedbackUnreadCount(effectivePayload.feedback_unread_count);
            }
            setEpochMismatch(null);
            setAuthStatus('unlocked');
            setNowMs(Date.now());
          }
          lastBootstrapPullAtRef.current = Date.now();
          await syncStateFromIdb({ allowDuringPostSync: true });
          void syncBrowserPushSubscriptionHygiene({
            userId: effectivePayload.user.id,
            webPushConfigured: Boolean(effectivePayload.web_push_configured),
            webPushEnabled: effectivePayload.settings.web_push_enabled ?? true,
          });
          void syncAndroidPendingLogoutMirror(false);
          void syncAndroidFcmTokenToServer({
            userId: effectivePayload.user.id,
          });
          void refreshBellRef.current();
          if (options.flushAfter) {
            void flushOutboxRef.current();
          }
          return true;
        } catch (err) {
          if (!(err instanceof DOMException && err.name === 'AbortError')) {
            recordDebugEvent({
              level: 'error',
              kind: 'api',
              name: 'GET /api/bootstrap',
              detail: err instanceof Error ? err.message : 'Network error',
            });
            if (
              !options._isWakeRetry &&
              mountedRef.current &&
              epoch === sessionEpochRef.current &&
              (typeof navigator === 'undefined' || navigator.onLine !== false)
            ) {
              if (bootstrapRetryTimerRef.current) {
                clearTimeout(bootstrapRetryTimerRef.current);
              }
              bootstrapRetryTimerRef.current = setTimeout(() => {
                bootstrapRetryTimerRef.current = null;
                if (
                  mountedRef.current &&
                  epoch === sessionEpochRef.current &&
                  (typeof navigator === 'undefined' ||
                    navigator.onLine !== false)
                ) {
                  void refreshBootstrapRef.current({
                    full: options.full,
                    flushAfter: true,
                    _isWakeRetry: true,
                  });
                }
              }, WAKE_BOOTSTRAP_RETRY_MS);
            }
          }
          return false;
        }
      })();

      inFlightBootstrapRef.current = task;
      try {
        return await task;
      } finally {
        if (inFlightBootstrapRef.current === task) {
          inFlightBootstrapRef.current = null;
          inFlightBootstrapIsFullRef.current = false;
        }
      }
    },
    [
      engine,
      bootstrapAbortRef,
      bootstrapRetryTimerRef,
      flushOutboxRef,
      inFlightBootstrapIsFullRef,
      inFlightBootstrapRef,
      lastBootstrapPullAtRef,
      lastUndoTargetRef,
      mountedRef,
      refreshBellRef,
      refreshBootstrapRef,
      sessionEpochRef,
      resetClientSessionState,
      setActiveUndoToast,
      onServerVersionDetected,
      setAuthStatus,
      setCurrentUser,
      setEpochMismatch,
      setNowMs,
      setWebPushConfigured,
      setFeedbackEnabled,
      setFeedbackChannels,
      setFeedbackUnreadCount,
      syncStateFromIdb,
    ],
  );

  useEffect(() => {
    refreshBootstrapRef.current = refreshBootstrap;
  }, [refreshBootstrap, refreshBootstrapRef]);

  useEffect(() => {
    flushOutboxRef.current = flushOutbox;
  }, [flushOutbox, flushOutboxRef]);

  return {
    flushOutbox,
    refreshBootstrap,
  };
}
