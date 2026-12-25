import {
  makeCellKey,
  type Action,
  type AlarmRule,
  type AppSettings,
  type AuthUser,
  type AvailabilityOverride,
  type CellStatus,
  type DailyLog,
  type Period,
  type SyncMutation,
  type TargetVersion,
} from '@/domain';
import {
  DEFAULT_DB_NAME,
  getMetaValue,
  runReadWriteTx,
  setMetaValue,
  type LocalDailyLog,
  type MetaRecord,
  type OutboxItem,
} from '../../db/idb';

export const MAX_SYNC_BATCH_SIZE = 50;
export const MAX_SYNC_BATCH_BYTES = 180 * 1024; // Safe UTF-8 budget below server's 256 KiB cap
export const MAX_FLUSH_PASSES = 20;
export const DEFAULT_UNDO_HOLD_MS = 5_000;
export const MAX_ALLOWED_HOLD_SKEW_MS = 60_000;
export const SYNC_BROADCAST_CHANNEL = 'mohasba-sync';
export const SYNC_LOCK_NAME = 'mohasba-outbox-drain';

const utf8Encoder = new TextEncoder();

export function measureUtf8JsonBytes(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength;
}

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
    | 'client_update_required'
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
    | 'client_update_required'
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
  min_client_version?: string;
  web_push_configured?: boolean;
  feedback_enabled?: boolean;
  feedback_channels?: { telegram: boolean; github: boolean; max_images?: number };
  feedback_unread_count?: number;
  user: AuthUser;
  settings: AppSettings;
  periods: Period[];
  actions: Action[];
  target_versions: TargetVersion[];
  alarm_rules?: AlarmRule[];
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
  alarm_rules?: AlarmRule[];
  daily_logs: DailyLog[];
  pending_outbox: Array<Omit<OutboxItem, 'undo_prior_snapshot'>>;
  counts: {
    periods: number;
    actions: number;
    target_versions: number;
    alarm_rules?: number;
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

export interface OutboxRuntimeContext {
  readonly dbName: string;
  readonly fetchFn: typeof fetch;
  readonly nowFn: () => number;
  readonly isOnlineFn: () => boolean;
  getClockOffsetMs(): number;
  updateClockOffset(serverNowIso: string): void;
  nextCreatedAt(nowMs: number): number;
  emitBroadcast(
    reason: Extract<SyncBroadcastMessage, { type: 'idb_updated' }>['reason'],
  ): void;
  emitAuthBroadcast(
    reason: 'login' | 'logout' | 'user_switched',
    userId: string | null,
  ): void;
  withDrainLock<T>(
    ifAvailable: boolean,
    fn: (meta: { hasCrossTabLock: boolean }) => Promise<T>,
  ): Promise<{ acquired: true; value: T } | { acquired: false }>;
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

export function normalizeEpochValue(value: unknown): number | null {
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

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function getOrCreateDeviceIdInTx(metaStore: {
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
