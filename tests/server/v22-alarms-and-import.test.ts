import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRAYER_QUIET_WINDOWS,
  type AlarmRule,
  type QuietWindow,
} from '@/domain/scheduler';
import { ServiceError } from '@/server/errors';
import {
  CreateAlarmRuleInputSchema,
  createAlarmRule,
  updateSettings,
} from '@/server/services/crud-service';
import {
  buildFullExport,
  buildStreamingExportStream,
  processImportChunk,
} from '@/server/services/export-import-service';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const PERIOD_ID = '33333333-3333-4333-8333-333333333333';
const ALARM_ID = '44444444-4444-4444-8444-444444444444';

function makeSettingsRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user_id: USER_ID,
    rollover_mode: 'FAJR',
    iana_timezone: 'Africa/Cairo',
    city_name: 'Cairo',
    latitude: 30.0444,
    longitude: 31.2357,
    calc_method: 'EGYPTIAN',
    asr_madhhab: 'STANDARD',
    prayer_offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
    week_start_day: 6,
    ntfy_master_enabled: false,
    quiet_start_hhmm: null,
    quiet_end_hhmm: null,
    prayer_quiet_enabled: true,
    prayer_quiet_windows: DEFAULT_PRAYER_QUIET_WINDOWS,
    quiet_windows: [],
    digest_enabled: true,
    digest_hhmm: '22:00',
    backup_reminder_enabled: true,
    onboarding_completed: true,
    last_pruned_date: null,
    workspace_epoch: 1,
    ...overrides,
  };
}

