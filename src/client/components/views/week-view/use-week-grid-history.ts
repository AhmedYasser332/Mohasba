'use client';

import { useCallback, useEffect, useRef } from 'react';
import {
  getIsoDayOfWeek,
  makeCellKey,
  resolveDisabledDaysForDate,
  type Action,
  type AvailabilityOverride,
  type CellStatus,
} from '@/domain';
import type { LocalDailyLog, OutboxItem } from '../../../db/idb';
import type {
  CellMutationInput,
  EnqueueResult,
  UndoResult,
} from '../../../sync/outbox-engine';
import type { CellDisplayInfo } from '../../cell-display';
import {
  MAX_SESSION_UNDO_ENTRIES,
  doesUndoEntryMatchLiveLogs,
  type ClipboardCellSnapshot,
  type SessionUndoEntry,
} from './week-view-utils';

interface UseWeekGridHistoryParams {
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  outbox: readonly OutboxItem[];
  logCellBatch: (
    inputs: readonly CellMutationInput[],
    holdMs?: number,
    showUndoToast?: boolean,
    options?: { recordProviderUndo?: boolean },
  ) => Promise<EnqueueResult>;
  undoMutation: (mutationId: string) => Promise<UndoResult>;
  undoBatch: (batchId: string) => Promise<UndoResult>;
  dismissUndoToast: () => void;
  getLastUndoCreatedAt: () => number | null;
  onActionFeedback: (message: string, options?: { isError?: boolean }) => void;
}

