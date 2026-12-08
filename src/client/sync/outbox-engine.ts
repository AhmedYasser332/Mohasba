import {
  addDaysIso,
  canonicalizeLogMutation,
  resolveActiveTargetVersion,
  resolveIslamicDate,
  type Action,
  type AppSettings,
  type AuthUser,
  type AvailabilityOverride,
  type CellStatus,
  type DailyLog,
  type NtfySource,
  type Period,
  type SyncMutation,
  type SyncResultItem,
  type TargetVersion,
  makeCellKey,
} from '@/domain';
import {
  DEFAULT_DB_NAME,
  getMetaValue,
  openClientDb,
  runReadOnlyTx,
  runReadWriteTx,
  setMetaValue,
  wipeAllLocalData,
  type LocalDailyLog,
  type MetaRecord,
  type OutboxItem,
  type OutboxState,
} from '../db/idb';
import {
  parseServerTimingHeader,
  recordDebugEvent,
} from '../observability/debug-log';
import { fetchWithTimeout } from '../utils/fetch-with-timeout';

export const MAX_SYNC_BATCH_SIZE = 50;
export const MAX_SYNC_BATCH_BYTES = 180 * 1024; // Safe UTF-8 budget below server's 256 KiB cap
export const MAX_FLUSH_PASSES = 20;

const utf8Encoder = new TextEncoder();

export function measureUtf8JsonBytes(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength;
}
export const DEFAULT_UNDO_HOLD_MS = 5_000;
const MAX_ALLOWED_HOLD_SKEW_MS = 60_000;
export const SYNC_BROADCAST_CHANNEL = 'mohasba-sync';
export const SYNC_LOCK_NAME = 'mohasba-outbox-drain';

export type SyncBadgeState =
  | 'synced'
  | 'syncing'
  | 'offline_pending'
  | 'attention_needed';

export interface SyncBadgeSummary {
  state: SyncBadgeState;
  pendingCount: number;
  heldCount: number;
  inFlightCount: number;
  attentionCount: number;
  activeCount: number;
  consecutiveFailures: number;
  hasAuthError: boolean;
}

export interface CellMutationInput {
  action: Action;
  logDate: string;
  availability_override?: AvailabilityOverride | null;
  status?: CellStatus | null;
  percent_value?: number | null;
  qadaa_resolved_at?: string | null;
  qadaa_dismissed_at?: string | null;
  clientTargetVersionId?: string | null;
  note?: string | null;
  note_updated_at?: string | null;
}

export interface EnqueueOptions {
  targetVersions?: readonly TargetVersion[];
  holdMs?: number;
  batchId?: string | null;
}

export interface EnqueueResult {
  batchId: string | null;
  items: OutboxItem[];
  logs: LocalDailyLog[];
  durationMs: number;
}

export interface UndoResult {
  undoneCount: number;
  cellKeys: string[];
}

export interface FlushResult {
  ok: boolean;
  reason?:
    | 'offline'
    | 'locked'
    | 'auth_required'
    | 'user_mismatch'
    | 'workspace_epoch_mismatch'
    | 'network_error';
  serverWorkspaceEpoch?: number;
  flushedCount: number;
  appliedCount: number;
  attentionCount: number;
  remainingActiveCount: number;
}

export interface DrainBeforeCrudResult {
  ok: boolean;
  reason?:
    | 'offline'
    | 'auth_required'
    | 'user_mismatch'
    | 'workspace_epoch_mismatch'
    | 'network_error';
  serverWorkspaceEpoch?: number;
  remainingActiveCount: number;
  remainingAttentionCount: number;
}

export interface BootstrapPayload {
  server_now: string;
  app_version?: string;
  web_push_configured?: boolean;
  user: AuthUser;
  ntfy_configured: boolean;
  ntfy_source?: NtfySource;
  ntfy_topic_hint?: string | null;
  ntfy_has_token?: boolean;
  settings: AppSettings;
  periods: Period[];
  actions: Action[];
  target_versions: TargetVersion[];
  daily_logs: DailyLog[];
}

export interface OfflineEmergencyExport {
  schema_version: 1;
  export_kind: 'offline_emergency_backup';
  exported_at: string;
  device_id: string | null;
  last_synced_at: string | null;
  settings: AppSettings | null;
  periods: Period[];
  actions: Action[];
  target_versions: TargetVersion[];
  daily_logs: DailyLog[];
  pending_outbox: Array<Omit<OutboxItem, 'undo_prior_snapshot'>>;
  counts: {
    periods: number;
    actions: number;
    target_versions: number;
    daily_logs: number;
    pending_outbox: number;
  };
}

export type SyncBroadcastMessage =
  | {
      type: 'idb_updated';
      reason:
        | 'enqueue'
        | 'undo'
        | 'sync_ack'
        | 'bootstrap'
        | 'logs_range'
        | 'attention'
        | 'wipe';
      ts: number;
      senderId?: string;
    }
  | {
      type: 'auth_changed';
      reason: 'login' | 'logout' | 'user_switched';
      userId: string | null;
      ts: number;
      senderId?: string;
    }
  | {
      type: 'workspace_reset';
      workspaceEpoch: number | null;
      ts: number;
      senderId?: string;
    };

export interface OutboxEngineOptions {
  dbName?: string;
  senderId?: string;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  isOnlineFn?: () => boolean;
  onBroadcast?: (msg: SyncBroadcastMessage) => void;
}

export function toLocalDailyLog(
  row: DailyLog,
  serverRowVersion: number | null = row.row_version,
): LocalDailyLog {
  return {
    ...row,
    cell_key: makeCellKey(row.action_id, row.log_date),
    server_row_version: serverRowVersion,
  };
}

export function stripLocalLogMeta(localLog: LocalDailyLog): DailyLog {
  const {
    cell_key: _cellKey,
    server_row_version: _serverRowVersion,
    ...domainLog
  } = localLog;
  void _cellKey;
  void _serverRowVersion;
  return domainLog;
}

export function toSyncMutation(item: OutboxItem): SyncMutation {
  return {
    mutation_id: item.mutation_id,
    device_id: item.device_id,
    parent_mutation_id: item.parent_mutation_id,
    action_id: item.action_id,
    log_date: item.log_date,
    base_row_version: item.base_row_version,
    availability_override: item.availability_override,
    status: item.status,
    percent_value: item.percent_value,
    qadaa_resolved_at: item.qadaa_resolved_at,
    qadaa_dismissed_at: item.qadaa_dismissed_at ?? null,
    client_target_version_id: item.client_target_version_id,
    note: item.note,
    note_updated_at: item.note_updated_at,
    client_updated_at: item.client_updated_at,
  };
}

