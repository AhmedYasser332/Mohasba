import type { SyncResultItem } from '@/domain';
import { runReadWriteTx, type OutboxItem } from '../../db/idb';
import {
  MAX_ALLOWED_HOLD_SKEW_MS,
  MAX_SYNC_BATCH_BYTES,
  MAX_SYNC_BATCH_SIZE,
  getOrCreateDeviceIdInTx,
  measureUtf8JsonBytes,
  normalizeEpochValue,
  toLocalDailyLog,
  toSyncMutation,
  type OutboxRuntimeContext,
} from './outbox-types';

export async function promoteExpiredHoldsUnlockedOp(
  ctx: OutboxRuntimeContext,
  options: {
    releaseAll?: boolean;
    staleInFlightMs?: number;
    recoverAllInFlight?: boolean;
  } = {},
): Promise<number> {
  const nowMs = ctx.nowFn();
  const releaseAll = options.releaseAll ?? false;
  const staleInFlightMs = options.staleInFlightMs ?? 30_000;
  const recoverAllInFlight = options.recoverAllInFlight ?? false;

  return runReadWriteTx(
    ['outbox'],
    async (tx) => {
      const outboxStore = tx.objectStore('outbox');
      const all = await outboxStore.getAll();
      let promoted = 0;

      for (const item of all) {
        const skewExceeded =
          item.hold_until !== null &&
          item.hold_until - nowMs > MAX_ALLOWED_HOLD_SKEW_MS;
        if (
          item.state === 'held' &&
          (releaseAll ||
            item.hold_until === null ||
            nowMs >= item.hold_until ||
            skewExceeded)
        ) {
          await outboxStore.put({
            ...item,
            state: 'pending',
            hold_until: null,
            updated_at: nowMs,
          });
          promoted += 1;
        } else if (
          item.state === 'in_flight' &&
          (recoverAllInFlight ||
            (staleInFlightMs > 0 && nowMs - item.updated_at >= staleInFlightMs))
        ) {
          // Re-queue orphaned/stale in_flight item while preserving attempt_count >= 1 & frozen mutation_id
          await outboxStore.put({
            ...item,
            state: 'pending',
            updated_at: nowMs,
          });
          promoted += 1;
        }
      }

      return promoted;
    },
    ctx.dbName,
  );
}

export async function markNextBatchInFlightOp(
  ctx: OutboxRuntimeContext,
  maxBatchBytes: number = MAX_SYNC_BATCH_BYTES,
): Promise<{
  deviceId: string;
  userId: string | null;
  expectedWorkspaceEpoch: number | null;
  userMismatch: boolean;
  batch: OutboxItem[];
}> {
  const nowMs = ctx.nowFn();
  return runReadWriteTx(
    ['outbox', 'meta'],
    async (tx) => {
      const metaStore = tx.objectStore('meta');
      const outboxStore = tx.objectStore('outbox');

      const [deviceId, userRec, epochRec] = await Promise.all([
        getOrCreateDeviceIdInTx(metaStore),
        metaStore.get('current_user_id'),
        metaStore.get('workspace_epoch'),
      ]);
      const currentUserId =
        typeof userRec?.value === 'string' && userRec.value.length > 0
          ? userRec.value
          : null;
      const expectedWorkspaceEpoch = normalizeEpochValue(epochRec?.value);

      const pending = await outboxStore.index('by_state').getAll('pending');
      pending.sort((a, b) => {
        if (a.created_at !== b.created_at) return a.created_at - b.created_at;
        return a.mutation_id.localeCompare(b.mutation_id);
      });

      if (pending.length === 0) {
        return {
          deviceId,
          userId: currentUserId,
          expectedWorkspaceEpoch,
          userMismatch: false,
          batch: [],
        };
      }

      const batch: OutboxItem[] = [];
      // Reserve ~512 bytes for the outer JSON envelope (`device_id`, `expected_user_id`, etc.)
      let runningBytes = 512;
      for (const candidate of pending) {
        if (batch.length >= MAX_SYNC_BATCH_SIZE) break;
        const itemBytes = measureUtf8JsonBytes(toSyncMutation(candidate)) + 2;
        if (batch.length > 0 && runningBytes + itemBytes > maxBatchBytes) {
          break;
        }
        batch.push(candidate);
        runningBytes += itemBytes;
      }
      if (
        !currentUserId ||
        batch.some((item) => item.user_id !== currentUserId)
      ) {
        return {
          deviceId,
          userId: currentUserId,
          expectedWorkspaceEpoch,
          userMismatch: true,
          batch: [],
        };
      }

      const updatedBatch: OutboxItem[] = [];
      for (const item of batch) {
        const frozen: OutboxItem = {
          ...item,
          user_id: currentUserId,
          state: 'in_flight',
          attempt_count: item.attempt_count + 1,
          updated_at: nowMs,
        };
        await outboxStore.put(frozen);
        updatedBatch.push(frozen);
      }

      return {
        deviceId,
        userId: currentUserId,
        expectedWorkspaceEpoch,
        userMismatch: false,
        batch: updatedBatch,
      };
    },
    ctx.dbName,
  );
}

