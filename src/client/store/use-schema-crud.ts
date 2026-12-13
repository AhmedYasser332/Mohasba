'use client';

import { useCallback, useEffect, useMemo } from 'react';
import {
  resolveIslamicDate,
  type Action,
  type AppSettings,
  type Period,
  type TargetVersion,
} from '@/domain';
import {
  parseServerTimingHeader,
  recordDebugEvent,
} from '../observability/debug-log';
import {
  setLocalWorkspaceEpoch,
  type OutboxEngine,
} from '../sync/outbox-engine';
import { apiFetch } from '../api/api-client';
import {
  SCHEMA_OPTIMISTIC_TIMEOUT_MS,
  applyActionPatchLocally,
  parseApiError,
} from './mohasba-store-helpers';
import type {
  AuthStatus,
  CrudResponse,
  ExecuteOnlineCrudFn,
  ProviderCoreRefs,
  RefreshBootstrapFn,
} from './mohasba-store-types';

interface UseSchemaCrudParams {
  engine: OutboxEngine;
  refs: Pick<
    ProviderCoreRefs,
    | 'mountedRef'
    | 'sessionEpochRef'
    | 'schemaNoticeTimerRef'
    | 'schemaQueueRef'
    | 'schemaPendingCountRef'
    | 'schemaNeedsBootstrapSyncRef'
    | 'schemaRollbackNeededRef'
    | 'schemaPostSyncInFlightRef'
  >;
  settings: AppSettings | null;
  periods: Period[];
  setSettings: React.Dispatch<React.SetStateAction<AppSettings | null>>;
  setPeriods: React.Dispatch<React.SetStateAction<Period[]>>;
  setActions: React.Dispatch<React.SetStateAction<Action[]>>;
  setTargetVersions: React.Dispatch<React.SetStateAction<TargetVersion[]>>;
  setSchemaPendingCount: React.Dispatch<React.SetStateAction<number>>;
  setSchemaSyncNotice: React.Dispatch<
    React.SetStateAction<{ text: string; isError: boolean } | null>
  >;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
  executeOnlineCrud: ExecuteOnlineCrudFn;
  refreshBootstrap: RefreshBootstrapFn;
  syncStateFromIdb: (options?: {
    allowDuringPostSync?: boolean;
  }) => Promise<Awaited<ReturnType<OutboxEngine['readHydrationState']>>>;
  onPeriodDeleted?: (periodId: string) => Promise<void>;
}

