import type { ExportSnapshot } from '@/domain';
import type { CrudResponse } from '../store/mohasba-provider';

export const MAX_IMPORT_CHUNK_BYTES = 340 * 1024; // Safe UTF-8 margin below server 512 KiB cap
export const MAX_IMPORT_CHUNK_ITEMS = 200;
const ENVELOPE_RESERVE_BYTES = 2_048;
const MAX_429_RETRIES_PER_CHUNK = 2;
const MAX_429_WAIT_MS = 15_000;

const utf8Encoder = new TextEncoder();

export type ImportBackupChunkFn = (
  payload: Record<string, unknown>,
  options?: { bumpWorkspaceEpoch?: boolean; skipRefresh?: boolean },
) => Promise<
  CrudResponse<{
    ok: true;
    remap_mode?: string;
    target_id_remap?: Record<string, string>;
    workspace_epoch?: number;
  }>
>;

export function packImportLogChunks<T>(
  logs: readonly T[],
  maxBytes: number = MAX_IMPORT_CHUNK_BYTES,
  maxItems: number = MAX_IMPORT_CHUNK_ITEMS,
): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = ENVELOPE_RESERVE_BYTES;

  for (const entry of logs) {
    const entryBytes = utf8Encoder.encode(JSON.stringify(entry)).byteLength + 2;
    if (
      current.length > 0 &&
      (current.length >= maxItems || currentBytes + entryBytes > maxBytes)
    ) {
      chunks.push(current);
      current = [];
      currentBytes = ENVELOPE_RESERVE_BYTES;
    }
    current.push(entry);
    currentBytes += entryBytes;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runChunkedBackupImport(params: {
  snapshot: Partial<ExportSnapshot>;
  importBackupChunk: ImportBackupChunkFn;
  onProgress?: (text: string) => void;
  sleepImpl?: (ms: number) => Promise<void>;
}): Promise<
  | { ok: true; totalLogs: number; anyChunkCommitted: boolean }
  | { ok: false; errorMessage: string; anyChunkCommitted: boolean }
> {
  const {
    snapshot,
    importBackupChunk,
    onProgress,
    sleepImpl = waitMs,
  } = params;

  const periodsToImport = Array.isArray(snapshot.periods)
    ? snapshot.periods
    : [];
  const actionsToImport = Array.isArray(snapshot.actions)
    ? snapshot.actions
    : [];
  const targetsToImport = Array.isArray(snapshot.target_versions)
    ? snapshot.target_versions
    : [];
  const alarmRulesToImport = Array.isArray(snapshot.alarm_rules)
    ? snapshot.alarm_rules
    : [];
  const logsToImport = Array.isArray(snapshot.daily_logs)
    ? snapshot.daily_logs
    : [];
  const reflectionsToImport = Array.isArray(snapshot.weekly_reflections)
    ? snapshot.weekly_reflections
    : [];

  const targetChunks = packImportLogChunks(
    targetsToImport,
    MAX_IMPORT_CHUNK_BYTES,
    250,
  );
  const logChunks = packImportLogChunks(logsToImport);
  const reflectionChunks = packImportLogChunks(
    reflectionsToImport,
    MAX_IMPORT_CHUNK_BYTES,
    50,
  );
  let anyChunkCommitted = false;

  const sendChunkWithRetry = async (
    payload: Record<string, unknown>,
    isFinal: boolean,
  ) => {
    let rateLimitRetries = 0;
    let networkRetried = false;

    while (true) {
      const res = await importBackupChunk(payload, {
        bumpWorkspaceEpoch: isFinal,
        skipRefresh: true,
      });
      if (res.ok) return res;

      if (res.errorCode === 'NETWORK_ERROR' && !networkRetried) {
        networkRetried = true;
        continue;
      }

      if (
        res.errorCode === 'RATE_LIMITED' &&
        rateLimitRetries < MAX_429_RETRIES_PER_CHUNK
      ) {
        rateLimitRetries += 1;
        const waitSec =
          typeof res.retryAfterSec === 'number' && res.retryAfterSec > 0
            ? res.retryAfterSec
            : 2 * rateLimitRetries;
        const delayMs = Math.min(MAX_429_WAIT_MS, Math.max(500, waitSec * 1000));
        onProgress?.(
          `توقف مؤقت (${Math.ceil(delayMs / 1000)}ث) قبل استكمال الاستيراد...`,
        );
        await sleepImpl(delayMs);
        continue;
      }

      return res;
    }
  };

  // Chunk 1a sends settings + periods (+ actions only when the combined UTF-8
  // payload fits safely below the 512 KiB cap; otherwise actions are sent next in chunks).
  // target_versions and daily_logs are always sent in bounded chunks so large Arabic-heavy
  // backups never trigger 413 PAYLOAD_TOO_LARGE on Chunk 1.
  onProgress?.('جاري استيراد الإعدادات والأعمال الأساسية...');

  const baseSettings = {
    ...snapshot.settings,
    onboarding_completed: true,
  };
  const probeActionIds = actionsToImport
    .map((a) => (a && typeof a === 'object' ? (a as { id?: unknown }).id : null))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
  const probeTvIds = targetsToImport
    .map((tv) =>
      tv && typeof tv === 'object' ? (tv as { id?: unknown }).id : null,
    )
    .filter((id): id is string => typeof id === 'string' && id.length > 0);

  const combinedSchemaCandidate: Record<string, unknown> = {
    schema_version: 1,
    settings: baseSettings,
    periods: periodsToImport,
    actions: actionsToImport,
    ...(alarmRulesToImport.length > 0 ? { alarm_rules: alarmRulesToImport } : {}),
    ...(probeTvIds.length > 0 ? { probe_tv_ids: probeTvIds } : {}),
  };
  const combinedBytes = utf8Encoder.encode(
    JSON.stringify(combinedSchemaCandidate),
  ).byteLength;
  const splitActionsOut =
    actionsToImport.length > 0 && combinedBytes > MAX_IMPORT_CHUNK_BYTES;

  const actionChunks = splitActionsOut
    ? packImportLogChunks(actionsToImport, MAX_IMPORT_CHUNK_BYTES, 100)
    : [];

  const hasContinuationAfterFirst =
    actionChunks.length > 0 ||
    targetChunks.length > 0 ||
    logChunks.length > 0 ||
    reflectionChunks.length > 0;

  const firstPayload: Record<string, unknown> = splitActionsOut
    ? {
        schema_version: 1,
        settings: baseSettings,
        periods: periodsToImport,
        ...(alarmRulesToImport.length > 0
          ? { alarm_rules: alarmRulesToImport }
          : {}),
        ...(probeActionIds.length > 0
          ? { probe_action_ids: probeActionIds }
          : {}),
        ...(probeTvIds.length > 0 ? { probe_tv_ids: probeTvIds } : {}),
      }
    : combinedSchemaCandidate;

  const firstRes = await sendChunkWithRetry(
    firstPayload,
    !hasContinuationAfterFirst,
  );

  if (!firstRes.ok) {
    return {
      ok: false,
      errorMessage: firstRes.errorMessage ?? 'تعذر استيراد الدفعة الأولى.',
      anyChunkCommitted,
    };
  }
  anyChunkCommitted = true;

  let remapMode = firstRes.data?.remap_mode;
  const mergedTargetIdRemap: Record<string, string> = {
    ...(firstRes.data?.target_id_remap ?? {}),
  };

  const sendActionsAdaptive = async (
    batch: unknown[],
    isFinalBatch: boolean,
  ): Promise<{ ok: true } | { ok: false; errorMessage?: string }> => {
    const chunkRes = await sendChunkWithRetry(
      {
        schema_version: 1,
        ...(remapMode ? { remap_mode: remapMode } : {}),
        actions: batch,
      },
      isFinalBatch,
    );
    if (chunkRes.ok) {
      if (chunkRes.data?.remap_mode) remapMode = chunkRes.data.remap_mode;
      return { ok: true };
    }
    if (chunkRes.errorCode === 'PAYLOAD_TOO_LARGE' && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      const left = await sendActionsAdaptive(batch.slice(0, mid), false);
      if (!left.ok) return left;
      return sendActionsAdaptive(batch.slice(mid), isFinalBatch);
    }
    return { ok: false, errorMessage: chunkRes.errorMessage };
  };

  for (let idx = 0; idx < actionChunks.length; idx += 1) {
    onProgress?.(
      `جاري استيراد الأعمال (${idx + 1} من ${actionChunks.length})...`,
    );
    const isFinal =
      idx === actionChunks.length - 1 &&
      targetChunks.length === 0 &&
      logChunks.length === 0 &&
      reflectionChunks.length === 0;
    const adaptiveRes = await sendActionsAdaptive(actionChunks[idx]!, isFinal);
    if (!adaptiveRes.ok) {
      return {
        ok: false,
        errorMessage:
          adaptiveRes.errorMessage ?? 'توقف الاستيراد أثناء استيراد الأعمال.',
        anyChunkCommitted,
      };
    }
  }

  let targetsImportedSoFar = 0;
  const sendTargetsAdaptive = async (
    batch: unknown[],
    isFinalBatch: boolean,
  ): Promise<{ ok: true } | { ok: false; errorMessage?: string }> => {
    onProgress?.(
      `جاري استيراد الأهداف (${Math.min(targetsImportedSoFar + batch.length, targetsToImport.length)} من ${targetsToImport.length})...`,
    );
    const chunkRes = await sendChunkWithRetry(
      {
        schema_version: 1,
        ...(remapMode ? { remap_mode: remapMode } : {}),
        target_versions: batch,
      },
      isFinalBatch,
    );
    if (chunkRes.ok) {
      targetsImportedSoFar += batch.length;
      if (chunkRes.data?.remap_mode) remapMode = chunkRes.data.remap_mode;
      if (chunkRes.data?.target_id_remap) {
        Object.assign(mergedTargetIdRemap, chunkRes.data.target_id_remap);
      }
      return { ok: true };
    }
    if (chunkRes.errorCode === 'PAYLOAD_TOO_LARGE' && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      const left = await sendTargetsAdaptive(batch.slice(0, mid), false);
      if (!left.ok) return left;
      return sendTargetsAdaptive(batch.slice(mid), isFinalBatch);
    }
    return { ok: false, errorMessage: chunkRes.errorMessage };
  };

  for (let idx = 0; idx < targetChunks.length; idx += 1) {
    const isFinal =
      idx === targetChunks.length - 1 &&
      logChunks.length === 0 &&
      reflectionChunks.length === 0;
    const adaptiveRes = await sendTargetsAdaptive(targetChunks[idx]!, isFinal);
    if (!adaptiveRes.ok) {
      return {
        ok: false,
        errorMessage:
          adaptiveRes.errorMessage ?? 'توقف الاستيراد أثناء استيراد الأهداف.',
        anyChunkCommitted,
      };
    }
  }

  let importedSoFar = 0;
  const sendLogsAdaptive = async (
    batch: unknown[],
    isFinalBatch: boolean,
  ): Promise<{ ok: true } | { ok: false; errorMessage?: string }> => {
    onProgress?.(
      `جاري استيراد السجلات (${Math.min(importedSoFar + batch.length, logsToImport.length)} من ${logsToImport.length})...`,
    );
    const chunkRes = await sendChunkWithRetry(
      {
        schema_version: 1,
        ...(remapMode ? { remap_mode: remapMode } : {}),
        ...(Object.keys(mergedTargetIdRemap).length > 0
          ? { target_id_remap: mergedTargetIdRemap }
          : {}),
        daily_logs: batch,
      },
      isFinalBatch,
    );
    if (chunkRes.ok) {
      importedSoFar += batch.length;
      return { ok: true };
    }
    if (chunkRes.errorCode === 'PAYLOAD_TOO_LARGE' && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      const left = await sendLogsAdaptive(batch.slice(0, mid), false);
      if (!left.ok) return left;
      return sendLogsAdaptive(batch.slice(mid), isFinalBatch);
    }
    return { ok: false, errorMessage: chunkRes.errorMessage };
  };

  for (let idx = 0; idx < logChunks.length; idx += 1) {
    const chunk = logChunks[idx]!;
    const isFinal =
      idx === logChunks.length - 1 && reflectionChunks.length === 0;
    const adaptiveRes = await sendLogsAdaptive(chunk, isFinal);
    if (!adaptiveRes.ok) {
      return {
        ok: false,
        errorMessage:
          adaptiveRes.errorMessage ?? 'توقف الاستيراد أثناء معالجة الدفعات.',
        anyChunkCommitted,
      };
    }
  }

  let reflectionsImportedSoFar = 0;
  const sendReflectionsAdaptive = async (
    batch: unknown[],
    replaceExisting: boolean,
    isFinalBatch: boolean,
  ): Promise<{ ok: true } | { ok: false; errorMessage?: string }> => {
    onProgress?.(
      `جاري استيراد التأملات الأسبوعية (${Math.min(reflectionsImportedSoFar + batch.length, reflectionsToImport.length)} من ${reflectionsToImport.length})...`,
    );
    const chunkRes = await sendChunkWithRetry(
      {
        schema_version: 1,
        weekly_reflections: batch,
        replace_weekly_reflections: replaceExisting,
      },
      isFinalBatch,
    );
    if (chunkRes.ok) {
      reflectionsImportedSoFar += batch.length;
      return { ok: true };
    }
    if (chunkRes.errorCode === 'PAYLOAD_TOO_LARGE' && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      const left = await sendReflectionsAdaptive(
        batch.slice(0, mid),
        replaceExisting,
        false,
      );
      if (!left.ok) return left;
      return sendReflectionsAdaptive(batch.slice(mid), false, isFinalBatch);
    }
    return { ok: false, errorMessage: chunkRes.errorMessage };
  };

  for (let idx = 0; idx < reflectionChunks.length; idx += 1) {
    const chunk = reflectionChunks[idx]!;
    const isFinal = idx === reflectionChunks.length - 1;
    const adaptiveRes = await sendReflectionsAdaptive(chunk, idx === 0, isFinal);
    if (!adaptiveRes.ok) {
      return {
        ok: false,
        errorMessage:
          adaptiveRes.errorMessage ?? 'توقف الاستيراد أثناء استيراد التأملات الأسبوعية.',
        anyChunkCommitted,
      };
    }
  }

  return {
    ok: true,
    totalLogs: logsToImport.length,
    anyChunkCommitted,
  };
}
