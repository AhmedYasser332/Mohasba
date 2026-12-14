import {
  makeCellKey,
  normalizeClientAlarmRuleDefaults,
  normalizeClientAppSettingsDefaults,
  type Action,
  type AlarmRule,
  type AppSettings,
  type DailyLog,
  type ExportSnapshot,
  type Period,
  type TargetVersion,
} from '@/domain';
import {
  DEFAULT_DB_NAME,
  runReadOnlyTx,
  type LocalDailyLog,
  type OutboxItem,
} from './idb';

function stripLocalLogMeta(local: LocalDailyLog): DailyLog {
  const { cell_key: _cellKey, server_row_version: _srvVer, ...domainLog } =
    local;
  void _cellKey;
  void _srvVer;
  return domainLog;
}

/**
 * Emits a 100% restorable `/api/import` (`schema_version: 1`) JSON backup directly from
 * local IndexedDB (`snapshot` + `logs`) with any pending/held/attention `outbox` mutations
 * folded into `daily_logs` — zero network calls required.
 * Wired into `ClientUpdateModal` (`426`) and offline/server-switch safety prompts.
 */
export async function exportLocalEmergencyBackupFromIdb(
  dbName: string = DEFAULT_DB_NAME,
): Promise<Partial<ExportSnapshot> & { schema_version: 1; exported_at: string }> {
  const exportedAt = new Date().toISOString();

  return runReadOnlyTx(
    ['snapshot', 'logs', 'outbox'],
    async (tx) => {
      const snapshotStore = tx.objectStore('snapshot');
      const logsStore = tx.objectStore('logs');
      const outboxStore = tx.objectStore('outbox');

      const [
        settingsRec,
        periodsRec,
        actionsRec,
        targetsRec,
        alarmRulesRec,
        logs,
        outbox,
      ] = await Promise.all([
        snapshotStore.get('settings'),
        snapshotStore.get('periods'),
        snapshotStore.get('actions'),
        snapshotStore.get('target_versions'),
        snapshotStore.get('alarm_rules'),
        logsStore.getAll(),
        outboxStore.index('by_created_at').getAll(),
      ]);

      const rawSettings = (settingsRec?.value as AppSettings | undefined) ?? null;
      const settings = rawSettings
        ? normalizeClientAppSettingsDefaults(rawSettings)
        : undefined;
      const periods = (periodsRec?.value as Period[] | undefined) ?? [];
      const actions = (actionsRec?.value as Action[] | undefined) ?? [];
      const target_versions =
        (targetsRec?.value as TargetVersion[] | undefined) ?? [];
      const alarm_rules = (
        (alarmRulesRec?.value as AlarmRule[] | undefined) ?? []
      ).map((rule) => normalizeClientAlarmRuleDefaults(rule));

      const mergedByCell = new Map<string, DailyLog>();
      for (const localLog of logs) {
        const domainLog = stripLocalLogMeta(localLog);
        mergedByCell.set(
          makeCellKey(domainLog.action_id, domainLog.log_date),
          domainLog,
        );
      }

      // Fold pending / held / in_flight / attention_needed outbox items in chronological order
      for (const item of outbox as OutboxItem[]) {
        const key = makeCellKey(item.action_id, item.log_date);
        const existing = mergedByCell.get(key);
        const folded: DailyLog = {
          action_id: item.action_id,
          log_date: item.log_date,
          availability_override: item.availability_override,
          status: item.status,
          percent_value: item.percent_value,
          qadaa_resolved_at: item.qadaa_resolved_at,
          qadaa_dismissed_at: item.qadaa_dismissed_at ?? null,
          target_version_id: item.client_target_version_id,
          note: item.note,
          note_updated_at: item.note_updated_at,
          row_version: Math.max(
            1,
            existing?.row_version ?? item.base_row_version ?? 1,
          ),
          client_updated_at: item.client_updated_at,
          last_mutation_id: item.mutation_id,
          last_device_id: item.device_id,
        };
        mergedByCell.set(key, folded);
      }

      const daily_logs = Array.from(mergedByCell.values()).sort((a, b) => {
        if (a.log_date !== b.log_date) {
          return a.log_date.localeCompare(b.log_date);
        }
        return a.action_id.localeCompare(b.action_id);
      });

      return {
        schema_version: 1 as const,
        exported_at: exportedAt,
        ...(settings ? { settings } : {}),
        periods,
        actions,
        target_versions,
        alarm_rules,
        daily_logs,
        counts: {
          periods: periods.length,
          actions: actions.length,
          target_versions: target_versions.length,
          alarm_rules: alarm_rules.length,
          daily_logs: daily_logs.length,
        },
      };
    },
    dbName,
  );
}