export function computeSyncBadgeState(params: {
  isOnline: boolean;
  outboxItems: readonly OutboxItem[];
  isSyncing: boolean;
  consecutiveFailures: number;
  hasAuthError: boolean;
}): SyncBadgeSummary {
  let heldCount = 0;
  let pendingCount = 0;
  let inFlightCount = 0;
  let attentionCount = 0;

  for (const item of params.outboxItems) {
    switch (item.state) {
      case 'held':
        heldCount += 1;
        break;
      case 'pending':
        pendingCount += 1;
        break;
      case 'in_flight':
        inFlightCount += 1;
        break;
      case 'attention_needed':
        attentionCount += 1;
        break;
    }
  }

  const activeCount = heldCount + pendingCount + inFlightCount;

  let state: SyncBadgeState;
  if (
    params.hasAuthError ||
    attentionCount > 0 ||
    (params.isOnline && params.consecutiveFailures >= 3 && activeCount > 0)
  ) {
    state = 'attention_needed';
  } else if (params.isSyncing || inFlightCount > 0) {
    state = 'syncing';
  } else if (activeCount > 0) {
    state = 'offline_pending';
  } else {
    state = 'synced';
  }

  return {
    state,
    pendingCount,
    heldCount,
    inFlightCount,
    attentionCount,
    activeCount,
    consecutiveFailures: params.consecutiveFailures,
    hasAuthError: params.hasAuthError,
  };
}

export function computeBackoffMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return 0;
  return Math.min(60_000, 1_000 * 2 ** (consecutiveFailures - 1));
}

function normalizeEpochValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
    ? value
    : null;
}

export async function getLocalWorkspaceEpoch(
  dbName: string = DEFAULT_DB_NAME,
): Promise<number | null> {
  const raw = await getMetaValue('workspace_epoch', dbName);
  return normalizeEpochValue(raw);
}

export async function setLocalWorkspaceEpoch(
  epoch: number | null,
  dbName: string = DEFAULT_DB_NAME,
): Promise<void> {
  const normalized = epoch === null ? null : normalizeEpochValue(epoch);
  await setMetaValue('workspace_epoch', normalized, dbName);
}

