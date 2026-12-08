'use client';

import { useCallback, useMemo } from 'react';
import type { AuthUser } from '@/domain';
import { clearDebugEvents } from '../observability/debug-log';
import type { FlushResult, OutboxEngine } from '../sync/outbox-engine';
import { fetchWithTimeout } from '../utils/fetch-with-timeout';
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
        const res = await fetchWithTimeout('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ username, password }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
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
        const trimmedDisplayName =
          typeof displayName === 'string' && displayName.trim().length > 0
            ? displayName.trim()
            : null;
        const res = await fetchWithTimeout('/api/auth/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            username,
            password,
            invite_code: inviteCode,
            ...(trimmedDisplayName ? { display_name: trimmedDisplayName } : {}),
          }),
        });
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
        };
        await abortInFlightSessionWork();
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

  const completeGoogleSignup = useCallback(
    async (payload: {
      username: string;
      display_name?: string | null;
      invite_code?: string;
    }): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const trimmedDisplay =
          typeof payload.display_name === 'string' &&
          payload.display_name.trim().length > 0
            ? payload.display_name.trim()
            : null;
        const res = await fetchWithTimeout('/api/auth/google/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            username: payload.username,
            display_name: trimmedDisplay,
            invite_code: payload.invite_code ?? '',
          }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        await abortInFlightSessionWork();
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
    ],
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
        const res = await fetchWithTimeout('/api/auth/reset-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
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
        };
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
    try {
      const res = await fetchWithTimeout('/api/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'fetch',
          ...(pushEndpoint ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(pushEndpoint
          ? { body: JSON.stringify({ push_endpoint: pushEndpoint }) }
          : {}),
      });
      if (res.ok || res.status === 401) {
        logoutSucceeded = true;
      }
      await res.body?.cancel().catch(() => {});
    } catch {
      logoutSucceeded = false;
    } finally {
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
      resetPasswordWithToken,
      clearLocalOfflineData,
      signOut,
    }),
    [
      clearLocalOfflineData,
      completeGoogleSignup,
      login,
      register,
      resetPasswordWithToken,
      signOut,
    ],
  );
}
