import type { SupabaseClient } from '@supabase/supabase-js';
import { AppBadgeModeSchema } from '@/domain/badge';
import { resolveImportMerge } from '@/domain/conflict';
import { parseIsoDateParts } from '@/domain/prayer-engine';
import {
  ActionSchema,
  AsrMadhhabSchema,
  AvailabilityOverrideSchema,
  CalcMethodSchema,
  CellStatusSchema,
  DefaultHomeViewSchema,
  DefaultWeekModeSchema,
  EnterKeyModeSchema,
  HhmmSchema,
  IsoDateSchema,
  KeyboardShortcutsMapSchema,
  PeriodSchema,
  PrayerOffsetsSchema,
  RolloverModeSchema,
  TargetVersionSchema,
  makeCellKey,
  type Action,
  type DailyLog,
  type ExportSnapshot,
  type Period,
  type TargetVersion,
} from '@/domain/types';
import { deriveUserScopedUuid } from '@/domain/uuid-scope';
import { z } from 'zod';
import {
  fetchAppSettings,
  normalizeActionRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../db/normalizers';
import { fetchAllDailyLogsKeyset, normalizeDailyLogRow } from '../db/pagination';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';
import { assertValidIanaTimezone } from '../validation';

export async function buildFullExport(params: {
  supabase: SupabaseClient;
  userId: string;
}): Promise<ExportSnapshot> {
  const { supabase, userId } = params;

  const [settings, periodsRes, actionsRes, targetsRes, daily_logs] =
    await Promise.all([
      fetchAppSettings(supabase, userId),
      supabase
        .from('periods')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('actions')
        .select('*')
        .eq('user_id', userId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .order('effective_from', { ascending: true })
        .order('id', { ascending: true }),
      fetchAllDailyLogsKeyset(supabase, userId),
    ]);

  if (periodsRes.error) {
    throw new Error(`Export failed loading periods: ${periodsRes.error.message}`);
  }
  if (actionsRes.error) {
    throw new Error(`Export failed loading actions: ${actionsRes.error.message}`);
  }
  if (targetsRes.error) {
    throw new Error(
      `Export failed loading target_versions: ${targetsRes.error.message}`,
    );
  }

  const periods = (periodsRes.data ?? []).map((r) =>
    normalizePeriodRow(r as Record<string, unknown>),
  );
  const actions = (actionsRes.data ?? []).map((r) =>
    normalizeActionRow(r as Record<string, unknown>),
  );
  const target_versions = (targetsRes.data ?? []).map((r) =>
    normalizeTargetVersionRow(r as Record<string, unknown>),
  );

  return {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    settings,
    periods,
    actions,
    target_versions,
    daily_logs,
    counts: {
      periods: periods.length,
      actions: actions.length,
      target_versions: target_versions.length,
      daily_logs: daily_logs.length,
    },
  };
}

const ImportSettingsSchema = z
  .object({
    rollover_mode: RolloverModeSchema.optional(),
    iana_timezone: z.string().trim().min(1).max(64).optional(),
    city_name: z.string().trim().min(1).max(100).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    calc_method: CalcMethodSchema.optional(),
    asr_madhhab: AsrMadhhabSchema.optional(),
    prayer_offsets: PrayerOffsetsSchema.optional(),
    week_start_day: z.number().int().min(0).max(6).optional(),
    ntfy_master_enabled: z.boolean().optional(),
    quiet_start_hhmm: HhmmSchema.nullable().optional(),
    quiet_end_hhmm: HhmmSchema.nullable().optional(),
    digest_enabled: z.boolean().optional(),
    digest_hhmm: HhmmSchema.optional(),
    backup_reminder_enabled: z.boolean().optional(),
    onboarding_completed: z.boolean().optional(),
    show_catchup_banner: z.boolean().optional(),
    show_normal_day_badge: z.boolean().optional(),
    exclude_multi_bound_from_bulk_done: z.boolean().optional(),
    ntfy_multi_bound_last_only: z.boolean().optional(),
    tutorial_completed_at: z.string().datetime({ offset: true }).nullable().optional(),
    default_home_view: DefaultHomeViewSchema.optional(),
    default_week_mode: DefaultWeekModeSchema.optional(),
    enter_key_mode: EnterKeyModeSchema.optional(),
    keyboard_shortcuts: KeyboardShortcutsMapSchema.optional(),
    web_push_enabled: z.boolean().optional(),
    app_badge_mode: AppBadgeModeSchema.optional(),
  })
  .optional();

const ImportDailyLogSchema = z.object({
  action_id: z.string().uuid(),
  log_date: IsoDateSchema,
  availability_override: AvailabilityOverrideSchema.nullable().default(null),
  status: CellStatusSchema.nullable().default(null),
  percent_value: z.number().int().min(0).max(100).nullable().default(null),
  qadaa_resolved_at: z.string().nullable().default(null),
  qadaa_dismissed_at: z.string().nullable().default(null),
  target_version_id: z.string().uuid().nullable().default(null),
  note: z.string().max(2000).nullable().default(null),
  note_updated_at: z.string().nullable().default(null),
  client_updated_at: z.string(),
});

export const ImportRemapModeSchema = z.enum([
  'none',
  'deterministic_user_scope',
]);
export type ImportRemapMode = z.infer<typeof ImportRemapModeSchema>;

export const ImportChunkInputSchema = z.object({
  schema_version: z.literal(1),
  remap_mode: ImportRemapModeSchema.optional(),
  bump_workspace_epoch: z.boolean().optional(),
  settings: ImportSettingsSchema,
  periods: z.array(PeriodSchema).optional(),
  actions: z.array(ActionSchema).optional(),
  target_versions: z.array(TargetVersionSchema).optional(),
  daily_logs: z.array(ImportDailyLogSchema).max(200).optional(),
});

function scopeImportId(userId: string, rawId: string): string {
  return deriveUserScopedUuid(userId, `import:${rawId}`);
}

export async function processImportChunk(params: {
  supabase: SupabaseClient;
  userId: string;
  input: z.infer<typeof ImportChunkInputSchema>;
  requestId: string;
}): Promise<{
  ok: true;
  remap_mode: ImportRemapMode;
  workspace_epoch: number;
  imported: {
    periods: number;
    actions: number;
    target_versions: number;
    daily_logs: number;
    created: number;
    updated: number;
    skipped: number;
  };
}> {
  const { supabase, userId, input, requestId } = params;
  const serverNow = new Date().toISOString();

  // 1. Settings (strictly scoped by user_id; ntfy secrets are never imported)
  if (input.settings && Object.keys(input.settings).length > 0) {
    if (input.settings.iana_timezone) {
      assertValidIanaTimezone(input.settings.iana_timezone);
    }
    const { error } = await supabase
      .from('app_settings')
      .update({
        ...input.settings,
        updated_at: serverNow,
      })
      .eq('user_id', userId);
    if (error) {
      throw new Error(`Import failed updating settings: ${error.message}`);
    }
  }

  let remapMode: ImportRemapMode = input.remap_mode ?? 'none';

  const incomingPeriods = input.periods ?? [];
  const incomingActions = input.actions ?? [];
  const incomingTargets = input.target_versions ?? [];
  const hasSchemaEntities =
    incomingPeriods.length > 0 ||
    incomingActions.length > 0 ||
    incomingTargets.length > 0;

  // 2. Detect cross-user UUID collision OR prior deterministic remap on Chunk 1
  if (hasSchemaEntities && remapMode !== 'deterministic_user_scope') {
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
      ]),
    );
    const rawActionIds = Array.from(
      new Set([
        ...incomingActions.map((a) => a.id),
        ...incomingTargets.map((tv) => tv.action_id),
      ]),
    );
    const rawTvIds = Array.from(new Set(incomingTargets.map((tv) => tv.id)));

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

    const [pProbe, aProbe, tProbe] = await Promise.all([
      probePeriodIds.length > 0
        ? supabase.from('periods').select('id, user_id').in('id', probePeriodIds)
        : Promise.resolve({ data: [], error: null }),
      probeActionIds.length > 0
        ? supabase.from('actions').select('id, user_id').in('id', probeActionIds)
        : Promise.resolve({ data: [], error: null }),
      probeTvIds.length > 0
        ? supabase
            .from('target_versions')
            .select('id, user_id')
            .in('id', probeTvIds)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (pProbe.error) {
      throw new Error(`Import probe failed on periods: ${pProbe.error.message}`);
    }
    if (aProbe.error) {
      throw new Error(`Import probe failed on actions: ${aProbe.error.message}`);
    }
    if (tProbe.error) {
      throw new Error(
        `Import probe failed on target_versions: ${tProbe.error.message}`,
      );
    }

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
        // Idempotency guard: if user previously imported this foreign backup (so scopedId exists
        // for userId while rawId does not), keep deterministic_user_scope even if foreign user reset.
        if (!rawOwner && ownerById.get(scopeImportId(userId, rawId)) === userId) {
          return true;
        }
      }
      return false;
    };

    if (
      inspectOwnership(
        rawPeriodIds,
        (pProbe.data ?? []) as Array<{ id: string; user_id: string }>,
      ) ||
      inspectOwnership(
        rawActionIds,
        (aProbe.data ?? []) as Array<{ id: string; user_id: string }>,
      ) ||
      inspectOwnership(
        rawTvIds,
        (tProbe.data ?? []) as Array<{ id: string; user_id: string }>,
      )
    ) {
      remapMode = 'deterministic_user_scope';
    }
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

  // 3. Validate post-remap FK ownership + deduplicate target_versions on (action_id, effective_from)
  let periodsCount = 0;
  let actionsCount = 0;
  let targetsCount = 0;
  const targetIdRemap = new Map<string, string>();

  if (hasSchemaEntities) {
    const incomingPeriodIdSet = new Set(effectivePeriods.map((p) => p.id));
    const missingPeriodRefs = Array.from(
      new Set([
        ...effectiveActions.map((a) => a.period_id),
        ...effectiveActions.flatMap((a) => a.bound_time_period_ids ?? []),
      ]),
    ).filter((id) => !incomingPeriodIdSet.has(id));

    if (missingPeriodRefs.length > 0) {
      const { data: ownedPeriods, error: ownedPErr } = await supabase
        .from('periods')
        .select('id')
        .eq('user_id', userId)
        .in('id', missingPeriodRefs);
      if (ownedPErr) {
        throw new Error(
          `Import failed verifying period ownership: ${ownedPErr.message}`,
        );
      }
      const ownedSet = new Set(
        (ownedPeriods ?? []).map((r) => String((r as Record<string, unknown>).id)),
      );
      for (const pid of missingPeriodRefs) {
        if (!ownedSet.has(pid)) {
          throw new ServiceError(
            400,
            'VALIDATION_ERROR',
            `Imported action references unknown period_id ${pid}.`,
          );
        }
      }
    }

    const incomingActionIdSet = new Set(effectiveActions.map((a) => a.id));
    const missingActionRefs = Array.from(
      new Set(effectiveTargets.map((tv) => tv.action_id)),
    ).filter((id) => !incomingActionIdSet.has(id));

    if (missingActionRefs.length > 0) {
      const { data: ownedActions, error: ownedAErr } = await supabase
        .from('actions')
        .select('id')
        .eq('user_id', userId)
        .in('id', missingActionRefs);
      if (ownedAErr) {
        throw new Error(
          `Import failed verifying action ownership: ${ownedAErr.message}`,
        );
      }
      const ownedSet = new Set(
        (ownedActions ?? []).map((r) => String((r as Record<string, unknown>).id)),
      );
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
      const { data: existingTvRows, error: existingTvErr } = await supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .in('action_id', tvActionIds);

      if (existingTvErr) {
        throw new Error(
          `Import failed reading target_versions: ${existingTvErr.message}`,
        );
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

    // 1 atomic DB roundtrip with SQL-level `WHERE <table>.user_id = p_user_id` ownership guard
    const { data: rpcCounts, error: rpcErr } = await supabase.rpc(
      'upsert_import_entities_atomic',
      {
        p_user_id: userId,
        p_periods: effectivePeriods,
        p_actions: effectiveActions,
        p_target_versions: tvsToPersist,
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
      throw new Error(`Import entities RPC failed: ${rpcErr.message}`);
    }

    const written = rpcCounts as
      | {
          periods_written?: number;
          actions_written?: number;
          target_versions_written?: number;
        }
      | null
      | undefined;

    periodsCount = Number(written?.periods_written ?? effectivePeriods.length);
    actionsCount = Number(written?.actions_written ?? effectiveActions.length);
    targetsCount = Number(
      written?.target_versions_written ?? tvsToPersist.length,
    );
  }

  // 4. Daily Logs (<= 200 per chunk, resolved via domain/conflict.ts)
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let logsCount = 0;

  if (input.daily_logs && input.daily_logs.length > 0) {
    const logDates = Array.from(new Set(input.daily_logs.map((l) => l.log_date)));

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
    const rawLogActionIds = Array.from(
      new Set(input.daily_logs.map((l) => l.action_id)),
    );
    const candidateActionIds =
      remapMode === 'deterministic_user_scope'
        ? rawLogActionIds.map((id) => scopeImportId(userId, id))
        : Array.from(
            new Set([
              ...rawLogActionIds,
              ...rawLogActionIds.map((id) => scopeImportId(userId, id)),
            ]),
          );

    const { data: ownedActionRows, error: actionsErr } = await supabase
      .from('actions')
      .select('*')
      .eq('user_id', userId)
      .in('id', candidateActionIds);

    if (actionsErr) {
      throw new Error(`Import failed reading actions: ${actionsErr.message}`);
    }

    const actionsById = new Map<string, Action>();
    for (const row of ownedActionRows ?? []) {
      const action = normalizeActionRow(row as Record<string, unknown>);
      actionsById.set(action.id, action);
    }

    // Resolve each log's action_id AND target_version_id consistently in lockstep
    const resolvedLogs = input.daily_logs.map((rawLog) => {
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

    const [targetsRes, existingLogsRes] = await Promise.all([
      supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .in('action_id', resolvedActionIds),
      supabase
        .from('daily_logs')
        .select('*')
        .eq('user_id', userId)
        .in('action_id', resolvedActionIds)
        .in('log_date', logDates),
    ]);

    if (targetsRes.error) {
      throw new Error(
        `Import failed reading target_versions: ${targetsRes.error.message}`,
      );
    }
    if (existingLogsRes.error) {
      throw new Error(
        `Import failed reading daily_logs: ${existingLogsRes.error.message}`,
      );
    }

    const allTargetVersions: TargetVersion[] = (targetsRes.data ?? []).map((r) =>
      normalizeTargetVersionRow(r as Record<string, unknown>),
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
      const { data: extraTvRows } = await supabase
        .from('target_versions')
        .select('*')
        .eq('user_id', userId)
        .in('id', unknownTvIds);
      for (const r of extraTvRows ?? []) {
        const tv = normalizeTargetVersionRow(r as Record<string, unknown>);
        targetVersionsById.set(tv.id, tv);
      }
    }

    const existingByCell = new Map<string, DailyLog>();
    for (const row of existingLogsRes.data ?? []) {
      const log = normalizeDailyLogRow(row as Record<string, unknown>);
      existingByCell.set(makeCellKey(log.action_id, log.log_date), log);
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
      rowsToUpsertByCell.set(key, {
        ...merged.row,
        user_id: userId,
        row_version: nextRowVersion,
        last_mutation_id: null,
        last_device_id: null,
        updated_at: serverNow,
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
      const { error: upsertErr } = await supabase
        .from('daily_logs')
        .upsert(rowsToUpsert, { onConflict: 'action_id,log_date' });
      if (upsertErr) {
        throw new Error(
          `Import failed upserting daily_logs: ${upsertErr.message}`,
        );
      }
    }

    logsCount = resolvedLogs.length;
  }

  let workspaceEpoch: number;
  if (input.bump_workspace_epoch === true) {
    const { data: bumpedEpoch, error: epochErr } = await supabase.rpc(
      'increment_workspace_epoch_atomic',
      { p_user_id: userId },
    );
    if (epochErr) {
      throw new Error(
        `Import failed incrementing workspace_epoch: ${epochErr.message}`,
      );
    }
    const parsedEpoch = Number(bumpedEpoch);
    if (!Number.isInteger(parsedEpoch) || parsedEpoch < 1) {
      throw new Error(
        'Unexpected response from increment_workspace_epoch_atomic.',
      );
    }
    workspaceEpoch = parsedEpoch;
  } else {
    const { data: settingsRow, error: epochReadErr } = await supabase
      .from('app_settings')
      .select('workspace_epoch')
      .eq('user_id', userId)
      .single();
    if (epochReadErr || !settingsRow) {
      throw new Error(
        `Import failed reading workspace_epoch: ${epochReadErr?.message ?? 'missing app_settings row'}`,
      );
    }
    const rawEpoch = Number(
      (settingsRow as Record<string, unknown>).workspace_epoch ?? 1,
    );
    workspaceEpoch = Number.isInteger(rawEpoch) && rawEpoch >= 1 ? rawEpoch : 1;
  }

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'EXPORT_IMPORT',
    event_name: 'json_import_chunk_processed',
    request_id: requestId,
    summary: `Imported chunk: ${periodsCount} periods, ${actionsCount} actions, ${targetsCount} targets, ${logsCount} logs.`,
    context: {
      remap_mode: remapMode,
      workspace_epoch: workspaceEpoch,
      bumped_workspace_epoch: Boolean(input.bump_workspace_epoch),
      periods: periodsCount,
      actions: actionsCount,
      target_versions: targetsCount,
      daily_logs: logsCount,
      created,
      updated,
      skipped,
    },
  });

  return {
    ok: true,
    remap_mode: remapMode,
    workspace_epoch: workspaceEpoch,
    imported: {
      periods: periodsCount,
      actions: actionsCount,
      target_versions: targetsCount,
      daily_logs: logsCount,
      created,
      updated,
      skipped,
    },
  };
}
