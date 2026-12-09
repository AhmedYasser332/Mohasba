import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveImportMerge } from '@/domain/conflict';
import { parseIsoDateParts } from '@/domain/prayer-engine';
import {
  makeCellKey,
  type Action,
  type DailyLog,
  type TargetVersion,
} from '@/domain/types';
import {
  normalizeActionRow,
  normalizeTargetVersionRow,
} from '../../db/normalizers';
import { chunkArray, normalizeDailyLogRow } from '../../db/pagination';
import { ServiceError } from '../../errors';
import {
  scopeImportId,
  type ImportDailyLogInput,
  type ImportRemapMode,
} from './import-schemas';

export async function importDailyLogsChunk(params: {
  supabase: SupabaseClient;
  userId: string;
  dailyLogs: readonly ImportDailyLogInput[];
  initialRemapMode: ImportRemapMode;
  targetIdRemap: ReadonlyMap<string, string>;
  serverNow: string;
}): Promise<{
  remapMode: ImportRemapMode;
  logsCount: number;
  created: number;
  updated: number;
  skipped: number;
}> {
  const {
    supabase,
    userId,
    dailyLogs,
    initialRemapMode,
    targetIdRemap,
    serverNow,
  } = params;

  let remapMode = initialRemapMode;
  let created = 0;
  let updated = 0;
  let skipped = 0;

  if (dailyLogs.length === 0) {
    return { remapMode, logsCount: 0, created: 0, updated: 0, skipped: 0 };
  }

  const logDates = Array.from(new Set(dailyLogs.map((l) => l.log_date)));
  for (const d of logDates) {
    try {
      parseIsoDateParts(d);
    } catch {
      throw new ServiceError(
        400,
        'VALIDATION_ERROR',
        `Invalid calendar date in daily_logs: ${d}`,
      );
    }
  }

  // Support both explicit remap_mode AND stateless fallback for Chunk 2..N callers
  const rawLogActionIds = Array.from(new Set(dailyLogs.map((l) => l.action_id)));
  const candidateActionIds =
    remapMode === 'deterministic_user_scope'
      ? rawLogActionIds.map((id) => scopeImportId(userId, id))
      : Array.from(
          new Set([
            ...rawLogActionIds,
            ...rawLogActionIds.map((id) => scopeImportId(userId, id)),
          ]),
        );

  const ownedActionRows: Record<string, unknown>[] = [];
  for (const idChunk of chunkArray(candidateActionIds, 100)) {
    const { data, error: actionsErr } = await supabase
      .from('actions')
      .select('*')
      .eq('user_id', userId)
      .in('id', idChunk);
    if (actionsErr) {
      throw new Error(`Import failed reading actions: ${actionsErr.message}`);
    }
    ownedActionRows.push(...((data ?? []) as Record<string, unknown>[]));
  }

  const actionsById = new Map<string, Action>();
  for (const row of ownedActionRows ?? []) {
    const action = normalizeActionRow(row as Record<string, unknown>);
    actionsById.set(action.id, action);
  }

  // Resolve each log's action_id AND target_version_id consistently in lockstep
  const resolvedLogs = dailyLogs.map((rawLog) => {
    let resolvedActionId: string;
    let usedScopedFallback = remapMode === 'deterministic_user_scope';

    if (remapMode === 'deterministic_user_scope') {
      resolvedActionId = scopeImportId(userId, rawLog.action_id);
    } else if (actionsById.has(rawLog.action_id)) {
      resolvedActionId = rawLog.action_id;
    } else {
      const scopedCandidate = scopeImportId(userId, rawLog.action_id);
      if (actionsById.has(scopedCandidate)) {
        resolvedActionId = scopedCandidate;
        usedScopedFallback = true;
        remapMode = 'deterministic_user_scope';
      } else {
        resolvedActionId = rawLog.action_id;
      }
    }

    const rawTv = rawLog.target_version_id;
    const mappedTv =
      rawTv === null
        ? null
        : usedScopedFallback
          ? (targetIdRemap.get(scopeImportId(userId, rawTv)) ??
            scopeImportId(userId, rawTv))
          : (targetIdRemap.get(rawTv) ?? rawTv);

    return {
      ...rawLog,
      action_id: resolvedActionId,
      target_version_id: mappedTv,
    };
  });

  const resolvedActionIds = Array.from(
    new Set(resolvedLogs.map((l) => l.action_id)),
  );
  const exactLogCellsMap = new Map<string, { action_id: string; log_date: string }>();
  for (const l of resolvedLogs) {
    const k = makeCellKey(l.action_id, l.log_date);
    if (!exactLogCellsMap.has(k)) {
      exactLogCellsMap.set(k, { action_id: l.action_id, log_date: l.log_date });
    }
  }
  const exactLogCells = Array.from(exactLogCellsMap.values());

  const [targetRows, existingLogRows] = await Promise.all([
    (async () => {
      const rows: Record<string, unknown>[] = [];
      for (const idChunk of chunkArray(resolvedActionIds, 100)) {
        const { data, error } = await supabase
          .from('target_versions')
          .select('*')
          .eq('user_id', userId)
          .in('action_id', idChunk);
        if (error) {
          throw new Error(
            `Import failed reading target_versions: ${error.message}`,
          );
        }
        rows.push(...((data ?? []) as Record<string, unknown>[]));
      }
      return rows;
    })(),
    (async () => {
      if (typeof (supabase as { rpc?: unknown }).rpc === 'function') {
        const rpcRes = await supabase.rpc('fetch_daily_logs_by_cells', {
          p_user_id: userId,
          p_cells: exactLogCells,
        });
        if (!rpcRes.error && Array.isArray(rpcRes.data)) {
          return rpcRes.data as Record<string, unknown>[];
        }
        if (
          rpcRes.error &&
          rpcRes.error.code !== 'PGRST202' &&
          !rpcRes.error.message.toLowerCase().includes('unknown rpc') &&
          !rpcRes.error.message.toLowerCase().includes('could not find the function')
        ) {
          throw new Error(
            `Import failed reading daily_logs: ${rpcRes.error.message}`,
          );
        }
      }
      // Chunked fallback (<= 50 actions x 20 dates = max 1,000 cells per query)
      const fallbackRows: Record<string, unknown>[] = [];
      for (const actionChunk of chunkArray(resolvedActionIds, 50)) {
        for (const dateChunk of chunkArray(logDates, 20)) {
          const { data, error } = await supabase
            .from('daily_logs')
            .select('*')
            .eq('user_id', userId)
            .in('action_id', actionChunk)
            .in('log_date', dateChunk);
          if (error) {
            throw new Error(`Import failed reading daily_logs: ${error.message}`);
          }
          fallbackRows.push(...((data ?? []) as Record<string, unknown>[]));
        }
      }
      return fallbackRows;
    })(),
  ]);

  const allTargetVersions: TargetVersion[] = targetRows.map((r) =>
    normalizeTargetVersionRow(r),
  );
  const targetVersionsById = new Map<string, TargetVersion>(
    allTargetVersions.map((tv) => [tv.id, tv]),
  );
  const targetsByAction = new Map<string, TargetVersion[]>();
  for (const tv of allTargetVersions) {
    const list = targetsByAction.get(tv.action_id) ?? [];
    list.push(tv);
    targetsByAction.set(tv.action_id, list);
  }

  const referencedTvIds = Array.from(
    new Set(
      resolvedLogs
        .map((l) => l.target_version_id)
        .filter((id): id is string => id !== null),
    ),
  );
  const unknownTvIds = referencedTvIds.filter(
    (id) => !targetVersionsById.has(id),
  );
  if (unknownTvIds.length > 0) {
    for (const idChunk of chunkArray(unknownTvIds, 100)) {
      const { data: extraTvRows, error: extraTvErr } = await supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .in('id', idChunk);
      if (extraTvErr) {
        throw new Error(
          `Import failed reading referenced target_versions: ${extraTvErr.message}`,
        );
      }
      for (const r of extraTvRows ?? []) {
        const tv = normalizeTargetVersionRow(r as Record<string, unknown>);
        targetVersionsById.set(tv.id, tv);
      }
    }
  }

  const existingByCell = new Map<string, DailyLog>();
  const initialDbRowVersionByCell = new Map<string, number>();
  for (const row of existingLogRows) {
    const log = normalizeDailyLogRow(row);
    const cellKey = makeCellKey(log.action_id, log.log_date);
    existingByCell.set(cellKey, log);
    initialDbRowVersionByCell.set(cellKey, log.row_version);
  }

  const rowsToUpsertByCell = new Map<string, Record<string, unknown>>();

  for (const rawLog of resolvedLogs) {
    const action = actionsById.get(rawLog.action_id);
    if (!action) {
      throw new ServiceError(
        400,
        'UNKNOWN_ACTION',
        `Imported log references unknown action_id ${rawLog.action_id}.`,
      );
    }

    const remappedTvId = rawLog.target_version_id;
    if (remappedTvId !== null) {
      const tv = targetVersionsById.get(remappedTvId);
      if (!tv || tv.action_id !== rawLog.action_id) {
        throw new ServiceError(
          400,
          'INVALID_TARGET_VERSION',
          `Imported log target_version_id ${remappedTvId} does not belong to action ${rawLog.action_id}.`,
        );
      }
    }

    const key = makeCellKey(rawLog.action_id, rawLog.log_date);
    const existingRow = existingByCell.get(key) ?? null;

    const merged = resolveImportMerge({
      existingRow,
      importedRow: {
        action_id: rawLog.action_id,
        log_date: rawLog.log_date,
        availability_override: rawLog.availability_override,
        status: rawLog.status,
        percent_value: rawLog.percent_value,
        qadaa_resolved_at: rawLog.qadaa_resolved_at,
        qadaa_dismissed_at: rawLog.qadaa_dismissed_at ?? null,
        target_version_id: remappedTvId,
        note: rawLog.note,
        note_updated_at: rawLog.note_updated_at,
        client_updated_at: rawLog.client_updated_at,
      },
      action,
      targetVersions: targetsByAction.get(rawLog.action_id) ?? [],
      serverNow,
    });

    if (merged.kind === 'rejected') {
      throw new ServiceError(400, merged.code, merged.error);
    }

    if (merged.resolution === 'import_existing_won') {
      const noteChanged =
        existingRow &&
        (merged.row.note !== existingRow.note ||
          merged.row.note_updated_at !== existingRow.note_updated_at);
      if (!noteChanged) {
        skipped += 1;
        continue;
      }
      updated += 1;
    } else if (merged.resolution === 'import_create') {
      created += 1;
    } else {
      updated += 1;
    }

    const nextRowVersion = existingRow ? existingRow.row_version + 1 : 1;
    const expectedRowVersion = initialDbRowVersionByCell.get(key) ?? null;
    rowsToUpsertByCell.set(key, {
      ...merged.row,
      expected_row_version: expectedRowVersion,
    });

    existingByCell.set(key, {
      ...merged.row,
      row_version: nextRowVersion,
      last_mutation_id: null,
      last_device_id: null,
    });
  }

  const rowsToUpsert = Array.from(rowsToUpsertByCell.values());
  if (rowsToUpsert.length > 0) {
    const { data: rpcWriteRes, error: upsertErr } = await supabase.rpc(
      'upsert_import_daily_logs_atomic',
      {
        p_user_id: userId,
        p_rows: rowsToUpsert,
      },
    );
    if (upsertErr) {
      if (upsertErr.code === '42501') {
        throw new ServiceError(
          409,
          'TENANT_ID_CONFLICT',
          'Imported daily log conflicts with another account.',
        );
      }
      throw new Error(
        `Import failed upserting daily_logs: ${upsertErr.message}`,
      );
    }
    const rpcWriteObj = rpcWriteRes as
      | {
          inserted_count?: number;
          updated_count?: number;
          skipped_concurrent?: number;
        }
      | null
      | undefined;
    const skippedConcurrent = Number(rpcWriteObj?.skipped_concurrent ?? 0);
    if (
      typeof rpcWriteObj?.inserted_count === 'number' &&
      typeof rpcWriteObj?.updated_count === 'number'
    ) {
      const preSkipped = skipped;
      created = rpcWriteObj.inserted_count;
      updated = rpcWriteObj.updated_count;
      skipped = preSkipped + skippedConcurrent;
    } else if (skippedConcurrent > 0) {
      // Fallback when mock RPC omits inserted_count/updated_count: deduct from updated/created
      const deductUpdated = Math.min(updated, skippedConcurrent);
      updated -= deductUpdated;
      const remaining = skippedConcurrent - deductUpdated;
      created = Math.max(0, created - remaining);
      skipped += skippedConcurrent;
    }
  }

  return {
    remapMode,
    logsCount: resolvedLogs.length,
    created,
    updated,
    skipped,
  };
}
