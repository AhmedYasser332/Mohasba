import type { SupabaseClient } from '@supabase/supabase-js';
import {
  resolveSyncConflict,
  type ConflictResolutionReason,
} from '@/domain/conflict';
import { parseIsoDateParts } from '@/domain/prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type Period,
  type SyncCommitItem,
  type SyncMutation,
  type SyncResultItem,
  type TargetVersion,
} from '@/domain/types';
import {
  normalizeActionRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import { normalizeDailyLogRow } from '../db/pagination';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';

function extractWorkspaceEpochMismatch(rpcData: unknown): number | null {
  if (
    rpcData &&
    typeof rpcData === 'object' &&
    !Array.isArray(rpcData) &&
    (rpcData as Record<string, unknown>).workspace_epoch_mismatch === true
  ) {
    const rawEpoch = Number(
      (rpcData as Record<string, unknown>).server_workspace_epoch,
    );
    return Number.isInteger(rawEpoch) && rawEpoch >= 1 ? rawEpoch : 1;
  }
  return null;
}

interface RawRpcResult {
  mutation_id: string;
  outcome: SyncResultItem['outcome'];
  resolved_row?: Record<string, unknown> | null;
  error?: string;
}

function normalizeRpcResult(raw: RawRpcResult): SyncResultItem {
  return {
    mutation_id: String(raw.mutation_id),
    outcome: raw.outcome,
    ...(raw.resolved_row !== undefined
      ? {
          resolved_row: raw.resolved_row
            ? normalizeDailyLogRow(raw.resolved_row)
            : null,
        }
      : {}),
    ...(raw.error !== undefined ? { error: String(raw.error) } : {}),
  };
}

async function invokeCommitSyncBatch(params: {
  supabase: SupabaseClient;
  userId: string;
  deviceId: string;
  items: SyncCommitItem[];
  expectedWorkspaceEpoch?: number;
  requestId: string;
  eventName: 'commit_sync_batch_failed' | 'commit_sync_batch_retry_failed';
  summaryPrefix: string;
}): Promise<SyncResultItem[]> {
  const {
    supabase,
    userId,
    deviceId,
    items,
    expectedWorkspaceEpoch,
    requestId,
    eventName,
    summaryPrefix,
  } = params;

  const rpcArgs: Record<string, unknown> = {
    p_user_id: userId,
    p_items: items,
  };
  if (expectedWorkspaceEpoch !== undefined) {
    rpcArgs.p_expected_workspace_epoch = expectedWorkspaceEpoch;
  }

  const { data: rpcData, error: rpcError } = await supabase.rpc(
    'commit_sync_batch',
    rpcArgs,
  );

  if (rpcError) {
    await writeAuditLog(supabase, {
      user_id: userId,
      level: 'ERROR',
      category: 'SYNC',
      event_name: eventName,
      request_id: requestId,
      device_id: deviceId,
      summary: `${summaryPrefix}: ${rpcError.message}`,
      context: { batch_size: items.length },
      error: rpcError,
    });
    throw new Error(`${summaryPrefix}: ${rpcError.message}`);
  }

  const mismatchEpoch = extractWorkspaceEpochMismatch(rpcData);
  if (mismatchEpoch !== null) {
    throw new ServiceError(
      409,
      'WORKSPACE_EPOCH_MISMATCH',
      'Workspace has been reset or updated on another device.',
      { server_workspace_epoch: mismatchEpoch },
    );
  }

  return ((rpcData ?? []) as RawRpcResult[]).map(normalizeRpcResult);
}

function isMissingRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202') return true;
  const msg = (error.message ?? '').toLowerCase();
  return msg.includes('unknown rpc') || msg.includes('could not find the function');
}

async function fetchDailyLogsByExactCells(params: {
  supabase: SupabaseClient;
  userId: string;
  cells: Array<{ action_id: string; log_date: string }>;
  errorPrefix: string;
}): Promise<Record<string, unknown>[]> {
  const { supabase, userId, cells, errorPrefix } = params;
  if (cells.length === 0) return [];

  if (typeof (supabase as { rpc?: unknown }).rpc === 'function') {
    const rpcRes = await supabase.rpc('fetch_daily_logs_by_cells', {
      p_user_id: userId,
      p_cells: cells,
    });
    if (!rpcRes.error && Array.isArray(rpcRes.data)) {
      return rpcRes.data as Record<string, unknown>[];
    }
    if (rpcRes.error && !isMissingRpcError(rpcRes.error)) {
      throw new Error(`${errorPrefix}: ${rpcRes.error.message}`);
    }
  }

  const actionIds = Array.from(new Set(cells.map((c) => c.action_id)));
  const logDates = Array.from(new Set(cells.map((c) => c.log_date)));
  const { data, error } = await supabase
    .from('daily_logs')
    .select('*')
    .eq('user_id', userId)
    .in('action_id', actionIds)
    .in('log_date', logDates);

  if (error) {
    throw new Error(`${errorPrefix}: ${error.message}`);
  }
  return (data ?? []) as Record<string, unknown>[];
}

