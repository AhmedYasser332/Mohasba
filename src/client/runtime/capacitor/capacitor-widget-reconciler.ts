import { makeCellKey } from '@/domain';
import {
  DEFAULT_DB_NAME,
  runReadWriteTx,
  type LocalDailyLog,
  type OutboxItem,
} from '../../db/idb';
import {
  getMohasbaWidgetBridgePlugin,
  isCapacitorNativeRuntime,
} from './capacitor-plugins';

export interface WidgetReconcileResult {
  handedOffCount: number;
  attentionCount: number;
  needsDeltaRefresh: boolean;
  needsFlush: boolean;
}

/**
 * Two-phase `(serverOrigin, userId)`-scoped handoff of offline Kotlin widget mutations
 * into WebView IndexedDB `outbox` + `logs` BEFORE `OutboxEngine.drain()` starts (`design.md` §3.2):
 * 1. Calls `acquirePendingQueueForHandoff(serverOrigin, userId)` (Kotlin releases `syncInFlightMutex`).
 * 2. In ONE atomic IndexedDB transaction, dedupes by `mutation_id`, chains `parent_mutation_id`
 *    onto the latest existing pending IDB outbox entry for the same `(action_id, log_date)`,
 *    and preserves `attention_needed` for server-rejected taps.
 * 3. Calls `confirmPendingQueueHandoff(serverOrigin, userId, confirmedIds)` — Kotlin removes
 *    only confirmed IDs AND resets `backgroundSyncedSinceLastWebViewOpen = false` atomically.
 */
