'use client';

import { useCallback, useMemo } from 'react';
import type { AuthUser, UserProfilePatchInput } from '@/domain';
import { apiFetch } from '../api/api-client';
import { clearDebugEvents } from '../observability/debug-log';
import { clearStoredDeviceToken } from '../runtime/token-storage';
import type { OutboxEngine } from '../sync/outbox-engine';
import {
  clearBrowserAppBadge,
  clearUiLocalStorageKeys,
  getCurrentBrowserPushEndpoint,
  parseApiError,
  parseRetryAfterHeader,
} from './mohasba-store-helpers';
import type {
  AuthStatus,
  CrudResponse,
  ProviderCoreRefs,
} from './mohasba-store-types';

interface UseAccountActionsParams {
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
}

export function useAccountActions({
  engine,
  refs,
  setCurrentUser,
  setEpochMismatch,
  setAuthStatus,
  setPendingRecoveryCodes,
  resetClientSessionState,
  resetOptimisticSchemaQueueState,
}: UseAccountActionsParams) {
  const {
    mountedRef,
    sessionEpochRef,
    bootstrapAbortRef,
    retryTimerRef,
    inFlightBootstrapRef,
  } = refs;
  const updateProfile = useCallback(
    async (
      patch: UserProfilePatchInput | string | null,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const bodyPayload: UserProfilePatchInput =
          typeof patch === 'string' || patch === null
            ? { display_name: patch }
            : patch;
        const res = await apiFetch('/api/auth/profile', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(bodyPayload),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
            await engine.markAuthRequired('AUTH_REQUIRED');
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine, mountedRef, setAuthStatus, setCurrentUser, setEpochMismatch],
  );

  const signOutAllDevices = useCallback(async (): Promise<
    CrudResponse<{ ok: true }>
  > => {
    try {
      const currentPushEndpoint = await getCurrentBrowserPushEndpoint();
      const res = await apiFetch('/api/auth/signout-all', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          ...(currentPushEndpoint
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        credentials: 'same-origin',
        ...(currentPushEndpoint
          ? {
              body: JSON.stringify({
                current_push_endpoint: currentPushEndpoint,
              }),
            }
          : {}),
      });
      if (!res.ok) {
        const err = await parseApiError(res);
        if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
          await engine.markAuthRequired('AUTH_REQUIRED');
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
        }
        return {
          ok: false,
          errorCode: err.code,
          errorMessage: err.message,
          errorDetails: err.details,
        };
      }
      const data = (await res.json()) as { ok: true; user?: AuthUser };
      if (data.user) {
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
      }
      return { ok: true, data: { ok: true } };
    } catch {
      return {
        ok: false,
        errorCode: 'NETWORK_ERROR',
        errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
      };
    }
  }, [
    engine,
    mountedRef,
    setAuthStatus,
    setCurrentUser,
    setEpochMismatch,
  ]);

  const startGoogleLink = useCallback(
    async (
      currentPassword: string,
    ): Promise<CrudResponse<{ authorize_url: string }>> => {
      try {
        const res = await apiFetch('/api/auth/google/link-start', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({ current_password: currentPassword }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
            await engine.markAuthRequired('AUTH_REQUIRED');
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { authorize_url: string };
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine, mountedRef, setAuthStatus, setEpochMismatch],
  );

  const unlinkGoogle = useCallback(
    async (
      currentPassword: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const res = await apiFetch('/api/auth/google/unlink', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({ current_password: currentPassword }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (
            res.status === 401 &&
            (err.code === 'AUTH_REQUIRED' ||
              err.code === 'SESSION_REVOKED' ||
              err.code === 'ACCOUNT_SUSPENDED')
          ) {
            await engine.markAuthRequired(err.code);
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine, mountedRef, setAuthStatus, setCurrentUser, setEpochMismatch],
  );

  const deleteOwnAccount = useCallback(
    async (payload: {
      current_password?: string;
      confirm_username?: string;
    }): Promise<CrudResponse<{ ok: true }>> => {
      try {
        const res = await apiFetch('/api/auth/account', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (
            res.status === 401 &&
            (err.code === 'AUTH_REQUIRED' ||
              err.code === 'SESSION_REVOKED' ||
              err.code === 'ACCOUNT_SUSPENDED')
          ) {
            await engine.markAuthRequired(err.code);
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        bootstrapAbortRef.current?.abort();
        if (inFlightBootstrapRef.current) {
          await inFlightBootstrapRef.current.catch(() => {});
        }
        clearBrowserAppBadge();
        await clearStoredDeviceToken().catch(() => {});
        await engine.wipeForAccountSwitch({
          nextUser: null,
          pendingLogout: false,
          reason: 'logout',
        });
        clearDebugEvents();
        clearUiLocalStorageKeys();
        resetClientSessionState();
        if (mountedRef.current) {
          setPendingRecoveryCodes(null);
          setCurrentUser(null);
          setEpochMismatch(null);
          setAuthStatus('locked');
        }
        return { ok: true, data: { ok: true } };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      engine,
      bootstrapAbortRef,
      inFlightBootstrapRef,
      mountedRef,
      retryTimerRef,
      sessionEpochRef,
      resetClientSessionState,
      resetOptimisticSchemaQueueState,
      setAuthStatus,
      setCurrentUser,
      setEpochMismatch,
      setPendingRecoveryCodes,
    ],
  );

  const changePassword = useCallback(
    async (
      currentPassword: string | null | undefined,
      newPassword: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const currentPushEndpoint = await getCurrentBrowserPushEndpoint();
        const body: Record<string, unknown> = {
          new_password: newPassword,
        };
        if (typeof currentPassword === 'string' && currentPassword.length > 0) {
          body.current_password = currentPassword;
        }
        if (currentPushEndpoint) {
          body.current_push_endpoint = currentPushEndpoint;
        }
        const res = await apiFetch('/api/auth/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
            await engine.markAuthRequired('AUTH_REQUIRED');
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine, mountedRef, setAuthStatus, setCurrentUser, setEpochMismatch],
  );

  return useMemo(
    () => ({
      updateProfile,
      signOutAllDevices,
      startGoogleLink,
      unlinkGoogle,
      deleteOwnAccount,
      changePassword,
    }),
    [
      changePassword,
      deleteOwnAccount,
      signOutAllDevices,
      startGoogleLink,
      unlinkGoogle,
      updateProfile,
    ],
  );
}
