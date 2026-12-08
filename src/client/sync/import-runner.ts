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

  const logsToImport = Array.isArray(snapshot.daily_logs)
    ? snapshot.daily_logs
    : [];
  const logChunks = packImportLogChunks(logsToImport);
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

  // Chunk 1 strictly sends schema/settings (zero daily_logs) so large schemas
  // and Arabic-heavy log batches never collide against the 512 KiB body cap.
  onProgress?.('جاري استيراد الإعدادات والأعمال الأساسية...');

  const firstRes = await sendChunkWithRetry(
    {
      schema_version: 1,
      settings: {
        ...snapshot.settings,
        onboarding_completed: true,
      },
      periods: snapshot.periods ?? [],
      actions: snapshot.actions ?? [],
      target_versions: snapshot.target_versions ?? [],
    },
    logChunks.length === 0,
  );

  if (!firstRes.ok) {
    return {
      ok: false,
      errorMessage: firstRes.errorMessage ?? 'تعذر استيراد الدفعة الأولى.',
      anyChunkCommitted,
    };
  }
  anyChunkCommitted = true;

  const remapMode = firstRes.data?.remap_mode;
  const targetIdRemap = firstRes.data?.target_id_remap;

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
        ...(targetIdRemap && Object.keys(targetIdRemap).length > 0
          ? { target_id_remap: targetIdRemap }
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
    const isFinal = idx === logChunks.length - 1;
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

  return {
    ok: true,
    totalLogs: logsToImport.length,
    anyChunkCommitted,
  };
}
