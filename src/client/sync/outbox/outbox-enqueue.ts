import {
  canonicalizeLogMutation,
  makeCellKey,
  resolveActiveTargetVersion,
} from '@/domain';
import {
  runReadWriteTx,
  type LocalDailyLog,
  type OutboxItem,
  type OutboxState,
} from '../../db/idb';
import { recordDebugEvent } from '../../observability/debug-log';
import {
  DEFAULT_UNDO_HOLD_MS,
  generateUuid,
  getOrCreateDeviceIdInTx,
  type CellMutationInput,
  type EnqueueOptions,
  type EnqueueResult,
  type OutboxRuntimeContext,
  type UndoResult,
} from './outbox-types';

/**
 * Atomically writes 1 or more cell mutations to `logs` + `outbox` in ONE readwrite transaction (<50ms).
 * - Coalesces ONLY when an existing outbox item for `cell_key` has `attempt_count === 0`.
 * - Once an item is dispatched (`attempt_count >= 1`), its `mutation_id` & payload stay frozen forever;
 *   subsequent edits allocate a new `mutation_id` with `parent_mutation_id = previous.mutation_id`.
 */
export async function enqueueCellMutationsOp(
  ctx: OutboxRuntimeContext,
  inputs: readonly CellMutationInput[],
  options: EnqueueOptions = {},
): Promise<EnqueueResult> {
  if (inputs.length === 0) {
    return { batchId: null, items: [], logs: [], durationMs: 0 };
  }

  const startPerf =
    typeof performance !== 'undefined' ? performance.now() : ctx.nowFn();
  const nowMs = ctx.nowFn();
  const clockOffsetMs = ctx.getClockOffsetMs();
  // Normalize client_updated_at when device clock is >60s skewed from last confirmed server_now.
  const adjustedNowMs =
    Math.abs(clockOffsetMs) > 60_000 ? nowMs + clockOffsetMs : nowMs;
  const nowIso = new Date(adjustedNowMs).toISOString();
  const holdMs = options.holdMs ?? DEFAULT_UNDO_HOLD_MS;
  const batchId =
    options.batchId !== undefined
      ? options.batchId
      : inputs.length > 1
        ? generateUuid()
        : null;
  const targetVersions = options.targetVersions ?? [];

  const { items, logs } = await runReadWriteTx(
    ['logs', 'outbox', 'meta'],
    async (tx) => {
      const metaStore = tx.objectStore('meta');
      const logsStore = tx.objectStore('logs');
      const outboxStore = tx.objectStore('outbox');

      const deviceId = await getOrCreateDeviceIdInTx(metaStore);
      const currentUserRec = await metaStore.get('current_user_id');
      const currentUserId =
        typeof currentUserRec?.value === 'string' &&
        currentUserRec.value.length > 0
          ? currentUserRec.value
          : null;
      if (!currentUserId) {
        throw new Error(
          'Cannot enqueue mutations without an authenticated user in local storage.',
        );
      }

      const writtenItems: OutboxItem[] = [];
      const writtenLogs: LocalDailyLog[] = [];

      for (const input of inputs) {
        const cellKey = makeCellKey(input.action.id, input.logDate);
        const existingLog = (await logsStore.get(cellKey)) ?? null;
        const cellOutbox = await outboxStore.index('by_cell_key').getAll(cellKey);
        cellOutbox.sort((a, b) => {
          if (a.created_at !== b.created_at) return a.created_at - b.created_at;
          return a.mutation_id.localeCompare(b.mutation_id);
        });

        const canonical = canonicalizeLogMutation(
          input.action,
          {
            availability_override: input.availability_override ?? null,
            status: input.status ?? null,
            percent_value: input.percent_value ?? null,
            qadaa_resolved_at: input.qadaa_resolved_at ?? null,
            qadaa_dismissed_at: input.qadaa_dismissed_at ?? null,
          },
          nowIso,
          input.logDate,
        );

        const note =
          input.note !== undefined ? input.note : (existingLog?.note ?? null);
        const noteUpdatedAt =
          input.note !== undefined
            ? (input.note_updated_at ?? nowIso)
            : (existingLog?.note_updated_at ?? null);

        const targetVersionId =
          input.clientTargetVersionId !== undefined
            ? input.clientTargetVersionId
            : existingLog?.target_version_id ??
              resolveActiveTargetVersion(
                targetVersions,
                input.action.id,
                input.logDate,
              )?.id ??
              null;

        // Coalesce strictly into the tail entry (never an older entry behind a held item).
        // When `holdMs > 0` (Undoable tap), NEVER overwrite a prior `pending` offline edit's
        // `undo_prior_snapshot`/`batch_id`; chain a new `held` child instead (REL-P2-04).
        const latestCellItem =
          cellOutbox.length > 0 ? cellOutbox[cellOutbox.length - 1]! : null;
        const existingMutable =
          latestCellItem &&
          latestCellItem.attempt_count === 0 &&
          (latestCellItem.state === 'held' ||
            (holdMs === 0 && latestCellItem.state === 'pending'))
            ? latestCellItem
            : undefined;

        const nextState: OutboxState = holdMs > 0 ? 'held' : 'pending';
        const holdUntil = holdMs > 0 ? nowMs + holdMs : null;

        let outboxItem: OutboxItem;
        if (existingMutable) {
          outboxItem = {
            ...existingMutable,
            user_id: currentUserId,
            batch_id: batchId,
            state: nextState,
            hold_until: holdUntil,
            updated_at: nowMs,
            last_error: null,
            last_http_status: null,
            availability_override: canonical.availability_override,
            status: canonical.status,
            percent_value: canonical.percent_value,
            qadaa_resolved_at: canonical.qadaa_resolved_at,
            qadaa_dismissed_at: canonical.qadaa_dismissed_at,
            client_target_version_id: targetVersionId,
            note,
            note_updated_at: noteUpdatedAt,
            client_updated_at: nowIso,
          };
        } else {
          const lastFrozen =
            cellOutbox.length > 0 ? cellOutbox[cellOutbox.length - 1]! : null;
          outboxItem = {
            mutation_id: generateUuid(),
            user_id: currentUserId,
            cell_key: cellKey,
            batch_id: batchId,
            state: nextState,
            hold_until: holdUntil,
            attempt_count: 0,
            created_at: ctx.nextCreatedAt(nowMs),
            updated_at: nowMs,
            last_error: null,
            last_http_status: null,
            device_id: deviceId,
            parent_mutation_id: lastFrozen ? lastFrozen.mutation_id : null,
            action_id: input.action.id,
            log_date: input.logDate,
            base_row_version: existingLog?.server_row_version ?? null,
            availability_override: canonical.availability_override,
            status: canonical.status,
            percent_value: canonical.percent_value,
            qadaa_resolved_at: canonical.qadaa_resolved_at,
            qadaa_dismissed_at: canonical.qadaa_dismissed_at,
            client_target_version_id: targetVersionId,
            note,
            note_updated_at: noteUpdatedAt,
            client_updated_at: nowIso,
            undo_prior_snapshot: existingLog,
          };
        }

        const nextLog: LocalDailyLog = {
          cell_key: cellKey,
          action_id: input.action.id,
          log_date: input.logDate,
          availability_override: canonical.availability_override,
          status: canonical.status,
          percent_value: canonical.percent_value,
          qadaa_resolved_at: canonical.qadaa_resolved_at,
          qadaa_dismissed_at: canonical.qadaa_dismissed_at,
          target_version_id: targetVersionId,
          note,
          note_updated_at: noteUpdatedAt,
          row_version: existingLog?.row_version ?? 1,
          server_row_version: existingLog?.server_row_version ?? null,
          last_mutation_id: outboxItem.mutation_id,
          last_device_id: deviceId,
          client_updated_at: nowIso,
          updated_at: nowIso,
        };

        await outboxStore.put(outboxItem);
        await logsStore.put(nextLog);
        writtenItems.push(outboxItem);
        writtenLogs.push(nextLog);
      }

      return { items: writtenItems, logs: writtenLogs };
    },
    ctx.dbName,
  );

  const endPerf =
    typeof performance !== 'undefined' ? performance.now() : ctx.nowFn();
  const durationMs = Math.max(0, endPerf - startPerf);
  recordDebugEvent({
    level: durationMs > 120 ? 'warn' : 'info',
    kind: 'action',
    name: items.length > 1 ? 'idb.enqueue_batch' : 'idb.enqueue_cell',
    idbMs: durationMs,
    detail: `cells=${items.length} holdMs=${holdMs}`,
  });
  ctx.emitBroadcast('enqueue');
  return {
    batchId,
    items,
    logs,
    durationMs,
  };
}

