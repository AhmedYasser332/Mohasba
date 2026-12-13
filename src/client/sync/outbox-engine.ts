import type { AuthUser, DailyLog } from '@/domain';
import { apiFetch } from '../api/api-client';
import { DEFAULT_DB_NAME, runReadWriteTx } from '../db/idb';
import {
  fetchAndCacheLogsRangeOp,
  mergeBootstrapIntoIdbOp,
} from './outbox/outbox-bootstrap';
import {
  enqueueCellMutationsOp,
  undoBatchOp,
  undoMutationOp,
} from './outbox/outbox-enqueue';
import { drainBeforeCrudOp, flushOutboxOp } from './outbox/outbox-flush';
import { promoteExpiredHoldsUnlockedOp } from './outbox/outbox-queue-ops';
import {
  buildOfflineEmergencyExportOp,
  discardAttentionItemOp,
  exportAndDiscardAttentionItemOp,
  getOutboxCountsOp,
  readHydrationStateOp,
  retryAttentionItemOp,
  wipeForAccountSwitchOp,
} from './outbox/outbox-recovery';
import {
  SYNC_BROADCAST_CHANNEL,
  SYNC_LOCK_NAME,
  clearOutboxForEpochRefresh,
  computeSyncBadgeState,
  generateUuid,
  getOrCreateDeviceIdInTx,
  type BootstrapPayload,
  type CellMutationInput,
  type DrainBeforeCrudResult,
  type EnqueueOptions,
  type EnqueueResult,
  type FlushResult,
  type OfflineEmergencyExport,
  type OutboxEngineOptions,
  type OutboxRuntimeContext,
  type SyncBadgeSummary,
  type SyncBroadcastMessage,
  type UndoResult,
} from './outbox/outbox-types';

export {
  DEFAULT_UNDO_HOLD_MS,
  MAX_FLUSH_PASSES,
  MAX_SYNC_BATCH_BYTES,
  MAX_SYNC_BATCH_SIZE,
  SYNC_BROADCAST_CHANNEL,
  SYNC_LOCK_NAME,
  clearOutboxForEpochRefresh,
  computeBackoffMs,
  computeSyncBadgeState,
  getLocalWorkspaceEpoch,
  measureUtf8JsonBytes,
  setLocalWorkspaceEpoch,
  stripLocalLogMeta,
  toLocalDailyLog,
  toSyncMutation,
  type BootstrapPayload,
  type CellMutationInput,
  type DrainBeforeCrudResult,
  type EnqueueOptions,
  type EnqueueResult,
  type FlushResult,
  type OfflineEmergencyExport,
  type OutboxEngineOptions,
  type SyncBadgeState,
  type SyncBadgeSummary,
  type SyncBroadcastMessage,
  type UndoResult,
} from './outbox/outbox-types';

export class OutboxEngine {
  readonly dbName: string;
  readonly senderId: string;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;
  private readonly isOnlineFn: () => boolean;
  private readonly onBroadcast?: (msg: SyncBroadcastMessage) => void;
  private readonly channel: BroadcastChannel | null;
  private inMemoryLock: Promise<void> | null = null;
  private lastCreatedAt = 0;
  private clockOffsetMs = 0;
  private readonly runtimeCtx: OutboxRuntimeContext;

  constructor(options: OutboxEngineOptions = {}) {
    this.dbName = options.dbName ?? DEFAULT_DB_NAME;
    this.senderId = options.senderId ?? generateUuid();
    this.fetchFn =
      options.fetchFn ??
      ((input, init) =>
        apiFetch(
          input instanceof Request ? input.url : input,
          input instanceof Request ? { ...init, method: input.method } : init,
        ));
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.isOnlineFn =
      options.isOnlineFn ??
      (() =>
        typeof navigator !== 'undefined' ? navigator.onLine !== false : true);
    this.onBroadcast = options.onBroadcast;
    this.channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(SYNC_BROADCAST_CHANNEL)
        : null;
    this.runtimeCtx = {
      dbName: this.dbName,
      fetchFn: this.fetchFn,
      nowFn: this.nowFn,
      isOnlineFn: this.isOnlineFn,
      getClockOffsetMs: () => this.clockOffsetMs,
      updateClockOffset: (serverNowIso) => this.updateClockOffset(serverNowIso),
      nextCreatedAt: (nowMs) => this.nextCreatedAt(nowMs),
      emitBroadcast: (reason) => this.emitBroadcast(reason),
      emitAuthBroadcast: (reason, userId) =>
        this.emitAuthBroadcast(reason, userId),
      withDrainLock: (ifAvailable, fn) => this.withDrainLock(ifAvailable, fn),
    };
  }

