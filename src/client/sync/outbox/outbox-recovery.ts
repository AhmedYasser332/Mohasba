import {
  normalizeClientAlarmRuleDefaults,
  normalizeClientAppSettingsDefaults,
  type Action,
  type AlarmRule,
  type AppSettings,
  type AuthUser,
  type Period,
  type TargetVersion,
} from '@/domain';
import { exportLocalEmergencyBackupFromIdb } from '../../db/emergency-export';
import {
  openClientDb,
  runReadOnlyTx,
  runReadWriteTx,
  wipeAllLocalData,
  type LocalDailyLog,
  type OutboxItem,
} from '../../db/idb';
import {
  normalizeEpochValue,
  type OfflineEmergencyExport,
  type OutboxRuntimeContext,
} from './outbox-types';

export async function wipeForAccountSwitchOp(
  ctx: OutboxRuntimeContext,
  options: {
    nextUser?: AuthUser | null;
    pendingLogout?: boolean;
    reason?: 'login' | 'logout' | 'user_switched';
  } = {},
): Promise<void> {
  await ctx.withDrainLock(false, async () => {
    let preservedServerOrigin: unknown = null;
    try {
      preservedServerOrigin = await runReadOnlyTx(
        ['meta'],
        async (tx) => (await tx.objectStore('meta').get('server_origin'))?.value ?? null,
        ctx.dbName,
      );
    } catch {
      preservedServerOrigin = null;
    }

    await wipeAllLocalData(ctx.dbName);
    if (
      options.nextUser ||
      options.pendingLogout ||
      typeof preservedServerOrigin === 'string'
    ) {
      await runReadWriteTx(
        ['meta'],
        async (tx) => {
          const metaStore = tx.objectStore('meta');
          if (typeof preservedServerOrigin === 'string') {
            await metaStore.put({
              key: 'server_origin',
              value: preservedServerOrigin,
            });
          }
          if (options.nextUser) {
            await metaStore.put({
              key: 'current_user_id',
              value: options.nextUser.id,
            });
            await metaStore.put({
              key: 'current_username',
              value: options.nextUser.username,
            });
            await metaStore.put({
              key: 'current_user_profile',
              value: options.nextUser,
            });
            await metaStore.put({ key: 'pending_logout', value: false });
          }
          if (options.pendingLogout) {
            await metaStore.put({ key: 'pending_logout', value: true });
          }
        },
        ctx.dbName,
      );
    }
  });

  if (options.reason) {
    ctx.emitAuthBroadcast(options.reason, options.nextUser?.id ?? null);
  } else {
    ctx.emitBroadcast('wipe');
  }
}

export async function retryAttentionItemOp(
  ctx: OutboxRuntimeContext,
  mutationId: string,
): Promise<boolean> {
  const nowMs = ctx.nowFn();
  const updated = await runReadWriteTx(
    ['outbox'],
    async (tx) => {
      const outboxStore = tx.objectStore('outbox');
      const item = await outboxStore.get(mutationId);
      if (!item || item.state !== 'attention_needed') {
        return false;
      }
      await outboxStore.put({
        ...item,
        state: 'pending',
        last_error: null,
        last_http_status: null,
        updated_at: nowMs,
      });
      return true;
    },
    ctx.dbName,
  );

  if (updated) {
    ctx.emitBroadcast('attention');
  }
  return updated;
}

export async function discardAttentionItemOp(
  ctx: OutboxRuntimeContext,
  mutationId: string,
): Promise<boolean> {
  const discarded = await runReadWriteTx(
    ['outbox', 'logs'],
    async (tx) => {
      const outboxStore = tx.objectStore('outbox');
      const logsStore = tx.objectStore('logs');
      const item = await outboxStore.get(mutationId);
      if (!item || item.state !== 'attention_needed') {
        return false;
      }

      await outboxStore.delete(item.mutation_id);
      const remaining = (
        await outboxStore.index('by_cell_key').getAll(item.cell_key)
      ).filter((r) => r.mutation_id !== item.mutation_id);

      if (remaining.length === 0) {
        if (item.undo_prior_snapshot) {
          await logsStore.put(item.undo_prior_snapshot);
        } else {
          await logsStore.delete(item.cell_key);
        }
      }
      return true;
    },
    ctx.dbName,
  );

  if (discarded) {
    ctx.emitBroadcast('attention');
  }
  return discarded;
}

