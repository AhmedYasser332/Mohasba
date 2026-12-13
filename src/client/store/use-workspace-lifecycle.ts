'use client';

import { useCallback, useMemo } from 'react';
import type {
  Action,
  AlarmRule,
  AppSettings,
  Period,
  TargetVersion,
} from '@/domain';
import type { LocalDailyLog, OutboxItem } from '../db/idb';
import {
  parseServerTimingHeader,
  recordDebugEvent,
} from '../observability/debug-log';
import {
  setLocalWorkspaceEpoch,
  type DrainBeforeCrudResult,
  type OutboxEngine,
} from '../sync/outbox-engine';
import { apiFetch } from '../api/api-client';
import {
  clearUiLocalStorageKeys,
  parseApiError,
  parseRetryAfterHeader,
  triggerJsonDownloadFromProvider,
} from './mohasba-store-helpers';
import type {
  ActiveUndoToast,
  AuthStatus,
  CrudResponse,
  ExecuteOnlineCrudFn,
  InitOnboardingPayload,
  MergeTemplatePayload,
  ProviderCoreRefs,
  RefreshBootstrapFn,
} from './mohasba-store-types';

interface UseWorkspaceLifecycleParams {
  engine: OutboxEngine;
  refs: Pick<
    ProviderCoreRefs,
    | 'mountedRef'
    | 'sessionEpochRef'
    | 'schemaPendingCountRef'
    | 'schemaQueueRef'
    | 'flushPausedRef'
    | 'deferredFlushWhilePausedRef'
    | 'flushOutboxRef'
    | 'bootstrapAbortRef'
    | 'inFlightBootstrapRef'
    | 'retryTimerRef'
    | 'lastUndoTargetRef'
  >;
  isOnline: boolean;
  drainBeforeCrud: () => Promise<DrainBeforeCrudResult>;
  refreshBootstrap: RefreshBootstrapFn;
  syncStateFromIdb: (options?: {
    allowDuringPostSync?: boolean;
  }) => Promise<Awaited<ReturnType<OutboxEngine['readHydrationState']>>>;
  resetOptimisticSchemaQueueState: () => void;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
  setHasAuthError: React.Dispatch<React.SetStateAction<boolean>>;
  setPeriods: React.Dispatch<React.SetStateAction<Period[]>>;
  setActions: React.Dispatch<React.SetStateAction<Action[]>>;
  setTargetVersions: React.Dispatch<React.SetStateAction<TargetVersion[]>>;
  setAlarmRules: React.Dispatch<React.SetStateAction<AlarmRule[]>>;
  setLogs: React.Dispatch<React.SetStateAction<LocalDailyLog[]>>;
  setOutbox: React.Dispatch<React.SetStateAction<OutboxItem[]>>;
  setActiveUndoToast: React.Dispatch<
    React.SetStateAction<ActiveUndoToast | null>
  >;
}