function sortCommitBatchDeterministically(
  commitItems: SyncCommitItem[],
  commitSlotIndices: number[],
): { commitItems: SyncCommitItem[]; commitSlotIndices: number[] } {
  // Stable sort by (action_id, log_date) so concurrent multi-device batches acquire row
  // locks in deterministic order (preventing deadlocks) while preserving arrival order
  // for multiple mutations touching the same cell.
  const zipped = commitItems.map((item, order) => ({
    item,
    slotIdx: commitSlotIndices[order]!,
    order,
  }));
  zipped.sort((a, b) => {
    if (a.item.action_id !== b.item.action_id) {
      return a.item.action_id.localeCompare(b.item.action_id);
    }
    if (a.item.log_date !== b.item.log_date) {
      return a.item.log_date.localeCompare(b.item.log_date);
    }
    return a.order - b.order;
  });
  return {
    commitItems: zipped.map((z) => z.item),
    commitSlotIndices: zipped.map((z) => z.slotIdx),
  };
}

function buildDuplicatePassThroughItem(
  m: SyncMutation,
  currentRow: DailyLog | undefined,
): SyncCommitItem {
  return {
    mutation_id: m.mutation_id,
    device_id: m.device_id,
    action_id: m.action_id,
    log_date: m.log_date,
    expected_row_version: currentRow?.row_version ?? null,
    availability_override: null,
    status: null,
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at: null,
    target_version_id: null,
    note: null,
    note_updated_at: null,
    client_updated_at: m.client_updated_at,
  };
}

function prepareCommitBatch(params: {
  slotIndices: readonly number[];
  mutations: readonly SyncMutation[];
  actionsById: ReadonlyMap<string, Action>;
  periodsById: ReadonlyMap<string, Pick<Period, 'active_from' | 'archived_at'>>;
  targetsByAction: ReadonlyMap<string, TargetVersion[]>;
  currentRows: Map<string, DailyLog>;
  seenMutationIds: Set<string>;
  serverNow: string;
  validateCalendarDates: boolean;
  slotOutcomes: Array<SyncResultItem | null>;
  conflictResolutions: ConflictResolutionReason[];
  rejectedSummaries: Array<{ mutation_id: string; error: string }>;
}): { commitItems: SyncCommitItem[]; commitSlotIndices: number[] } {
  const {
    slotIndices,
    mutations,
    actionsById,
    periodsById,
    targetsByAction,
    currentRows,
    seenMutationIds,
    serverNow,
    validateCalendarDates,
    slotOutcomes,
    conflictResolutions,
    rejectedSummaries,
  } = params;

  const commitItems: SyncCommitItem[] = [];
  const commitSlotIndices: number[] = [];

  for (const slotIdx of slotIndices) {
    const m = mutations[slotIdx]!;
    const k = makeCellKey(m.action_id, m.log_date);

    if (validateCalendarDates) {
      // Validate calendar date (e.g. rejects '2026-02-31' or '2026-99-99' before SQL cast)
      try {
        parseIsoDateParts(m.log_date);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid log_date';
        slotOutcomes[slotIdx] = {
          mutation_id: m.mutation_id,
          outcome: 'rejected',
          error: msg,
        };
        rejectedSummaries.push({ mutation_id: m.mutation_id, error: msg });
        continue;
      }
    }

    if (seenMutationIds.has(m.mutation_id)) {
      // Duplicate mutation_id: do NOT advance currentRows.row_version; let RPC return already_applied.
      commitItems.push(buildDuplicatePassThroughItem(m, currentRows.get(k)));
      commitSlotIndices.push(slotIdx);
      continue;
    }

    const action = actionsById.get(m.action_id);
    if (!action) {
      const msg = `Unknown action_id ${m.action_id}`;
      slotOutcomes[slotIdx] = {
        mutation_id: m.mutation_id,
        outcome: 'rejected',
        error: msg,
      };
      rejectedSummaries.push({ mutation_id: m.mutation_id, error: msg });
      continue;
    }

    const actionTargets = targetsByAction.get(m.action_id) ?? [];
    const parentPeriod = periodsById.get(action.period_id) ?? null;
    const serverRow = currentRows.get(k) ?? null;

    const resolution = resolveSyncConflict({
      serverRow,
      mutation: m,
      action,
      parentPeriod,
      targetVersions: actionTargets,
      serverNow,
    });

    if (resolution.kind === 'rejected') {
      slotOutcomes[slotIdx] = {
        mutation_id: m.mutation_id,
        outcome: 'rejected',
        error: resolution.error,
      };
      rejectedSummaries.push({
        mutation_id: m.mutation_id,
        error: resolution.error,
      });
      continue;
    }

    commitItems.push(resolution.item);
    commitSlotIndices.push(slotIdx);
    if (
      resolution.resolution === 'conflict_mutation_won' ||
      resolution.resolution === 'conflict_server_won'
    ) {
      conflictResolutions.push(resolution.resolution);
    }

    // Advance in-memory state so sequential intra-batch mutations for the same cell chain cleanly.
    currentRows.set(k, {
      action_id: m.action_id,
      log_date: m.log_date,
      availability_override: resolution.item.availability_override,
      status: resolution.item.status,
      percent_value: resolution.item.percent_value,
      qadaa_resolved_at: resolution.item.qadaa_resolved_at,
      qadaa_dismissed_at: resolution.item.qadaa_dismissed_at ?? null,
      target_version_id: resolution.item.target_version_id,
      note: resolution.item.note,
      note_updated_at: resolution.item.note_updated_at,
      row_version: (serverRow?.row_version ?? 0) + 1,
      last_mutation_id: m.mutation_id,
      last_device_id: m.device_id,
      client_updated_at: resolution.item.client_updated_at,
    });
    seenMutationIds.add(m.mutation_id);
  }

  return { commitItems, commitSlotIndices };
}