export async function buildOfflineEmergencyExportOp(
  ctx: OutboxRuntimeContext,
): Promise<OfflineEmergencyExport> {
  const [restorable, meta] = await Promise.all([
    exportLocalEmergencyBackupFromIdb(ctx.dbName),
    runReadOnlyTx(
      ['outbox', 'meta'],
      async (tx) => {
        const [outbox, deviceRec, syncedRec] = await Promise.all([
          tx.objectStore('outbox').index('by_created_at').getAll(),
          tx.objectStore('meta').get('device_id'),
          tx.objectStore('meta').get('last_synced_at'),
        ]);
        return {
          outbox,
          deviceId:
            typeof deviceRec?.value === 'string' ? deviceRec.value : null,
          lastSyncedAt:
            typeof syncedRec?.value === 'string' ? syncedRec.value : null,
        };
      },
      ctx.dbName,
    ),
  ]);

  const periods = restorable.periods ?? [];
  const actions = restorable.actions ?? [];
  const targetVersions = restorable.target_versions ?? [];
  const alarmRules = restorable.alarm_rules ?? [];
  const domainLogs = restorable.daily_logs ?? [];
  const pendingOutbox = meta.outbox.map((item) => {
    const { undo_prior_snapshot: _snap, ...rest } = item;
    void _snap;
    return rest;
  });

  return {
    schema_version: 1,
    export_kind: 'offline_emergency_backup',
    exported_at: new Date(ctx.nowFn()).toISOString(),
    device_id: meta.deviceId,
    last_synced_at: meta.lastSyncedAt,
    settings: restorable.settings ?? null,
    periods,
    actions,
    target_versions: targetVersions,
    alarm_rules: alarmRules,
    daily_logs: domainLogs,
    pending_outbox: pendingOutbox,
    counts: {
      periods: periods.length,
      actions: actions.length,
      target_versions: targetVersions.length,
      alarm_rules: alarmRules.length,
      daily_logs: domainLogs.length,
      pending_outbox: pendingOutbox.length,
    },
  };
}

export async function exportAndDiscardAttentionItemOp(
  ctx: OutboxRuntimeContext,
  mutationId: string,
): Promise<{
  exportedItem: Omit<OutboxItem, 'undo_prior_snapshot'> | null;
  emergencySnapshot: OfflineEmergencyExport;
  discarded: boolean;
}> {
  const db = await openClientDb(ctx.dbName);
  const targetItem = await db.get('outbox', mutationId);
  const emergencySnapshot = await buildOfflineEmergencyExportOp(ctx);

  let exportedItem: Omit<OutboxItem, 'undo_prior_snapshot'> | null = null;
  if (targetItem) {
    const { undo_prior_snapshot: _snap, ...rest } = targetItem;
    void _snap;
    exportedItem = rest;
  }

  const discarded = await discardAttentionItemOp(ctx, mutationId);
  return { exportedItem, emergencySnapshot, discarded };
}