export async function reconcileNativeWidgetQueue(params: {
  serverOrigin: string;
  userId: string;
  dbName?: string;
}): Promise<WidgetReconcileResult> {
  if (!isCapacitorNativeRuntime()) {
    return {
      handedOffCount: 0,
      attentionCount: 0,
      needsDeltaRefresh: false,
      needsFlush: false,
    };
  }

  const origin = params.serverOrigin.trim().toLowerCase().replace(/\/+$/, '');
  const userId = params.userId.trim();
  const dbName = params.dbName ?? DEFAULT_DB_NAME;
  if (!origin || !userId) {
    return {
      handedOffCount: 0,
      attentionCount: 0,
      needsDeltaRefresh: false,
      needsFlush: false,
    };
  }

  const bridge = getMohasbaWidgetBridgePlugin();
  const handoff = await bridge.acquirePendingQueueForHandoff({
    serverOrigin: origin,
    userId,
  });

  const incoming = handoff.unsentMutations ?? [];
  const bgSynced = Boolean(handoff.backgroundSyncedSinceLastWebViewOpen);

  if (incoming.length === 0 && !bgSynced) {
    return {
      handedOffCount: 0,
      attentionCount: 0,
      needsDeltaRefresh: false,
      needsFlush: false,
    };
  }

  let confirmedIds: string[] = [];
  let newlyInsertedPending = 0;
  let attentionCount = 0;
  let scopeMatched = true;

  if (incoming.length > 0) {
    const txResult = await runReadWriteTx(
      ['logs', 'outbox', 'meta'],
      async (tx) => {
        const metaStore = tx.objectStore('meta');
        const outboxStore = tx.objectStore('outbox');
        const logsStore = tx.objectStore('logs');

        const currentUserRec = await metaStore.get('current_user_id');
        const idbUserId =
          typeof currentUserRec?.value === 'string'
            ? currentUserRec.value.trim()
            : '';
        if (idbUserId !== userId) {
          return {
            scopeMatched: false,
            confirmedIds: [] as string[],
            newlyInsertedPending: 0,
            attentionCount: 0,
          };
        }

        const confirmed: string[] = [];
        let pendingAdded = 0;
        let attentionAdded = 0;
        let nextCreatedAt = Date.now();

        for (const m of incoming) {
          const existingSameId = await outboxStore.get(m.mutation_id);
          if (existingSameId) {
            // Already handed off before a prior crash — safe to confirm removal on Kotlin side
            confirmed.push(m.mutation_id);
            continue;
          }

          const cellKey = makeCellKey(m.action_id, m.log_date);
          const cellOutbox = await outboxStore
            .index('by_cell_key')
            .getAll(cellKey);
          cellOutbox.sort((a, b) => {
            if (a.created_at !== b.created_at) return a.created_at - b.created_at;
            return a.mutation_id.localeCompare(b.mutation_id);
          });

          const latestForCell =
            cellOutbox.length > 0 ? cellOutbox[cellOutbox.length - 1]! : null;
          const existingLog = (await logsStore.get(cellKey)) ?? null;

          // Chain parent_mutation_id onto the latest existing IDB outbox entry for this cell
          const chainedParentId = latestForCell
            ? latestForCell.mutation_id
            : m.parent_mutation_id;

          const createdAt = Math.max(
            nextCreatedAt,
            (latestForCell?.created_at ?? 0) + 1,
          );
          nextCreatedAt = createdAt + 1;

          const outboxItem: OutboxItem = {
            mutation_id: m.mutation_id,
            user_id: userId,
            cell_key: cellKey,
            batch_id: null,
            state: m.attention_needed ? 'attention_needed' : 'pending',
            hold_until: null,
            attempt_count: m.attention_needed ? 1 : 0,
            created_at: createdAt,
            updated_at: m.updated_at_ms || createdAt,
            last_error: m.attention_needed
              ? 'تعديل من الويدجت يحتاج مراجعة'
              : null,
            last_http_status: null,
            device_id: m.device_id,
            parent_mutation_id: chainedParentId,
            action_id: m.action_id,
            log_date: m.log_date,
            base_row_version:
              m.base_row_version ?? existingLog?.server_row_version ?? null,
            availability_override: m.availability_override,
            status: m.status,
            // Enforce Postgres CHECK constraint: percent_value strictly null for DONE
            percent_value: m.status === 'DONE' ? null : m.percent_value,
            qadaa_resolved_at: m.qadaa_resolved_at,
            qadaa_dismissed_at: m.qadaa_dismissed_at,
            client_target_version_id: m.client_target_version_id,
            note: m.note,
            note_updated_at: m.note_updated_at,
            client_updated_at: m.client_updated_at,
            undo_prior_snapshot: null,
          };

          await outboxStore.put(outboxItem);
          confirmed.push(m.mutation_id);

          if (m.attention_needed) {
            attentionAdded += 1;
          } else {
            pendingAdded += 1;
            const optimisticLog: LocalDailyLog = {
              cell_key: cellKey,
              action_id: m.action_id,
              log_date: m.log_date,
              availability_override: outboxItem.availability_override,
              status: outboxItem.status,
              percent_value: outboxItem.percent_value,
              qadaa_resolved_at: outboxItem.qadaa_resolved_at,
              qadaa_dismissed_at: outboxItem.qadaa_dismissed_at ?? null,
              target_version_id: outboxItem.client_target_version_id,
              note: outboxItem.note,
              note_updated_at: outboxItem.note_updated_at,
              row_version: existingLog?.row_version ?? 1,
              server_row_version: existingLog?.server_row_version ?? null,
              last_mutation_id: outboxItem.mutation_id,
              last_device_id: outboxItem.device_id,
              client_updated_at: outboxItem.client_updated_at,
              updated_at: outboxItem.client_updated_at,
            };
            await logsStore.put(optimisticLog);
          }
        }

        return {
          scopeMatched: true,
          confirmedIds: confirmed,
          newlyInsertedPending: pendingAdded,
          attentionCount: attentionAdded,
        };
      },
      dbName,
    );

    scopeMatched = txResult.scopeMatched;
    confirmedIds = txResult.confirmedIds;
    newlyInsertedPending = txResult.newlyInsertedPending;
    attentionCount = txResult.attentionCount;
  }

  if (!scopeMatched) {
    return {
      handedOffCount: 0,
      attentionCount: 0,
      needsDeltaRefresh: false,
      needsFlush: false,
    };
  }

  // Confirm strictly AFTER IndexedDB transaction committed (resets backgroundSynced flag atomically!)
  await bridge.confirmPendingQueueHandoff({
    serverOrigin: origin,
    userId,
    mutationIds: confirmedIds,
  });

  return {
    handedOffCount: newlyInsertedPending + attentionCount,
    attentionCount,
    needsDeltaRefresh: bgSynced,
    needsFlush: newlyInsertedPending > 0,
  };
}