export function useSchemaCrud({
  engine,
  refs,
  settings,
  periods,
  setSettings,
  setPeriods,
  setActions,
  setTargetVersions,
  setSchemaPendingCount,
  setSchemaSyncNotice,
  setEpochMismatch,
  setAuthStatus,
  executeOnlineCrud,
  refreshBootstrap,
  syncStateFromIdb,
  onPeriodDeleted,
}: UseSchemaCrudParams) {
  const {
    mountedRef,
    sessionEpochRef,
    schemaNoticeTimerRef,
    schemaQueueRef,
    schemaPendingCountRef,
    schemaNeedsBootstrapSyncRef,
    schemaRollbackNeededRef,
    schemaPostSyncInFlightRef,
  } = refs;
  useEffect(() => {
    const noticeTimerRef = schemaNoticeTimerRef;
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, [schemaNoticeTimerRef]);

  const dismissSchemaSyncNotice = useCallback(() => {
    if (schemaNoticeTimerRef.current) {
      clearTimeout(schemaNoticeTimerRef.current);
      schemaNoticeTimerRef.current = null;
    }
    setSchemaSyncNotice(null);
  }, [schemaNoticeTimerRef, setSchemaSyncNotice]);

  const showSchemaSyncError = useCallback(
    (message: string) => {
      if (!mountedRef.current) return;
      if (schemaNoticeTimerRef.current) {
        clearTimeout(schemaNoticeTimerRef.current);
      }
      setSchemaSyncNotice({ text: message, isError: true });
      schemaNoticeTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setSchemaSyncNotice(null);
        }
        schemaNoticeTimerRef.current = null;
      }, 6500);
    },
    [mountedRef, schemaNoticeTimerRef, setSchemaSyncNotice],
  );

  const enqueueOptimisticSchemaTask = useCallback(
    (params: {
      applyOptimistic: () => void;
      runServer: (signal: AbortSignal) => Promise<CrudResponse>;
      failureLabel: string;
      timeoutMs?: number;
    }): Promise<CrudResponse> => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return Promise.resolve({
          ok: false,
          errorCode: 'OFFLINE',
          errorMessage: 'تعديل الإعدادات يتطلب اتصالاً بالإنترنت.',
        });
      }

      const epoch = sessionEpochRef.current;
      params.applyOptimistic();

      schemaPendingCountRef.current += 1;
      if (mountedRef.current) {
        setSchemaPendingCount(schemaPendingCountRef.current);
      }

      const runQueued = async () => {
        let shouldRollback = false;
        let errorMsg = params.failureLabel;

        try {
          if (epoch !== sessionEpochRef.current) return;
          const controller = new AbortController();
          const timeoutBudget =
            params.timeoutMs ?? SCHEMA_OPTIMISTIC_TIMEOUT_MS;
          const timer =
            timeoutBudget > 0
              ? setTimeout(() => {
                  controller.abort();
                }, timeoutBudget)
              : null;

          let res: CrudResponse;
          try {
            res = await params.runServer(controller.signal);
          } finally {
            if (timer) clearTimeout(timer);
          }

          if (epoch !== sessionEpochRef.current) return;
          if (!res.ok) {
            shouldRollback = true;
            if (res.errorCode === 'TIMEOUT') {
              errorMsg = `${params.failureLabel} — انتهت مهلة الاتصال، تمت استعادة الحالة الحقيقية من الخادم.`;
            } else if (res.errorMessage) {
              errorMsg = `${params.failureLabel}: ${res.errorMessage}`;
            }
          } else {
            schemaNeedsBootstrapSyncRef.current = true;
          }
        } catch (err) {
          if (epoch !== sessionEpochRef.current) return;
          shouldRollback = true;
          if (err instanceof Error && err.name === 'AbortError') {
            errorMsg = `${params.failureLabel} — استغرق الخادم وقتاً طويلاً، تمت استعادة الحالة الحقيقية.`;
          }
        } finally {
          if (epoch !== sessionEpochRef.current) return;

          if (shouldRollback) {
            schemaRollbackNeededRef.current = true;
            showSchemaSyncError(errorMsg);
          }

          schemaPendingCountRef.current = Math.max(
            0,
            schemaPendingCountRef.current - 1,
          );
          if (mountedRef.current) {
            setSchemaPendingCount(schemaPendingCountRef.current);
          }

          if (schemaPendingCountRef.current === 0) {
            if (schemaRollbackNeededRef.current) {
              schemaRollbackNeededRef.current = false;
              schemaNeedsBootstrapSyncRef.current = false;
              schemaPostSyncInFlightRef.current = true;
              try {
                const ok = await refreshBootstrap({ full: true });
                if (!ok && epoch === sessionEpochRef.current) {
                  await syncStateFromIdb({ allowDuringPostSync: true });
                }
              } finally {
                if (epoch === sessionEpochRef.current) {
                  schemaPostSyncInFlightRef.current = false;
                }
              }
            } else if (schemaNeedsBootstrapSyncRef.current) {
              schemaNeedsBootstrapSyncRef.current = false;
              schemaPostSyncInFlightRef.current = true;
              try {
                await refreshBootstrap({ full: true });
              } finally {
                if (epoch === sessionEpochRef.current) {
                  schemaPostSyncInFlightRef.current = false;
                }
              }
            }
          }
        }
      };

      schemaQueueRef.current = schemaQueueRef.current
        .then(runQueued)
        .catch(() => {});

      return Promise.resolve({ ok: true });
    },
    [
      mountedRef,
      schemaNeedsBootstrapSyncRef,
      schemaPendingCountRef,
      schemaPostSyncInFlightRef,
      schemaQueueRef,
      schemaRollbackNeededRef,
      sessionEpochRef,
      refreshBootstrap,
      setSchemaPendingCount,
      showSchemaSyncError,
      syncStateFromIdb,
    ],
  );

  const fetchSchemaJson = useCallback(
    async <T = unknown>(
      url: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body: Record<string, unknown> | undefined,
      signal: AbortSignal,
    ): Promise<CrudResponse<T>> => {
      const headers: Record<string, string> = {
        'X-Requested-With': 'fetch',
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const bodyStr = body !== undefined ? JSON.stringify(body) : undefined;
      const bodyBytes =
        bodyStr !== undefined ? new TextEncoder().encode(bodyStr).byteLength : 0;
      const netStart = performance.now();
      try {
        const res = await apiFetch(url, {
          method,
          headers,
          // Browsers enforce a strict 64 KiB cap across concurrent keepalive requests;
          // only enable keepalive for compact payloads (< 32 KiB) so large reorders/settings never fail.
          // (apiFetch automatically strips keepalive in Native cross-origin mode.)
          ...(bodyBytes < 32_768 ? { keepalive: true } : {}),
          signal,
          body: bodyStr,
        });
        const netMs = performance.now() - netStart;
        const timing = parseServerTimingHeader(res.headers.get('server-timing'));
        const reqId = res.headers.get('x-request-id') ?? undefined;

        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          setEpochMismatch(null);
          setAuthStatus('locked');
          const err = await parseApiError(res);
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
        return { ok: true, data };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return {
            ok: false,
            errorCode: 'TIMEOUT',
            errorMessage: 'Request timed out.',
          };
        }
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine, setAuthStatus, setEpochMismatch],
  );

  const updateSettings = useCallback(
    (patch: Record<string, unknown>, options?: { optimistic?: boolean }) => {
      const requiresStrictDrain =
        'ntfy_topic_url' in patch ||
        'ntfy_access_token' in patch ||
        'rollover_mode' in patch ||
        'iana_timezone' in patch ||
        'latitude' in patch ||
        'longitude' in patch ||
        'calc_method' in patch ||
        'asr_madhhab' in patch ||
        'prayer_offsets' in patch;
      const shouldOptimistic = options?.optimistic ?? !requiresStrictDrain;
      if (!shouldOptimistic) {
        return executeOnlineCrud('/api/settings', 'PATCH', patch);
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setSettings((prev) =>
            prev
              ? ({ ...prev, ...(patch as Partial<AppSettings>) } as AppSettings)
              : prev,
          );
        },
        runServer: (signal) =>
          fetchSchemaJson('/api/settings', 'PATCH', patch, signal),
        failureLabel: 'تعذر حفظ التفضيلات',
      });
    },
    [
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      setSettings,
    ],
  );

  const testNtfy = useCallback(
    () => executeOnlineCrud('/api/settings/test-ntfy', 'POST', {}),
    [executeOnlineCrud],
  );

  const revealNtfyTopicUrl = useCallback(
    () =>
      executeOnlineCrud<{ url: string; source: 'db' }>(
        '/api/settings/ntfy-reveal',
        'POST',
        undefined,
        { skipDrain: true, skipRefresh: true },
      ),
    [executeOnlineCrud],
  );

  const createPeriod = useCallback(
    (input: Record<string, unknown>) =>
      executeOnlineCrud('/api/periods', 'POST', input),
    [executeOnlineCrud],
  );

  const updatePeriod = useCallback(
    (
      id: string,
      patch: Record<string, unknown>,
      options?: { skipRefresh?: boolean; optimistic?: boolean },
    ) => {
      const isSchemaCritical =
        'archived_at' in patch || 'active_from' in patch;
      const shouldOptimistic = options?.optimistic ?? !isSchemaCritical;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/periods/${encodeURIComponent(id)}`,
          'PATCH',
          patch,
          options,
        );
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setPeriods((prev) =>
            prev.map((p) =>
              p.id === id
                ? ({ ...p, ...(patch as Partial<Period>) } as Period)
                : p,
            ),
          );
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/periods/${encodeURIComponent(id)}`,
            'PATCH',
            patch,
            signal,
          ),
        failureLabel: 'تعذر حفظ تعديل الفترة',
      });
    },
    [
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      setPeriods,
    ],
  );

  const deletePeriod = useCallback(
    (id: string, options?: { force?: boolean }) =>
      executeOnlineCrud<{ ok: true; workspace_epoch?: number }>(
        `/api/periods/${encodeURIComponent(id)}${options?.force ? '?force=true' : ''}`,
        'DELETE',
        options?.force ? { force: true } : undefined,
        {
          onSuccessBeforeRefresh: async (data) => {
            if (onPeriodDeleted) {
              await onPeriodDeleted(id);
            }
            if (typeof data?.workspace_epoch === 'number') {
              await setLocalWorkspaceEpoch(data.workspace_epoch, engine.dbName);
              if (mountedRef.current) {
                setEpochMismatch(null);
              }
            }
          },
        },
      ),
    [
      engine.dbName,
      executeOnlineCrud,
      mountedRef,
      onPeriodDeleted,
      setEpochMismatch,
    ],
  );

  const createAction = useCallback(
    (input: Record<string, unknown>) =>
      executeOnlineCrud('/api/actions', 'POST', input),
    [executeOnlineCrud],
  );

  const updateAction = useCallback(
    (
      id: string,
      patch: Record<string, unknown>,
      options?: { optimistic?: boolean },
    ) => {
      const isSchemaCritical =
        'archived_at' in patch ||
        'supports_percentage' in patch ||
        'is_qadaa_eligible' in patch ||
        'active_from' in patch;
      const shouldOptimistic = options?.optimistic ?? !isSchemaCritical;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/actions/${encodeURIComponent(id)}`,
          'PATCH',
          patch,
        );
      }
      const effectiveToday = settings
        ? resolveIslamicDate(Date.now(), settings)
        : new Date().toISOString().slice(0, 10);
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setActions((prev) =>
            prev.map((a) =>
              a.id === id
                ? applyActionPatchLocally(a, patch, periods, effectiveToday)
                : a,
            ),
          );
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/actions/${encodeURIComponent(id)}`,
            'PATCH',
            patch,
            signal,
          ),
        failureLabel: 'تعذر حفظ تعديل العمل',
      });
    },
    [
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      periods,
      setActions,
      settings,
    ],
  );

  const batchUpdateActions = useCallback(
    async (
      updates: ReadonlyArray<{ id: string; patch: Record<string, unknown> }>,
    ): Promise<CrudResponse> => {
      if (updates.length === 0) return { ok: true };
      // Pessimistic execution: drain pending outbox + schema queue once before mutating,
      // await real server confirmation for every PATCH so callers never clear drafts on error,
      // and refresh bootstrap once at the end whenever at least one update committed.
      let anyCommitted = false;
      let firstFailure: CrudResponse | null = null;
      const CHUNK_SIZE = 3;

      for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
        const chunk = updates.slice(i, i + CHUNK_SIZE);
        if (i === 0) {
          const firstItem = chunk[0]!;
          const firstRes = await executeOnlineCrud(
            `/api/actions/${encodeURIComponent(firstItem.id)}`,
            'PATCH',
            firstItem.patch,
            { skipDrain: false, skipRefresh: true },
          );
          if (!firstRes.ok) {
            firstFailure = firstRes;
            break;
          }
          anyCommitted = true;
          if (chunk.length > 1) {
            const restResults = await Promise.all(
              chunk.slice(1).map((item) =>
                executeOnlineCrud(
                  `/api/actions/${encodeURIComponent(item.id)}`,
                  'PATCH',
                  item.patch,
                  { skipDrain: true, skipRefresh: true },
                ),
              ),
            );
            if (restResults.some((r) => r.ok)) anyCommitted = true;
            const failed = restResults.find((r) => !r.ok);
            if (failed) {
              firstFailure = failed;
              break;
            }
          }
        } else {
          const results = await Promise.all(
            chunk.map((item) =>
              executeOnlineCrud(
                `/api/actions/${encodeURIComponent(item.id)}`,
                'PATCH',
                item.patch,
                { skipDrain: true, skipRefresh: true },
              ),
            ),
          );
          if (results.some((r) => r.ok)) anyCommitted = true;
          const failed = results.find((r) => !r.ok);
          if (failed) {
            firstFailure = failed;
            break;
          }
        }
      }

      if (anyCommitted) {
        await refreshBootstrap({ full: true });
      }
      return firstFailure ?? { ok: true };
    },
    [executeOnlineCrud, refreshBootstrap],
  );

  const deleteAction = useCallback(
    (id: string, options?: { force?: boolean }) =>
      executeOnlineCrud<{ ok: true; workspace_epoch?: number }>(
        `/api/actions/${encodeURIComponent(id)}${options?.force ? '?force=true' : ''}`,
        'DELETE',
        options?.force ? { force: true } : undefined,
        {
          onSuccessBeforeRefresh: async (data) => {
            if (typeof data?.workspace_epoch === 'number') {
              await setLocalWorkspaceEpoch(data.workspace_epoch, engine.dbName);
              if (mountedRef.current) {
                setEpochMismatch(null);
              }
            }
          },
        },
      ),
    [engine.dbName, executeOnlineCrud, mountedRef, setEpochMismatch],
  );

  const createTargetVersion = useCallback(
    (input: Record<string, unknown>, options?: { optimistic?: boolean }) => {
      const shouldOptimistic = options?.optimistic ?? false;
      if (!shouldOptimistic) {
        return executeOnlineCrud('/api/target-versions', 'POST', input);
      }
      const optimisticId =
        typeof input.id === 'string' ? input.id : crypto.randomUUID();
      const payload = { ...input, id: optimisticId };
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          const nextVer: TargetVersion = {
            id: optimisticId,
            action_id: String(input.action_id),
            effective_from: String(input.effective_from),
            target_label: String(input.target_label),
            target_value:
              typeof input.target_value === 'number'
                ? input.target_value
                : null,
            target_unit:
              typeof input.target_unit === 'string' ? input.target_unit : null,
            direction:
              (input.direction as TargetVersion['direction']) ?? 'level_up',
          };
          setTargetVersions((prev) => [
            ...prev.filter(
              (v) =>
                !(
                  v.action_id === nextVer.action_id &&
                  v.effective_from === nextVer.effective_from
                ),
            ),
            nextVer,
          ]);
        },
        runServer: (signal) =>
          fetchSchemaJson('/api/target-versions', 'POST', payload, signal),
        failureLabel: 'تعذر حفظ نسخة الهدف',
      });
    },
    [
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      setTargetVersions,
    ],
  );

  const updateTargetVersion = useCallback(
    (
      id: string,
      patch: Record<string, unknown>,
      options?: { optimistic?: boolean },
    ) => {
      const shouldOptimistic = options?.optimistic ?? false;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/target-versions/${encodeURIComponent(id)}`,
          'PATCH',
          patch,
        );
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setTargetVersions((prev) =>
            prev.map((v) =>
              v.id === id
                ? ({
                    ...v,
                    ...(patch as Partial<TargetVersion>),
                  } as TargetVersion)
                : v,
            ),
          );
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/target-versions/${encodeURIComponent(id)}`,
            'PATCH',
            patch,
            signal,
          ),
        failureLabel: 'تعذر تحديث نسخة الهدف',
      });
    },
    [
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      setTargetVersions,
    ],
  );

  const deleteTargetVersion = useCallback(
    (id: string, options?: { optimistic?: boolean }) => {
      const shouldOptimistic = options?.optimistic ?? false;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/target-versions/${encodeURIComponent(id)}`,
          'DELETE',
          {},
        );
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setTargetVersions((prev) => prev.filter((v) => v.id !== id));
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/target-versions/${encodeURIComponent(id)}`,
            'DELETE',
            {},
            signal,
          ),
        failureLabel: 'تعذر حذف نسخة الهدف',
      });
    },
    [
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      setTargetVersions,
    ],
  );

  const reorderSchema = useCallback(
    (input: Record<string, unknown>, options?: { optimistic?: boolean }) => {
      const shouldOptimistic = options?.optimistic ?? true;
      if (!shouldOptimistic) {
        return executeOnlineCrud('/api/schema/reorder', 'POST', input);
      }
      const target = input.target;
      const items = Array.isArray(input.items)
        ? (input.items as Array<{
            id: string;
            sort_order: number;
            period_id?: string;
          }>)
        : [];
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          const itemMap = new Map(items.map((it) => [it.id, it]));
          if (target === 'periods') {
            setPeriods((prev) =>
              prev.map((p) => {
                const upd = itemMap.get(p.id);
                return upd ? { ...p, sort_order: upd.sort_order } : p;
              }),
            );
          } else if (target === 'actions') {
            const periodSideById = new Map(periods.map((p) => [p.id, p.side]));
            setActions((prev) =>
              prev.map((a) => {
                const upd = itemMap.get(a.id);
                if (!upd) return a;
                const nextPeriodId = upd.period_id ?? a.period_id;
                const movedToTimeBound =
                  upd.period_id !== undefined &&
                  periodSideById.get(upd.period_id) === 'TIME_BOUND';
                return {
                  ...a,
                  sort_order: upd.sort_order,
                  period_id: nextPeriodId,
                  ...(movedToTimeBound
                    ? { bound_time_period_id: null, bound_time_period_ids: [] }
                    : {}),
                };
              }),
            );
          }
        },
        runServer: (signal) =>
          fetchSchemaJson('/api/schema/reorder', 'POST', input, signal),
        failureLabel: 'تعذر حفظ الترتيب الجديد',
      });
    },
    [
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      periods,
      setActions,
      setPeriods,
    ],
  );

  return useMemo(
    () => ({
      dismissSchemaSyncNotice,
      updateSettings,
      testNtfy,
      revealNtfyTopicUrl,
      createPeriod,
      updatePeriod,
      deletePeriod,
      createAction,
      updateAction,
      batchUpdateActions,
      deleteAction,
      createTargetVersion,
      updateTargetVersion,
      deleteTargetVersion,
      reorderSchema,
    }),
    [
      batchUpdateActions,
      createAction,
      createPeriod,
      createTargetVersion,
      deleteAction,
      deletePeriod,
      deleteTargetVersion,
      dismissSchemaSyncNotice,
      reorderSchema,
      revealNtfyTopicUrl,
      testNtfy,
      updateAction,
      updatePeriod,
      updateSettings,
      updateTargetVersion,
    ],
  );
}
