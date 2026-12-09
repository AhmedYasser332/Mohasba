import type { SupabaseClient } from '@supabase/supabase-js';
import { writeAuditLog } from '../../observability/logger';
import { assertValidIanaTimezone } from '../../validation';
import { importDailyLogsChunk } from './import-daily-logs';
import {
  detectImportRemapMode,
  importSchemaEntitiesChunk,
} from './import-schema-entities';
import type { ImportChunkInput, ImportRemapMode } from './import-schemas';

export async function processImportChunk(params: {
  supabase: SupabaseClient;
  userId: string;
  input: ImportChunkInput;
  requestId: string;
}): Promise<{
  ok: true;
  remap_mode: ImportRemapMode;
  target_id_remap: Record<string, string>;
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

  const incomingPeriods = input.periods ?? [];
  const incomingActions = input.actions ?? [];
  const incomingTargets = input.target_versions ?? [];

  // 2. Detect cross-user UUID collision OR prior deterministic remap ONCE on Chunk 1a
  let remapMode = await detectImportRemapMode({
    supabase,
    userId,
    input,
    incomingPeriods,
    incomingActions,
    incomingTargets,
  });

  // 3. Validate post-remap FK ownership, dedupe target_versions, enforce caps, and persist atomically
  const targetIdRemap = new Map<string, string>(
    Object.entries(input.target_id_remap ?? {}),
  );
  const { periodsCount, actionsCount, targetsCount } =
    await importSchemaEntitiesChunk({
      supabase,
      userId,
      remapMode,
      incomingPeriods,
      incomingActions,
      incomingTargets,
      targetIdRemap,
    });

  // 4. Daily Logs (<= 200 per chunk, resolved via domain/conflict.ts)
  const dailyLogResult = await importDailyLogsChunk({
    supabase,
    userId,
    dailyLogs: input.daily_logs ?? [],
    initialRemapMode: remapMode,
    targetIdRemap,
    serverNow,
  });
  remapMode = dailyLogResult.remapMode;
  const { logsCount, created, updated, skipped } = dailyLogResult;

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
    target_id_remap: Object.fromEntries(targetIdRemap),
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
