import type { SyncResultItem } from '@/domain';
import {
  parseServerTimingHeader,
  recordDebugEvent,
} from '../../observability/debug-log';
import { notifyClientUpdateRequired } from '../../runtime/client-update-bus';
import {
  applySyncAckResultsOp,
  markBatchAttentionNeededOp,
  markNextBatchInFlightOp,
  promoteExpiredHoldsUnlockedOp,
  revertInFlightToPendingOp,
} from './outbox-queue-ops';
import { getOutboxCountsOp } from './outbox-recovery';
import {
  MAX_FLUSH_PASSES,
  MAX_SYNC_BATCH_BYTES,
  normalizeEpochValue,
  toSyncMutation,
  type DrainBeforeCrudResult,
  type FlushResult,
  type OutboxRuntimeContext,
} from './outbox-types';

export async function flushOutboxOp(
  ctx: OutboxRuntimeContext,
  options: { releaseAllHolds?: boolean; ifAvailableLock?: boolean } = {},
): Promise<FlushResult> {
  const releaseAllHolds = options.releaseAllHolds ?? false;
  const ifAvailableLock = options.ifAvailableLock ?? true;
  const getActiveCount = async () =>
    (await getOutboxCountsOp(ctx.dbName)).activeCount;

  const lockRes = await ctx.withDrainLock(
    ifAvailableLock,
    async ({ hasCrossTabLock }) => {
      if (!ctx.isOnlineFn()) {
        const remaining = await getActiveCount();
        return {
          ok: false,
          reason: 'offline' as const,
          flushedCount: 0,
          appliedCount: 0,
          attentionCount: 0,
          remainingActiveCount: remaining,
        };
      }

      await promoteExpiredHoldsUnlockedOp(ctx, {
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
        await revertInFlightToPendingOp(ctx, batchUserId, mutationIds, {
          incrementFailure: true,
        });
        const remaining = await getActiveCount();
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

        if (!ctx.isOnlineFn()) {
          const remaining = await getActiveCount();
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
        } = await markNextBatchInFlightOp(ctx, dynamicMaxBatchBytes);
        if (userMismatch) {
          const remaining = await getActiveCount();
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
          typeof performance !== 'undefined' ? performance.now() : ctx.nowFn();
        let response: Response;
        try {
          response = await ctx.fetchFn('/api/sync', {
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
            (typeof performance !== 'undefined'
              ? performance.now()
              : ctx.nowFn()) - netStart;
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
          (typeof performance !== 'undefined'
            ? performance.now()
            : ctx.nowFn()) - netStart;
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
          await revertInFlightToPendingOp(ctx, batchUserId, mutationIds, {
            authError: 'AUTH_REQUIRED',
          });
          const remaining = await getActiveCount();
          return {
            ok: false,
            reason: 'auth_required' as const,
            flushedCount,
            appliedCount,
            attentionCount,
            remainingActiveCount: remaining,
          };
        }

        // HTTP 426 CLIENT_UPDATE_REQUIRED: non-destructive pause (revert in_flight -> pending,
        // 0 attempt increment, never attention_needed) so unsynced logs remain safe until updated.
        if (response.status === 426) {
          const headerMin = response.headers.get('x-mohasba-min-client-version');
          const headerApp = response.headers.get('x-mohasba-app-version');
          let minVer = headerMin ?? '2.2.0';
          let appVer = headerApp;
          let errMsg: string | null = null;
          try {
            const parsed426 = (await response.json()) as {
              error?: {
                message?: string;
                details?: { min_client_version?: string; app_version?: string };
              };
            };
            if (typeof parsed426?.error?.details?.min_client_version === 'string') {
              minVer = parsed426.error.details.min_client_version;
            }
            if (typeof parsed426?.error?.details?.app_version === 'string') {
              appVer = parsed426.error.details.app_version;
            }
            if (typeof parsed426?.error?.message === 'string') {
              errMsg = parsed426.error.message;
            }
          } catch {
            // ignore
          }
          recordDebugEvent({
            level: 'warn',
            kind: 'sync',
            name: 'POST /api/sync',
            status: 426,
            netMs,
            ...timing,
            reqId,
            detail: `CLIENT_UPDATE_REQUIRED (min=${minVer})`,
          });
          notifyClientUpdateRequired({
            minClientVersion: minVer,
            appVersion: appVer,
            message: errMsg,
          });
          await revertInFlightToPendingOp(ctx, batchUserId, mutationIds, {
            incrementFailure: false,
            rollbackAttemptCount: true,
          });
          const remaining = await getActiveCount();
          return {
            ok: false,
            reason: 'client_update_required' as const,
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
              detail:
                'USER_MISMATCH: active session belongs to a different account',
            });
            await revertInFlightToPendingOp(ctx, batchUserId, mutationIds);
            const remaining = await getActiveCount();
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
            await revertInFlightToPendingOp(ctx, batchUserId, mutationIds);
            const remaining = await getActiveCount();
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
            await revertInFlightToPendingOp(ctx, batchUserId, mutationIds);
            dynamicMaxBatchBytes = Math.max(
              16 * 1024,
              Math.floor(dynamicMaxBatchBytes / 2),
            );
            continue;
          }
          await markBatchAttentionNeededOp(
            ctx,
            batchUserId,
            mutationIds,
            413,
            'تجاوز حجم المزامنة الحد الأقصى المسموح به على الخادم.',
          );
          attentionCount += batch.length;
          ctx.emitBroadcast('attention');
          continue;
        }

        if (response.status === 400 || response.status === 422) {
          const errText = await response
            .text()
            .catch(() => 'Validation rejected');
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
          await markBatchAttentionNeededOp(
            ctx,
            batchUserId,
            mutationIds,
            response.status,
            errText.slice(0, 300),
          );
          attentionCount += batch.length;
          ctx.emitBroadcast('attention');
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

        ctx.updateClockOffset(data.server_now);
        const ackSummary = await applySyncAckResultsOp(
          ctx,
          batchUserId,
          data.server_now,
          data.results,
        );
        if (ackSummary.abortedUserMismatch) {
          const remaining = await getActiveCount();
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
          const remaining = await getActiveCount();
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

      const remaining = await getActiveCount();
      return {
        ok: remaining === 0,
        flushedCount,
        appliedCount,
        attentionCount,
        remainingActiveCount: remaining,
      };
    },
  );

  if (!lockRes.acquired) {
    const remaining = await getActiveCount();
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
export async function drainBeforeCrudOp(
  ctx: OutboxRuntimeContext,
): Promise<DrainBeforeCrudResult> {
  if (!ctx.isOnlineFn()) {
    const counts = await getOutboxCountsOp(ctx.dbName);
    return {
      ok: false,
      reason: 'offline',
      remainingActiveCount: counts.activeCount,
      remainingAttentionCount: counts.attentionCount,
    };
  }

  const flushRes = await flushOutboxOp(ctx, {
    releaseAllHolds: true,
    ifAvailableLock: false,
  });
  const counts = await getOutboxCountsOp(ctx.dbName);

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
        : flushRes.reason === 'client_update_required'
          ? 'client_update_required'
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