export async function processSyncBatch(params: {
  supabase: SupabaseClient;
  userId: string;
  deviceId: string;
  mutations: SyncMutation[];
  expectedWorkspaceEpoch?: number;
  requestId: string;
}): Promise<{ server_now: string; results: SyncResultItem[] }> {
  const {
    supabase,
    userId,
    deviceId,
    mutations,
    expectedWorkspaceEpoch,
    requestId,
  } = params;
  const serverNow = new Date().toISOString();

  // Up-front workspace_epoch check BEFORE prepareCommitBatch so even if every queued
  // action_id was wiped by a workspace reset, server returns 409 WORKSPACE_EPOCH_MISMATCH.
  if (expectedWorkspaceEpoch !== undefined) {
    const { data: settingsRow, error: settingsErr } = await supabase
      .from('app_settings')
      .select('workspace_epoch')
      .eq('user_id', userId)
      .single();

    if (settingsErr || !settingsRow) {
      throw new Error(
        `Sync failed reading workspace_epoch: ${settingsErr?.message ?? 'missing app_settings row'}`,
      );
    }

    const rawEpoch = Number(
      (settingsRow as Record<string, unknown>).workspace_epoch ?? 1,
    );
    const serverEpoch =
      Number.isInteger(rawEpoch) && rawEpoch >= 1 ? rawEpoch : 1;

    if (serverEpoch !== expectedWorkspaceEpoch) {
      throw new ServiceError(
        409,
        'WORKSPACE_EPOCH_MISMATCH',
        'Workspace has been reset or updated on another device.',
        { server_workspace_epoch: serverEpoch },
      );
    }
  }

  const uniqueMutationIds = Array.from(
    new Set(mutations.map((m) => m.mutation_id)),
  );
  const uniqueActionIds = Array.from(
    new Set(mutations.map((m) => m.action_id)),
  );
  const validCellsByKey = new Map<string, { action_id: string; log_date: string }>();
  for (const m of mutations) {
    try {
      parseIsoDateParts(m.log_date);
      const k = makeCellKey(m.action_id, m.log_date);
      if (!validCellsByKey.has(k)) {
        validCellsByKey.set(k, { action_id: m.action_id, log_date: m.log_date });
      }
    } catch {
      // Invalid calendar date rejected in prepareCommitBatch
    }
  }
  const exactCells = Array.from(validCellsByKey.values());
  const touchedCells = new Set(
    mutations.map((m) => makeCellKey(m.action_id, m.log_date)),
  );

  // 2-4 bulk reads scoped strictly by user_id (exact-cell RPC avoids Cartesian overfetch)
  const [actionsRes, targetsRes, appliedRes, logsData] = await Promise.all([
    supabase
      .from('actions')
      .select('*')
      .eq('user_id', userId)
      .in('id', uniqueActionIds),
    supabase
      .from('target_versions')
      .select('*')
      .eq('user_id', userId)
      .in('action_id', uniqueActionIds),
    supabase
      .from('applied_mutations')
      .select('mutation_id')
      .eq('user_id', userId)
      .in('mutation_id', uniqueMutationIds),
    fetchDailyLogsByExactCells({
      supabase,
      userId,
      cells: exactCells,
      errorPrefix: 'Sync failed reading daily_logs',
    }),
  ]);

  if (actionsRes.error) {
    throw new Error(`Sync failed reading actions: ${actionsRes.error.message}`);
  }
  if (targetsRes.error) {
    throw new Error(
      `Sync failed reading target_versions: ${targetsRes.error.message}`,
    );
  }
  if (appliedRes.error) {
    throw new Error(
      `Sync failed reading applied_mutations: ${appliedRes.error.message}`,
    );
  }

  const actionsById = new Map<string, Action>();
  for (const row of actionsRes.data ?? []) {
    const action = normalizeActionRow(row as Record<string, unknown>);
    actionsById.set(action.id, action);
  }

  const periodsById = new Map<
    string,
    Pick<Period, 'active_from' | 'archived_at'>
  >();
  const uniquePeriodIds = Array.from(
    new Set(Array.from(actionsById.values()).map((a) => a.period_id)),
  );
  if (uniquePeriodIds.length > 0) {
    const { data: periodRows, error: periodsErr } = await supabase
      .from('periods')
      .select('id, active_from, archived_at')
      .eq('user_id', userId)
      .in('id', uniquePeriodIds);
    if (periodsErr) {
      throw new Error(`Sync failed reading periods: ${periodsErr.message}`);
    }
    for (const row of (periodRows ?? []) as Array<Record<string, unknown>>) {
      if (typeof row.id === 'string' && typeof row.active_from === 'string') {
        periodsById.set(row.id, {
          active_from: row.active_from,
          archived_at:
            row.archived_at === null || row.archived_at === undefined
              ? null
              : String(row.archived_at),
        });
      }
    }
  }

  const targetsByAction = new Map<string, TargetVersion[]>();
  for (const row of targetsRes.data ?? []) {
    const tv = normalizeTargetVersionRow(row as Record<string, unknown>);
    const list = targetsByAction.get(tv.action_id) ?? [];
    list.push(tv);
    targetsByAction.set(tv.action_id, list);
  }

  const seenMutationIds = new Set<string>(
    (appliedRes.data ?? []).map((r) => String(r.mutation_id)),
  );

  const currentRows = new Map<string, DailyLog>();
  for (const row of logsData) {
    const normalized = normalizeDailyLogRow(row);
    const k = makeCellKey(normalized.action_id, normalized.log_date);
    if (touchedCells.has(k)) {
      currentRows.set(k, normalized);
    }
  }

  const slotOutcomes: Array<SyncResultItem | null> = new Array(
    mutations.length,
  ).fill(null);
  const conflictResolutions: ConflictResolutionReason[] = [];
  const rejectedSummaries: Array<{ mutation_id: string; error: string }> = [];

  const preparedFirstPass = prepareCommitBatch({
    slotIndices: mutations.map((_, i) => i),
    mutations,
    actionsById,
    periodsById,
    targetsByAction,
    currentRows,
    seenMutationIds,
    serverNow,
    validateCalendarDates: true,
    slotOutcomes,
    conflictResolutions,
    rejectedSummaries,
  });
  const { commitItems, commitSlotIndices } = sortCommitBatchDeterministically(
    preparedFirstPass.commitItems,
    preparedFirstPass.commitSlotIndices,
  );

  if (commitItems.length > 0) {
    const firstPassResults = await invokeCommitSyncBatch({
      supabase,
      userId,
      deviceId,
      items: commitItems,
      expectedWorkspaceEpoch,
      requestId,
      eventName: 'commit_sync_batch_failed',
      summaryPrefix: 'commit_sync_batch failed',
    });

    const raceIndices: number[] = [];
    for (let idx = 0; idx < firstPassResults.length; idx += 1) {
      const res = firstPassResults[idx]!;
      const slotIdx = commitSlotIndices[idx]!;
      if (res.outcome === 'race_conflict') {
        raceIndices.push(slotIdx);
      } else {
        slotOutcomes[slotIdx] = res;
        if (res.outcome === 'rejected') {
          rejectedSummaries.push({
            mutation_id: res.mutation_id,
            error: res.error ?? 'rejected by database constraint',
          });
        }
      }
    }

    // Retry any race_conflict items ONCE after fresh re-read from Postgres.
    if (raceIndices.length > 0) {
      const raceCellsMap = new Map<string, { action_id: string; log_date: string }>();
      for (const idx of raceIndices) {
        const m = mutations[idx]!;
        const k = makeCellKey(m.action_id, m.log_date);
        if (!raceCellsMap.has(k)) {
          raceCellsMap.set(k, { action_id: m.action_id, log_date: m.log_date });
        }
      }
      const freshLogsData = await fetchDailyLogsByExactCells({
        supabase,
        userId,
        cells: Array.from(raceCellsMap.values()),
        errorPrefix: 'Sync retry failed re-reading daily_logs',
      });

      const freshRows = new Map<string, DailyLog>();
      for (const row of freshLogsData) {
        const normalized = normalizeDailyLogRow(row);
        freshRows.set(
          makeCellKey(normalized.action_id, normalized.log_date),
          normalized,
        );
      }

      const preparedRetry = prepareCommitBatch({
        slotIndices: raceIndices,
        mutations,
        actionsById,
        periodsById,
        targetsByAction,
        currentRows: freshRows,
        seenMutationIds: new Set<string>(),
        serverNow,
        validateCalendarDates: false,
        slotOutcomes,
        conflictResolutions,
        rejectedSummaries,
      });
      const {
        commitItems: retryItems,
        commitSlotIndices: retrySlotIndices,
      } = sortCommitBatchDeterministically(
        preparedRetry.commitItems,
        preparedRetry.commitSlotIndices,
      );

      if (retryItems.length > 0) {
        const retryResults = await invokeCommitSyncBatch({
          supabase,
          userId,
          deviceId,
          items: retryItems,
          expectedWorkspaceEpoch,
          requestId,
          eventName: 'commit_sync_batch_retry_failed',
          summaryPrefix: 'commit_sync_batch retry failed',
        });
        for (let rIdx = 0; rIdx < retryResults.length; rIdx += 1) {
          const slotIdx = retrySlotIndices[rIdx]!;
          const res = retryResults[rIdx]!;
          slotOutcomes[slotIdx] = res;
          if (res.outcome === 'rejected') {
            rejectedSummaries.push({
              mutation_id: res.mutation_id,
              error: res.error ?? 'rejected by database constraint',
            });
          }
        }
      }
    }
  } else if (
    expectedWorkspaceEpoch !== undefined &&
    rejectedSummaries.length > 0
  ) {
    // Re-verify workspace_epoch inside commit_sync_batch FOR SHARE in case a concurrent
    // reset wiped actions between the up-front epoch read and bulk actions read.
    await invokeCommitSyncBatch({
      supabase,
      userId,
      deviceId,
      items: [],
      expectedWorkspaceEpoch,
      requestId,
      eventName: 'commit_sync_batch_failed',
      summaryPrefix: 'commit_sync_batch epoch check failed',
    });
  }

  const results = slotOutcomes.map((item, idx) => {
    if (item !== null) return item;
    return {
      mutation_id: mutations[idx]!.mutation_id,
      outcome: 'rejected' as const,
      error: 'Missing RPC outcome',
    };
  });

  if (conflictResolutions.length > 0) {
    await writeAuditLog(supabase, {
      user_id: userId,
      level: 'INFO',
      category: 'SYNC',
      event_name: 'sync_conflicts_resolved',
      request_id: requestId,
      device_id: deviceId,
      summary: `Resolved ${conflictResolutions.length} sync conflict(s).`,
      context: {
        conflict_count: conflictResolutions.length,
        resolutions: conflictResolutions,
      },
    });
  }

  if (rejectedSummaries.length > 0) {
    await writeAuditLog(supabase, {
      user_id: userId,
      level: 'WARN',
      category: 'SYNC',
      event_name: 'sync_items_rejected',
      request_id: requestId,
      device_id: deviceId,
      summary: `Rejected ${rejectedSummaries.length} sync item(s).`,
      context: {
        rejected_count: rejectedSummaries.length,
        items: rejectedSummaries.slice(0, 10),
      },
    });
  }

  return { server_now: serverNow, results };
}