export function useWeekGridHistory({
  logsByKey,
  outbox,
  logCellBatch,
  undoMutation,
  undoBatch,
  dismissUndoToast,
  getLastUndoCreatedAt,
  onActionFeedback,
}: UseWeekGridHistoryParams) {
  const undoStackRef = useRef<SessionUndoEntry[]>([]);
  const redoStackRef = useRef<SessionUndoEntry[]>([]);
  const undoRedoQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingUndoRedoOpsRef = useRef(0);
  const logsByKeyRef = useRef(logsByKey);
  const outboxRef = useRef(outbox);

  useEffect(() => {
    logsByKeyRef.current = logsByKey;
    outboxRef.current = outbox;
  }, [logsByKey, outbox]);

  const pushUndoEntry = useCallback(
    (entry: Omit<SessionUndoEntry, 'createdAt'> & { createdAt?: number }) => {
      undoStackRef.current = [
        ...undoStackRef.current.slice(-(MAX_SESSION_UNDO_ENTRIES - 1)),
        { ...entry, createdAt: entry.createdAt ?? Date.now() },
      ];
      redoStackRef.current = [];
    },
    [],
  );

  const capturePriorSnapshot = useCallback(
    (action: Action, logDate: string): CellMutationInput => {
      const existing = logsByKey.get(makeCellKey(action.id, logDate));
      return {
        action,
        logDate,
        availability_override: existing?.availability_override ?? null,
        status: existing?.status ?? null,
        percent_value: existing?.percent_value ?? null,
        qadaa_resolved_at: existing?.qadaa_resolved_at ?? null,
        qadaa_dismissed_at: existing?.qadaa_dismissed_at ?? null,
        clientTargetVersionId: existing?.target_version_id ?? null,
        note: existing?.note ?? null,
        note_updated_at: existing?.note_updated_at ?? null,
      };
    },
    [logsByKey],
  );

  const buildCellMutationForTarget = useCallback(
    (
      action: Action,
      logDate: string,
      display: CellDisplayInfo,
      target: ClipboardCellSnapshot,
    ): CellMutationInput => {
      const isDefaultOff = resolveDisabledDaysForDate(action, logDate).includes(
        getIsoDayOfWeek(logDate),
      );
      let availabilityOverride: AvailabilityOverride | null = null;
      let status: CellStatus | null = null;
      let percentValue: number | null = null;
      let qadaaResolvedAt: string | null = null;

      if (target.kind === 'DISABLED') {
        availabilityOverride = 'DISABLED';
        status = null;
      } else if (target.kind === 'EMPTY') {
        availabilityOverride = null;
        status = null;
      } else if (target.kind === 'PERCENT') {
        availabilityOverride = isDefaultOff ? 'ENABLED' : null;
        status = 'PERCENT';
        percentValue = target.percentValue ?? 50;
      } else if (target.kind === 'QADAA_DONE') {
        availabilityOverride = isDefaultOff ? 'ENABLED' : null;
        status = 'QADAA_DONE';
        qadaaResolvedAt =
          display.log?.qadaa_resolved_at ?? new Date().toISOString();
      } else {
        availabilityOverride = isDefaultOff ? 'ENABLED' : null;
        status = target.kind;
      }

      return {
        action,
        logDate,
        availability_override: availabilityOverride,
        status,
        percent_value: percentValue,
        qadaa_resolved_at: qadaaResolvedAt,
        clientTargetVersionId: display.targetVersion?.id ?? null,
        note: display.log?.note ?? null,
        note_updated_at: display.log?.note_updated_at ?? null,
      };
    },
    [],
  );

  const applyInputsToLogsRef = useCallback(
    (inputs: readonly CellMutationInput[]) => {
      const nextMap = new Map(logsByKeyRef.current);
      for (const inp of inputs) {
        const key = makeCellKey(inp.action.id, inp.logDate);
        const prev = nextMap.get(key);
        if (
          (inp.status ?? null) === null &&
          (inp.availability_override ?? null) === null &&
          (inp.note ?? null) === null
        ) {
          nextMap.delete(key);
        } else {
          nextMap.set(key, {
            cell_key: key,
            action_id: inp.action.id,
            log_date: inp.logDate,
            availability_override: inp.availability_override ?? null,
            status: inp.status ?? null,
            percent_value: inp.percent_value ?? null,
            qadaa_resolved_at: inp.qadaa_resolved_at ?? null,
            qadaa_dismissed_at: inp.qadaa_dismissed_at ?? null,
            target_version_id:
              inp.clientTargetVersionId ?? prev?.target_version_id ?? null,
            note: inp.note ?? null,
            note_updated_at: inp.note_updated_at ?? null,
            row_version: prev?.row_version ?? 1,
            server_row_version: prev?.server_row_version ?? null,
            last_mutation_id: prev?.last_mutation_id ?? null,
            last_device_id: prev?.last_device_id ?? null,
            client_updated_at:
              prev?.client_updated_at ?? new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }
      }
      logsByKeyRef.current = nextMap;
    },
    [],
  );

  const handleSessionUndo = useCallback(async (): Promise<boolean> => {
    let entry: SessionUndoEntry | undefined;
    while (undoStackRef.current.length > 0) {
      const candidate = undoStackRef.current.pop()!;
      if (doesUndoEntryMatchLiveLogs(candidate, logsByKeyRef.current)) {
        entry = candidate;
        break;
      }
    }
    if (!entry) return false;

    redoStackRef.current = [
      ...redoStackRef.current.slice(-(MAX_SESSION_UNDO_ENTRIES - 1)),
      entry,
    ];

    const currentOutbox = outboxRef.current;
    const priorByKey = new Map(
      entry.priorInputs.map((p) => [makeCellKey(p.action.id, p.logDate), p]),
    );
    const doesHeldMatchPrior = (items: readonly OutboxItem[]): boolean => {
      if (items.length === 0 || items.length !== entry.priorInputs.length) {
        return false;
      }
      for (const item of items) {
        const prior = priorByKey.get(item.cell_key);
        if (!prior) return false;
        const snap = item.undo_prior_snapshot;
        if (
          (snap?.status ?? null) !== (prior.status ?? null) ||
          (snap?.percent_value ?? null) !== (prior.percent_value ?? null) ||
          (snap?.availability_override ?? null) !==
            (prior.availability_override ?? null) ||
          (snap?.note ?? null) !== (prior.note ?? null)
        ) {
          return false;
        }
      }
      return true;
    };

    const heldBatchItems =
      entry.batchId !== null
        ? currentOutbox.filter(
            (o) => o.batch_id === entry.batchId && o.state === 'held',
          )
        : [];
    const heldMutItems =
      entry.mutationId !== null
        ? currentOutbox.filter(
            (o) => o.mutation_id === entry.mutationId && o.state === 'held',
          )
        : [];

    let undoneCellKeys = new Set<string>();
    if (entry.batchId && doesHeldMatchPrior(heldBatchItems)) {
      const res = await undoBatch(entry.batchId);
      undoneCellKeys = new Set(res.cellKeys);
      dismissUndoToast();
    } else if (entry.mutationId && doesHeldMatchPrior(heldMutItems)) {
      const res = await undoMutation(entry.mutationId);
      undoneCellKeys = new Set(res.cellKeys);
      dismissUndoToast();
    }

    const remainingPriorInputs = entry.priorInputs.filter(
      (inp) => !undoneCellKeys.has(makeCellKey(inp.action.id, inp.logDate)),
    );
    if (remainingPriorInputs.length > 0) {
      await logCellBatch(remainingPriorInputs, 0, false, {
        recordProviderUndo: false,
      });
      dismissUndoToast();
    }

    applyInputsToLogsRef(entry.priorInputs);
    onActionFeedback('تم التراجع عن آخر تعديل');
    return true;
  }, [
    applyInputsToLogsRef,
    dismissUndoToast,
    logCellBatch,
    onActionFeedback,
    undoBatch,
    undoMutation,
  ]);

  const handleSessionRedo = useCallback(async (): Promise<boolean> => {
    const entry = redoStackRef.current.pop();
    if (!entry) return false;

    if (entry.appliedInputs.length > 0) {
      const res = await logCellBatch(entry.appliedInputs, 0, false, {
        recordProviderUndo: false,
      });
      applyInputsToLogsRef(entry.appliedInputs);
      undoStackRef.current = [
        ...undoStackRef.current.slice(-(MAX_SESSION_UNDO_ENTRIES - 1)),
        {
          ...entry,
          batchId: res.batchId,
          mutationId: res.batchId ? null : (res.items[0]?.mutation_id ?? null),
          createdAt: Date.now(),
        },
      ];
    } else {
      undoStackRef.current = [
        ...undoStackRef.current.slice(-(MAX_SESSION_UNDO_ENTRIES - 1)),
        { ...entry, createdAt: Date.now() },
      ];
    }

    onActionFeedback('تمت إعادة التعديل');
    return true;
  }, [applyInputsToLogsRef, logCellBatch, onActionFeedback]);

  const enqueueSessionHistoryOp = useCallback(
    (op: () => Promise<boolean>) => {
      pendingUndoRedoOpsRef.current += 1;
      undoRedoQueueRef.current = undoRedoQueueRef.current
        .then(async () => {
          await op();
        })
        .catch(() => {})
        .finally(() => {
          pendingUndoRedoOpsRef.current = Math.max(
            0,
            pendingUndoRedoOpsRef.current - 1,
          );
        });
    },
    [],
  );

  const tryTriggerSessionUndoShortcut = useCallback((): boolean => {
    if (undoStackRef.current.length === 0) return false;
    const lastUndoCreatedAt = getLastUndoCreatedAt();
    if (pendingUndoRedoOpsRef.current === 0) {
      while (undoStackRef.current.length > 0) {
        const topEntry = undoStackRef.current[undoStackRef.current.length - 1]!;
        if ((lastUndoCreatedAt ?? 0) > topEntry.createdAt) {
          return false;
        }
        if (doesUndoEntryMatchLiveLogs(topEntry, logsByKeyRef.current)) {
          break;
        }
        undoStackRef.current = undoStackRef.current.slice(0, -1);
      }
    }
    if (undoStackRef.current.length === 0) return false;
    enqueueSessionHistoryOp(handleSessionUndo);
    return true;
  }, [enqueueSessionHistoryOp, getLastUndoCreatedAt, handleSessionUndo]);

  const tryTriggerSessionRedoShortcut = useCallback((): boolean => {
    if (redoStackRef.current.length === 0) return false;
    enqueueSessionHistoryOp(handleSessionRedo);
    return true;
  }, [enqueueSessionHistoryOp, handleSessionRedo]);

  const hasUndoEntries = useCallback(
    () => undoStackRef.current.length > 0,
    [],
  );
  const hasRedoEntries = useCallback(
    () => redoStackRef.current.length > 0,
    [],
  );

  return {
    pushUndoEntry,
    capturePriorSnapshot,
    buildCellMutationForTarget,
    handleSessionUndo,
    handleSessionRedo,
    enqueueSessionHistoryOp,
    tryTriggerSessionUndoShortcut,
    tryTriggerSessionRedoShortcut,
    hasUndoEntries,
    hasRedoEntries,
  };
}
