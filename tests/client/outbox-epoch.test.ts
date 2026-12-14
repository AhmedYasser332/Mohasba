import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeClientDb, getMetaValue } from '@/client/db/idb';
import {
  clearOutboxForEpochRefresh,
  getLocalWorkspaceEpoch,
  OutboxEngine,
  setLocalWorkspaceEpoch,
  type BootstrapPayload,
} from '@/client/sync/outbox-engine';
import {
  buildStarterPack,
  STARTER_PACK_ACTION_IDS,
} from '@/domain/starter-pack';
import { cloneDefaultPrayerQuietWindows } from '@/domain/scheduler';
import { makeCellKey, type AppSettings } from '@/domain/types';

function makeSettings(workspaceEpoch = 1): AppSettings {
  return {
    id: 1,
    rollover_mode: 'FAJR',
    iana_timezone: 'Africa/Cairo',
    city_name: 'Cairo',
    latitude: 30.0444,
    longitude: 31.2357,
    calc_method: 'Egyptian',
    asr_madhhab: 'Shafi',
    prayer_offsets: {
      fajr: 0,
      sunrise: 0,
      dhuhr: 0,
      asr: 0,
      maghrib: 0,
      isha: 0,
    },
    week_start_day: 6,
    ntfy_master_enabled: false,
    quiet_start_hhmm: null,
    quiet_end_hhmm: null,
    digest_enabled: true,
    digest_hhmm: '22:00',
    backup_reminder_enabled: true,
    onboarding_completed: true,
    last_pruned_date: null,
    show_catchup_banner: true,
    show_normal_day_badge: true,
    exclude_multi_bound_from_bulk_done: false,
    exclude_percentage_from_bulk_done: false,
    ntfy_multi_bound_last_only: false,
    tutorial_completed_at: null,
    default_home_view: 'now',
    default_week_mode: 'standard',
    enter_key_mode: 'editor',
    keyboard_shortcuts: {},
    workspace_epoch: workspaceEpoch,
    web_push_enabled: true,
    app_badge_mode: 'current_period',
    last_seen_changelog_version: null,
    show_hijri_date: true,
    prayer_quiet_enabled: true,
    prayer_quiet_windows: cloneDefaultPrayerQuietWindows(),
    quiet_windows: [],
  };
}

const TEST_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'epoch_user',
};

let seq = 0;

function nextDbName(): string {
  seq += 1;
  return `mohasba-epoch-test-${Date.now()}-${seq}`;
}

