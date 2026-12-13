import type { SupabaseClient } from '@supabase/supabase-js';
import type { AlarmRule } from '@/domain/scheduler';
import type { Action, Period, TargetVersion } from '@/domain/types';
import { normalizeTargetVersionRow } from '../../db/normalizers';
import { chunkArray } from '../../db/pagination';
import { ServiceError } from '../../errors';
import {
  MAX_ACTIONS_PER_USER,
  MAX_PERIODS_PER_USER,
  MAX_TARGET_VERSIONS_PER_USER,
} from '../crud-service';
import { prepareImportedAlarmRules } from './import-alarm-rules';
import {
  scopeImportId,
  type ImportChunkInput,
  type ImportRemapMode,
} from './import-schemas';

export async function detectImportRemapMode(params: {
  supabase: SupabaseClient;
  userId: string;
  input: ImportChunkInput;
  incomingPeriods: readonly Period[];
  incomingActions: readonly Action[];
  incomingTargets: readonly TargetVersion[];
  incomingAlarmRules?: readonly AlarmRule[];
}): Promise<ImportRemapMode> {
  const {
    supabase,
    userId,
    input,
    incomingPeriods,
    incomingActions,
    incomingTargets,
    incomingAlarmRules = [],
  } = params;

  let remapMode: ImportRemapMode = input.remap_mode ?? 'none';
  const hasSchemaEntities =
    incomingPeriods.length > 0 ||
    incomingActions.length > 0 ||
    incomingTargets.length > 0 ||
    incomingAlarmRules.length > 0;
  const hasProbeIds =
    (input.probe_action_ids?.length ?? 0) > 0 ||
    (input.probe_tv_ids?.length ?? 0) > 0;

  if ((!hasSchemaEntities && !hasProbeIds) || input.remap_mode !== undefined) {
    return remapMode;
  }

  const rawPeriodIds = Array.from(
    new Set([
      ...incomingPeriods.map((p) => p.id),
      ...incomingActions.map((a) => a.period_id),
      ...incomingActions.flatMap((a) => {
        const ids =
          Array.isArray(a.bound_time_period_ids) &&
          a.bound_time_period_ids.length > 0
            ? a.bound_time_period_ids
            : a.bound_time_period_id
              ? [a.bound_time_period_id]
              : [];
        return ids;
      }),
      ...incomingAlarmRules
        .map((r) => r.period_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ]),
  );
  const rawActionIds = Array.from(
    new Set([
      ...incomingActions.map((a) => a.id),
      ...incomingTargets.map((tv) => tv.action_id),
      ...(input.probe_action_ids ?? []),
    ]),
  );
  const rawTvIds = Array.from(
    new Set([
      ...incomingTargets.map((tv) => tv.id),
      ...(input.probe_tv_ids ?? []),
    ]),
  );

  const probePeriodIds = Array.from(
    new Set([
      ...rawPeriodIds,
      ...rawPeriodIds.map((id) => scopeImportId(userId, id)),
    ]),
  );
  const probeActionIds = Array.from(
    new Set([
      ...rawActionIds,
      ...rawActionIds.map((id) => scopeImportId(userId, id)),
    ]),
  );
  const probeTvIds = Array.from(
    new Set([
      ...rawTvIds,
      ...rawTvIds.map((id) => scopeImportId(userId, id)),
    ]),
  );

  let usedOwnershipRpc = false;
  if (typeof (supabase as { rpc?: unknown }).rpc === 'function') {
    const rpcProbe = await supabase.rpc('probe_import_ownership', {
      p_user_id: userId,
      p_period_ids: probePeriodIds,
      p_action_ids: probeActionIds,
      p_tv_ids: probeTvIds,
    });
    if (!rpcProbe.error && rpcProbe.data && typeof rpcProbe.data === 'object') {
      const probeObj = rpcProbe.data as {
        has_foreign_collision?: boolean;
        foreign_period_ids?: string[];
        foreign_action_ids?: string[];
        foreign_tv_ids?: string[];
        owned_period_ids?: string[];
        owned_action_ids?: string[];
        owned_tv_ids?: string[];
      };
      const hasForeign =
        probeObj.has_foreign_collision === true ||
        (Array.isArray(probeObj.foreign_period_ids) &&
          probeObj.foreign_period_ids.length > 0) ||
        (Array.isArray(probeObj.foreign_action_ids) &&
          probeObj.foreign_action_ids.length > 0) ||
        (Array.isArray(probeObj.foreign_tv_ids) &&
          probeObj.foreign_tv_ids.length > 0);
      if (hasForeign) {
        remapMode = 'deterministic_user_scope';
      } else {
        const ownedP = new Set((probeObj.owned_period_ids ?? []).map(String));
        const ownedA = new Set((probeObj.owned_action_ids ?? []).map(String));
        const ownedT = new Set((probeObj.owned_tv_ids ?? []).map(String));
        const hasPriorRemap =
          rawPeriodIds.some(
            (id) => !ownedP.has(id) && ownedP.has(scopeImportId(userId, id)),
          ) ||
          rawActionIds.some(
            (id) => !ownedA.has(id) && ownedA.has(scopeImportId(userId, id)),
          ) ||
          rawTvIds.some(
            (id) => !ownedT.has(id) && ownedT.has(scopeImportId(userId, id)),
          );
        if (hasPriorRemap) {
          remapMode = 'deterministic_user_scope';
        }
      }
      usedOwnershipRpc = true;
    } else if (
      rpcProbe.error &&
      rpcProbe.error.code !== 'PGRST202' &&
      !rpcProbe.error.message.toLowerCase().includes('unknown rpc') &&
      !rpcProbe.error.message.toLowerCase().includes('could not find the function')
    ) {
      throw new Error(`Import ownership probe failed: ${rpcProbe.error.message}`);
    }
  }

  if (!usedOwnershipRpc) {
    const fetchOwnershipChunks = async (
      table: 'periods' | 'actions' | 'target_versions',
      ids: string[],
    ): Promise<Array<{ id: string; user_id: string }>> => {
      if (ids.length === 0) return [];
      const chunks = chunkArray(ids, 100);
      const rows: Array<{ id: string; user_id: string }> = [];
      for (const idChunk of chunks) {
        const { data, error } = await supabase
          .from(table)
          .select('id, user_id')
          .in('id', idChunk);
        if (error) {
          throw new Error(`Import probe failed on ${table}: ${error.message}`);
        }
        rows.push(...((data ?? []) as Array<{ id: string; user_id: string }>));
      }
      return rows;
    };

    const [pRows, aRows, tRows] = await Promise.all([
      fetchOwnershipChunks('periods', probePeriodIds),
      fetchOwnershipChunks('actions', probeActionIds),
      fetchOwnershipChunks('target_versions', probeTvIds),
    ]);

    const inspectOwnership = (
      rawIds: readonly string[],
      rows: Array<{ id: string; user_id: string }>,
    ): boolean => {
      const ownerById = new Map<string, string>();
      for (const r of rows) {
        ownerById.set(String(r.id), String(r.user_id));
      }
      for (const rawId of rawIds) {
        const rawOwner = ownerById.get(rawId);
        if (rawOwner && rawOwner !== userId) {
          return true;
        }
        if (!rawOwner && ownerById.get(scopeImportId(userId, rawId)) === userId) {
          return true;
        }
      }
      return false;
    };

    if (
      inspectOwnership(rawPeriodIds, pRows) ||
      inspectOwnership(rawActionIds, aRows) ||
      inspectOwnership(rawTvIds, tRows)
    ) {
      remapMode = 'deterministic_user_scope';
    }
  }

  if (remapMode === 'none' && incomingAlarmRules.length > 0) {
    const rawAlarmIds = Array.from(new Set(incomingAlarmRules.map((r) => r.id)));
    const probeAlarmIds = Array.from(
      new Set([...rawAlarmIds, ...rawAlarmIds.map((id) => scopeImportId(userId, id))]),
    );
    const { data: alarmOwnerRows, error: alarmProbeErr } = await supabase
      .from('alarm_rules')
      .select('id, user_id')
      .in('id', probeAlarmIds);
    if (alarmProbeErr) {
      throw new Error(`Import probe failed on alarm_rules: ${alarmProbeErr.message}`);
    }
    if (Array.isArray(alarmOwnerRows)) {
      const ownerById = new Map<string, string>();
      for (const r of alarmOwnerRows as Array<{ id: string; user_id: string }>) {
        ownerById.set(String(r.id), String(r.user_id));
      }
      for (const rawId of rawAlarmIds) {
        const rawOwner = ownerById.get(rawId);
        if (
          (rawOwner && rawOwner !== userId) ||
          (!rawOwner && ownerById.get(scopeImportId(userId, rawId)) === userId)
        ) {
          remapMode = 'deterministic_user_scope';
          break;
        }
      }
    }
  }

  return remapMode;
}

export async function importSchemaEntitiesChunk(params: {
  supabase: SupabaseClient;
  userId: string;
  remapMode: ImportRemapMode;
  replaceExisting?: boolean;
  incomingPeriods: readonly Period[];
  incomingActions: readonly Action[];
  incomingTargets: readonly TargetVersion[];
  incomingAlarmRules?: readonly AlarmRule[];
  targetIdRemap: Map<string, string>;
}): Promise<{
  periodsCount: number;
  actionsCount: number;
  targetsCount: number;
  alarmRulesCount: number;
}> {
  const {
    supabase,
    userId,
    remapMode,
    replaceExisting = false,
    incomingPeriods,
    incomingActions,
    incomingTargets,
    incomingAlarmRules = [],
    targetIdRemap,
  } = params;

  const hasSchemaEntities =
    incomingPeriods.length > 0 ||
    incomingActions.length > 0 ||
    incomingTargets.length > 0 ||
    incomingAlarmRules.length > 0;
  if (!hasSchemaEntities && !replaceExisting) {
    return {
      periodsCount: 0,
      actionsCount: 0,
      targetsCount: 0,
      alarmRulesCount: 0,
    };
  }

  const mapId = (rawId: string): string =>
    remapMode === 'deterministic_user_scope'
      ? scopeImportId(userId, rawId)
      : rawId;

  const effectivePeriods: Period[] = incomingPeriods.map((p) => ({
    ...p,
    id: mapId(p.id),
  }));

  const effectiveActions: Action[] = incomingActions.map((a) => {
    const rawBoundIds =
      Array.isArray(a.bound_time_period_ids) &&
      a.bound_time_period_ids.length > 0
        ? a.bound_time_period_ids
        : a.bound_time_period_id
          ? [a.bound_time_period_id]
          : [];
    const mappedBoundIds = Array.from(new Set(rawBoundIds.map((id) => mapId(id))));
    return {
      ...a,
      id: mapId(a.id),
      period_id: mapId(a.period_id),
      bound_time_period_id: mappedBoundIds[0] ?? null,
      bound_time_period_ids: mappedBoundIds,
      disabled_days_schedule: a.disabled_days_schedule ?? [],
    };
  });

  const effectiveTargets: TargetVersion[] = incomingTargets.map((tv) => ({
    ...tv,
    id: mapId(tv.id),
    action_id: mapId(tv.action_id),
  }));

  const periodSideById = new Map<string, string>(
    effectivePeriods.map((p) => [p.id, p.side]),
  );
  const missingPeriodRefs = Array.from(
    new Set([
      ...effectiveActions.map((a) => a.period_id),
      ...effectiveActions.flatMap((a) => a.bound_time_period_ids ?? []),
      ...incomingAlarmRules
        .filter((r) => r.anchor_type === 'period' && typeof r.period_id === 'string')
        .map((r) => mapId(r.period_id as string)),
    ]),
  ).filter((id) => !periodSideById.has(id));

  if (missingPeriodRefs.length > 0) {
    for (const idChunk of chunkArray(missingPeriodRefs, 100)) {
      const { data: ownedPeriods, error: ownedPErr } = await supabase
        .from('periods')
        .select('id, side')
        .eq('user_id', userId)
        .in('id', idChunk);
      if (ownedPErr) {
        throw new Error(
          `Import failed verifying period ownership: ${ownedPErr.message}`,
        );
      }
      for (const r of ownedPeriods ?? []) {
        const rec = r as Record<string, unknown>;
        periodSideById.set(String(rec.id), String(rec.side ?? 'TIME_BOUND'));
      }
    }
    for (const pid of missingPeriodRefs) {
      if (!periodSideById.has(pid)) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          `Imported action references unknown period_id ${pid}.`,
        );
      }
    }
  }

  // Verify all bound_time_period_ids point strictly to TIME_BOUND periods (DB-11)
  for (const action of effectiveActions) {
    for (const boundId of action.bound_time_period_ids ?? []) {
      const side = periodSideById.get(boundId);
      if (side && side !== 'TIME_BOUND') {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          `Imported action ${action.id} binds non-TIME_BOUND period ${boundId}.`,
        );
      }
    }
  }

  const incomingActionIdSet = new Set(effectiveActions.map((a) => a.id));
  const missingActionRefs = Array.from(
    new Set(effectiveTargets.map((tv) => tv.action_id)),
  ).filter((id) => !incomingActionIdSet.has(id));

  if (missingActionRefs.length > 0) {
    const ownedSet = new Set<string>();
    for (const idChunk of chunkArray(missingActionRefs, 100)) {
      const { data: ownedActions, error: ownedAErr } = await supabase
        .from('actions')
        .select('id')
        .eq('user_id', userId)
        .in('id', idChunk);
      if (ownedAErr) {
        throw new Error(
          `Import failed verifying action ownership: ${ownedAErr.message}`,
        );
      }
      for (const r of ownedActions ?? []) {
        ownedSet.add(String((r as Record<string, unknown>).id));
      }
    }
    for (const aid of missingActionRefs) {
      if (!ownedSet.has(aid)) {
        throw new ServiceError(
          400,
          'VALIDATION_ERROR',
          `Imported target_version references unknown action_id ${aid}.`,
        );
      }
    }
  }

  const tvsToPersist: TargetVersion[] = [];
  if (effectiveTargets.length > 0) {
    const tvActionIds = Array.from(
      new Set(effectiveTargets.map((tv) => tv.action_id)),
    );
    const existingTvRows: Record<string, unknown>[] = [];
    for (const idChunk of chunkArray(tvActionIds, 100)) {
      const { data, error: existingTvErr } = await supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .in('action_id', idChunk);
      if (existingTvErr) {
        throw new Error(
          `Import failed reading target_versions: ${existingTvErr.message}`,
        );
      }
      existingTvRows.push(...((data ?? []) as Record<string, unknown>[]));
    }

    const existingTvs = (existingTvRows ?? []).map((r) =>
      normalizeTargetVersionRow(r as Record<string, unknown>),
    );
    const byId = new Map(existingTvs.map((tv) => [tv.id, tv]));
    const byActionDate = new Map(
      existingTvs.map((tv) => [`${tv.action_id}|${tv.effective_from}`, tv]),
    );

    for (const incomingTv of effectiveTargets) {
      const sameId = byId.get(incomingTv.id);
      if (sameId) {
        if (sameId.action_id !== incomingTv.action_id) {
          throw new ServiceError(
            400,
            'INVALID_TARGET_VERSION',
            `Target version ${incomingTv.id} belongs to a different action on server.`,
          );
        }
        targetIdRemap.set(incomingTv.id, sameId.id);
        continue;
      }

      const sameActionDate = byActionDate.get(
        `${incomingTv.action_id}|${incomingTv.effective_from}`,
      );
      if (sameActionDate) {
        targetIdRemap.set(incomingTv.id, sameActionDate.id);
        continue;
      }

      tvsToPersist.push(incomingTv);
      byId.set(incomingTv.id, incomingTv);
      byActionDate.set(
        `${incomingTv.action_id}|${incomingTv.effective_from}`,
        incomingTv,
      );
    }
  }

  // Enforce cumulative per-user entity caps (keeping every account below PostgREST's
  // 1,000-row unpaginated ceiling across multi-chunk imports).
  if (effectivePeriods.length > 0) {
    const { data: existingPeriodRows, error: existingPErr } = await supabase
      .from('periods')
      .select('id')
      .eq('user_id', userId);
    if (existingPErr) {
      throw new Error(
        `Import failed verifying periods limit: ${existingPErr.message}`,
      );
    }
    const periodUnion = new Set<string>(
      (existingPeriodRows ?? []).map((r) =>
        String((r as Record<string, unknown>).id),
      ),
    );
    for (const p of effectivePeriods) {
      periodUnion.add(p.id);
    }
    if (periodUnion.size > MAX_PERIODS_PER_USER) {
      throw new ServiceError(
        409,
        'ENTITY_LIMIT_REACHED',
        `Import would exceed maximum of ${MAX_PERIODS_PER_USER} periods per account.`,
      );
    }
  }

  if (effectiveActions.length > 0) {
    const { data: existingActionRows, error: existingAErr } = await supabase
      .from('actions')
      .select('id')
      .eq('user_id', userId);
    if (existingAErr) {
      throw new Error(
        `Import failed verifying actions limit: ${existingAErr.message}`,
      );
    }
    const actionUnion = new Set<string>(
      (existingActionRows ?? []).map((r) =>
        String((r as Record<string, unknown>).id),
      ),
    );
    for (const a of effectiveActions) {
      actionUnion.add(a.id);
    }
    if (actionUnion.size > MAX_ACTIONS_PER_USER) {
      throw new ServiceError(
        409,
        'ENTITY_LIMIT_REACHED',
        `Import would exceed maximum of ${MAX_ACTIONS_PER_USER} actions per account.`,
      );
    }
  }

  if (tvsToPersist.length > 0) {
    const { count: existingTvCount, error: existingTvCountErr } = await supabase
      .from('target_versions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId);
    if (existingTvCountErr) {
      throw new Error(
        `Import failed verifying target_versions limit: ${existingTvCountErr.message}`,
      );
    }
    const existingCount = typeof existingTvCount === 'number' ? existingTvCount : 0;
    if (existingCount + tvsToPersist.length > MAX_TARGET_VERSIONS_PER_USER) {
      throw new ServiceError(
        409,
        'ENTITY_LIMIT_REACHED',
        `Import would exceed maximum of ${MAX_TARGET_VERSIONS_PER_USER} target versions per account.`,
      );
    }
  }

  const effectiveAlarmRules = await prepareImportedAlarmRules({
    supabase,
    userId,
    incomingAlarmRules,
    mapId,
    periodSideById,
    replaceExisting,
  });

  // 1 atomic DB roundtrip with SQL-level `WHERE <table>.user_id = p_user_id` ownership guard
  // and atomic `p_replace_alarm_rules` wipe inside the same transaction.
  const { data: rpcCounts, error: rpcErr } = await supabase.rpc(
    'upsert_import_entities_atomic',
    {
      p_user_id: userId,
      p_periods: effectivePeriods,
      p_actions: effectiveActions,
      p_target_versions: tvsToPersist,
      p_alarm_rules: effectiveAlarmRules,
      p_replace_alarm_rules: replaceExisting,
    },
  );

  if (rpcErr) {
    if (rpcErr.code === '42501') {
      throw new ServiceError(
        409,
        'TENANT_ID_CONFLICT',
        'Imported entity identifier conflicts with another account.',
      );
    }
    if (
      rpcErr.code === '23514' &&
      rpcErr.message.toLowerCase().includes('alarm rules')
    ) {
      throw new ServiceError(
        409,
        'ALARM_RULE_LIMIT_REACHED',
        rpcErr.message || 'Import exceeds maximum of 60 alarm rules per account.',
      );
    }
    throw new Error(`Import entities RPC failed: ${rpcErr.message}`);
  }

  const written = rpcCounts as
    | {
        periods_written?: number;
        actions_written?: number;
        target_versions_written?: number;
        alarm_rules_written?: number;
      }
    | null
    | undefined;

  return {
    periodsCount: Number(written?.periods_written ?? effectivePeriods.length),
    actionsCount: Number(written?.actions_written ?? effectiveActions.length),
    targetsCount: Number(
      written?.target_versions_written ?? tvsToPersist.length,
    ),
    alarmRulesCount: Number(
      written?.alarm_rules_written ?? effectiveAlarmRules.length,
    ),
  };
}
