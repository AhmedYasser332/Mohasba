import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { normalizeAlarmRuleRow } from '@/server/db/normalizers';
import {
  CreateAlarmRuleInputSchema,
  UpdateAlarmRuleInputSchema,
  createAlarmRule,
  updateAlarmRule,
} from '@/server/services/crud-service';
import { ImportChunkInputSchema } from '@/server/services/export-import/import-schemas';
import { prepareImportedAlarmRules } from '@/server/services/export-import/import-alarm-rules';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const PERIOD_ID = '33333333-3333-4333-8333-333333333333';
const ALARM_ID = '44444444-4444-4444-8444-444444444444';

describe('v2.3 Alarm Controls CRUD, Partial PATCH Coercion & v2.2 Import Parity', () => {
  it('persists target_devices, explicit max_snoozes=null (unlimited), and follow_up_check_min in createAlarmRule', async () => {
    const rpcPayloads: Array<Record<string, unknown>> = [];
    const supabase = {
      from: () => ({
        insert: async () => ({ data: null, error: null }),
      }),
      rpc: async (_fn: string, args: Record<string, unknown>) => {
        const rulePayload = args.p_rule as Record<string, unknown>;
        rpcPayloads.push(rulePayload);
        return {
          data: {
            outcome: 'ok',
            rule: {
              id: ALARM_ID,
              ...rulePayload,
            },
          },
          error: null,
        };
      },
    } as unknown as SupabaseClient;

    const created = await createAlarmRule({
      supabase,
      userId: USER_ID,
      input: CreateAlarmRuleInputSchema.parse({
        title: 'منبه الفجر',
        anchor_type: 'prayer',
        prayer_anchor: 'FAJR',
        alert_style: 'alarm',
        target_devices: 'mobile',
        max_snoozes: null,
        follow_up_check_min: 10,
      }),
      requestId: 'req-v23-1',
    });

    expect(created.alarm_rule.target_devices).toBe('mobile');
    expect(created.alarm_rule.max_snoozes).toBeNull();
    expect(created.alarm_rule.follow_up_check_min).toBe(10);
    expect(rpcPayloads[0]).toMatchObject({
      target_devices: 'mobile',
      max_snoozes: null,
      follow_up_check_min: 10,
    });

    // Gentle rule coerces follow_up_check_min to null even if provided
    const gentleCreated = await createAlarmRule({
      supabase,
      userId: USER_ID,
      input: CreateAlarmRuleInputSchema.parse({
        title: 'تذكير أذكار',
        anchor_type: 'fixed_time',
        fixed_hhmm: '17:00',
        alert_style: 'gentle',
        target_devices: 'desktop',
        max_snoozes: 0,
        follow_up_check_min: 15,
      }),
      requestId: 'req-v23-2',
    });

    expect(gentleCreated.alarm_rule.target_devices).toBe('desktop');
    expect(gentleCreated.alarm_rule.max_snoozes).toBe(0);
    expect(gentleCreated.alarm_rule.follow_up_check_min).toBeNull();
  });

  it('coerces follow_up_check_min to null on partial PATCH omitting alert_style on existing gentle rule and when switching alarm -> gentle', async () => {
    let dbRow: Record<string, unknown> = {
      id: ALARM_ID,
      user_id: USER_ID,
      title: 'تذكير لطيف',
      enabled: true,
      anchor_type: 'fixed_time',
      prayer_anchor: null,
      period_id: null,
      period_edge: null,
      offset_min: 0,
      fixed_hhmm: '09:00',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      alert_style: 'gentle',
      snooze_min: 5,
      sound_id: 'water_drop',
      only_if_unlogged: false,
      bypass_sleep_quiet: false,
      respect_prayer_quiet: true,
      target_devices: 'all',
      max_snoozes: 3,
      follow_up_check_min: null,
      sort_order: 0,
    };
    const updateCalls: Array<Record<string, unknown>> = [];

    const supabase = {
      from: (table: string) => {
        if (table === 'audit_logs') {
          return { insert: async () => ({ data: null, error: null }) };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: dbRow, error: null }),
              }),
            }),
          }),
          update: (patch: Record<string, unknown>) => {
            updateCalls.push(patch);
            return {
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    single: async () => {
                      dbRow = { ...dbRow, ...patch };
                      return { data: dbRow, error: null };
                    },
                  }),
                }),
              }),
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    // Partial PATCH omitting alert_style on an existing gentle rule
    const res1 = await updateAlarmRule({
      supabase,
      userId: USER_ID,
      id: ALARM_ID,
      patch: UpdateAlarmRuleInputSchema.parse({
        follow_up_check_min: 10,
        target_devices: 'desktop',
      }),
      requestId: 'req-patch-1',
    });
    expect(res1.alarm_rule.follow_up_check_min).toBeNull();
    expect(res1.alarm_rule.target_devices).toBe('desktop');
    expect(updateCalls[0]?.follow_up_check_min).toBeNull();

    // Switch to alarm + follow_up_check_min: 10
    const res2 = await updateAlarmRule({
      supabase,
      userId: USER_ID,
      id: ALARM_ID,
      patch: UpdateAlarmRuleInputSchema.parse({
        alert_style: 'alarm',
        follow_up_check_min: 10,
        max_snoozes: null,
      }),
      requestId: 'req-patch-2',
    });
    expect(res2.alarm_rule.follow_up_check_min).toBe(10);
    expect(res2.alarm_rule.max_snoozes).toBeNull();

    // Switch back to gentle -> must coerce follow_up_check_min to null
    const res3 = await updateAlarmRule({
      supabase,
      userId: USER_ID,
      id: ALARM_ID,
      patch: UpdateAlarmRuleInputSchema.parse({
        alert_style: 'gentle',
      }),
      requestId: 'req-patch-3',
    });
    expect(res3.alarm_rule.follow_up_check_min).toBeNull();
  });

  it('hydrates older v2.2 rows & backup exports lacking v2.3 columns with safe defaults', async () => {
    const legacyRow = normalizeAlarmRuleRow({
      id: ALARM_ID,
      title: 'منبه v2.2',
      enabled: true,
      anchor_type: 'prayer',
      prayer_anchor: 'FAJR',
      period_id: null,
      period_edge: null,
      offset_min: -15,
      fixed_hhmm: null,
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      alert_style: 'alarm',
      snooze_min: 5,
      sound_id: 'water_drop',
      only_if_unlogged: false,
      bypass_sleep_quiet: true,
      respect_prayer_quiet: false,
      sort_order: 0,
    });
    expect(legacyRow.target_devices).toBe('all');
    expect(legacyRow.max_snoozes).toBe(3);
    expect(legacyRow.follow_up_check_min).toBeNull();

    const parsedChunk = ImportChunkInputSchema.parse({
      schema_version: 1,
      alarm_rules: [
        {
          id: ALARM_ID,
          title: 'منبه مستورد من v2.2',
          enabled: true,
          anchor_type: 'period',
          prayer_anchor: null,
          period_id: PERIOD_ID,
          period_edge: 'start',
          offset_min: 0,
          fixed_hhmm: null,
          days_of_week: [0, 1, 2, 3, 4, 5, 6],
          alert_style: 'gentle',
          snooze_min: 5,
          sound_id: 'water_drop',
          only_if_unlogged: true,
          bypass_sleep_quiet: false,
          respect_prayer_quiet: true,
          sort_order: 0,
        },
      ],
    });

    const supabase = {
      from: () => ({
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      }),
    } as unknown as SupabaseClient;

    const prepared = await prepareImportedAlarmRules({
      supabase,
      userId: USER_ID,
      incomingAlarmRules: parsedChunk.alarm_rules ?? [],
      mapId: (id) => id,
      periodSideById: new Map([[PERIOD_ID, 'TIME_BOUND']]),
      replaceExisting: true,
    });

    expect(prepared).toHaveLength(1);
    expect(prepared[0]).toMatchObject({
      target_devices: 'all',
      max_snoozes: 3,
      follow_up_check_min: null,
    });
  });
});