  getClockOffsetMs(): number {
    return this.clockOffsetMs;
  }

  private updateClockOffset(serverNowIso: string): void {
    const serverMs = Date.parse(serverNowIso);
    if (Number.isFinite(serverMs)) {
      this.clockOffsetMs = serverMs - this.nowFn();
    }
  }

  emitWorkspaceResetBroadcast(workspaceEpoch: number | null): void {
    const msg: SyncBroadcastMessage = {
      type: 'workspace_reset',
      workspaceEpoch,
      ts: this.nowFn(),
      senderId: this.senderId,
    };
    this.onBroadcast?.(msg);
    if (this.channel) {
      try {
        this.channel.postMessage(msg);
      } catch {
        // Channel may be closed during teardown
      }
    }
  }

  dispose(): void {
    if (this.channel) {
      this.channel.close();
    }
  }

  private nextCreatedAt(nowMs: number): number {
    this.lastCreatedAt = Math.max(nowMs, this.lastCreatedAt + 1);
    return this.lastCreatedAt;
  }

  private emitBroadcast(
    reason: Extract<SyncBroadcastMessage, { type: 'idb_updated' }>['reason'],
  ): void {
    const msg: SyncBroadcastMessage = {
      type: 'idb_updated',
      reason,
      ts: this.nowFn(),
      senderId: this.senderId,
    };
    this.onBroadcast?.(msg);
    if (this.channel) {
      try {
        this.channel.postMessage(msg);
      } catch {
        // Channel may be closed during teardown
      }
    }
  }

  private emitAuthBroadcast(
    reason: 'login' | 'logout' | 'user_switched',
    userId: string | null,
  ): void {
    const msg: SyncBroadcastMessage = {
      type: 'auth_changed',
      reason,
      userId,
      ts: this.nowFn(),
      senderId: this.senderId,
    };
    this.onBroadcast?.(msg);
    if (this.channel) {
      try {
        this.channel.postMessage(msg);
      } catch {
        // Channel may be closed during teardown
      }
    }
  }