export function useWorkspaceLifecycle({
  engine,
  refs,
  isOnline,
  drainBeforeCrud,
  refreshBootstrap,
  syncStateFromIdb,
  resetOptimisticSchemaQueueState,
  setEpochMismatch,
  setAuthStatus,
  setHasAuthError,
  setPeriods,
  setActions,
  setTargetVersions,
  setAlarmRules,
  setLogs,
  setOutbox,
  setActiveUndoToast,
}: UseWorkspaceLifecycleParams) {
  const {
    mountedRef,
    sessionEpochRef,
    schemaPendingCountRef,
    schemaQueueRef,
    flushPausedRef,
    deferredFlushWhilePausedRef,
    flushOutboxRef,
    bootstrapAbortRef,
    inFlightBootstrapRef,
    retryTimerRef,
    lastUndoTargetRef,
  } = refs;
  const executeOnlineCrud: ExecuteOnlineCrudFn = useCallback(
    async <T = unknown>(
      url: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body?: Record<string, unknown>,
      options: {
        skipDrain?: boolean;
        skipRefresh?: boolean;
        onSuccessBeforeRefresh?: (data: T) => Promise<void>;
      } = {},
    ): Promise<CrudResponse<T>> => {
      if (schemaPendingCountRef.current > 0) {
        await schemaQueueRef.current;
      }
      if (!options.skipDrain) {
        const drainResult = await drainBeforeCrud();
        if (!drainResult.ok) {
          return {
            ok: false,
            errorCode:
              drainResult.reason === 'auth_required'
                ? 'AUTH_REQUIRED'
                : drainResult.reason === 'client_update_required'
                  ? 'CLIENT_UPDATE_REQUIRED'
                  : drainResult.reason === 'user_mismatch'
                    ? 'USER_MISMATCH'
                    : drainResult.reason === 'workspace_epoch_mismatch'
                      ? 'WORKSPACE_EPOCH_MISMATCH'
                      : 'DRAIN_BLOCKED',
            errorMessage:
              drainResult.reason === 'offline'
                ? 'Offline: connect to internet before editing settings or targets.'
                : drainResult.reason === 'auth_required'
                  ? 'Sign in required to sync pending edits.'
                  : drainResult.reason === 'client_update_required'
                    ? 'يلزم تحديث التطبيق قبل حفظ تعديلات جديدة.'
                    : drainResult.reason === 'user_mismatch'
                      ? 'Active session switched to another account. Reloading...'
                      : drainResult.reason === 'workspace_epoch_mismatch'
                        ? 'تم تحديث الجدول أو تصفيره من جهاز آخر — يرجى حل تعارض المزامنة أولاً.'
                        : 'Pending edits could not finish syncing yet.',
            drainResult,
          };
        }
      }

      const netStart = performance.now();
      try {
        const headers: Record<string, string> = {
          'X-Requested-With': 'fetch',
        };
        if (body !== undefined) {
          headers['Content-Type'] = 'application/json';
        }
        const res = await apiFetch(url, {
          method,
          headers,
          credentials: 'same-origin',
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const netMs = performance.now() - netStart;
        const timing = parseServerTimingHeader(res.headers.get('server-timing'));
        const reqId = res.headers.get('x-request-id') ?? undefined;

        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          setEpochMismatch(null);
          setAuthStatus('locked');
          const err = await parseApiError(res);
          recordDebugEvent({
            level: 'warn',
            kind: 'api',
            name: `${method} ${url}`,
            status: 401,
            netMs,
            ...timing,
            reqId,
            detail: `${err.code}: ${err.message}`,
          });
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }

        if (!res.ok) {
          const err = await parseApiError(res);
          recordDebugEvent({
            level: res.status >= 500 ? 'error' : 'warn',
            kind: 'api',
            name: `${method} ${url}`,
            status: res.status,
            netMs,
            ...timing,
            reqId,
            detail: `${err.code}: ${err.message}`,
          });
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }

        const data = (await res.json()) as T;
        recordDebugEvent({
          level: netMs > 1800 ? 'warn' : 'info',
          kind: 'api',
          name: `${method} ${url}`,
          status: res.status,
          netMs,
          ...timing,
          reqId,
        });
        if (options.onSuccessBeforeRefresh) {
          await options.onSuccessBeforeRefresh(data);
        }
        if (!options.skipRefresh) {
          await refreshBootstrap({ full: true });
        }
        return { ok: true, data };
      } catch (err) {
        const netMs = performance.now() - netStart;
        recordDebugEvent({
          level: 'error',
          kind: 'api',
          name: `${method} ${url}`,
          netMs,
          detail:
            err instanceof Error ? err.message : 'Network request failed.',
        });
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      drainBeforeCrud,
      engine,
      schemaPendingCountRef,
      schemaQueueRef,
      refreshBootstrap,
      setAuthStatus,
      setEpochMismatch,
    ],
  );

  const initOnboarding = useCallback(
    (
      modeOrPayload: 'starter_pack' | 'blank' | InitOnboardingPayload,
      activeFrom?: string,
    ) => {
      const payload =
        typeof modeOrPayload === 'string'
          ? {
              mode: modeOrPayload,
              ...(activeFrom ? { active_from: activeFrom } : {}),
            }
          : modeOrPayload;
      return executeOnlineCrud(
        '/api/bootstrap/init',
        'POST',
        payload as unknown as Record<string, unknown>,
      );
    },
    [executeOnlineCrud],
  );

  const mergeTemplate = useCallback(
    (payload: MergeTemplatePayload) =>
      executeOnlineCrud(
        '/api/bootstrap/merge-template',
        'POST',
        payload as unknown as Record<string, unknown>,
      ),
    [executeOnlineCrud],
  );

  const resetWorkspace = useCallback(async (): Promise<CrudResponse> => {
    flushPausedRef.current += 1;
    try {
      const res = await apiFetch('/api/bootstrap/reset', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        credentials: 'same-origin',
        body: JSON.stringify({ confirm: 'RESET_WORKSPACE' }),
      });

      if (res.status === 401) {
        const err = await parseApiError(res);
        await engine.markAuthRequired('AUTH_REQUIRED');
        setEpochMismatch(null);
        setAuthStatus('locked');
        setHasAuthError(true);
        return {
          ok: false,
          errorCode: err.code,
          errorMessage: err.message,
          errorDetails: err.details,
        };
      }

      if (!res.ok) {
        const err = await parseApiError(res);
        return {
          ok: false,
          errorCode: err.code,
          errorMessage: err.message,
          errorDetails: err.details,
        };
      }

      const data = (await res.json()) as {
        ok: boolean;
        settings?: AppSettings;
      };

      sessionEpochRef.current += 1;
      resetOptimisticSchemaQueueState();
      bootstrapAbortRef.current?.abort();
      if (inFlightBootstrapRef.current) {
        await inFlightBootstrapRef.current.catch(() => false);
      }

      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      const prevState = await engine.readHydrationState();
      await engine.wipeForAccountSwitch({
        nextUser: prevState.currentUser,
      });
      if (typeof data?.settings?.workspace_epoch === 'number') {
        await setLocalWorkspaceEpoch(
          data.settings.workspace_epoch,
          engine.dbName,
        );
      }
      engine.emitWorkspaceResetBroadcast(
        data?.settings?.workspace_epoch ?? null,
      );
      clearUiLocalStorageKeys();

      if (mountedRef.current) {
        setEpochMismatch(null);
        setPeriods([]);
        setActions([]);
        setTargetVersions([]);
        setAlarmRules((prev) => prev.filter((r) => r.period_id === null));
        setLogs([]);
        setOutbox([]);
        lastUndoTargetRef.current = null;
        setActiveUndoToast(null);
      }

      await refreshBootstrap({ full: true });
      return { ok: true, data };
    } catch {
      return {
        ok: false,
        errorCode: 'NETWORK_ERROR',
        errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
      };
    } finally {
      flushPausedRef.current = Math.max(0, flushPausedRef.current - 1);
      if (
        flushPausedRef.current === 0 &&
        deferredFlushWhilePausedRef.current &&
        mountedRef.current
      ) {
        deferredFlushWhilePausedRef.current = false;
        void flushOutboxRef.current();
      }
    }
  }, [
    engine,
    bootstrapAbortRef,
    deferredFlushWhilePausedRef,
    flushOutboxRef,
    flushPausedRef,
    inFlightBootstrapRef,
    lastUndoTargetRef,
    mountedRef,
    retryTimerRef,
    sessionEpochRef,
    refreshBootstrap,
    resetOptimisticSchemaQueueState,
    setActions,
    setActiveUndoToast,
    setAuthStatus,
    setEpochMismatch,
    setHasAuthError,
    setLogs,
    setOutbox,
    setPeriods,
    setTargetVersions,
    setAlarmRules,
  ]);

  const importBackupChunk = useCallback(
    async (
      payload: Record<string, unknown>,
      options?: { bumpWorkspaceEpoch?: boolean; skipRefresh?: boolean },
    ): Promise<
      CrudResponse<{
        ok: true;
        remap_mode?: string;
        target_id_remap?: Record<string, string>;
        workspace_epoch?: number;
      }>
    > => {
      flushPausedRef.current += 1;
      try {
        const requestPayload = options?.bumpWorkspaceEpoch
          ? { ...payload, bump_workspace_epoch: true }
          : payload;
        return await executeOnlineCrud<{
          ok: true;
          remap_mode?: string;
          target_id_remap?: Record<string, string>;
          workspace_epoch?: number;
        }>('/api/import', 'POST', requestPayload, {
          skipRefresh: options?.skipRefresh,
          onSuccessBeforeRefresh: async (data) => {
            if (typeof data?.workspace_epoch === 'number') {
              await setLocalWorkspaceEpoch(data.workspace_epoch, engine.dbName);
              if (mountedRef.current) {
                setEpochMismatch(null);
              }
            }
          },
        });
      } finally {
        flushPausedRef.current = Math.max(
          0,
          flushPausedRef.current - 1,
        );
        if (
          flushPausedRef.current === 0 &&
          deferredFlushWhilePausedRef.current &&
          mountedRef.current
        ) {
          deferredFlushWhilePausedRef.current = false;
          void flushOutboxRef.current();
        }
      }
    },
    [
      engine.dbName,
      executeOnlineCrud,
      deferredFlushWhilePausedRef,
      flushOutboxRef,
      flushPausedRef,
      mountedRef,
      setEpochMismatch,
    ],
  );

  const resolveEpochMismatch = useCallback(
    async (
      exportFirst: boolean,
    ): Promise<{ ok: boolean; error?: string }> => {
      if (exportFirst) {
        const snapshot = await engine.buildOfflineEmergencyExport();
        triggerJsonDownloadFromProvider(
          `mohasba-epoch-backup-${new Date().toISOString().slice(0, 10)}.json`,
          snapshot,
        );
      }
      const onlineNow =
        isOnline &&
        (typeof navigator === 'undefined' || navigator.onLine !== false);
      if (!onlineNow) {
        return {
          ok: false,
          error:
            'أنت غير متصل بالإنترنت — تم حفظ النسخة الاحتياطية إن اخترتها، أعد المحاولة عند عودة الاتصال.',
        };
      }
      const ok = await refreshBootstrap({
        full: true,
        forceReplaceEpoch: true,
      });
      await syncStateFromIdb({ allowDuringPostSync: true });
      if (!ok) {
        return {
          ok: false,
          error:
            'تعذر تحديث الجدول من الخادم حالياً — تأكد من الاتصال وأعد المحاولة.',
        };
      }
      if (mountedRef.current) {
        setEpochMismatch(null);
      }
      return { ok: true };
    },
    [
      engine,
      isOnline,
      mountedRef,
      refreshBootstrap,
      setEpochMismatch,
      syncStateFromIdb,
    ],
  );

  return useMemo(
    () => ({
      executeOnlineCrud,
      initOnboarding,
      mergeTemplate,
      resetWorkspace,
      importBackupChunk,
      resolveEpochMismatch,
    }),
    [
      executeOnlineCrud,
      importBackupChunk,
      initOnboarding,
      mergeTemplate,
      resetWorkspace,
      resolveEpochMismatch,
    ],
  );
}
