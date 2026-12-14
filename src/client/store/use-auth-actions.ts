'use client';

import { useCallback, useMemo } from 'react';
import type { AuthUser } from '@/domain';
import { apiFetch } from '../api/api-client';
import { clearDebugEvents } from '../observability/debug-log';
import {
  getAppClientVersion,
  getClientPlatformTag,
  isNativeRuntime,
} from '../runtime/platform';
import {
  clearStoredDeviceToken,
  setStoredDeviceToken,
} from '../runtime/token-storage';
import { clearDesktopSchedulerState } from '../runtime/tauri/tauri-scheduler-bridge';
import type { FlushResult, OutboxEngine } from '../sync/outbox-engine';
import { detectFriendlyDeviceLabel } from '../utils/device-label';
import {
  clearBrowserAppBadge,
  clearUiLocalStorageKeys,
  getCurrentBrowserPushSubscription,
  parseApiError,
  parseRetryAfterHeader,
} from './mohasba-store-helpers';
import type {
  AuthStatus,
  CrudResponse,
  ProviderCoreRefs,
  RefreshBootstrapFn,
} from './mohasba-store-types';

interface UseAuthActionsParams {
  engine: OutboxEngine;
  refs: Pick<
    ProviderCoreRefs,
    | 'mountedRef'
    | 'sessionEpochRef'
    | 'bootstrapAbortRef'
    | 'retryTimerRef'
    | 'inFlightBootstrapRef'
  >;
  setCurrentUser: React.Dispatch<React.SetStateAction<AuthUser | null>>;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
  setPendingRecoveryCodes: React.Dispatch<
    React.SetStateAction<string[] | null>
  >;
  resetClientSessionState: () => void;
  resetOptimisticSchemaQueueState: () => void;
  refreshBootstrap: RefreshBootstrapFn;
  flushOutbox: () => Promise<FlushResult>;
}