export async function undoMutationOp(
  ctx: OutboxRuntimeContext,
  mutationId: string,
): Promise<UndoResult> {
  const result = await runReadWriteTx(
    ['logs', 'outbox'],
    async (tx) => {
      const outboxStore = tx.objectStore('outbox');
      const logsStore = tx.objectStore('logs');
      const item = await outboxStore.get(mutationId);

      if (
        !item ||
        item.attempt_count > 0 ||
        (item.state !== 'held' && item.state !== 'pending')
      ) {
        return { undoneCount: 0, cellKeys: [] };
      }

      const cellItems = await outboxStore
        .index('by_cell_key')
        .getAll(item.cell_key);
      const hasNewerQueued = cellItems.some(
        (other) =>
          other.mutation_id !== item.mutation_id &&
          other.created_at > item.created_at,
      );

      await outboxStore.delete(item.mutation_id);
      if (!hasNewerQueued) {
        if (item.undo_prior_snapshot) {
          await logsStore.put(item.undo_prior_snapshot);
        } else {
          await logsStore.delete(item.cell_key);
        }
      }

      return { undoneCount: 1, cellKeys: [item.cell_key] };
    },
    ctx.dbName,
  );

  if (result.undoneCount > 0) {
    ctx.emitBroadcast('undo');
  }
  return result;
}

export async function undoBatchOp(
  ctx: OutboxRuntimeContext,
  batchId: string,
): Promise<UndoResult> {
  const result = await runReadWriteTx(
    ['logs', 'outbox'],
    async (tx) => {
      const outboxStore = tx.objectStore('outbox');
      const logsStore = tx.objectStore('logs');
      const all = await outboxStore.getAll();
      const targets = all.filter(
        (item) =>
          item.batch_id === batchId &&
          item.attempt_count === 0 &&
          (item.state === 'held' || item.state === 'pending'),
      );

      const targetIdSet = new Set(targets.map((t) => t.mutation_id));
      const cellKeys: string[] = [];
      for (const item of targets) {
        const hasNewerQueued = all.some(
          (other) =>
            other.cell_key === item.cell_key &&
            !targetIdSet.has(other.mutation_id) &&
            other.created_at > item.created_at,
        );
        await outboxStore.delete(item.mutation_id);
        if (!hasNewerQueued) {
          if (item.undo_prior_snapshot) {
            await logsStore.put(item.undo_prior_snapshot);
          } else {
            await logsStore.delete(item.cell_key);
          }
        }
        cellKeys.push(item.cell_key);
      }

      return { undoneCount: targets.length, cellKeys };
    },
    ctx.dbName,
  );

  if (result.undoneCount > 0) {
    ctx.emitBroadcast('undo');
  }
  return result;
}