describe('v2.2 Alarm Rules CRUD, Sleep-Quiet Mirroring & Export/Import Parity', () => {
  it('applies anchor-specific respect_prayer_quiet defaults and maps cap/TIME_BOUND errors from create_alarm_rule_atomic', async () => {
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    let nextOutcome: Record<string, unknown> = {
      outcome: 'ok',
      rule: {
        id: ALARM_ID,
        title: 'منبه الفجر',
        enabled: true,
        anchor_type: 'prayer',
        prayer_anchor: 'FAJR',
        period_id: null,
        period_edge: null,
        offset_min: 0,
        fixed_hhmm: null,
        days_of_week: [0, 1, 2, 3, 4, 5, 6],
        alert_style: 'alarm',
        snooze_min: 5,
        sound_id: 'ocean_wave',
        only_if_unlogged: false,
        bypass_sleep_quiet: true,
        respect_prayer_quiet: false,
        sort_order: 0,
      },
    };

    const supabase = {
      from: () => ({
        insert: async () => ({ data: null, error: null }),
      }),
      rpc: async (fn: string, args: Record<string, unknown>) => {
        rpcCalls.push({ fn, args });
        return { data: nextOutcome, error: null };
      },
    } as unknown as SupabaseClient;

    const prayerRule = await createAlarmRule({
      supabase,
      userId: USER_ID,
      input: CreateAlarmRuleInputSchema.parse({
        title: 'منبه الفجر',
        anchor_type: 'prayer',
        prayer_anchor: 'FAJR',
        alert_style: 'alarm',
        sound_id: 'ocean_wave',
        bypass_sleep_quiet: true,
      }),
      requestId: 'req-a1',
    });
    expect(prayerRule.alarm_rule.respect_prayer_quiet).toBe(false);
    expect((rpcCalls[0]!.args.p_rule as Record<string, unknown>).respect_prayer_quiet).toBe(false);

    // Period alarm without explicit only_if_unlogged inherits domain default (true) & accepts offset_min = -360
    nextOutcome = {
      outcome: 'ok',
      rule: {
        id: ALARM_ID,
        title: 'تذكير الفجر',
        enabled: true,
        anchor_type: 'period',
        prayer_anchor: null,
        period_id: PERIOD_ID,
        period_edge: 'end',
        offset_min: -360,
        fixed_hhmm: null,
        days_of_week: [0, 1, 2, 3, 4, 5, 6],
        alert_style: 'gentle',
        snooze_min: 30,
        sound_id: 'water_drop',
        only_if_unlogged: true,
        bypass_sleep_quiet: false,
        respect_prayer_quiet: true,
        sort_order: 0,
      },
    };
    const periodRule = await createAlarmRule({
      supabase,
      userId: USER_ID,
      input: CreateAlarmRuleInputSchema.parse({
        title: 'تذكير الفجر',
        anchor_type: 'period',
        period_id: PERIOD_ID,
        period_edge: 'end',
        offset_min: -360,
        snooze_min: 30,
      }),
      requestId: 'req-a-period',
    });
    expect(periodRule.alarm_rule.only_if_unlogged).toBe(true);
    expect((rpcCalls[1]!.args.p_rule as Record<string, unknown>).only_if_unlogged).toBe(true);

    // Cap 60 rejection
    nextOutcome = { outcome: 'limit_reached' };
    await expect(
      createAlarmRule({
        supabase,
        userId: USER_ID,
        input: CreateAlarmRuleInputSchema.parse({
          title: 'منبه 61',
          anchor_type: 'fixed_time',
          fixed_hhmm: '09:00',
        }),
        requestId: 'req-a2',
      }),
    ).rejects.toMatchObject({ status: 409, code: 'ALARM_RULE_LIMIT_REACHED' });

    // Non-TIME_BOUND period rejection
    nextOutcome = { outcome: 'period_not_time_bound' };
    await expect(
      createAlarmRule({
        supabase,
        userId: USER_ID,
        input: CreateAlarmRuleInputSchema.parse({
          title: 'منبه فترة مرنة',
          anchor_type: 'period',
          period_id: PERIOD_ID,
          period_edge: 'start',
        }),
        requestId: 'req-a3',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
  });

  it('mirrors sleep quiet_windows with legacy quiet_start_hhmm/quiet_end_hhmm in PATCH /api/settings and returns 409 at 20 custom windows', async () => {
    let settingsRow = makeSettingsRow();
    const supabase = {
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            single: async () => ({ data: settingsRow, error: null }),
          }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: () => ({
            select: () => ({
              single: async () => {
                if (table === 'app_settings') {
                  settingsRow = { ...settingsRow, ...patch };
                }
                return { data: settingsRow, error: null };
              },
            }),
          }),
        }),
        insert: async () => ({ data: null, error: null }),
      }),
    } as unknown as SupabaseClient;

    // 1. Editing legacy quiet columns mirrors into quiet_windows
    const updated1 = await updateSettings({
      supabase,
      userId: USER_ID,
      patch: { quiet_start_hhmm: '23:30', quiet_end_hhmm: '04:00' },
      requestId: 'req-q1',
    });
    expect(updated1.settings.quiet_windows.length).toBe(1);
    expect(updated1.settings.quiet_windows[0]?.kind).toBe('sleep');
    expect(updated1.settings.quiet_windows[0]?.start_hhmm).toBe('23:30');

    // 2. 20 custom windows + legacy sleep quiet throws 409 QUIET_WINDOWS_LIMIT_REACHED
    const twentyCustom: QuietWindow[] = Array.from({ length: 20 }, (_, i) => ({
      id: `55555555-5555-4555-8555-${String(i + 1).padStart(12, '0')}`,
      label: `محاضرة ${i + 1}`,
      kind: 'custom',
      enabled: true,
      start_hhmm: '10:00',
      end_hhmm: '11:00',
      days_of_week: [1],
      behavior: 'skip',
    }));
    settingsRow = makeSettingsRow({ quiet_windows: twentyCustom });

    await expect(
      updateSettings({
        supabase,
        userId: USER_ID,
        patch: { quiet_start_hhmm: '23:00', quiet_end_hhmm: '04:30' },
        requestId: 'req-q2',
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ServiceError &&
        err.status === 409 &&
        err.code === 'QUIET_WINDOWS_LIMIT_REACHED',
    );
  });

  it('exports alarm_rules in both full and streaming export, wipes ghosts ONLY on replace_existing, and backfills legacy v2.1 sleep quiet on full restore', async () => {
    const sampleAlarm: AlarmRule = {
      id: ALARM_ID,
      title: 'ورد الصباح',
      enabled: true,
      anchor_type: 'period',
      prayer_anchor: null,
      period_id: PERIOD_ID,
      period_edge: 'start',
      offset_min: 10,
      fixed_hhmm: null,
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      alert_style: 'gentle',
      snooze_min: 5,
      sound_id: 'water_drop',
      only_if_unlogged: true,
      bypass_sleep_quiet: false,
      respect_prayer_quiet: true,
      target_devices: 'all',
      max_snoozes: 3,
      follow_up_check_min: null,
      sort_order: 0,
    };

    let savedSettingsUpdate: Record<string, unknown> | null = null;
    let deletedAlarmRulesCount = 0;
    const captured: {
      lastUpsertArgs: {
        p_alarm_rules?: AlarmRule[];
        p_replace_alarm_rules?: boolean;
      } | null;
      upsertCallCount: number;
    } = {
      lastUpsertArgs: null,
      upsertCallCount: 0,
    };

    const supabase = {
      from: (table: string) => {
        const makeOrdered = (rows: unknown[]) => ({
          order: () => ({
            order: async () => ({ data: rows, error: null }),
          }),
          in: async () => ({ data: [], error: null }),
          single: async () => ({ data: makeSettingsRow(), error: null }),
          limit: async () => ({ data: [], error: null }),
        });

        return {
          select: () => ({
            eq: () => {
              if (table === 'app_settings') {
                return { single: async () => ({ data: makeSettingsRow(), error: null }) };
              }
              if (table === 'alarm_rules') {
                return makeOrdered([sampleAlarm]);
              }
              if (table === 'daily_logs') {
                return {
                  order: () => ({
                    order: () => ({
                      limit: async () => ({ data: [], error: null }),
                    }),
                  }),
                };
              }
              if (table === 'actions') {
                return {
                  order: () => ({ order: async () => ({ data: [], error: null }) }),
                  in: async () => ({
                    data: [{ id: '77777777-7777-4777-8777-777777777777' }],
                    error: null,
                  }),
                };
              }
              if (table === 'target_versions') {
                return {
                  order: () => ({ order: async () => ({ data: [], error: null }) }),
                  in: async () => ({ data: [], error: null }),
                  count: 0,
                  error: null,
                  then: (res: (v: unknown) => void) => res({ count: 0, data: [], error: null }),
                };
              }
              return makeOrdered([]);
            },
            in: async () => ({ data: [], error: null }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: async () => {
              if (table === 'app_settings') savedSettingsUpdate = patch;
              return { data: null, error: null };
            },
          }),
          delete: () => ({
            eq: async () => {
              if (table === 'alarm_rules') deletedAlarmRulesCount += 1;
              return { data: null, error: null };
            },
          }),
          insert: async () => ({ data: null, error: null }),
        };
      },
      rpc: async (fn: string, args: Record<string, unknown>) => {
        if (fn === 'probe_import_ownership') {
          return { data: { has_foreign_collision: false }, error: null };
        }
        if (fn === 'upsert_import_entities_atomic') {
          captured.upsertCallCount += 1;
          captured.lastUpsertArgs = args as {
            p_alarm_rules?: AlarmRule[];
            p_replace_alarm_rules?: boolean;
          };
          return {
            data: {
              periods_written: (args.p_periods as unknown[]).length,
              actions_written: 0,
              target_versions_written: 0,
              alarm_rules_written: (args.p_alarm_rules as unknown[]).length,
            },
            error: null,
          };
        }
        return { data: 2, error: null };
      },
    } as unknown as SupabaseClient;

    // 1. Export parity
    const exported = await buildFullExport({ supabase, userId: USER_ID });
    expect(exported.alarm_rules).toHaveLength(1);
    expect(exported.counts?.alarm_rules).toBe(1);
    expect((exported as Record<string, unknown>).device_tokens).toBeUndefined();

    const { stream } = await buildStreamingExportStream({ supabase, userId: USER_ID });
    const streamText = await new Response(stream).text();
    const parsedStream = JSON.parse(streamText) as { alarm_rules: AlarmRule[]; counts: { alarm_rules: number } };
    expect(parsedStream.alarm_rules).toHaveLength(1);
    expect(parsedStream.counts.alarm_rules).toBe(1);

    // 2. Merge import (replace_existing omitted) NEVER wipes existing alarm_rules
    const mergeRes = await processImportChunk({
      supabase,
      userId: USER_ID,
      requestId: 'req-imp-merge',
      input: {
        schema_version: 1,
        periods: [
          {
            id: PERIOD_ID,
            title: 'الفجر',
            side: 'TIME_BOUND',
            sort_order: 0,
            start_anchor: 'FAJR',
            start_offset_min: 0,
            start_fixed_hhmm: null,
            end_anchor: 'SUNRISE',
            end_offset_min: 0,
            end_fixed_hhmm: null,
            ntfy_enabled: true,
            ntfy_mode: 'pre_expiry',
            ntfy_offset_min: 20,
            active_from: '2026-01-01',
            archived_at: null,
          },
        ],
        alarm_rules: [sampleAlarm],
      },
    });
    expect(deletedAlarmRulesCount).toBe(0);
    expect(mergeRes.imported.alarm_rules).toBe(1);
    expect(captured.lastUpsertArgs?.p_alarm_rules).toHaveLength(1);
    expect(captured.lastUpsertArgs?.p_replace_alarm_rules).toBe(false);

    // 3. Full restore of legacy v2.1 backup wipes ghost alarm_rules ATOMICALLY inside RPC & backfills sleep quiet
    await processImportChunk({
      supabase,
      userId: USER_ID,
      requestId: 'req-imp-legacy',
      input: {
        schema_version: 1,
        replace_existing: true,
        settings: {
          quiet_start_hhmm: '23:00',
          quiet_end_hhmm: '04:00',
        },
      },
    });
    expect(deletedAlarmRulesCount).toBe(0);
    expect(captured.lastUpsertArgs?.p_replace_alarm_rules).toBe(true);
    expect(savedSettingsUpdate).not.toBeNull();
    expect(savedSettingsUpdate!.prayer_quiet_enabled).toBe(true);
    expect(savedSettingsUpdate!.prayer_quiet_windows).toEqual(DEFAULT_PRAYER_QUIET_WINDOWS);
    expect((savedSettingsUpdate!.quiet_windows as QuietWindow[])).toHaveLength(1);
    expect((savedSettingsUpdate!.quiet_windows as QuietWindow[])[0]?.kind).toBe('sleep');

    // 4. Subsequent target_versions-only & daily_logs-only chunks with replace_existing:true MUST NOT wipe alarm_rules
    const countBeforeLogChunk = captured.upsertCallCount;
    await processImportChunk({
      supabase,
      userId: USER_ID,
      requestId: 'req-imp-chunk2-tv',
      input: {
        schema_version: 1,
        replace_existing: true,
        target_versions: [
          {
            id: '66666666-6666-4666-8666-666666666666',
            action_id: '77777777-7777-4777-8777-777777777777',
            effective_from: '2026-01-01',
            target_label: 'صفحتين',
            target_value: 2,
            target_unit: 'صفحة',
            direction: 'level_up',
          },
        ],
      },
    });
    expect(captured.lastUpsertArgs?.p_replace_alarm_rules).toBe(false);
    const countAfterTvChunk = captured.upsertCallCount;
    expect(countAfterTvChunk).toBe(countBeforeLogChunk + 1);

    await processImportChunk({
      supabase,
      userId: USER_ID,
      requestId: 'req-imp-chunk3-logs',
      input: {
        schema_version: 1,
        replace_existing: true,
        daily_logs: [],
      },
    });
    expect(captured.upsertCallCount).toBe(countAfterTvChunk);
  });
});
