'use client';

import { useCallback, useMemo } from 'react';
import {
  detectNewlyCompletedMilestone,
  getWeekDates,
  makeCellKey,
  planDeferToQadaa,
  planExcuseDay,
  planMosqueDone,
  planNormalDay,
  planPeriodDone,
  type Action,
  type AppSettings,
  type DailyLog,
  type Period,
  type ResolvedPeriodWindow,
  type TargetVersion,
} from '@/domain';
import type { LocalDailyLog } from '../db/idb';
import {
  DEFAULT_UNDO_HOLD_MS,
  type CellMutationInput,
  type EnqueueResult,
  type FlushResult,
  type OutboxEngine,
  type UndoResult,
} from '../sync/outbox-engine';
import { emitCompletionCelebration } from '../utils/celebration';
import { formatArabicDateFull } from '../components/cell-display';
import {
  DEFAULT_PROVIDER_HOLD_MS,
  UNDO_MEMORY_WINDOW_MS,
} from './mohasba-store-helpers';
import type {
  ActiveUndoToast,
  AuthStatus,
  ProviderCoreRefs,
  RefreshBootstrapFn,
  UndoMemorySnapshot,
} from './mohasba-store-types';

interface UseLogMutationsParams {
  engine: OutboxEngine;
  refs: Pick<
    ProviderCoreRefs,
    'mountedRef' | 'sessionEpochRef' | 'lastUndoTargetRef'
  >;
  settings: AppSettings | null;
  periods: Period[];
  actions: Action[];
  targetVersions: TargetVersion[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  setActiveUndoToast: React.Dispatch<
    React.SetStateAction<ActiveUndoToast | null>
  >;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
  syncStateFromIdb: (options?: {
    allowDuringPostSync?: boolean;
  }) => Promise<Awaited<ReturnType<OutboxEngine['readHydrationState']>>>;
  flushOutbox: () => Promise<FlushResult>;
  refreshBootstrap: RefreshBootstrapFn;
}

export function useLogMutations({
  engine,
  refs,
  settings,
  periods,
  actions,
  targetVersions,
  logsByKey,
  setActiveUndoToast,
  setEpochMismatch,
  setAuthStatus,
  syncStateFromIdb,
  flushOutbox,
  refreshBootstrap,
}: UseLogMutationsParams) {
  const { mountedRef, sessionEpochRef, lastUndoTargetRef } = refs;
  const enqueueAndSchedule = useCallback(
    async (
      inputs: readonly CellMutationInput[],
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
      options: { recordProviderUndo?: boolean } = {},
    ): Promise<EnqueueResult> => {
      const recordProviderUndo = options.recordProviderUndo !== false;
      const res = await engine.enqueueCellMutations(inputs, {
        targetVersions,
        holdMs,
      });
      const freshState = await syncStateFromIdb();

      if (res.items.length > 0) {
        if (!recordProviderUndo) {
          lastUndoTargetRef.current = null;
          if (mountedRef.current) {
            setActiveUndoToast(null);
          }
        } else {
          const nextLogsMap = new Map<string, LocalDailyLog>();
          for (const freshLog of freshState.logs) {
            nextLogsMap.set(
              makeCellKey(freshLog.action_id, freshLog.log_date),
              freshLog,
            );
          }
          const prevLogsMap = new Map(nextLogsMap);
          for (const item of res.items) {
            if (item.undo_prior_snapshot) {
              prevLogsMap.set(item.cell_key, item.undo_prior_snapshot);
            } else {
              prevLogsMap.delete(item.cell_key);
            }
          }
          const anchorDate = inputs[0]?.logDate;
          const effectiveSettings = freshState.settings ?? settings;
          const weekDates =
            effectiveSettings && anchorDate
              ? getWeekDates(anchorDate, effectiveSettings.week_start_day)
              : [];
          const milestone = detectNewlyCompletedMilestone({
            mutatedCells: inputs.map((inp) => ({
              actionId: inp.action.id,
              logDate: inp.logDate,
            })),
            weekDates,
            actions: freshState.actions.length > 0 ? freshState.actions : actions,
            periods: freshState.periods.length > 0 ? freshState.periods : periods,
            prevLogsByKey: prevLogsMap,
            nextLogsByKey: nextLogsMap,
          });
          if (milestone) {
            emitCompletionCelebration(
              milestone,
              milestone.logDate
                ? formatArabicDateFull(milestone.logDate)
                : undefined,
            );
          }

          const first = res.items[0]!;
          const now = Date.now();
          const inputByCellKey = new Map(
            inputs.map((inp) => [makeCellKey(inp.action.id, inp.logDate), inp]),
          );
          const priorSnapshots: UndoMemorySnapshot[] = [];
          for (const item of res.items) {
            const matchedInput = inputByCellKey.get(item.cell_key);
            if (!matchedInput) continue;
            priorSnapshots.push({
              action: matchedInput.action,
              logDate: item.log_date,
              priorLog: item.undo_prior_snapshot,
            });
          }
          const effectiveUndoMs = holdMs > 0 ? holdMs : UNDO_MEMORY_WINDOW_MS;
          const target: ActiveUndoToast = {
            id: res.batchId ?? first.mutation_id,
            kind: res.batchId ? 'batch' : 'single',
            mutationId: res.batchId ? null : first.mutation_id,
            batchId: res.batchId,
            cellCount: res.items.length,
            expiresAt: now + effectiveUndoMs,
          };
          lastUndoTargetRef.current = {
            ...target,
            createdAt: now,
            priorSnapshots,
          };
          if (showUndoToast && holdMs > 0) {
            setActiveUndoToast(target);
          }
        }
        if (holdMs <= 0) {
          void flushOutbox().then((flushRes) => {
            if (flushRes.reason === 'user_mismatch') {
              void refreshBootstrap({ full: true });
            }
          });
        }
      }

      return res;
    },
    [
      actions,
      engine,
      flushOutbox,
      periods,
      lastUndoTargetRef,
      mountedRef,
      refreshBootstrap,
      setActiveUndoToast,
      settings,
      syncStateFromIdb,
      targetVersions,
    ],
  );

  const logCellTap = useCallback(
    async (
      input: CellMutationInput,
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
    ): Promise<EnqueueResult> =>
      enqueueAndSchedule([input], holdMs, showUndoToast),
    [enqueueAndSchedule],
  );

  const logCellBatch = useCallback(
    async (
      inputs: readonly CellMutationInput[],
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
      options?: { recordProviderUndo?: boolean },
    ): Promise<EnqueueResult> =>
      enqueueAndSchedule(inputs, holdMs, showUndoToast, options),
    [enqueueAndSchedule],
  );

  const enqueuePlannedMutations = useCallback(
    (
      planned: readonly {
        action_id: string;
        log_date: string;
        availability_override: CellMutationInput['availability_override'];
        status: CellMutationInput['status'];
        percent_value: CellMutationInput['percent_value'];
        qadaa_resolved_at: CellMutationInput['qadaa_resolved_at'];
      }[],
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
    ): Promise<EnqueueResult> => {
      const actionsById = new Map(actions.map((a) => [a.id, a]));
      const inputs: CellMutationInput[] = [];
      for (const p of planned) {
        const action = actionsById.get(p.action_id);
        if (!action) continue;
        inputs.push({
          action,
          logDate: p.log_date,
          availability_override: p.availability_override,
          status: p.status,
          percent_value: p.percent_value,
          qadaa_resolved_at: p.qadaa_resolved_at,
        });
      }
      return enqueueAndSchedule(inputs, holdMs, showUndoToast);
    },
    [actions, enqueueAndSchedule],
  );

  const logBulkMosqueDone = useCallback(
    async (periodId: string, logDate: string): Promise<EnqueueResult> => {
      const planned = planMosqueDone({
        periodId,
        logDate,
        actions,
        periods,
        logsByKey,
      });
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const logBulkPeriodDone = useCallback(
    async (
      periodId: string,
      logDate: string,
      options?: {
        includeBoundActions?: boolean;
        effectiveBoundPeriodByActionId?: ReadonlyMap<string, string | null>;
        windowLookup?: ReadonlyMap<string, ResolvedPeriodWindow>;
      },
    ): Promise<EnqueueResult> => {
      const planned = planPeriodDone({
        periodId,
        logDate,
        actions,
        periods,
        logsByKey,
        includeBoundActions: options?.includeBoundActions ?? false,
        effectiveBoundPeriodByActionId: options?.effectiveBoundPeriodByActionId,
        excludeMultiBoundFromBulkDone:
          settings?.exclude_multi_bound_from_bulk_done ?? false,
        excludePercentageFromBulkDone:
          settings?.exclude_percentage_from_bulk_done ?? false,
        windowLookup: options?.windowLookup,
      });
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [
      actions,
      enqueuePlannedMutations,
      logsByKey,
      periods,
      settings?.exclude_multi_bound_from_bulk_done,
      settings?.exclude_percentage_from_bulk_done,
    ],
  );

  const logBulkNormalDay = useCallback(
    async (logDate: string): Promise<EnqueueResult> => {
      const planned = planNormalDay({
        logDate,
        actions,
        periods,
        logsByKey,
      });
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const logBulkDeferToQadaa = useCallback(
    async (
      logDate: string | readonly string[],
      options?: { nowMs?: number },
    ): Promise<EnqueueResult> => {
      if (!settings) {
        return { batchId: null, items: [], logs: [], durationMs: 0 };
      }
      const dates = Array.isArray(logDate) ? logDate : [logDate];
      const now = options?.nowMs ?? Date.now();
      const planned = dates.flatMap((d) =>
        planDeferToQadaa({
          logDate: d,
          actions,
          periods,
          settings,
          logsByKey,
          now,
        }),
      );
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods, settings],
  );

  const logBulkExcuseDay = useCallback(
    async (
      logDate: string | readonly string[],
      options?: { onlyUnlogged?: boolean; includeMissed?: boolean },
    ): Promise<EnqueueResult> => {
      const dates = Array.isArray(logDate) ? logDate : [logDate];
      const planned = dates.flatMap((d) =>
        planExcuseDay({
          logDate: d,
          actions,
          periods,
          logsByKey,
          onlyUnlogged: options?.onlyUnlogged ?? true,
          includeMissed: options?.includeMissed ?? false,
        }),
      );
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const undoMutation = useCallback(
    async (mutationId: string): Promise<UndoResult> => {
      const res = await engine.undoMutation(mutationId);
      if (lastUndoTargetRef.current?.mutationId === mutationId) {
        lastUndoTargetRef.current = null;
      }
      setActiveUndoToast((prev) =>
        prev?.mutationId === mutationId ? null : prev,
      );
      await syncStateFromIdb();
      return res;
    },
    [engine, lastUndoTargetRef, setActiveUndoToast, syncStateFromIdb],
  );

  const undoBatch = useCallback(
    async (batchId: string): Promise<UndoResult> => {
      const res = await engine.undoBatch(batchId);
      if (lastUndoTargetRef.current?.batchId === batchId) {
        lastUndoTargetRef.current = null;
      }
      setActiveUndoToast((prev) => (prev?.batchId === batchId ? null : prev));
      await syncStateFromIdb();
      return res;
    },
    [engine, lastUndoTargetRef, setActiveUndoToast, syncStateFromIdb],
  );

  const undoLastAction = useCallback(async (): Promise<UndoResult> => {
    const target = lastUndoTargetRef.current;
    if (!target || Date.now() > target.expiresAt) {
      lastUndoTargetRef.current = null;
      return { undoneCount: 0, cellKeys: [] };
    }
    lastUndoTargetRef.current = null;

    let res: UndoResult = { undoneCount: 0, cellKeys: [] };
    if (target.kind === 'batch' && target.batchId) {
      res = await undoBatch(target.batchId);
    } else if (target.mutationId) {
      res = await undoMutation(target.mutationId);
    }

    const undoneKeySet = new Set(res.cellKeys);
    const remainingSnapshots = target.priorSnapshots.filter(
      ({ action, logDate }) => !undoneKeySet.has(makeCellKey(action.id, logDate)),
    );

    if (remainingSnapshots.length === 0) {
      return res;
    }

    const restoreInputs: CellMutationInput[] = remainingSnapshots.map(
      ({ action, logDate, priorLog }) => ({
        action,
        logDate,
        availability_override: priorLog?.availability_override ?? null,
        status: priorLog?.status ?? null,
        percent_value: priorLog?.percent_value ?? null,
        qadaa_resolved_at: priorLog?.qadaa_resolved_at ?? null,
        qadaa_dismissed_at: priorLog?.qadaa_dismissed_at ?? null,
        clientTargetVersionId: priorLog?.target_version_id ?? null,
        note: priorLog?.note ?? null,
        note_updated_at: priorLog?.note_updated_at ?? null,
      }),
    );

    const restoreRes = await engine.enqueueCellMutations(restoreInputs, {
      targetVersions,
      holdMs: 0,
    });
    await syncStateFromIdb();
    if (restoreRes.items.length > 0) {
      void flushOutbox();
    }
    const combinedKeys = [
      ...res.cellKeys,
      ...restoreRes.items.map((item) => item.cell_key),
    ];
    return {
      undoneCount: res.undoneCount + restoreRes.items.length,
      cellKeys: combinedKeys,
    };
  }, [
    engine,
    flushOutbox,
    lastUndoTargetRef,
    syncStateFromIdb,
    targetVersions,
    undoBatch,
    undoMutation,
  ]);

  const getLastUndoCreatedAt = useCallback((): number | null => {
    const target = lastUndoTargetRef.current;
    if (!target || Date.now() > target.expiresAt) {
      return null;
    }
    return target.createdAt;
  }, [lastUndoTargetRef]);

  const dismissUndoToast = useCallback(() => {
    setActiveUndoToast(null);
  }, [setActiveUndoToast]);

  const fetchLogsRange = useCallback(
    async (from: string, to: string): Promise<DailyLog[]> => {
      const epoch = sessionEpochRef.current;
      const rows = await engine.fetchAndCacheLogsRange(from, to);
      if (epoch !== sessionEpochRef.current) {
        return [];
      }
      await syncStateFromIdb();
      return rows;
    },
    [engine, sessionEpochRef, syncStateFromIdb],
  );

  const retryAttentionItem = useCallback(
    async (mutationId: string): Promise<boolean> => {
      const ok = await engine.retryAttentionItem(mutationId);
      await syncStateFromIdb();
      if (
        ok &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        void flushOutbox();
      }
      return ok;
    },
    [engine, flushOutbox, syncStateFromIdb],
  );

  const discardAttentionItem = useCallback(
    async (mutationId: string): Promise<boolean> => {
      const ok = await engine.discardAttentionItem(mutationId);
      await syncStateFromIdb();
      return ok;
    },
    [engine, syncStateFromIdb],
  );

  const exportAndDiscardAttentionItem = useCallback(
    async (mutationId: string) => {
      const res = await engine.exportAndDiscardAttentionItem(mutationId);
      await syncStateFromIdb();
      return res;
    },
    [engine, syncStateFromIdb],
  );

  const buildOfflineExport = useCallback(
    () => engine.buildOfflineEmergencyExport(),
    [engine],
  );

  const drainBeforeCrud = useCallback(async () => {
    const res = await engine.drainBeforeCrud();
    await syncStateFromIdb();
    lastUndoTargetRef.current = null;
    setActiveUndoToast(null);
    if (res.reason === 'auth_required') {
      setEpochMismatch(null);
      setAuthStatus('locked');
    } else if (res.reason === 'user_mismatch') {
      void refreshBootstrap({ full: true });
    } else if (
      res.reason === 'workspace_epoch_mismatch' &&
      mountedRef.current
    ) {
      setEpochMismatch({
        serverWorkspaceEpoch: res.serverWorkspaceEpoch ?? 1,
      });
    }
    return res;
  }, [
    engine,
    lastUndoTargetRef,
    mountedRef,
    refreshBootstrap,
    setActiveUndoToast,
    setAuthStatus,
    setEpochMismatch,
    syncStateFromIdb,
  ]);

  return useMemo(
    () => ({
      logCellTap,
      logCellBatch,
      logBulkMosqueDone,
      logBulkPeriodDone,
      logBulkNormalDay,
      logBulkDeferToQadaa,
      logBulkExcuseDay,
      undoMutation,
      undoBatch,
      undoLastAction,
      getLastUndoCreatedAt,
      dismissUndoToast,
      fetchLogsRange,
      retryAttentionItem,
      discardAttentionItem,
      exportAndDiscardAttentionItem,
      buildOfflineExport,
      drainBeforeCrud,
    }),
    [
      buildOfflineExport,
      discardAttentionItem,
      dismissUndoToast,
      drainBeforeCrud,
      exportAndDiscardAttentionItem,
      fetchLogsRange,
      getLastUndoCreatedAt,
      logBulkDeferToQadaa,
      logBulkExcuseDay,
      logBulkMosqueDone,
      logBulkNormalDay,
      logBulkPeriodDone,
      logCellBatch,
      logCellTap,
      retryAttentionItem,
      undoBatch,
      undoLastAction,
      undoMutation,
    ],
  );
}