export function useAuthActions({
  engine,
  refs,
  setCurrentUser,
  setEpochMismatch,
  setAuthStatus,
  setPendingRecoveryCodes,
  resetClientSessionState,
  resetOptimisticSchemaQueueState,
  refreshBootstrap,
  flushOutbox,
}: UseAuthActionsParams) {
  const {
    mountedRef,
    sessionEpochRef,
    bootstrapAbortRef,
    retryTimerRef,
    inFlightBootstrapRef,
  } = refs;
  const abortInFlightSessionWork = useCallback(async () => {
    sessionEpochRef.current += 1;
    resetOptimisticSchemaQueueState();
    bootstrapAbortRef.current?.abort();
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    if (inFlightBootstrapRef.current) {
      await inFlightBootstrapRef.current.catch(() => {});
    }
  }, [
    bootstrapAbortRef,
    inFlightBootstrapRef,
    retryTimerRef,
    sessionEpochRef,
    resetOptimisticSchemaQueueState,
  ]);

  const login = useCallback(
    async (
      username: string,
      password: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const native = isNativeRuntime();
        const res = await apiFetch(
          native ? '/api/auth/native/login' : '/api/auth/login',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(
              native
                ? {
                    username,
                    password,
                    device_label: detectFriendlyDeviceLabel(),
                    platform: getClientPlatformTag(),
                    client_version: getAppClientVersion(),
                  }
                : { username, password },
            ),
          },
        );
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as {
          ok: true;
          user: AuthUser;
          device_token?: string;
          device_id?: string;
        };
        if (native && typeof data.device_token === 'string') {
          await setStoredDeviceToken(data.device_token, data.device_id ?? null);
        }
        await abortInFlightSessionWork();

        const existingState = await engine.readHydrationState();
        const switchingAccount =
          existingState.currentUser !== null &&
          existingState.currentUser.id !== data.user.id;
        const hasStaleUnattributed =
          existingState.currentUser === null &&
          (existingState.settings !== null ||
            existingState.logs.length > 0 ||
            existingState.outbox.length > 0);

        if (switchingAccount || hasStaleUnattributed) {
          if (isNativeRuntime()) {
            await clearDesktopSchedulerState().catch(() => {});
          }
          clearDebugEvents();
          clearUiLocalStorageKeys();
          resetClientSessionState();
          await engine.wipeForAccountSwitch({
            nextUser: data.user,
            reason: switchingAccount ? 'user_switched' : 'login',
          });
        } else {
          await engine.setCurrentUser(data.user, { broadcast: true });
        }

        if (mountedRef.current) {
          setCurrentUser(data.user);
          setEpochMismatch(null);
          setAuthStatus('unlocked');
        }
        await refreshBootstrap({ full: true });
        await flushOutbox();
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      abortInFlightSessionWork,
      engine,
      flushOutbox,
      mountedRef,
      refreshBootstrap,
      resetClientSessionState,
      setAuthStatus,
      setCurrentUser,
      setEpochMismatch,
    ],
  );

  const register = useCallback(
    async (
      username: string,
      password: string,
      inviteCode: string,
      displayName?: string | null,
    ): Promise<
      CrudResponse<{ ok: true; user: AuthUser; recovery_codes?: string[] }>
    > => {
      try {
        const native = isNativeRuntime();
        const trimmedDisplayName =
          typeof displayName === 'string' && displayName.trim().length > 0
            ? displayName.trim()
            : null;
        const res = await apiFetch(
          native ? '/api/auth/native/register' : '/api/auth/register',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              username,
              password,
              invite_code: inviteCode,
              ...(trimmedDisplayName ? { display_name: trimmedDisplayName } : {}),
              ...(native
                ? {
                    device_label: detectFriendlyDeviceLabel(),
                    platform: getClientPlatformTag(),
                    client_version: getAppClientVersion(),
                  }
                : {}),
            }),
          },
        );
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as {
          ok: true;
          user: AuthUser;
          recovery_codes?: string[];
          device_token?: string;
          device_id?: string;
        };
        if (native && typeof data.device_token === 'string') {
          await setStoredDeviceToken(data.device_token, data.device_id ?? null);
        }
        await abortInFlightSessionWork();
        if (native) {
          await clearDesktopSchedulerState().catch(() => {});
        }
        clearDebugEvents();
        clearUiLocalStorageKeys();
        resetClientSessionState();
        await engine.wipeForAccountSwitch({
          nextUser: data.user,
          reason: 'login',
        });

        if (mountedRef.current) {
          setCurrentUser(data.user);
          setEpochMismatch(null);
          setAuthStatus('unlocked');
          if (
            Array.isArray(data.recovery_codes) &&
            data.recovery_codes.length > 0
          ) {
            setPendingRecoveryCodes(data.recovery_codes);
          }
        }
        await refreshBootstrap({ full: true });
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      abortInFlightSessionWork,
      engine,
      mountedRef,
      refreshBootstrap,
      resetClientSessionState,
      setAuthStatus,
      setCurrentUser,
      setEpochMismatch,
      setPendingRecoveryCodes,
    ],
  );

  const finalizeNativeOAuthLogin = useCallback(
    async (
      user: AuthUser,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      await abortInFlightSessionWork();
      if (isNativeRuntime()) {
        await clearDesktopSchedulerState().catch(() => {});
      }
      clearDebugEvents();
      clearUiLocalStorageKeys();
      resetClientSessionState();
      await engine.wipeForAccountSwitch({
        nextUser: user,
        reason: 'login',
      });

      if (mountedRef.current) {
        setCurrentUser(user);
        setEpochMismatch(null);
        setAuthStatus('unlocked');
      }
      await refreshBootstrap({ full: true });
      return { ok: true, data: { ok: true, user } };
    },
    [
      abortInFlightSessionWork,
      engine,
      mountedRef,
      refreshBootstrap,
      resetClientSessionState,
      setAuthStatus,
      setCurrentUser,
      setEpochMismatch,
    ],
  );

  const completeGoogleSignup = useCallback(
    async (payload: {
      username: string;
      display_name?: string | null;
      invite_code?: string;
      pending_token?: string;
      code_verifier?: string;
    }): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const trimmedDisplay =
          typeof payload.display_name === 'string' &&
          payload.display_name.trim().length > 0
            ? payload.display_name.trim()
            : null;
        const isNativeComplete =
          isNativeRuntime() &&
          Boolean(payload.pending_token) &&
          Boolean(payload.code_verifier);
        const res = await apiFetch(
          isNativeComplete
            ? '/api/auth/native/google/complete'
            : '/api/auth/google/complete',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(
              isNativeComplete
                ? {
                    pending_token: payload.pending_token,
                    code_verifier: payload.code_verifier,
                    username: payload.username,
                    display_name: trimmedDisplay,
                    invite_code: payload.invite_code ?? '',
                    client_version: getAppClientVersion(),
                  }
                : {
                    username: payload.username,
                    display_name: trimmedDisplay,
                    invite_code: payload.invite_code ?? '',
                  },
            ),
          },
        );
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as {
          ok: true;
          user: AuthUser;
          device_token?: string;
          device_id?: string;
        };
        if (isNativeComplete && data.device_token) {
          await setStoredDeviceToken(data.device_token, data.device_id ?? null);
        }
        return finalizeNativeOAuthLogin(data.user);
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [finalizeNativeOAuthLogin],
  );

  const resetPasswordWithToken = useCallback(
    async (payload: {
      username: string;
      token?: string;
      recovery_code?: string;
      new_password: string;
    }): Promise<
      CrudResponse<{ ok: true; user: AuthUser; remaining_codes?: number }>
    > => {
      try {
        const native = isNativeRuntime();
        const res = await apiFetch(
          native ? '/api/auth/native/reset-password' : '/api/auth/reset-password',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(
              native
                ? {
                    ...payload,
                    device_label: detectFriendlyDeviceLabel(),
                    platform: getClientPlatformTag(),
                    client_version: getAppClientVersion(),
                  }
                : payload,
            ),
          },
        );
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as {
          ok: true;
          user: AuthUser;
          remaining_codes?: number;
          device_token?: string;
          device_id?: string;
        };
        if (native && typeof data.device_token === 'string') {
          await setStoredDeviceToken(data.device_token, data.device_id ?? null);
        }
        await abortInFlightSessionWork();

        const existingState = await engine.readHydrationState();
        const switchingAccount =
          existingState.currentUser !== null &&
          existingState.currentUser.id !== data.user.id;
        const hasStaleUnattributed =
          existingState.currentUser === null &&
          (existingState.settings !== null ||
            existingState.logs.length > 0 ||
            existingState.outbox.length > 0);

        if (switchingAccount || hasStaleUnattributed) {
          if (isNativeRuntime()) {
            await clearDesktopSchedulerState().catch(() => {});
          }
          clearDebugEvents();
          clearUiLocalStorageKeys();
          resetClientSessionState();
          await engine.wipeForAccountSwitch({
            nextUser: data.user,
            reason: switchingAccount ? 'user_switched' : 'login',
          });
        } else {
          await engine.setCurrentUser(data.user, { broadcast: true });
        }

        if (mountedRef.current) {
          setCurrentUser(data.user);
          setEpochMismatch(null);
          setAuthStatus('unlocked');
        }
        await refreshBootstrap({ full: true });
        await flushOutbox();
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      abortInFlightSessionWork,
      engine,
      flushOutbox,
      mountedRef,
      refreshBootstrap,
      resetClientSessionState,
      setAuthStatus,
      setCurrentUser,
      setEpochMismatch,
    ],
  );

  const clearLocalOfflineData = useCallback(async (): Promise<void> => {
    if (isNativeRuntime()) {
      await clearDesktopSchedulerState().catch(() => {});
      await clearStoredDeviceToken().catch(() => {});
    }
    clearBrowserAppBadge();
    setPendingRecoveryCodes(null);
    await engine.wipeForAccountSwitch({
      nextUser: null,
      pendingLogout: false,
      reason: 'logout',
    });
    clearDebugEvents();
    clearUiLocalStorageKeys();
    resetClientSessionState();
  }, [engine, resetClientSessionState, setPendingRecoveryCodes]);

  const signOut = useCallback(async (): Promise<{
    ok: boolean;
    errorMessage?: string;
  }> => {
    sessionEpochRef.current += 1;
    resetOptimisticSchemaQueueState();
    bootstrapAbortRef.current?.abort();
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    const pushSub = await getCurrentBrowserPushSubscription();
    const pushEndpoint = pushSub?.endpoint?.trim() || null;

    let logoutSucceeded = false;
    const native = isNativeRuntime();
    try {
      const res = await apiFetch(
        native ? '/api/auth/native/logout' : '/api/logout',
        {
          method: 'POST',
          headers: {
            ...(pushEndpoint && !native
              ? { 'Content-Type': 'application/json' }
              : {}),
          },
          ...(pushEndpoint && !native
            ? { body: JSON.stringify({ push_endpoint: pushEndpoint }) }
            : {}),
        },
      );
      if (res.ok || res.status === 401) {
        logoutSucceeded = true;
      }
      await res.body?.cancel().catch(() => {});
    } catch {
      logoutSucceeded = false;
    } finally {
      if (native) {
        await clearDesktopSchedulerState().catch(() => {});
      }
      if (native && logoutSucceeded) {
        await clearStoredDeviceToken().catch(() => {});
      }
      await pushSub?.unsubscribe().catch(() => {});
      clearBrowserAppBadge();
      if (inFlightBootstrapRef.current) {
        await inFlightBootstrapRef.current.catch(() => false);
      }
      await engine.wipeForAccountSwitch({
        nextUser: null,
        pendingLogout: !logoutSucceeded,
        reason: 'logout',
      });
      clearDebugEvents();
      clearUiLocalStorageKeys();
      resetClientSessionState();
      if (mountedRef.current) {
        setAuthStatus('locked');
      }
    }

    return { ok: true };
  }, [
    engine,
    bootstrapAbortRef,
    inFlightBootstrapRef,
    mountedRef,
    retryTimerRef,
    sessionEpochRef,
    resetClientSessionState,
    resetOptimisticSchemaQueueState,
    setAuthStatus,
  ]);

  return useMemo(
    () => ({
      login,
      register,
      completeGoogleSignup,
      finalizeNativeOAuthLogin,
      resetPasswordWithToken,
      clearLocalOfflineData,
      signOut,
    }),
    [
      clearLocalOfflineData,
      completeGoogleSignup,
      finalizeNativeOAuthLogin,
      login,
      register,
      resetPasswordWithToken,
      signOut,
    ],
  );
}