export async function clearOutboxForEpochRefresh(
  dbName: string = DEFAULT_DB_NAME,
): Promise<void> {
  await runReadWriteTx(
    ['outbox', 'logs', 'meta'],
    async (tx) => {
      await Promise.all([
        tx.objectStore('outbox').clear(),
        tx.objectStore('logs').clear(),
        tx.objectStore('meta').put({ key: 'workspace_epoch', value: null }),
        tx.objectStore('meta').put({ key: 'last_bootstrap_at', value: null }),
        tx.objectStore('meta').put({ key: 'consecutive_failures', value: 0 }),
      ]);
    },
    dbName,
  );
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function getOrCreateDeviceIdInTx(metaStore: {
  get(key: 'device_id'): Promise<MetaRecord | undefined>;
  put(value: MetaRecord): Promise<unknown>;
}): Promise<string> {
  const existing = await metaStore.get('device_id');
  if (
    existing &&
    typeof existing.value === 'string' &&
    existing.value.length > 0
  ) {
    return existing.value;
  }
  const deviceId = generateUuid();
  await metaStore.put({ key: 'device_id', value: deviceId });
  return deviceId;
}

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

  constructor(options: OutboxEngineOptions = {}) {
    this.dbName = options.dbName ?? DEFAULT_DB_NAME;
    this.senderId = options.senderId ?? generateUuid();
    this.fetchFn =
      options.fetchFn ?? ((input, init) => fetchWithTimeout(input, init));
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.isOnlineFn =
      options.isOnlineFn ??
      (() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true));
    this.onBroadcast = options.onBroadcast;
    this.channel =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(SYNC_BROADCAST_CHANNEL)
        : null;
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
        await tx.objectStore('meta').put({ key: 'last_auth_error', value: code });
      },
      this.dbName,
    );
  }

  async setPendingLogout(pending: boolean): Promise<void> {
    await runReadWriteTx(
      ['meta'],
      async (tx) => {
        await tx.objectStore('meta').put({ key: 'pending_logout', value: pending });
      },
      this.dbName,
    );
  }

  /**
   * Clears local outbox and stale pre-epoch logs under the sync drain lock so
   * an in-flight drain can never race with an epoch mismatch refresh.
   */
  async clearOutboxForEpochRefresh(): Promise<void> {
    await this.withDrainLock(false, async () => {
      await clearOutboxForEpochRefresh(this.dbName);
    });
    this.emitBroadcast('wipe');
  }

  /**
   * Acquires the cross-tab sync drain lock before wiping all local IDB stores so
   * an in-flight flush can never race with sign-out or account switching.
   */
  async wipeForAccountSwitch(
    options: {
      nextUser?: AuthUser | null;
      pendingLogout?: boolean;
      reason?: 'login' | 'logout' | 'user_switched';
    } = {},
  ): Promise<void> {
    await this.withDrainLock(false, async () => {
      await wipeAllLocalData(this.dbName);
      if (options.nextUser || options.pendingLogout) {
        await runReadWriteTx(
          ['meta'],
          async (tx) => {
            const metaStore = tx.objectStore('meta');
            if (options.nextUser) {
              await metaStore.put({
                key: 'current_user_id',
                value: options.nextUser.id,
              });
              await metaStore.put({
                key: 'current_username',
                value: options.nextUser.username,
              });
              await metaStore.put({
                key: 'current_user_profile',
                value: options.nextUser,
              });
              await metaStore.put({ key: 'pending_logout', value: false });
            }
            if (options.pendingLogout) {
              await metaStore.put({ key: 'pending_logout', value: true });
            }
          },
          this.dbName,
        );
      }
    });

    if (options.reason) {
      this.emitAuthBroadcast(options.reason, options.nextUser?.id ?? null);
    } else {
      this.emitBroadcast('wipe');
    }
  }

  /**
   * Atomically writes 1 or more cell mutations to `logs` + `outbox` in ONE readwrite transaction (<50ms).
   * - Coalesces ONLY when an existing outbox item for `cell_key` has `attempt_count === 0`.
   * - Once an item is dispatched (`attempt_count >= 1`), its `mutation_id` & payload stay frozen forever;
   *   subsequent edits allocate a new `mutation_id` with `parent_mutation_id = previous.mutation_id`.
   */
  async enqueueCellMutations(
    inputs: readonly CellMutationInput[],
    options: EnqueueOptions = {},
  ): Promise<EnqueueResult> {
    if (inputs.length === 0) {
      return { batchId: null, items: [], logs: [], durationMs: 0 };
    }

    const startPerf = typeof performance !== 'undefined' ? performance.now() : this.nowFn();
    const nowMs = this.nowFn();
    // Normalize client_updated_at when device clock is >60s skewed from last confirmed server_now.
    const adjustedNowMs =
      Math.abs(this.clockOffsetMs) > 60_000 ? nowMs + this.clockOffsetMs : nowMs;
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
                resolveActiveTargetVersion(targetVersions, input.action.id, input.logDate)
                  ?.id ??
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
              created_at: this.nextCreatedAt(nowMs),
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
      this.dbName,
    );

    const endPerf = typeof performance !== 'undefined' ? performance.now() : this.nowFn();
    const durationMs = Math.max(0, endPerf - startPerf);
    recordDebugEvent({
      level: durationMs > 120 ? 'warn' : 'info',
      kind: 'action',
      name: items.length > 1 ? 'idb.enqueue_batch' : 'idb.enqueue_cell',
      idbMs: durationMs,
      detail: `cells=${items.length} holdMs=${holdMs}`,
    });
    this.emitBroadcast('enqueue');
    return {
      batchId,
      items,
      logs,
      durationMs,
    };
  }

  async enqueueCellTap(
    input: CellMutationInput,
    options: EnqueueOptions = {},
  ): Promise<EnqueueResult> {
    return this.enqueueCellMutations([input], options);
  }

  async undoMutation(mutationId: string): Promise<UndoResult> {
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

        const cellItems = await outboxStore.index('by_cell_key').getAll(item.cell_key);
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
      this.dbName,
    );

    if (result.undoneCount > 0) {
      this.emitBroadcast('undo');
    }
    return result;
  }

  async undoBatch(batchId: string): Promise<UndoResult> {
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
      this.dbName,
    );

    if (result.undoneCount > 0) {
      this.emitBroadcast('undo');
    }
    return result;
  }

  async promoteExpiredHolds(
    options: {
      releaseAll?: boolean;
      staleInFlightMs?: number;
      recoverAllInFlight?: boolean;
    } = {},
  ): Promise<number> {
    // Guard stale in_flight recovery under cross-tab drain lock so another tab's
    // active HTTP sync is never prematurely re-queued; expired held items always promote.
    const lockRes = await this.withDrainLock(true, async ({ hasCrossTabLock }) =>
      this.promoteExpiredHoldsUnlocked({
        ...options,
        recoverAllInFlight: options.recoverAllInFlight ?? hasCrossTabLock,
      }),
    );
    if (lockRes.acquired) {
      return lockRes.value;
    }
    return this.promoteExpiredHoldsUnlocked({
      releaseAll: options.releaseAll,
      staleInFlightMs: 0,
      recoverAllInFlight: false,
    });
  }

  private async promoteExpiredHoldsUnlocked(
    options: {
      releaseAll?: boolean;
      staleInFlightMs?: number;
      recoverAllInFlight?: boolean;
    } = {},
  ): Promise<number> {
    const nowMs = this.nowFn();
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
      this.dbName,
    );
  }

  private async markNextBatchInFlight(
    maxBatchBytes: number = MAX_SYNC_BATCH_BYTES,
  ): Promise<{
    deviceId: string;
    userId: string | null;
    expectedWorkspaceEpoch: number | null;
    userMismatch: boolean;
    batch: OutboxItem[];
  }> {
    const nowMs = this.nowFn();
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
      this.dbName,
    );
  }

  private async revertInFlightToPending(
    batchUserId: string,
    mutationIds: readonly string[],
    options: { authError?: string | null; incrementFailure?: boolean } = {},
  ): Promise<void> {
    const nowMs = this.nowFn();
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
      this.dbName,
    );
  }

  private async markBatchAttentionNeeded(
    batchUserId: string,
    mutationIds: readonly string[],
    httpStatus: number,
    errorMessage: string,
  ): Promise<void> {
    const nowMs = this.nowFn();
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
      this.dbName,
    );
  }

  private async applySyncAckResults(
    batchUserId: string,
    serverNow: string,
    results: readonly SyncResultItem[],
  ): Promise<{
    abortedUserMismatch: boolean;
    appliedCount: number;
    attentionCount: number;
    raceConflictCount: number;
  }> {
    const nowMs = this.nowFn();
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
      this.dbName,
    );

    if (!counts.abortedUserMismatch) {
      this.emitBroadcast('sync_ack');
    }
    return counts;
  }

  async flushOutbox(
    options: { releaseAllHolds?: boolean; ifAvailableLock?: boolean } = {},
  ): Promise<FlushResult> {
    const releaseAllHolds = options.releaseAllHolds ?? false;
    const ifAvailableLock = options.ifAvailableLock ?? true;

    const lockRes = await this.withDrainLock(
      ifAvailableLock,
      async ({ hasCrossTabLock }) => {
        if (!this.isOnlineFn()) {
          const remaining = await this.getActiveOutboxCount();
          return {
            ok: false,
            reason: 'offline' as const,
            flushedCount: 0,
            appliedCount: 0,
            attentionCount: 0,
            remainingActiveCount: remaining,
          };
        }

        await this.promoteExpiredHoldsUnlocked({
          releaseAll: releaseAllHolds,
          recoverAllInFlight: hasCrossTabLock,
        });

      let flushedCount = 0;
      let appliedCount = 0;
      let attentionCount = 0;
      let passes = 0;
      let dynamicMaxBatchBytes = MAX_SYNC_BATCH_BYTES;

      const abortWithNetworkError = async (
        batchUserId: string,
        mutationIds: readonly string[],
      ): Promise<FlushResult> => {
        await this.revertInFlightToPending(batchUserId, mutationIds, {
          incrementFailure: true,
        });
        const remaining = await this.getActiveOutboxCount();
        return {
          ok: false,
          reason: 'network_error',
          flushedCount,
          appliedCount,
          attentionCount,
          remainingActiveCount: remaining,
        };
      };

      while (passes < MAX_FLUSH_PASSES) {
        passes += 1;

        if (!this.isOnlineFn()) {
          const remaining = await this.getActiveOutboxCount();
          return {
            ok: false,
            reason: 'offline' as const,
            flushedCount,
            appliedCount,
            attentionCount,
            remainingActiveCount: remaining,
          };
        }

        const {
          deviceId,
          userId: batchUserId,
          expectedWorkspaceEpoch,
          userMismatch,
          batch,
        } = await this.markNextBatchInFlight(dynamicMaxBatchBytes);
        if (userMismatch) {
          const remaining = await this.getActiveOutboxCount();
          return {
            ok: false,
            reason: 'user_mismatch' as const,
            flushedCount,
            appliedCount,
            attentionCount,
            remainingActiveCount: remaining,
          };
        }
        if (batch.length === 0 || !batchUserId) {
          break;
        }

        const mutationIds = batch.map((b) => b.mutation_id);
        const netStart =
          typeof performance !== 'undefined' ? performance.now() : this.nowFn();
        let response: Response;
        try {
          response = await this.fetchFn('/api/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({
              device_id: deviceId,
              expected_user_id: batchUserId,
              ...(expectedWorkspaceEpoch !== null
                ? { expected_workspace_epoch: expectedWorkspaceEpoch }
                : {}),
              mutations: batch.map(toSyncMutation),
            }),
            signal:
              typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
                ? AbortSignal.timeout(10_000)
                : undefined,
          });
        } catch (err) {
          const netMs =
            (typeof performance !== 'undefined' ? performance.now() : this.nowFn()) -
            netStart;
          recordDebugEvent({
            level: 'error',
            kind: 'sync',
            name: 'POST /api/sync',
            netMs,
            detail:
              err instanceof Error
                ? `${err.name}: ${err.message}`
                : 'Network error / timeout',
          });
          return abortWithNetworkError(batchUserId, mutationIds);
        }

        const netMs =
          (typeof performance !== 'undefined' ? performance.now() : this.nowFn()) -
          netStart;
        const timing = parseServerTimingHeader(
          response.headers.get('server-timing'),
        );
        const reqId = response.headers.get('x-request-id') ?? undefined;

        if (response.status === 401) {
          await response.body?.cancel().catch(() => {});
          recordDebugEvent({
            level: 'warn',
            kind: 'sync',
            name: 'POST /api/sync',
            status: 401,
            netMs,
            ...timing,
            reqId,
            detail: 'Auth required',
          });
          await this.revertInFlightToPending(batchUserId, mutationIds, {
            authError: 'AUTH_REQUIRED',
          });
          const remaining = await this.getActiveOutboxCount();
          return {
            ok: false,
            reason: 'auth_required' as const,
            flushedCount,
            appliedCount,
            attentionCount,
            remainingActiveCount: remaining,
          };
        }

        if (response.status === 409) {
          let errCode = '';
          let serverWorkspaceEpoch: number | undefined;
          try {
            const parsedErr = (await response.json()) as {
              error?: {
                code?: string;
                details?: { server_workspace_epoch?: unknown };
              };
            };
            errCode = parsedErr.error?.code ?? '';
            const rawServerEpoch =
              parsedErr.error?.details?.server_workspace_epoch;
            const normalizedEpoch = normalizeEpochValue(rawServerEpoch);
            if (normalizedEpoch !== null) {
              serverWorkspaceEpoch = normalizedEpoch;
            }
          } catch {
            // ignore
          }
          if (errCode === 'USER_MISMATCH') {
            recordDebugEvent({
              level: 'warn',
              kind: 'sync',
              name: 'POST /api/sync',
              status: 409,
              netMs,
              ...timing,
              reqId,
              detail: 'USER_MISMATCH: active session belongs to a different account',
            });
            await this.revertInFlightToPending(batchUserId, mutationIds);
            const remaining = await this.getActiveOutboxCount();
            return {
              ok: false,
              reason: 'user_mismatch' as const,
              flushedCount,
              appliedCount,
              attentionCount,
              remainingActiveCount: remaining,
            };
          }
          if (errCode === 'WORKSPACE_EPOCH_MISMATCH') {
            recordDebugEvent({
              level: 'warn',
              kind: 'sync',
              name: 'POST /api/sync',
              status: 409,
              netMs,
              ...timing,
              reqId,
              detail: `WORKSPACE_EPOCH_MISMATCH: server_epoch=${serverWorkspaceEpoch ?? 'unknown'}`,
            });
            await this.revertInFlightToPending(batchUserId, mutationIds);
            const remaining = await this.getActiveOutboxCount();
            return {
              ok: false,
              reason: 'workspace_epoch_mismatch' as const,
              ...(serverWorkspaceEpoch !== undefined
                ? { serverWorkspaceEpoch }
                : {}),
              flushedCount,
              appliedCount,
              attentionCount,
              remainingActiveCount: remaining,
            };
          }
          return abortWithNetworkError(batchUserId, mutationIds);
        }

        if (response.status === 413) {
          const errText = await response.text().catch(() => 'Payload too large');
          recordDebugEvent({
            level: 'warn',
            kind: 'sync',
            name: 'POST /api/sync',
            status: 413,
            netMs,
            ...timing,
            reqId,
            detail: `batch=${batch.length} bytesBudget=${dynamicMaxBatchBytes} ${errText.slice(0, 120)}`,
          });
          if (batch.length > 1) {
            await this.revertInFlightToPending(batchUserId, mutationIds);
            dynamicMaxBatchBytes = Math.max(
              16 * 1024,
              Math.floor(dynamicMaxBatchBytes / 2),
            );
            continue;
          }
          await this.markBatchAttentionNeeded(
            batchUserId,
            mutationIds,
            413,
            'تجاوز حجم المزامنة الحد الأقصى المسموح به على الخادم.',
          );
          attentionCount += batch.length;
          this.emitBroadcast('attention');
          continue;
        }

        if (response.status === 400 || response.status === 422) {
          const errText = await response.text().catch(() => 'Validation rejected');
          recordDebugEvent({
            level: 'error',
            kind: 'sync',
            name: 'POST /api/sync',
            status: response.status,
            netMs,
            ...timing,
            reqId,
            detail: errText.slice(0, 200),
          });
          await this.markBatchAttentionNeeded(
            batchUserId,
            mutationIds,
            response.status,
            errText.slice(0, 300),
          );
          attentionCount += batch.length;
          this.emitBroadcast('attention');
          continue;
        }

        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          recordDebugEvent({
            level: 'error',
            kind: 'sync',
            name: 'POST /api/sync',
            status: response.status,
            netMs,
            ...timing,
            reqId,
            detail: `HTTP ${response.status}`,
          });
          return abortWithNetworkError(batchUserId, mutationIds);
        }

        let data: { server_now: string; results: SyncResultItem[] };
        try {
          const parsed = (await response.json()) as Partial<{
            server_now: unknown;
            results: unknown;
          }>;
          if (
            !parsed ||
            typeof parsed !== 'object' ||
            typeof parsed.server_now !== 'string' ||
            !Array.isArray(parsed.results)
          ) {
            throw new Error('Invalid sync response payload');
          }
          data = {
            server_now: parsed.server_now,
            results: parsed.results as SyncResultItem[],
          };
        } catch (err) {
          recordDebugEvent({
            level: 'error',
            kind: 'sync',
            name: 'POST /api/sync',
            status: response.status,
            netMs,
            ...timing,
            reqId,
            detail:
              err instanceof Error ? err.message : 'Invalid sync JSON response',
          });
          return abortWithNetworkError(batchUserId, mutationIds);
        }

        this.updateClockOffset(data.server_now);
        const ackSummary = await this.applySyncAckResults(
          batchUserId,
          data.server_now,
          data.results,
        );
        if (ackSummary.abortedUserMismatch) {
          const remaining = await this.getActiveOutboxCount();
          return {
            ok: false,
            reason: 'user_mismatch' as const,
            flushedCount,
            appliedCount,
            attentionCount,
            remainingActiveCount: remaining,
          };
        }
        recordDebugEvent({
          level:
            ackSummary.attentionCount > 0
              ? 'error'
              : netMs > 1500
                ? 'warn'
                : 'info',
          kind: 'sync',
          name: 'POST /api/sync',
          status: response.status,
          netMs,
          ...timing,
          reqId,
          detail: `batch=${batch.length} applied=${ackSummary.appliedCount}${ackSummary.attentionCount > 0 ? ` rejected=${ackSummary.attentionCount}` : ''}${ackSummary.raceConflictCount > 0 ? ` race=${ackSummary.raceConflictCount}` : ''}`,
        });
        flushedCount += batch.length;
        appliedCount += ackSummary.appliedCount;
        attentionCount += ackSummary.attentionCount;

        if (ackSummary.raceConflictCount > 0) {
          const remaining = await this.getActiveOutboxCount();
          return {
            ok: false,
            reason: 'network_error' as const,
            flushedCount,
            appliedCount,
            attentionCount,
            remainingActiveCount: remaining,
          };
        }
      }

      const remaining = await this.getActiveOutboxCount();
      return {
        ok: remaining === 0,
        flushedCount,
        appliedCount,
        attentionCount,
        remainingActiveCount: remaining,
      };
    });

    if (!lockRes.acquired) {
      const remaining = await this.getActiveOutboxCount();
      return {
        ok: false,
        reason: 'locked',
        flushedCount: 0,
        appliedCount: 0,
        attentionCount: 0,
        remainingActiveCount: remaining,
      };
    }

    return lockRes.value;
  }

  /**
   * Deadlock-free Drain-Before-CRUD gate:
   * Releases any `held` Undo items immediately and drains `held | pending | in_flight` to 0,
   * while explicitly EXCLUDING `attention_needed` items so poison items never deadlock Settings CRUD.
   */
  async drainBeforeCrud(): Promise<DrainBeforeCrudResult> {
    if (!this.isOnlineFn()) {
      const counts = await this.getOutboxCounts();
      return {
        ok: false,
        reason: 'offline',
        remainingActiveCount: counts.activeCount,
        remainingAttentionCount: counts.attentionCount,
      };
    }

    const flushRes = await this.flushOutbox({
      releaseAllHolds: true,
      ifAvailableLock: false,
    });
    const counts = await this.getOutboxCounts();

    if (counts.activeCount === 0) {
      return {
        ok: true,
        remainingActiveCount: 0,
        remainingAttentionCount: counts.attentionCount,
      };
    }

    return {
      ok: false,
      reason:
        flushRes.reason === 'auth_required'
          ? 'auth_required'
          : flushRes.reason === 'user_mismatch'
            ? 'user_mismatch'
            : flushRes.reason === 'workspace_epoch_mismatch'
              ? 'workspace_epoch_mismatch'
              : flushRes.reason === 'offline'
                ? 'offline'
                : 'network_error',
      ...(flushRes.serverWorkspaceEpoch !== undefined
        ? { serverWorkspaceEpoch: flushRes.serverWorkspaceEpoch }
        : {}),
      remainingActiveCount: counts.activeCount,
      remainingAttentionCount: counts.attentionCount,
    };
  }

  /**
   * Merges `/api/bootstrap` (full or delta `?since=`) into IDB `snapshot` + `logs` + `meta`,
   * strictly skipping any `cell_key` currently present in `outbox`.
   */
  async mergeBootstrapIntoIdb(
    payload: BootstrapPayload,
    options: { isDelta?: boolean; forceReplaceEpoch?: boolean } = {},
  ): Promise<{
    applied: boolean;
    reason?: 'aborted' | 'workspace_epoch_mismatch';
    serverWorkspaceEpoch?: number;
    skippedDirtyCells: string[];
    mergedLogCount: number;
  }> {
    const isDelta = options.isDelta ?? false;
    const forceReplaceEpoch = options.forceReplaceEpoch ?? false;
    const nowIso = new Date(this.nowFn()).toISOString();

    const lockResult = await this.withDrainLock(false, async () =>
      runReadWriteTx(
        ['snapshot', 'logs', 'outbox', 'meta'],
        async (tx) => {
          const snapshotStore = tx.objectStore('snapshot');
          const logsStore = tx.objectStore('logs');
          const outboxStore = tx.objectStore('outbox');
          const metaStore = tx.objectStore('meta');

          const [pendingLogoutRec, userIdRec, localEpochRec, fetchedOutboxItems] =
            await Promise.all([
              metaStore.get('pending_logout'),
              metaStore.get('current_user_id'),
              metaStore.get('workspace_epoch'),
              outboxStore.getAll(),
            ]);
          let outboxItems = fetchedOutboxItems;
          const existingUserId =
            typeof userIdRec?.value === 'string' && userIdRec.value.length > 0
              ? userIdRec.value
              : null;
          if (
            pendingLogoutRec?.value === true ||
            (existingUserId !== null && existingUserId !== payload.user.id)
          ) {
            return {
              applied: false,
              reason: 'aborted' as const,
              skippedDirtyCells: [] as string[],
              mergedLogCount: 0,
              aborted: true,
            };
          }

          const localEpoch = normalizeEpochValue(localEpochRec?.value);
          const serverEpoch =
            normalizeEpochValue(payload.settings.workspace_epoch) ?? 1;

          // Bootstrap-vs-Outbox Epoch Guard: NEVER overwrite local IDB or localEpoch
          // while un-synced edits exist from a previous workspace epoch unless explicitly forced.
          if (
            !forceReplaceEpoch &&
            localEpoch !== null &&
            serverEpoch !== localEpoch &&
            outboxItems.length > 0
          ) {
            return {
              applied: false,
              reason: 'workspace_epoch_mismatch' as const,
              serverWorkspaceEpoch: serverEpoch,
              skippedDirtyCells: [] as string[],
              mergedLogCount: 0,
              aborted: true,
            };
          }

          if (forceReplaceEpoch) {
            await Promise.all([
              outboxStore.clear(),
              logsStore.clear(),
              metaStore.put({ key: 'consecutive_failures', value: 0 }),
            ]);
            outboxItems = [];
          } else if (
            localEpoch !== null &&
            serverEpoch !== localEpoch &&
            outboxItems.length === 0 &&
            !isDelta
          ) {
            await logsStore.clear();
          }

          await Promise.all([
            snapshotStore.put({
              key: 'settings',
              value: payload.settings,
              updated_at: nowIso,
            }),
            snapshotStore.put({
              key: 'periods',
              value: payload.periods,
              updated_at: nowIso,
            }),
            snapshotStore.put({
              key: 'actions',
              value: payload.actions,
              updated_at: nowIso,
            }),
            snapshotStore.put({
              key: 'target_versions',
              value: payload.target_versions,
              updated_at: nowIso,
            }),
          ]);

          const validActionIds = new Set(payload.actions.map((a) => a.id));
          const dirtyCellKeys = new Set<string>();

          // Prune attention_needed outbox items whose parent action was permanently deleted
          for (const item of outboxItems) {
            if (
              item.state === 'attention_needed' &&
              !validActionIds.has(item.action_id)
            ) {
              await outboxStore.delete(item.mutation_id);
              continue;
            }
            dirtyCellKeys.add(item.cell_key);
          }

          const qadaaEligibleActionIds = new Set(
            payload.actions
              .filter((a) => a.is_qadaa_eligible)
              .map((a) => a.id),
          );
          const serverLogKeys = new Set(
            payload.daily_logs.map((l) => makeCellKey(l.action_id, l.log_date)),
          );

          this.updateClockOffset(payload.server_now);
          const serverNowMs = Date.parse(payload.server_now);
          const todayIslamic = resolveIslamicDate(
            Number.isFinite(serverNowMs) ? serverNowMs : this.nowFn(),
            payload.settings,
          );
          const cutoff90d = addDaysIso(todayIslamic, -90);

          // Prune cached local logs belonging to permanently deleted actions, stale >90d open Qadaa rows
          // resolved on another device, and on full bootstrap any clean row inside the 90d server window
          // that no longer exists on the server (skipping rows confirmed newer than `payload.server_now`).
          const existingLocalLogs = await logsStore.getAll();
          const existingByKey = new Map<string, LocalDailyLog>();
          for (const localLog of existingLocalLogs) {
            if (dirtyCellKeys.has(localLog.cell_key)) continue;
            const localUpdatedMs = Date.parse(localLog.updated_at ?? '');
            const isConfirmedNewerThanBootstrap =
              localLog.server_row_version !== null &&
              Number.isFinite(serverNowMs) &&
              Number.isFinite(localUpdatedMs) &&
              localUpdatedMs > serverNowMs;
            const isOrphanedAction = !validActionIds.has(localLog.action_id);
            const isMissingInFullWindow =
              !isDelta &&
              !isConfirmedNewerThanBootstrap &&
              localLog.log_date >= cutoff90d &&
              !serverLogKeys.has(localLog.cell_key);
            const isStaleOpenQadaa =
              !isDelta &&
              !isConfirmedNewerThanBootstrap &&
              localLog.status === 'MISSED' &&
              !localLog.qadaa_dismissed_at &&
              qadaaEligibleActionIds.has(localLog.action_id) &&
              !serverLogKeys.has(localLog.cell_key);
            if (isOrphanedAction || isMissingInFullWindow || isStaleOpenQadaa) {
              await logsStore.delete(localLog.cell_key);
            } else {
              existingByKey.set(localLog.cell_key, localLog);
            }
          }

          const skippedDirtyCells: string[] = [];
          let mergedLogCount = 0;

          for (const serverLog of payload.daily_logs) {
            const cellKey = makeCellKey(serverLog.action_id, serverLog.log_date);
            if (dirtyCellKeys.has(cellKey)) {
              skippedDirtyCells.push(cellKey);
              continue;
            }
            const existingLocal = existingByKey.get(cellKey);
            if (
              existingLocal &&
              existingLocal.server_row_version !== null &&
              existingLocal.server_row_version > serverLog.row_version
            ) {
              continue;
            }
            // Skip redundant IDB writes for unchanged server rows (PERF-02)
            if (
              existingLocal &&
              existingLocal.server_row_version === serverLog.row_version &&
              existingLocal.updated_at === serverLog.updated_at &&
              existingLocal.client_updated_at === serverLog.client_updated_at &&
              existingLocal.status === serverLog.status &&
              existingLocal.availability_override === serverLog.availability_override &&
              existingLocal.percent_value === serverLog.percent_value &&
              existingLocal.qadaa_resolved_at === serverLog.qadaa_resolved_at &&
              existingLocal.qadaa_dismissed_at === serverLog.qadaa_dismissed_at &&
              existingLocal.target_version_id === serverLog.target_version_id &&
              existingLocal.note === serverLog.note
            ) {
              continue;
            }
            await logsStore.put(
              toLocalDailyLog(serverLog, serverLog.row_version),
            );
            mergedLogCount += 1;
          }

          await metaStore.put({
            key: 'current_user_id',
            value: payload.user.id,
          });
          await metaStore.put({
            key: 'current_username',
            value: payload.user.username,
          });
          await metaStore.put({
            key: 'current_user_profile',
            value: payload.user,
          });
          await metaStore.put({
            key: 'workspace_epoch',
            value: serverEpoch,
          });
          await metaStore.put({ key: 'pending_logout', value: false });
          await metaStore.put({ key: 'last_synced_at', value: payload.server_now });
          await metaStore.put({
            key: 'last_bootstrap_at',
            value: payload.server_now,
          });
          await metaStore.put({ key: 'last_auth_error', value: null });

          return {
            applied: true,
            skippedDirtyCells,
            mergedLogCount,
            aborted: false,
          };
        },
        this.dbName,
      ),
    );

    const summary = lockResult.acquired
      ? lockResult.value
      : {
          applied: false,
          reason: 'aborted' as const,
          skippedDirtyCells: [] as string[],
          mergedLogCount: 0,
          aborted: true,
        };

    if (!summary.aborted) {
      this.emitBroadcast('bootstrap');
    }
    return {
      applied: summary.applied,
      ...(summary.reason ? { reason: summary.reason } : {}),
      ...(summary.serverWorkspaceEpoch !== undefined
        ? { serverWorkspaceEpoch: summary.serverWorkspaceEpoch }
        : {}),
      skippedDirtyCells: summary.skippedDirtyCells,
      mergedLogCount: summary.mergedLogCount,
    };
  }

  /**
   * Lazy-loads >90d historical logs from `GET /api/logs?from=&to=` and caches into IDB
   * while still protecting dirty `outbox` cells and preventing cross-user writes.
   */
  async fetchAndCacheLogsRange(from: string, to: string): Promise<DailyLog[]> {
    const preState = await runReadOnlyTx(
      ['meta'],
      async (tx) => {
        const metaStore = tx.objectStore('meta');
        const [uRec, logoutRec] = await Promise.all([
          metaStore.get('current_user_id'),
          metaStore.get('pending_logout'),
        ]);
        return {
          userId:
            typeof uRec?.value === 'string' && uRec.value.length > 0
              ? uRec.value
              : null,
          pendingLogout: logoutRec?.value === true,
        };
      },
      this.dbName,
    );
    if (!preState.userId || preState.pendingLogout) {
      return [];
    }

    const params = new URLSearchParams({ from, to });
    const response = await this.fetchFn(`/api/logs?${params.toString()}`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`Failed loading logs range (${response.status})`);
    }

    const data = (await response.json()) as {
      from: string;
      to: string;
      daily_logs: DailyLog[];
    };

    const wrote = await runReadWriteTx(
      ['logs', 'outbox', 'meta'],
      async (tx) => {
        const metaStore = tx.objectStore('meta');
        const [uRec, logoutRec] = await Promise.all([
          metaStore.get('current_user_id'),
          metaStore.get('pending_logout'),
        ]);
        const currentId =
          typeof uRec?.value === 'string' && uRec.value.length > 0
            ? uRec.value
            : null;
        if (logoutRec?.value === true || currentId !== preState.userId) {
          return false;
        }

        const logsStore = tx.objectStore('logs');
        const outboxStore = tx.objectStore('outbox');
        const outboxItems = await outboxStore.getAll();
        const dirtyCellKeys = new Set(outboxItems.map((i) => i.cell_key));

        for (const row of data.daily_logs) {
          const cellKey = makeCellKey(row.action_id, row.log_date);
          if (dirtyCellKeys.has(cellKey)) {
            continue;
          }
          await logsStore.put(toLocalDailyLog(row, row.row_version));
        }
        return true;
      },
      this.dbName,
    );

    if (!wrote) {
      return [];
    }
    this.emitBroadcast('logs_range');
    return data.daily_logs;
  }

  async retryAttentionItem(mutationId: string): Promise<boolean> {
    const nowMs = this.nowFn();
    const updated = await runReadWriteTx(
      ['outbox'],
      async (tx) => {
        const outboxStore = tx.objectStore('outbox');
        const item = await outboxStore.get(mutationId);
        if (!item || item.state !== 'attention_needed') {
          return false;
        }
        await outboxStore.put({
          ...item,
          state: 'pending',
          last_error: null,
          last_http_status: null,
          updated_at: nowMs,
        });
        return true;
      },
      this.dbName,
    );

    if (updated) {
      this.emitBroadcast('attention');
    }
    return updated;
  }

  async discardAttentionItem(mutationId: string): Promise<boolean> {
    const discarded = await runReadWriteTx(
      ['outbox', 'logs'],
      async (tx) => {
        const outboxStore = tx.objectStore('outbox');
        const logsStore = tx.objectStore('logs');
        const item = await outboxStore.get(mutationId);
        if (!item || item.state !== 'attention_needed') {
          return false;
        }

        await outboxStore.delete(item.mutation_id);
        const remaining = (
          await outboxStore.index('by_cell_key').getAll(item.cell_key)
        ).filter((r) => r.mutation_id !== item.mutation_id);

        if (remaining.length === 0) {
          if (item.undo_prior_snapshot) {
            await logsStore.put(item.undo_prior_snapshot);
          } else {
            await logsStore.delete(item.cell_key);
          }
        }
        return true;
      },
      this.dbName,
    );

    if (discarded) {
      this.emitBroadcast('attention');
    }
    return discarded;
  }

  async exportAndDiscardAttentionItem(mutationId: string): Promise<{
    exportedItem: Omit<OutboxItem, 'undo_prior_snapshot'> | null;
    emergencySnapshot: OfflineEmergencyExport;
    discarded: boolean;
  }> {
    const db = await openClientDb(this.dbName);
    const targetItem = await db.get('outbox', mutationId);
    const emergencySnapshot = await this.buildOfflineEmergencyExport();

    let exportedItem: Omit<OutboxItem, 'undo_prior_snapshot'> | null = null;
    if (targetItem) {
      const { undo_prior_snapshot: _snap, ...rest } = targetItem;
      void _snap;
      exportedItem = rest;
    }

    const discarded = await this.discardAttentionItem(mutationId);
    return { exportedItem, emergencySnapshot, discarded };
  }

  async buildOfflineEmergencyExport(): Promise<OfflineEmergencyExport> {
    const nowIso = new Date(this.nowFn()).toISOString();

    return runReadOnlyTx(
      ['snapshot', 'logs', 'outbox', 'meta'],
      async (tx) => {
        const snapshotStore = tx.objectStore('snapshot');
        const logsStore = tx.objectStore('logs');
        const outboxStore = tx.objectStore('outbox');
        const metaStore = tx.objectStore('meta');

        const [
          settingsRec,
          periodsRec,
          actionsRec,
          targetsRec,
          logs,
          outbox,
          deviceRec,
          syncedRec,
        ] = await Promise.all([
          snapshotStore.get('settings'),
          snapshotStore.get('periods'),
          snapshotStore.get('actions'),
          snapshotStore.get('target_versions'),
          logsStore.getAll(),
          outboxStore.index('by_created_at').getAll(),
          metaStore.get('device_id'),
          metaStore.get('last_synced_at'),
        ]);

        const settings = (settingsRec?.value as AppSettings | undefined) ?? null;
        const periods = (periodsRec?.value as Period[] | undefined) ?? [];
        const actions = (actionsRec?.value as Action[] | undefined) ?? [];
        const targetVersions =
          (targetsRec?.value as TargetVersion[] | undefined) ?? [];
        const domainLogs = logs.map(stripLocalLogMeta);
        const pendingOutbox = outbox.map((item) => {
          const { undo_prior_snapshot: _snap, ...rest } = item;
          void _snap;
          return rest;
        });

        return {
          schema_version: 1,
          export_kind: 'offline_emergency_backup',
          exported_at: nowIso,
          device_id:
            typeof deviceRec?.value === 'string' ? deviceRec.value : null,
          last_synced_at:
            typeof syncedRec?.value === 'string' ? syncedRec.value : null,
          settings,
          periods,
          actions,
          target_versions: targetVersions,
          daily_logs: domainLogs,
          pending_outbox: pendingOutbox,
          counts: {
            periods: periods.length,
            actions: actions.length,
            target_versions: targetVersions.length,
            daily_logs: domainLogs.length,
            pending_outbox: pendingOutbox.length,
          },
        };
      },
      this.dbName,
    );
  }

  async readHydrationState(): Promise<{
    currentUser: AuthUser | null;
    pendingLogout: boolean;
    workspaceEpoch: number | null;
    settings: AppSettings | null;
    periods: Period[];
    actions: Action[];
    targetVersions: TargetVersion[];
    logs: LocalDailyLog[];
    outbox: OutboxItem[];
    lastSyncedAt: string | null;
    lastBootstrapAt: string | null;
    consecutiveFailures: number;
    hasAuthError: boolean;
  }> {
    return runReadOnlyTx(
      ['snapshot', 'logs', 'outbox', 'meta'],
      async (tx) => {
        const snapshotStore = tx.objectStore('snapshot');
        const logsStore = tx.objectStore('logs');
        const outboxStore = tx.objectStore('outbox');
        const metaStore = tx.objectStore('meta');

        const [
          settingsRec,
          periodsRec,
          actionsRec,
          targetsRec,
          logs,
          outbox,
          syncedRec,
          bootstrapRec,
          failRec,
          authRec,
          userIdRec,
          usernameRec,
          userProfileRec,
          pendingLogoutRec,
          epochRec,
        ] = await Promise.all([
          snapshotStore.get('settings'),
          snapshotStore.get('periods'),
          snapshotStore.get('actions'),
          snapshotStore.get('target_versions'),
          logsStore.getAll(),
          outboxStore.index('by_created_at').getAll(),
          metaStore.get('last_synced_at'),
          metaStore.get('last_bootstrap_at'),
          metaStore.get('consecutive_failures'),
          metaStore.get('last_auth_error'),
          metaStore.get('current_user_id'),
          metaStore.get('current_username'),
          metaStore.get('current_user_profile'),
          metaStore.get('pending_logout'),
          metaStore.get('workspace_epoch'),
        ]);

        const currentUserId =
          typeof userIdRec?.value === 'string' && userIdRec.value.length > 0
            ? userIdRec.value
            : null;
        const currentUsername =
          typeof usernameRec?.value === 'string' && usernameRec.value.length > 0
            ? usernameRec.value
            : null;
        const profile = userProfileRec?.value as AuthUser | null | undefined;
        const currentUser =
          profile && currentUserId && profile.id === currentUserId
            ? profile
            : currentUserId && currentUsername
              ? { id: currentUserId, username: currentUsername }
              : null;

        return {
          currentUser,
          pendingLogout: pendingLogoutRec?.value === true,
          workspaceEpoch: normalizeEpochValue(epochRec?.value),
          settings: (settingsRec?.value as AppSettings | undefined) ?? null,
          periods: (periodsRec?.value as Period[] | undefined) ?? [],
          actions: (actionsRec?.value as Action[] | undefined) ?? [],
          targetVersions:
            (targetsRec?.value as TargetVersion[] | undefined) ?? [],
          logs,
          outbox,
          lastSyncedAt:
            typeof syncedRec?.value === 'string' ? syncedRec.value : null,
          lastBootstrapAt:
            typeof bootstrapRec?.value === 'string' ? bootstrapRec.value : null,
          consecutiveFailures:
            typeof failRec?.value === 'number' ? failRec.value : 0,
          hasAuthError:
            typeof authRec?.value === 'string' && authRec.value.length > 0,
        };
      },
      this.dbName,
    );
  }

  async getOutboxCounts(): Promise<{
    heldCount: number;
    pendingCount: number;
    inFlightCount: number;
    attentionCount: number;
    activeCount: number;
  }> {
    const db = await openClientDb(this.dbName);
    const all = await db.getAll('outbox');
    let heldCount = 0;
    let pendingCount = 0;
    let inFlightCount = 0;
    let attentionCount = 0;
    for (const item of all) {
      if (item.state === 'held') heldCount += 1;
      else if (item.state === 'pending') pendingCount += 1;
      else if (item.state === 'in_flight') inFlightCount += 1;
      else if (item.state === 'attention_needed') attentionCount += 1;
    }
    return {
      heldCount,
      pendingCount,
      inFlightCount,
      attentionCount,
      activeCount: heldCount + pendingCount + inFlightCount,
    };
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
