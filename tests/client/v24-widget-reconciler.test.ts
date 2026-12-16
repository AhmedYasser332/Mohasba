import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PRAYER_QUIET_WINDOWS,
  makeCellKey,
  type Action,
  type AppSettings,
  type Period,
} from '@/domain';
import {
  closeClientDb,
  openClientDb,
  runReadWriteTx,
  wipeAllLocalData,
  type OutboxItem,
} from '@/client/db/idb';
import {
  setMohasbaWidgetBridgePluginForTests,
  type MohasbaWidgetBridgePluginContract,
  type NativePendingWidgetMutation,
} from '@/client/runtime/capacitor/capacitor-plugins';
import { syncCapacitorWidgetSnapshot } from '@/client/runtime/capacitor/capacitor-scheduler-bridge';
import { reconcileNativeWidgetQueue } from '@/client/runtime/capacitor/capacitor-widget-reconciler';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ACT_1 = 'aaaa0001-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACT_2 = 'aaaa0002-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FAJR_ID = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://mohasba.medolingo.me';

function makeTestDbName(): string {
  return `mohasba-v24-reconciler-${Math.random().toString(36).slice(2, 10)}`;
}

describe('v2.4 Capacitor Widget Reconciler & Scheduler Bridge', () => {
  let dbName: string;

  beforeEach(async () => {
    dbName = makeTestDbName();
    vi.stubGlobal('window', {
      location: { protocol: 'https:', origin: 'https://localhost', href: 'https://localhost/' },
      Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android' },
    });
    await openClientDb(dbName);
    await runReadWriteTx(
      ['meta'],
      async (tx) => {
        await tx.objectStore('meta').put({ key: 'current_user_id', value: USER_ID });
      },
      dbName,
    );
  });

  afterEach(async () => {
    setMohasbaWidgetBridgePluginForTests(null);
    vi.unstubAllGlobals();
    await wipeAllLocalData(dbName);
    await closeClientDb(dbName);
  });

  it('hands off widget mutations atomically, chains parent_mutation_id, preserves attention_needed, and dedupes crash retries', async () => {
    // Seed an existing pending IDB outbox entry for ACT_1 on 2026-06-15
    const priorIdbMutation: OutboxItem = {
      mutation_id: 'idb-prior-1',
      user_id: USER_ID,
      cell_key: makeCellKey(ACT_1, '2026-06-15'),
      batch_id: null,
      state: 'pending',
      hold_until: null,
      attempt_count: 1,
      created_at: 1000,
      updated_at: 1000,
      last_error: null,
      last_http_status: null,
      device_id: 'web-dev-1',
      parent_mutation_id: null,
      action_id: ACT_1,
      log_date: '2026-06-15',
      base_row_version: 2,
      availability_override: null,
      status: 'MISSED',
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
      client_target_version_id: null,
      note: 'before',
      note_updated_at: null,
      client_updated_at: '2026-06-15T06:00:00Z',
      undo_prior_snapshot: null,
    };
    await runReadWriteTx(
      ['outbox'],
      async (tx) => {
        await tx.objectStore('outbox').put(priorIdbMutation);
      },
      dbName,
    );

    const nativeQueue: NativePendingWidgetMutation[] = [
      {
        mutation_id: 'widget-mut-1',
        device_id: 'android-dev-1',
        parent_mutation_id: null,
        action_id: ACT_1,
        log_date: '2026-06-15',
        base_row_version: 2,
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        client_target_version_id: null,
        note: 'before',
        note_updated_at: null,
        client_updated_at: '2026-06-15T07:00:00Z',
        attention_needed: false,
        updated_at_ms: 2000,
      },
      {
        mutation_id: 'widget-mut-rejected',
        device_id: 'android-dev-1',
        parent_mutation_id: null,
        action_id: ACT_2,
        log_date: '2026-06-15',
        base_row_version: 1,
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        client_target_version_id: null,
        note: null,
        note_updated_at: null,
        client_updated_at: '2026-06-15T07:05:00Z',
        attention_needed: true,
        updated_at_ms: 2100,
      },
    ];

    const confirmedCalls: string[][] = [];
    let bgSyncedFlag = true;

    const mockBridge: MohasbaWidgetBridgePluginContract = {
      syncWidgetHorizon: vi.fn(async () => ({ ok: true, sessionEpoch: 2 })),
      clearWidgetState: vi.fn(async () => ({ ok: true, sessionEpoch: 3 })),
      acquirePendingQueueForHandoff: vi.fn(async () => ({
        unsentMutations: [...nativeQueue],
        backgroundSyncedSinceLastWebViewOpen: bgSyncedFlag,
      })),
      confirmPendingQueueHandoff: vi.fn(async ({ mutationIds }) => {
        confirmedCalls.push(mutationIds);
        bgSyncedFlag = false;
        return { ok: true };
      }),
      consumePendingDeepLink: vi.fn(async () => ({ deepLink: null })),
      forceRefreshWidgets: vi.fn(async () => ({ ok: true })),
      getWidgetStatus: vi.fn(async () => ({
        sessionEpoch: 2,
        authRequired: false,
        clientUpdateRequired: false,
        pendingCount: 0,
        attentionCount: 0,
        widgetPrivacyDefault: false,
        compactWidgetPrivacyDefault: true,
      })),
      setWidgetPrivacyDefault: vi.fn(async () => ({
        ok: true,
        widgetPrivacyDefault: false,
        compactWidgetPrivacyDefault: true,
      })),
    };
    setMohasbaWidgetBridgePluginForTests(mockBridge);

    const res = await reconcileNativeWidgetQueue({
      serverOrigin: ORIGIN,
      userId: USER_ID,
      dbName,
    });

    expect(res.handedOffCount).toBe(2);
    expect(res.attentionCount).toBe(1);
    expect(res.needsDeltaRefresh).toBe(true);
    expect(res.needsFlush).toBe(true);
    expect(confirmedCalls).toEqual([['widget-mut-1', 'widget-mut-rejected']]);

    const db = await openClientDb(dbName);
    const chained = await db.get('outbox', 'widget-mut-1');
    expect(chained).toBeDefined();
    expect(chained!.parent_mutation_id).toBe('idb-prior-1');
    expect(chained!.percent_value).toBeNull();
    expect(chained!.state).toBe('pending');

    const rejected = await db.get('outbox', 'widget-mut-rejected');
    expect(rejected?.state).toBe('attention_needed');

    // Optimistic log updated for pending item, NOT overwritten for attention_needed rejected item
    const log1 = await db.get('logs', makeCellKey(ACT_1, '2026-06-15'));
    expect(log1?.status).toBe('DONE');
    const log2 = await db.get('logs', makeCellKey(ACT_2, '2026-06-15'));
    expect(log2).toBeUndefined();

    // Crash-retry dedupe: if confirm had failed and Kotlin replays same IDs, no duplicates created
    const retryRes = await reconcileNativeWidgetQueue({
      serverOrigin: ORIGIN,
      userId: USER_ID,
      dbName,
    });
    expect(retryRes.handedOffCount).toBe(0);
    expect(confirmedCalls).toHaveLength(2);
  });

  it('aborts handoff without confirming when IndexedDB current_user_id mismatches', async () => {
    const confirmSpy = vi.fn(async () => ({ ok: true }));
    setMohasbaWidgetBridgePluginForTests({
      syncWidgetHorizon: vi.fn(async () => ({ ok: true, sessionEpoch: 1 })),
      clearWidgetState: vi.fn(async () => ({ ok: true, sessionEpoch: 2 })),
      acquirePendingQueueForHandoff: vi.fn(async () => ({
        unsentMutations: [
          {
            mutation_id: 'other-user-mut',
            device_id: 'dev-x',
            parent_mutation_id: null,
            action_id: ACT_1,
            log_date: '2026-06-15',
            base_row_version: null,
            availability_override: null,
            status: 'DONE' as const,
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
            client_target_version_id: null,
            note: null,
            note_updated_at: null,
            client_updated_at: '2026-06-15T07:00:00Z',
            attention_needed: false,
            updated_at_ms: 2000,
          },
        ],
        backgroundSyncedSinceLastWebViewOpen: true,
      })),
      confirmPendingQueueHandoff: confirmSpy,
      consumePendingDeepLink: vi.fn(async () => ({ deepLink: null })),
      forceRefreshWidgets: vi.fn(async () => ({ ok: true })),
      getWidgetStatus: vi.fn(async () => ({
        sessionEpoch: 1,
        authRequired: false,
        clientUpdateRequired: false,
        pendingCount: 1,
        attentionCount: 0,
        widgetPrivacyDefault: false,
        compactWidgetPrivacyDefault: true,
      })),
      setWidgetPrivacyDefault: vi.fn(async () => ({
        ok: true,
        widgetPrivacyDefault: false,
        compactWidgetPrivacyDefault: true,
      })),
    });

    const res = await reconcileNativeWidgetQueue({
      serverOrigin: ORIGIN,
      userId: '99999999-9999-4999-8999-999999999999',
      dbName,
    });
    expect(res.handedOffCount).toBe(0);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('pushes unified WidgetHorizonSnapshot v2 + mobile NativeSchedulerSnapshot via syncCapacitorWidgetSnapshot', async () => {
    let pushedHorizon: Record<string, unknown> | null = null;
    let pushedScheduler: Record<string, unknown> | null = null;
    setMohasbaWidgetBridgePluginForTests({
      syncWidgetHorizon: vi.fn(async ({ widgetHorizonJson, schedulerSnapshotJson }) => {
        pushedHorizon = JSON.parse(widgetHorizonJson) as Record<string, unknown>;
        pushedScheduler = schedulerSnapshotJson
          ? (JSON.parse(schedulerSnapshotJson) as Record<string, unknown>)
          : null;
        return { ok: true, sessionEpoch: 4 };
      }),
      clearWidgetState: vi.fn(async () => ({ ok: true, sessionEpoch: 5 })),
      acquirePendingQueueForHandoff: vi.fn(async () => ({
        unsentMutations: [],
        backgroundSyncedSinceLastWebViewOpen: false,
      })),
      confirmPendingQueueHandoff: vi.fn(async () => ({ ok: true })),
      consumePendingDeepLink: vi.fn(async () => ({ deepLink: null })),
      forceRefreshWidgets: vi.fn(async () => ({ ok: true })),
      getWidgetStatus: vi.fn(async () => ({
        sessionEpoch: 4,
        authRequired: false,
        clientUpdateRequired: false,
        pendingCount: 0,
        attentionCount: 0,
        widgetPrivacyDefault: false,
        compactWidgetPrivacyDefault: true,
      })),
      setWidgetPrivacyDefault: vi.fn(async () => ({
        ok: true,
        widgetPrivacyDefault: false,
        compactWidgetPrivacyDefault: true,
      })),
    });

    const settings: AppSettings = {
      id: 1,
      rollover_mode: 'FAJR',
      iana_timezone: 'Africa/Cairo',
      city_name: 'Cairo',
      latitude: 30.0444,
      longitude: 31.2357,
      calc_method: 'Egyptian',
      asr_madhhab: 'Shafi',
      prayer_offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
      week_start_day: 6,
      ntfy_master_enabled: false,
      quiet_start_hhmm: null,
      quiet_end_hhmm: null,
      digest_enabled: false,
      digest_hhmm: '22:00',
      backup_reminder_enabled: false,
      onboarding_completed: true,
      last_pruned_date: null,
      show_catchup_banner: true,
      show_normal_day_badge: true,
      show_hijri_date: true,
      exclude_multi_bound_from_bulk_done: false,
      exclude_percentage_from_bulk_done: false,
      ntfy_multi_bound_last_only: false,
      tutorial_completed_at: null,
      default_home_view: 'now',
      default_week_mode: 'standard',
      enter_key_mode: 'editor',
      keyboard_shortcuts: {},
      workspace_epoch: 5,
      web_push_enabled: false,
      app_badge_mode: 'current_period',
      last_seen_changelog_version: null,
      prayer_quiet_enabled: false,
      prayer_quiet_windows: DEFAULT_PRAYER_QUIET_WINDOWS,
      quiet_windows: [],
    };
    const periods: Period[] = [
      {
        id: FAJR_ID,
        title: 'الفجر',
        side: 'TIME_BOUND',
        sort_order: 1,
        start_anchor: 'FAJR',
        start_offset_min: 0,
        start_fixed_hhmm: null,
        end_anchor: 'SUNRISE',
        end_offset_min: 0,
        end_fixed_hhmm: null,
        ntfy_enabled: false,
        ntfy_mode: null,
        ntfy_offset_min: 15,
        active_from: '2026-01-01',
        archived_at: null,
      },
    ];
    const actions: Action[] = [
      {
        id: ACT_1,
        period_id: FAJR_ID,
        bound_time_period_id: null,
        bound_time_period_ids: [],
        title: 'صلاة الفجر',
        sort_order: 1,
        is_mosque_action: true,
        is_qadaa_eligible: true,
        supports_percentage: false,
        include_in_normal_day_preset: true,
        analytics_role: 'core_jamaah',
        default_disabled_days: [],
        disabled_days_schedule: [],
        active_from: '2026-01-01',
        archived_at: null,
      },
    ];

    await syncCapacitorWidgetSnapshot({
      settings,
      periods,
      actions,
      targetVersions: [],
      dailyLogs: [],
      alarmRules: [],
      userId: USER_ID,
      serverOrigin: ORIGIN,
      nowMs: Date.parse('2026-06-15T06:00:00Z'),
    });

    expect(pushedHorizon).not.toBeNull();
    expect(pushedHorizon!['version']).toBe(2);
    expect(Array.isArray(pushedHorizon!['dayRollovers'])).toBe(true);
    expect(pushedScheduler).not.toBeNull();
    expect(pushedScheduler!['version']).toBe(1);
  });
});