export async function revertInFlightToPendingOp(
  ctx: OutboxRuntimeContext,
  batchUserId: string,
  mutationIds: readonly string[],
  options: {
    authError?: string | null;
    incrementFailure?: boolean;
    rollbackAttemptCount?: boolean;
  } = {},
): Promise<void> {
  const nowMs = ctx.nowFn();
  await runReadWriteTx(
    ['outbox', 'meta'],
    async (tx) => {
      const outboxStore = tx.objectStore('outbox');
      const metaStore = tx.objectStore('meta');

      const activeUserRec = await metaStore.get('current_user_id');
      if (activeUserRec?.value !== batchUserId) {
        return;
      }

      for (const id of mutationIds) {
        const item = await outboxStore.get(id);
        if (item && item.state === 'in_flight') {
          await outboxStore.put({
            ...item,
            state: 'pending',
            attempt_count: options.rollbackAttemptCount
              ? Math.max(0, item.attempt_count - 1)
              : item.attempt_count,
            updated_at: nowMs,
          });
        }
      }

      if (options.authError !== undefined) {
        await metaStore.put({
          key: 'last_auth_error',
          value: options.authError,
        });
      }

      if (options.incrementFailure) {
        const prev = await metaStore.get('consecutive_failures');
        const count = typeof prev?.value === 'number' ? prev.value + 1 : 1;
        await metaStore.put({
          key: 'consecutive_failures',
          value: count,
        });
      }
    },
    ctx.dbName,
  );
}

export async function markBatchAttentionNeededOp(
  ctx: OutboxRuntimeContext,
  batchUserId: string,
  mutationIds: readonly string[],
  httpStatus: number,
  errorMessage: string,
): Promise<void> {
  const nowMs = ctx.nowFn();
  await runReadWriteTx(
    ['outbox', 'meta'],
    async (tx) => {
      const metaStore = tx.objectStore('meta');
      const activeUserRec = await metaStore.get('current_user_id');
      if (activeUserRec?.value !== batchUserId) {
        return;
      }

      const outboxStore = tx.objectStore('outbox');
      for (const id of mutationIds) {
        const item = await outboxStore.get(id);
        if (item) {
          await outboxStore.put({
            ...item,
            state: 'attention_needed',
            last_http_status: httpStatus,
            last_error: errorMessage,
            updated_at: nowMs,
          });
        }
      }
    },
    ctx.dbName,
  );
}

export async function applySyncAckResultsOp(
  ctx: OutboxRuntimeContext,
  batchUserId: string,
  serverNow: string,
  results: readonly SyncResultItem[],
): Promise<{
  abortedUserMismatch: boolean;
  appliedCount: number;
  attentionCount: number;
  raceConflictCount: number;
}> {
  const nowMs = ctx.nowFn();
  const counts = await runReadWriteTx(
    ['outbox', 'logs', 'meta'],
    async (tx) => {
      const outboxStore = tx.objectStore('outbox');
      const logsStore = tx.objectStore('logs');
      const metaStore = tx.objectStore('meta');

      const activeUserRec = await metaStore.get('current_user_id');
      if (activeUserRec?.value !== batchUserId) {
        return {
          abortedUserMismatch: true,
          appliedCount: 0,
          attentionCount: 0,
          raceConflictCount: 0,
        };
      }

      let appliedCount = 0;
      let attentionCount = 0;
      let raceConflictCount = 0;

      for (const res of results) {
        const item = await outboxStore.get(res.mutation_id);
        if (!item) continue;

        if (res.outcome === 'applied' || res.outcome === 'already_applied') {
          appliedCount += 1;
          await outboxStore.delete(item.mutation_id);

          const remainingForCell = (
            await outboxStore.index('by_cell_key').getAll(item.cell_key)
          ).filter((r) => r.mutation_id !== item.mutation_id);

          if (remainingForCell.length === 0) {
            if (res.resolved_row) {
              await logsStore.put(
                toLocalDailyLog(res.resolved_row, res.resolved_row.row_version),
              );
            }
          } else if (res.resolved_row) {
            // STALE-ACK PROTECTION: Never overwrite newer optimistic state in `logs`
            // while M2+ is still queued in outbox for the same cell_key.
            const currentLocal = await logsStore.get(item.cell_key);
            if (currentLocal) {
              await logsStore.put({
                ...currentLocal,
                row_version: res.resolved_row.row_version,
                server_row_version: res.resolved_row.row_version,
              });
            }
            for (const pendingItem of remainingForCell) {
              if (pendingItem.attempt_count === 0) {
                await outboxStore.put({
                  ...pendingItem,
                  base_row_version: res.resolved_row.row_version,
                  undo_prior_snapshot: pendingItem.undo_prior_snapshot
                    ? {
                        ...pendingItem.undo_prior_snapshot,
                        row_version: res.resolved_row.row_version,
                        server_row_version: res.resolved_row.row_version,
                      }
                    : null,
                });
              }
            }
          }
        } else if (res.outcome === 'rejected') {
          attentionCount += 1;
          await outboxStore.put({
            ...item,
            state: 'attention_needed',
            last_error: res.error ?? 'Rejected by server',
            last_http_status: 422,
            updated_at: nowMs,
          });
        } else if (res.outcome === 'race_conflict') {
          raceConflictCount += 1;
          await outboxStore.put({
            ...item,
            state: 'pending',
            last_error: res.error ?? 'Race conflict; retry pending',
            updated_at: nowMs,
          });
        }
      }

      if (raceConflictCount > 0) {
        const prev = await metaStore.get('consecutive_failures');
        const count = typeof prev?.value === 'number' ? prev.value + 1 : 1;
        await metaStore.put({ key: 'consecutive_failures', value: count });
      } else {
        await metaStore.put({ key: 'consecutive_failures', value: 0 });
      }
      await metaStore.put({ key: 'last_auth_error', value: null });
      await metaStore.put({ key: 'last_synced_at', value: serverNow });

      return {
        abortedUserMismatch: false,
        appliedCount,
        attentionCount,
        raceConflictCount,
      };
    },
    ctx.dbName,
  );

  if (!counts.abortedUserMismatch) {
    ctx.emitBroadcast('sync_ack');
  }
  return counts;
}