export async function readHydrationStateOp(dbName: string): Promise<{
  currentUser: AuthUser | null;
  pendingLogout: boolean;
  workspaceEpoch: number | null;
  settings: AppSettings | null;
  periods: Period[];
  actions: Action[];
  targetVersions: TargetVersion[];
  alarmRules: AlarmRule[];
  logs: LocalDailyLog[];
  outbox: OutboxItem[];
  lastSyncedAt: string | null;
  lastBootstrapAt: string | null;
  consecutiveFailures: number;
  hasAuthError: boolean;
}> {
  return runReadOnlyTx(
    ['snapshot', 'logs', 'outbox', 'meta'],
    async (tx) => {
      const snapshotStore = tx.objectStore('snapshot');
      const logsStore = tx.objectStore('logs');
      const outboxStore = tx.objectStore('outbox');
      const metaStore = tx.objectStore('meta');

      const [
        settingsRec,
        periodsRec,
        actionsRec,
        targetsRec,
        alarmRulesRec,
        logs,
        outbox,
        syncedRec,
        bootstrapRec,
        failRec,
        authRec,
        userIdRec,
        usernameRec,
        userProfileRec,
        pendingLogoutRec,
        epochRec,
      ] = await Promise.all([
        snapshotStore.get('settings'),
        snapshotStore.get('periods'),
        snapshotStore.get('actions'),
        snapshotStore.get('target_versions'),
        snapshotStore.get('alarm_rules'),
        logsStore.getAll(),
        outboxStore.index('by_created_at').getAll(),
        metaStore.get('last_synced_at'),
        metaStore.get('last_bootstrap_at'),
        metaStore.get('consecutive_failures'),
        metaStore.get('last_auth_error'),
        metaStore.get('current_user_id'),
        metaStore.get('current_username'),
        metaStore.get('current_user_profile'),
        metaStore.get('pending_logout'),
        metaStore.get('workspace_epoch'),
      ]);

      const currentUserId =
        typeof userIdRec?.value === 'string' && userIdRec.value.length > 0
          ? userIdRec.value
          : null;
      const currentUsername =
        typeof usernameRec?.value === 'string' && usernameRec.value.length > 0
          ? usernameRec.value
          : null;
      const profile = userProfileRec?.value as AuthUser | null | undefined;
      const currentUser =
        profile && currentUserId && profile.id === currentUserId
          ? profile
          : currentUserId && currentUsername
            ? { id: currentUserId, username: currentUsername }
            : null;
      const rawSettings = (settingsRec?.value as AppSettings | undefined) ?? null;

      return {
        currentUser,
        pendingLogout: pendingLogoutRec?.value === true,
        workspaceEpoch: normalizeEpochValue(epochRec?.value),
        settings: rawSettings
          ? normalizeClientAppSettingsDefaults(rawSettings)
          : null,
        periods: (periodsRec?.value as Period[] | undefined) ?? [],
        actions: (actionsRec?.value as Action[] | undefined) ?? [],
        targetVersions:
          (targetsRec?.value as TargetVersion[] | undefined) ?? [],
        alarmRules: (
          (alarmRulesRec?.value as AlarmRule[] | undefined) ?? []
        ).map((rule) => normalizeClientAlarmRuleDefaults(rule)),
        logs,
        outbox,
        lastSyncedAt:
          typeof syncedRec?.value === 'string' ? syncedRec.value : null,
        lastBootstrapAt:
          typeof bootstrapRec?.value === 'string' ? bootstrapRec.value : null,
        consecutiveFailures:
          typeof failRec?.value === 'number' ? failRec.value : 0,
        hasAuthError:
          typeof authRec?.value === 'string' && authRec.value.length > 0,
      };
    },
    dbName,
  );
}

export async function getOutboxCountsOp(dbName: string): Promise<{
  heldCount: number;
  pendingCount: number;
  inFlightCount: number;
  attentionCount: number;
  activeCount: number;
}> {
  const db = await openClientDb(dbName);
  const all = await db.getAll('outbox');
  let heldCount = 0;
  let pendingCount = 0;
  let inFlightCount = 0;
  let attentionCount = 0;
  for (const item of all) {
    if (item.state === 'held') heldCount += 1;
    else if (item.state === 'pending') pendingCount += 1;
    else if (item.state === 'in_flight') inFlightCount += 1;
    else if (item.state === 'attention_needed') attentionCount += 1;
  }
  return {
    heldCount,
    pendingCount,
    inFlightCount,
    attentionCount,
    activeCount: heldCount + pendingCount + inFlightCount,
  };
}
