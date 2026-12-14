import {
  addDaysIso,
  makeCellKey,
  normalizeClientAlarmRuleDefaults,
  normalizeClientAppSettingsDefaults,
  resolveIslamicDate,
  type DailyLog,
} from '@/domain';
import {
  runReadOnlyTx,
  runReadWriteTx,
  type LocalDailyLog,
} from '../../db/idb';
import {
  normalizeEpochValue,
  toLocalDailyLog,
  type BootstrapPayload,
  type OutboxRuntimeContext,
} from './outbox-types';

/**
 * Merges `/api/bootstrap` (full or delta `?since=`) into IDB `snapshot` + `logs` + `meta`,
 * strictly skipping any `cell_key` currently present in `outbox`.
 */
export async function mergeBootstrapIntoIdbOp(
  ctx: OutboxRuntimeContext,
  payload: BootstrapPayload,
  options: { isDelta?: boolean; forceReplaceEpoch?: boolean } = {},
): Promise<{
  applied: boolean;
  reason?:
    | 'aborted'
    | 'workspace_epoch_mismatch'
    | 'epoch_requires_full_bootstrap';
  serverWorkspaceEpoch?: number;
  skippedDirtyCells: string[];
  mergedLogCount: number;
}> {
  const isDelta = options.isDelta ?? false;
  const forceReplaceEpoch = options.forceReplaceEpoch ?? false;
  const nowIso = new Date(ctx.nowFn()).toISOString();

  const lockResult = await ctx.withDrainLock(false, async () =>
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

        // Delta-vs-Epoch Race Guard: even when outboxItems became empty mid-flight,
        // NEVER advance localEpoch from a delta payload without clearing logsStore via a full bootstrap.
        if (
          !forceReplaceEpoch &&
          localEpoch !== null &&
          serverEpoch !== localEpoch &&
          isDelta
        ) {
          return {
            applied: false,
            reason: 'epoch_requires_full_bootstrap' as const,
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

        const normalizedSettings = normalizeClientAppSettingsDefaults(
          payload.settings,
        );
        await Promise.all([
          snapshotStore.put({
            key: 'settings',
            value: normalizedSettings,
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
          snapshotStore.put({
            key: 'alarm_rules',
            value: Array.isArray(payload.alarm_rules)
              ? payload.alarm_rules.map((r) => normalizeClientAlarmRuleDefaults(r))
              : [],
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

        ctx.updateClockOffset(payload.server_now);
        const serverNowMs = Date.parse(payload.server_now);
        const todayIslamic = resolveIslamicDate(
          Number.isFinite(serverNowMs) ? serverNowMs : ctx.nowFn(),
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
            existingLocal.availability_override ===
              serverLog.availability_override &&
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
      ctx.dbName,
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
    ctx.emitBroadcast('bootstrap');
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
export async function fetchAndCacheLogsRangeOp(
  ctx: OutboxRuntimeContext,
  from: string,
  to: string,
): Promise<DailyLog[]> {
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
    ctx.dbName,
  );
  if (!preState.userId || preState.pendingLogout) {
    return [];
  }

  const params = new URLSearchParams({ from, to });
  const response = await ctx.fetchFn(`/api/logs?${params.toString()}`, {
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
    ctx.dbName,
  );

  if (!wrote) {
    return [];
  }
  ctx.emitBroadcast('logs_range');
  return data.daily_logs;
}