describe('Client Outbox & Bootstrap workspace_epoch Guard', () => {
  const starter = buildStarterPack('2026-11-01');
  const fajrAction = starter.actions.find(
    (a) => a.id === STARTER_PACK_ACTION_IDS.FAJR_FARD,
  )!;
  const adhkarAction = starter.actions.find(
    (a) => a.id === STARTER_PACK_ACTION_IDS.ADHKAR_MORNING,
  )!;

  let activeDbName: string;
  let activeEngine: OutboxEngine | null = null;

  beforeEach(() => {
    activeDbName = nextDbName();
  });

  afterEach(async () => {
    activeEngine?.dispose();
    activeEngine = null;
    await closeClientDb(activeDbName);
  });

  it('sends expected_workspace_epoch in POST /api/sync and preserves 100% of outbox without failure increment on 409 WORKSPACE_EPOCH_MISMATCH', async () => {
    const sentBodies: Array<{
      expected_user_id?: string;
      expected_workspace_epoch?: number;
      mutations: Array<{ mutation_id: string }>;
    }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as (typeof sentBodies)[number];
      sentBodies.push(body);

      return new Response(
        JSON.stringify({
          error: {
            code: 'WORKSPACE_EPOCH_MISMATCH',
            message: 'Workspace has been reset or updated on another device.',
            details: { server_workspace_epoch: 3 },
          },
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      );
    });

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER);

    expect(await getLocalWorkspaceEpoch(activeDbName)).toBeNull();
    await setLocalWorkspaceEpoch(2, activeDbName);
    expect(await getLocalWorkspaceEpoch(activeDbName)).toBe(2);

    const enq1 = await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-12-01', status: 'DONE' },
      { holdMs: 0 },
    );
    const enq2 = await activeEngine.enqueueCellTap(
      { action: adhkarAction, logDate: '2026-12-01', status: 'DONE' },
      { holdMs: 0 },
    );

    const flushRes = await activeEngine.flushOutbox();
    expect(flushRes.ok).toBe(false);
    expect(flushRes.reason).toBe('workspace_epoch_mismatch');
    expect(flushRes.serverWorkspaceEpoch).toBe(3);
    expect(flushRes.remainingActiveCount).toBe(2);

    expect(sentBodies).toHaveLength(1);
    expect(sentBodies[0]?.expected_workspace_epoch).toBe(2);

    const stateAfter = await activeEngine.readHydrationState();
    expect(stateAfter.outbox).toHaveLength(2);
    expect(stateAfter.outbox.map((i) => i.mutation_id)).toEqual([
      enq1.items[0]!.mutation_id,
      enq2.items[0]!.mutation_id,
    ]);
    expect(stateAfter.outbox.every((i) => i.state === 'pending')).toBe(true);
    expect(stateAfter.consecutiveFailures).toBe(0);

    // drainBeforeCrud also propagates workspace_epoch_mismatch without discarding outbox
    const drainRes = await activeEngine.drainBeforeCrud();
    expect(drainRes.ok).toBe(false);
    expect(drainRes.reason).toBe('workspace_epoch_mismatch');
    expect(drainRes.serverWorkspaceEpoch).toBe(3);
    expect(drainRes.remainingActiveCount).toBe(2);
    expect((await activeEngine.readHydrationState()).consecutiveFailures).toBe(0);
  });

  it('blocks bootstrap overwrite when localEpoch !== serverEpoch and outboxCount > 0, preserving pre-reset buildOfflineEmergencyExport()', async () => {
    const now = Date.UTC(2026, 11, 4, 8, 0, 0);
    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      nowFn: () => now,
      isOnlineFn: () => true,
    });

    const epoch1Bootstrap: BootstrapPayload = {
      server_now: new Date(now).toISOString(),
      app_version: '2.1.0',
      web_push_configured: false,
      user: TEST_USER,
      ntfy_configured: false,
      settings: makeSettings(1),
      periods: starter.periods,
      actions: starter.actions,
      target_versions: starter.targetVersions,
      daily_logs: [
        {
          action_id: fajrAction.id,
          log_date: '2026-12-03',
          availability_override: null,
          status: 'DONE',
          percent_value: null,
          qadaa_resolved_at: null,
          target_version_id: null,
          note: 'pre-reset log',
          note_updated_at: new Date(now).toISOString(),
          row_version: 1,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: new Date(now).toISOString(),
        },
      ],
    };

    const firstMerge = await activeEngine.mergeBootstrapIntoIdb(epoch1Bootstrap);
    expect(firstMerge.applied).toBe(true);
    expect(await getLocalWorkspaceEpoch(activeDbName)).toBe(1);

    // User logs an edit offline before learning another device reset the workspace
    await activeEngine.enqueueCellTap(
      { action: adhkarAction, logDate: '2026-12-04', status: 'DONE' },
      { holdMs: 5000 },
    );

    const resetEpoch2Bootstrap: BootstrapPayload = {
      server_now: new Date(now + 60_000).toISOString(),
      app_version: '2.1.0',
      web_push_configured: true,
      user: TEST_USER,
      ntfy_configured: false,
      settings: makeSettings(2),
      periods: [],
      actions: [],
      target_versions: [],
      daily_logs: [],
    };

    const guardedMerge = await activeEngine.mergeBootstrapIntoIdb(
      resetEpoch2Bootstrap,
    );
    expect(guardedMerge.applied).toBe(false);
    expect(guardedMerge.reason).toBe('workspace_epoch_mismatch');
    expect(guardedMerge.serverWorkspaceEpoch).toBe(2);

    // Local epoch and pre-reset snapshot/logs/outbox remain 100% intact
    expect(await getLocalWorkspaceEpoch(activeDbName)).toBe(1);
    const preservedExport = await activeEngine.buildOfflineEmergencyExport();
    expect(preservedExport.settings?.workspace_epoch).toBe(1);
    expect(preservedExport.periods).toHaveLength(starter.periods.length);
    expect(preservedExport.actions).toHaveLength(starter.actions.length);
    expect(preservedExport.daily_logs).toHaveLength(2);
    expect(preservedExport.pending_outbox).toHaveLength(1);
    expect(
      preservedExport.daily_logs.some(
        (l) => makeCellKey(l.action_id, l.log_date) === makeCellKey(fajrAction.id, '2026-12-03'),
      ),
    ).toBe(true);

    // After user exports and confirms clearOutboxForEpochRefresh(), bootstrap applies cleanly
    await clearOutboxForEpochRefresh(activeDbName);
    expect(await getLocalWorkspaceEpoch(activeDbName)).toBeNull();
    expect(await getMetaValue('current_user_id', activeDbName)).toBe(TEST_USER.id);

    const postClearState = await activeEngine.readHydrationState();
    expect(postClearState.outbox).toHaveLength(0);
    expect(postClearState.logs).toHaveLength(0);

    const cleanMerge = await activeEngine.mergeBootstrapIntoIdb(
      resetEpoch2Bootstrap,
    );
    expect(cleanMerge.applied).toBe(true);
    expect(await getLocalWorkspaceEpoch(activeDbName)).toBe(2);
    const updatedState = await activeEngine.readHydrationState();
    expect(updatedState.periods).toHaveLength(0);
    expect(updatedState.actions).toHaveLength(0);
    expect(updatedState.settings?.workspace_epoch).toBe(2);
  });

  it('applies epoch update cleanly on bootstrap when outboxCount === 0 and clears stale pre-epoch logs', async () => {
    const now = Date.UTC(2026, 11, 4, 9, 0, 0);
    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      nowFn: () => now,
      isOnlineFn: () => true,
    });

    await activeEngine.mergeBootstrapIntoIdb({
      server_now: new Date(now).toISOString(),
      user: TEST_USER,
      ntfy_configured: false,
      settings: makeSettings(1),
      periods: starter.periods,
      actions: starter.actions,
      target_versions: starter.targetVersions,
      daily_logs: [
        {
          action_id: fajrAction.id,
          log_date: '2026-01-01', // >90d historical log from epoch 1
          availability_override: null,
          status: 'DONE',
          percent_value: null,
          qadaa_resolved_at: null,
          target_version_id: null,
          note: null,
          note_updated_at: null,
          row_version: 1,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: '2026-01-01T05:00:00.000Z',
        },
      ],
    });

    expect(await getLocalWorkspaceEpoch(activeDbName)).toBe(1);

    const nextMerge = await activeEngine.mergeBootstrapIntoIdb(
      {
        server_now: new Date(now + 10_000).toISOString(),
        user: TEST_USER,
        ntfy_configured: false,
        settings: makeSettings(2),
        periods: starter.periods,
        actions: starter.actions,
        target_versions: starter.targetVersions,
        daily_logs: [],
      },
      { isDelta: false },
    );

    expect(nextMerge.applied).toBe(true);
    expect(await getLocalWorkspaceEpoch(activeDbName)).toBe(2);
    const state = await activeEngine.readHydrationState();
    expect(state.logs).toHaveLength(0);
  });

  it('mergeBootstrapIntoIdb with forceReplaceEpoch: true atomically clears outbox and replaces snapshot/logs/epoch in one transaction', async () => {
    const now = Date.UTC(2026, 11, 4, 10, 0, 0);
    const broadcasts: string[] = [];
    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      nowFn: () => now,
      isOnlineFn: () => true,
      onBroadcast: (msg) => {
        if (msg.type === 'idb_updated') broadcasts.push(msg.reason);
      },
    });

    await activeEngine.mergeBootstrapIntoIdb({
      server_now: new Date(now).toISOString(),
      user: TEST_USER,
      ntfy_configured: false,
      settings: makeSettings(1),
      periods: starter.periods,
      actions: starter.actions,
      target_versions: starter.targetVersions,
      daily_logs: [
        {
          action_id: fajrAction.id,
          log_date: '2026-12-03',
          availability_override: null,
          status: 'DONE',
          percent_value: null,
          qadaa_resolved_at: null,
          target_version_id: null,
          note: 'stale epoch 1 log',
          note_updated_at: new Date(now).toISOString(),
          row_version: 1,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: new Date(now).toISOString(),
        },
      ],
    });

    await activeEngine.enqueueCellTap(
      { action: adhkarAction, logDate: '2026-12-04', status: 'DONE' },
      { holdMs: 5000 },
    );
    expect((await activeEngine.readHydrationState()).outbox).toHaveLength(1);

    // Without forceReplaceEpoch, outbox and logs stay 100% intact (simulating failed fetch before merge)
    const guarded = await activeEngine.mergeBootstrapIntoIdb({
      server_now: new Date(now + 30_000).toISOString(),
      user: TEST_USER,
      ntfy_configured: false,
      settings: makeSettings(3),
      periods: [],
      actions: [],
      target_versions: [],
      daily_logs: [],
    });
    expect(guarded.applied).toBe(false);
    expect(guarded.reason).toBe('workspace_epoch_mismatch');
    const intact = await activeEngine.readHydrationState();
    expect(intact.workspaceEpoch).toBe(1);
    expect(intact.outbox).toHaveLength(1);
    expect(intact.logs).toHaveLength(2);

    // With forceReplaceEpoch: true, outbox + stale logs are cleared and epoch 3 snapshot/logs written atomically
    const newServerLog = {
      action_id: fajrAction.id,
      log_date: '2026-12-04',
      availability_override: null,
      status: 'DONE' as const,
      percent_value: null,
      qadaa_resolved_at: null,
      target_version_id: null,
      note: 'fresh epoch 3 log',
      note_updated_at: new Date(now + 60_000).toISOString(),
      row_version: 1,
      last_mutation_id: null,
      last_device_id: null,
      client_updated_at: new Date(now + 60_000).toISOString(),
    };
    const forced = await activeEngine.mergeBootstrapIntoIdb(
      {
        server_now: new Date(now + 60_000).toISOString(),
        user: TEST_USER,
        ntfy_configured: false,
        settings: makeSettings(3),
        periods: starter.periods,
        actions: starter.actions,
        target_versions: starter.targetVersions,
        daily_logs: [newServerLog],
      },
      { isDelta: false, forceReplaceEpoch: true },
    );

    expect(forced.applied).toBe(true);
    expect(forced.skippedDirtyCells).toEqual([]);
    expect(forced.mergedLogCount).toBe(1);

    const afterState = await activeEngine.readHydrationState();
    expect(afterState.workspaceEpoch).toBe(3);
    expect(afterState.settings?.workspace_epoch).toBe(3);
    expect(afterState.outbox).toHaveLength(0);
    expect(afterState.consecutiveFailures).toBe(0);
    expect(afterState.logs).toHaveLength(1);
    expect(afterState.logs[0]?.log_date).toBe('2026-12-04');
    expect(afterState.logs[0]?.note).toBe('fresh epoch 3 log');
    expect(broadcasts[broadcasts.length - 1]).toBe('bootstrap');
  });
});
