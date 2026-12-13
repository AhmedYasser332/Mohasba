'use client';

import { useCallback, useMemo } from 'react';
import type { AlarmRule } from '@/domain';
import { apiFetchJson } from '../api/api-client';
import { runReadWriteTx } from '../db/idb';
import type { OutboxEngine } from '../sync/outbox-engine';
import type {
  AuthStatus,
  CrudResponse,
  ProviderCoreRefs,
} from './mohasba-store-types';

interface UseAlarmRulesParams {
  engine: OutboxEngine;
  refs: Pick<ProviderCoreRefs, 'mountedRef'>;
  setAlarmRules: React.Dispatch<React.SetStateAction<AlarmRule[]>>;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
}

async function updateAlarmRulesSnapshotInIdb(
  dbName: string,
  updater: (prev: AlarmRule[]) => AlarmRule[],
): Promise<AlarmRule[] | null> {
  try {
    return await runReadWriteTx(
      ['snapshot'],
      async (tx) => {
        const store = tx.objectStore('snapshot');
        const existingRec = await store.get('alarm_rules');
        const prev = Array.isArray(existingRec?.value)
          ? (existingRec.value as AlarmRule[])
          : [];
        const next = updater(prev);
        await store.put({
          key: 'alarm_rules',
          value: next,
          updated_at: new Date().toISOString(),
        });
        return next;
      },
      dbName,
    );
  } catch {
    // Non-fatal IDB snapshot sync; next bootstrap will reconcile
    return null;
  }
}

export function useAlarmRules({
  engine,
  refs,
  setAlarmRules,
  setAuthStatus,
  setEpochMismatch,
}: UseAlarmRulesParams) {
  const { mountedRef } = refs;

  const pruneAlarmRulesForPeriod = useCallback(
    async (deletedPeriodId: string): Promise<void> => {
      const updater = (prev: AlarmRule[]) =>
        prev.filter((r) => r.period_id !== deletedPeriodId);
      const persisted = await updateAlarmRulesSnapshotInIdb(
        engine.dbName,
        updater,
      );
      if (mountedRef.current) {
        setAlarmRules((prev) => persisted ?? updater(prev));
      }
    },
    [engine.dbName, mountedRef, setAlarmRules],
  );

  const createAlarmRule = useCallback(
    async (
      input: Record<string, unknown>,
    ): Promise<CrudResponse<{ alarm_rule: AlarmRule }>> => {
      const res = await apiFetchJson<{ alarm_rule: AlarmRule }>(
        '/api/alarm-rules',
        {
          method: 'POST',
          body: JSON.stringify(input),
        },
      );
      if (!res.ok) {
        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
        }
        return {
          ok: false,
          errorCode: res.errorCode ?? `HTTP_${res.status}`,
          errorMessage: res.errorMessage ?? 'تعذر إنشاء المنبه.',
          errorDetails: res.details,
        };
      }
      const created = res.data.alarm_rule;
      if (created) {
        const updater = (prev: AlarmRule[]) =>
          [...prev.filter((r) => r.id !== created.id), created].sort(
            (a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id),
          );
        const persisted = await updateAlarmRulesSnapshotInIdb(
          engine.dbName,
          updater,
        );
        if (mountedRef.current) {
          setAlarmRules((prev) => persisted ?? updater(prev));
        }
      }
      return { ok: true, data: res.data };
    },
    [engine, mountedRef, setAlarmRules, setAuthStatus, setEpochMismatch],
  );

  const updateAlarmRule = useCallback(
    async (
      id: string,
      patch: Record<string, unknown>,
    ): Promise<CrudResponse<{ alarm_rule: AlarmRule }>> => {
      const res = await apiFetchJson<{ alarm_rule: AlarmRule }>(
        `/api/alarm-rules/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        },
      );
      if (!res.ok) {
        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
        }
        return {
          ok: false,
          errorCode: res.errorCode ?? `HTTP_${res.status}`,
          errorMessage: res.errorMessage ?? 'تعذر تحديث المنبه.',
          errorDetails: res.details,
        };
      }
      const updated = res.data.alarm_rule;
      if (updated) {
        const updater = (prev: AlarmRule[]) =>
          prev
            .map((r) => (r.id === updated.id ? updated : r))
            .sort(
              (a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id),
            );
        const persisted = await updateAlarmRulesSnapshotInIdb(
          engine.dbName,
          updater,
        );
        if (mountedRef.current) {
          setAlarmRules((prev) => persisted ?? updater(prev));
        }
      }
      return { ok: true, data: res.data };
    },
    [engine, mountedRef, setAlarmRules, setAuthStatus, setEpochMismatch],
  );

  const deleteAlarmRule = useCallback(
    async (
      id: string,
    ): Promise<CrudResponse<{ ok: true; deleted_id: string }>> => {
      const res = await apiFetchJson<{ ok: true; deleted_id: string }>(
        `/api/alarm-rules/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
        }
        return {
          ok: false,
          errorCode: res.errorCode ?? `HTTP_${res.status}`,
          errorMessage: res.errorMessage ?? 'تعذر حذف المنبه.',
          errorDetails: res.details,
        };
      }
      const updater = (prev: AlarmRule[]) => prev.filter((r) => r.id !== id);
      const persisted = await updateAlarmRulesSnapshotInIdb(
        engine.dbName,
        updater,
      );
      if (mountedRef.current) {
        setAlarmRules((prev) => persisted ?? updater(prev));
      }
      return { ok: true, data: res.data };
    },
    [engine, mountedRef, setAlarmRules, setAuthStatus, setEpochMismatch],
  );

  return useMemo(
    () => ({
      createAlarmRule,
      updateAlarmRule,
      deleteAlarmRule,
      pruneAlarmRulesForPeriod,
    }),
    [
      createAlarmRule,
      deleteAlarmRule,
      pruneAlarmRulesForPeriod,
      updateAlarmRule,
    ],
  );
}