  private async withDrainLock<T>(
    ifAvailable: boolean,
    fn: (meta: { hasCrossTabLock: boolean }) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }> {
    if (
      typeof navigator !== 'undefined' &&
      navigator.locks &&
      typeof navigator.locks.request === 'function'
    ) {
      let ran = false;
      let result: T | undefined;
      await navigator.locks.request(
        SYNC_LOCK_NAME,
        { ifAvailable },
        async (lock) => {
          if (!lock) return;
          ran = true;
          result = await fn({ hasCrossTabLock: true });
        },
      );
      if (!ran) return { acquired: false };
      return { acquired: true, value: result as T };
    }

    if (ifAvailable && this.inMemoryLock) {
      return { acquired: false };
    }

    while (this.inMemoryLock) {
      await this.inMemoryLock;
    }

    let release!: () => void;
    this.inMemoryLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      const value = await fn({ hasCrossTabLock: false });
      return { acquired: true, value };
    } finally {
      this.inMemoryLock = null;
      release();
    }
  }

  async ensureDeviceId(): Promise<string> {
    return runReadWriteTx(
      ['meta'],
      async (tx) => getOrCreateDeviceIdInTx(tx.objectStore('meta')),
      this.dbName,
    );
  }

  async setCurrentUser(
    user: AuthUser,
    options?: { broadcast?: boolean },
  ): Promise<void> {
    await runReadWriteTx(
      ['meta'],
      async (tx) => {
        const metaStore = tx.objectStore('meta');
        await metaStore.put({ key: 'current_user_id', value: user.id });
        await metaStore.put({ key: 'current_username', value: user.username });
        await metaStore.put({ key: 'current_user_profile', value: user });
        await metaStore.put({ key: 'pending_logout', value: false });
        await metaStore.put({ key: 'last_auth_error', value: null });
      },
      this.dbName,
    );
    if (options?.broadcast) {
      this.emitAuthBroadcast('login', user.id);
    }
  }

  async markAuthRequired(code: string = 'AUTH_REQUIRED'): Promise<void> {
    await runReadWriteTx(
      ['meta'],
      async (tx) => {
        await tx
          .objectStore('meta')
          .put({ key: 'last_auth_error', value: code });
      },
      this.dbName,
    );
  }

  async setPendingLogout(pending: boolean): Promise<void> {
    await runReadWriteTx(
      ['meta'],
      async (tx) => {
        await tx
          .objectStore('meta')
          .put({ key: 'pending_logout', value: pending });
      },
      this.dbName,
    );
  }

  async clearOutboxForEpochRefresh(): Promise<void> {
    await this.withDrainLock(false, async () => {
      await clearOutboxForEpochRefresh(this.dbName);
    });
    this.emitBroadcast('wipe');
  }

  async wipeForAccountSwitch(
    options: {
      nextUser?: AuthUser | null;
      pendingLogout?: boolean;
      reason?: 'login' | 'logout' | 'user_switched';
    } = {},
  ): Promise<void> {
    return wipeForAccountSwitchOp(this.runtimeCtx, options);
  }

  async enqueueCellMutations(
    inputs: readonly CellMutationInput[],
    options: EnqueueOptions = {},
  ): Promise<EnqueueResult> {
    return enqueueCellMutationsOp(this.runtimeCtx, inputs, options);
  }

  async enqueueCellTap(
    input: CellMutationInput,
    options: EnqueueOptions = {},
  ): Promise<EnqueueResult> {
    return this.enqueueCellMutations([input], options);
  }

  async undoMutation(mutationId: string): Promise<UndoResult> {
    return undoMutationOp(this.runtimeCtx, mutationId);
  }

  async undoBatch(batchId: string): Promise<UndoResult> {
    return undoBatchOp(this.runtimeCtx, batchId);
  }

  async promoteExpiredHolds(
    options: {
      releaseAll?: boolean;
      staleInFlightMs?: number;
      recoverAllInFlight?: boolean;
    } = {},
  ): Promise<number> {
    const lockRes = await this.withDrainLock(true, async ({ hasCrossTabLock }) =>
      promoteExpiredHoldsUnlockedOp(this.runtimeCtx, {
        ...options,
        recoverAllInFlight: options.recoverAllInFlight ?? hasCrossTabLock,
      }),
    );
    if (lockRes.acquired) {
      return lockRes.value;
    }
    return promoteExpiredHoldsUnlockedOp(this.runtimeCtx, {
      releaseAll: options.releaseAll,
      staleInFlightMs: 0,
      recoverAllInFlight: false,
    });
  }

  async flushOutbox(
    options: { releaseAllHolds?: boolean; ifAvailableLock?: boolean } = {},
  ): Promise<FlushResult> {
    return flushOutboxOp(this.runtimeCtx, options);
  }

  async drainBeforeCrud(): Promise<DrainBeforeCrudResult> {
    return drainBeforeCrudOp(this.runtimeCtx);
  }

  async mergeBootstrapIntoIdb(
    payload: BootstrapPayload,
    options: { isDelta?: boolean; forceReplaceEpoch?: boolean } = {},
  ) {
    return mergeBootstrapIntoIdbOp(this.runtimeCtx, payload, options);
  }

  async fetchAndCacheLogsRange(from: string, to: string): Promise<DailyLog[]> {
    return fetchAndCacheLogsRangeOp(this.runtimeCtx, from, to);
  }

  async retryAttentionItem(mutationId: string): Promise<boolean> {
    return retryAttentionItemOp(this.runtimeCtx, mutationId);
  }

  async discardAttentionItem(mutationId: string): Promise<boolean> {
    return discardAttentionItemOp(this.runtimeCtx, mutationId);
  }

  async exportAndDiscardAttentionItem(mutationId: string) {
    return exportAndDiscardAttentionItemOp(this.runtimeCtx, mutationId);
  }

  async buildOfflineEmergencyExport(): Promise<OfflineEmergencyExport> {
    return buildOfflineEmergencyExportOp(this.runtimeCtx);
  }

  async readHydrationState() {
    return readHydrationStateOp(this.dbName);
  }

  async getOutboxCounts() {
    return getOutboxCountsOp(this.dbName);
  }

  async getActiveOutboxCount(): Promise<number> {
    const counts = await this.getOutboxCounts();
    return counts.activeCount;
  }

  async getSyncBadgeSummary(isSyncing = false): Promise<SyncBadgeSummary> {
    const state = await this.readHydrationState();
    return computeSyncBadgeState({
      isOnline: this.isOnlineFn(),
      outboxItems: state.outbox,
      isSyncing,
      consecutiveFailures: state.consecutiveFailures,
      hasAuthError: state.hasAuthError,
    });
  }
}
