import type { SupabaseClient } from '@supabase/supabase-js';
import type { ExportSnapshot } from '@/domain/types';
import {
  fetchAppSettings,
  normalizeActionRow,
  normalizeAlarmRuleRow,
  normalizePeriodRow,
  normalizeTargetVersionRow,
} from '../../db/normalizers';
import {
  fetchAllDailyLogsKeyset,
  streamDailyLogsKeyset,
} from '../../db/pagination';

export async function buildFullExport(params: {
  supabase: SupabaseClient;
  userId: string;
}): Promise<ExportSnapshot> {
  const { supabase, userId } = params;

  const [
    settings,
    periodsRes,
    actionsRes,
    targetsRes,
    alarmRulesRes,
    reflectionsRes,
    daily_logs,
  ] = await Promise.all([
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
    supabase
      .from('alarm_rules')
      .select('*')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('weekly_reflections')
      .select('week_start_date, reflection_text, next_week_intention, version, created_at, updated_at')
      .eq('user_id', userId)
      .order('week_start_date', { ascending: true }),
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
  if (alarmRulesRes.error) {
    throw new Error(
      `Export failed loading alarm_rules: ${alarmRulesRes.error.message}`,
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
  const alarm_rules = (alarmRulesRes.data ?? []).map((r) =>
    normalizeAlarmRuleRow(r as Record<string, unknown>),
  );
  const weekly_reflections = !reflectionsRes.error
    ? ((reflectionsRes.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
        week_start_date: String(r.week_start_date),
        reflection_text: String(r.reflection_text ?? ''),
        next_week_intention: String(r.next_week_intention ?? ''),
        version: Math.max(1, Number(r.version ?? 1)),
        created_at: r.created_at ? String(r.created_at) : undefined,
        updated_at: r.updated_at ? String(r.updated_at) : undefined,
      }))
    : [];

  return {
    schema_version: 1,
    exported_at: new Date().toISOString(),
    settings,
    periods,
    actions,
    target_versions,
    alarm_rules,
    weekly_reflections,
    daily_logs,
    counts: {
      periods: periods.length,
      actions: actions.length,
      target_versions: target_versions.length,
      alarm_rules: alarm_rules.length,
      daily_logs: daily_logs.length,
      weekly_reflections: weekly_reflections.length,
    },
  };
}

/**
 * Constant-RAM streaming JSON export (`PERF-P2-04`): loads schema metadata once,
 * then streams `daily_logs` 1,000 rows per keyset page directly into a ReadableStream.
 */
export async function buildStreamingExportStream(params: {
  supabase: SupabaseClient;
  userId: string;
}): Promise<{ exportedAt: string; stream: ReadableStream<Uint8Array> }> {
  const { supabase, userId } = params;
  const exportedAt = new Date().toISOString();

  const [
    settings,
    periodsRes,
    actionsRes,
    targetsRes,
    alarmRulesRes,
    reflectionsRes,
  ] = await Promise.all([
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
    supabase
      .from('alarm_rules')
      .select('*')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true }),
    supabase
      .from('weekly_reflections')
      .select('week_start_date, reflection_text, next_week_intention, version, created_at, updated_at')
      .eq('user_id', userId)
      .order('week_start_date', { ascending: true }),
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
  if (alarmRulesRes.error) {
    throw new Error(
      `Export failed loading alarm_rules: ${alarmRulesRes.error.message}`,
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
  const alarm_rules = (alarmRulesRes.data ?? []).map((r) =>
    normalizeAlarmRuleRow(r as Record<string, unknown>),
  );
  const weekly_reflections = !reflectionsRes.error
    ? ((reflectionsRes.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
        week_start_date: String(r.week_start_date),
        reflection_text: String(r.reflection_text ?? ''),
        next_week_intention: String(r.next_week_intention ?? ''),
        version: Math.max(1, Number(r.version ?? 1)),
        created_at: r.created_at ? String(r.created_at) : undefined,
        updated_at: r.updated_at ? String(r.updated_at) : undefined,
      }))
    : [];

  const encoder = new TextEncoder();
  const iterator = streamDailyLogsKeyset(supabase, userId);
  let sentPrefix = false;
  let totalLogs = 0;
  let firstLog = true;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!sentPrefix) {
          sentPrefix = true;
          const prefix =
            `{"schema_version":1,"exported_at":${JSON.stringify(exportedAt)}` +
            `,"settings":${JSON.stringify(settings)}` +
            `,"periods":${JSON.stringify(periods)}` +
            `,"actions":${JSON.stringify(actions)}` +
            `,"target_versions":${JSON.stringify(target_versions)}` +
            `,"alarm_rules":${JSON.stringify(alarm_rules)}` +
            `,"weekly_reflections":${JSON.stringify(weekly_reflections)}` +
            `,"daily_logs":[`;
          controller.enqueue(encoder.encode(prefix));
          return;
        }

        const next = await iterator.next();
        if (next.done) {
          const counts = {
            periods: periods.length,
            actions: actions.length,
            target_versions: target_versions.length,
            alarm_rules: alarm_rules.length,
            daily_logs: totalLogs,
            weekly_reflections: weekly_reflections.length,
          };
          controller.enqueue(
            encoder.encode(`],"counts":${JSON.stringify(counts)}}`),
          );
          controller.close();
          return;
        }

        let chunkStr = '';
        for (const row of next.value) {
          chunkStr += (firstLog ? '' : ',') + JSON.stringify(row);
          firstLog = false;
          totalLogs += 1;
        }
        if (chunkStr.length > 0) {
          controller.enqueue(encoder.encode(chunkStr));
        }
      } catch (err) {
        await iterator.return?.().catch(() => {});
        controller.error(err);
      }
    },
    async cancel() {
      await iterator.return?.().catch(() => {});
    },
  });

  return { exportedAt, stream };
}
