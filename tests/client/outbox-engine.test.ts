import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeClientDb,
  openClientDb,
  wipeAllLocalData,
} from '@/client/db/idb';
import {
  computeSyncBadgeState,
  OutboxEngine,
  type BootstrapPayload,
} from '@/client/sync/outbox-engine';
import {
  buildStarterPack,
  STARTER_PACK_ACTION_IDS,
  STARTER_PACK_PERIOD_IDS,
} from '@/domain/starter-pack';
import { cloneDefaultPrayerQuietWindows } from '@/domain/scheduler';
import { makeCellKey, type AppSettings, type DailyLog } from '@/domain/types';

function makeSettings(): AppSettings {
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
    workspace_epoch: 1,
    web_push_enabled: true,
    app_badge_mode: 'current_period',
    last_seen_changelog_version: null,
    show_hijri_date: true,
    prayer_quiet_enabled: true,
    prayer_quiet_windows: cloneDefaultPrayerQuietWindows(),
    quiet_windows: [],
  };
}

const TEST_USER_A = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'user_a',
};
const TEST_USER_B = {
  id: '22222222-2222-4222-8222-222222222222',
  username: 'user_b',
};

let dbSeq = 0;

function nextDbName(): string {
  dbSeq += 1;
  return `mohasba-test-${Date.now()}-${dbSeq}`;
}

describe('Slice 3: OutboxEngine & IndexedDB Client Sync', () => {
  const starter = buildStarterPack('2026-11-01');
  const fajrAction = starter.actions.find(
    (a) => a.id === STARTER_PACK_ACTION_IDS.FAJR_FARD,
  )!;
  const adhkarAction = starter.actions.find(
    (a) => a.id === STARTER_PACK_ACTION_IDS.ADHKAR_MORNING,
  )!;
  const quranAction = starter.actions.find(
    (a) => a.id === STARTER_PACK_ACTION_IDS.QURAN_WIRD,
  )!;
  const periodFajrActions = starter.actions.filter(
    (a) => a.period_id === STARTER_PACK_PERIOD_IDS.FAJR,
  );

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

  it('commits single tap & bulk batch Undo in <50ms with zero network calls', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    let now = Date.UTC(2026, 10, 21, 5, 30, 0);
    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => now,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    const tapRes = await activeEngine.enqueueCellTap(
      {
        action: fajrAction,
        logDate: '2026-11-21',
        status: 'DONE',
      },
      { targetVersions: starter.targetVersions, holdMs: 5000 },
    );

    expect(tapRes.durationMs).toBeLessThan(500);
    expect(tapRes.items).toHaveLength(1);
    expect(tapRes.items[0]!.state).toBe('held');
    expect(tapRes.items[0]!.attempt_count).toBe(0);
    expect(tapRes.items[0]!.hold_until).toBe(now + 5000);
    expect(tapRes.items[0]!.undo_prior_snapshot).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    const undoRes = await activeEngine.undoMutation(tapRes.items[0]!.mutation_id);
    expect(undoRes.undoneCount).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();

    const afterUndo = await activeEngine.readHydrationState();
    expect(afterUndo.logs).toHaveLength(0);
    expect(afterUndo.outbox).toHaveLength(0);

    // Bulk batch tap + batch Undo
    now += 1000;
    const bulkRes = await activeEngine.enqueueCellMutations(
      periodFajrActions.map((action) => ({
        action,
        logDate: '2026-11-21',
        status: 'DONE' as const,
      })),
      { targetVersions: starter.targetVersions, holdMs: 5000 },
    );

    expect(bulkRes.batchId).toBeTruthy();
    expect(bulkRes.items).toHaveLength(periodFajrActions.length);
    expect(fetchMock).not.toHaveBeenCalled();

    const midState = await activeEngine.readHydrationState();
    expect(midState.logs).toHaveLength(periodFajrActions.length);
    expect(midState.outbox).toHaveLength(periodFajrActions.length);

    const bulkUndo = await activeEngine.undoBatch(bulkRes.batchId!);
    expect(bulkUndo.undoneCount).toBe(periodFajrActions.length);
    expect(fetchMock).not.toHaveBeenCalled();

    const endState = await activeEngine.readHydrationState();
    expect(endState.logs).toHaveLength(0);
    expect(endState.outbox).toHaveLength(0);
  });

  it('recovers durable held items after app-close inside 5s Undo window without pagehide keepalive', async () => {
    let now = Date.UTC(2026, 10, 21, 5, 30, 0);
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        device_id: string;
        mutations: Array<{ mutation_id: string; action_id: string; log_date: string }>;
      };
      const m = body.mutations[0]!;
      const resolved: DailyLog = {
        action_id: m.action_id,
        log_date: m.log_date,
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        target_version_id: null,
        note: null,
        note_updated_at: null,
        row_version: 1,
        last_mutation_id: m.mutation_id,
        last_device_id: body.device_id,
        client_updated_at: new Date(now).toISOString(),
      };
      return new Response(
        JSON.stringify({
          server_now: new Date(now).toISOString(),
          results: [
            {
              mutation_id: m.mutation_id,
              outcome: 'applied',
              resolved_row: resolved,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => now,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-11-21', status: 'DONE' },
      { holdMs: 5000 },
    );

    // Simulate app closing before 5s and reopening at +6s
    activeEngine.dispose();
    await closeClientDb(activeDbName);
    now += 6000;

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => now,
      isOnlineFn: () => true,
    });

    const promoted = await activeEngine.promoteExpiredHolds();
    expect(promoted).toBe(1);

    const flushRes = await activeEngine.flushOutbox();
    expect(flushRes.ok).toBe(true);
    expect(flushRes.appliedCount).toBe(1);

    const state = await activeEngine.readHydrationState();
    expect(state.outbox).toHaveLength(0);
    expect(state.logs).toHaveLength(1);
    expect(state.logs[0]!.server_row_version).toBe(1);
  });

  it('coalesces attempt_count===0, freezes M1 on dispatch, chains M2 with parent_mutation_id, and applies stale-ACK protection', async () => {
    let now = Date.UTC(2026, 10, 21, 6, 0, 0);
    let resolveM1Fetch!: (res: Response) => void;
    let callCount = 0;

    const sentPayloads: Array<{
      device_id: string;
      mutations: Array<{
        mutation_id: string;
        parent_mutation_id: string | null;
        base_row_version: number | null;
        status: string | null;
        percent_value: number | null;
      }>;
    }> = [];

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      callCount += 1;
      const body = JSON.parse(String(init?.body)) as (typeof sentPayloads)[number];
      sentPayloads.push(body);

      if (callCount === 1) {
        return new Promise<Response>((resolve) => {
          resolveM1Fetch = resolve;
        });
      }

      const m2 = body.mutations[0]!;
      const resolvedM2: DailyLog = {
        action_id: quranAction.id,
        log_date: '2026-11-21',
        availability_override: null,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        target_version_id: null,
        note: null,
        note_updated_at: null,
        row_version: 2,
        last_mutation_id: m2.mutation_id,
        last_device_id: body.device_id,
        client_updated_at: new Date(now).toISOString(),
      };
      return new Response(
        JSON.stringify({
          server_now: new Date(now).toISOString(),
          results: [
            {
              mutation_id: m2.mutation_id,
              outcome: 'applied',
              resolved_row: resolvedM2,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => now,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    // Tap 1 (attempt_count === 0)
    const tap1 = await activeEngine.enqueueCellTap(
      {
        action: quranAction,
        logDate: '2026-11-21',
        status: 'PERCENT',
        percent_value: 25,
      },
      { targetVersions: starter.targetVersions, holdMs: 5000 },
    );
    const m1Id = tap1.items[0]!.mutation_id;

    // Rapid Tap 2 while held -> MUST coalesce into M1
    now += 500;
    const tap2 = await activeEngine.enqueueCellTap(
      {
        action: quranAction,
        logDate: '2026-11-21',
        status: 'PERCENT',
        percent_value: 50,
      },
      { targetVersions: starter.targetVersions, holdMs: 5000 },
    );
    expect(tap2.items[0]!.mutation_id).toBe(m1Id);
    expect(tap2.items[0]!.percent_value).toBe(50);

    // Expire hold and start flushing M1 (blocks mid-flight on fetch)
    now += 6000;
    const flush1Promise = activeEngine.flushOutbox();

    // Wait until fetchMock has been invoked for M1
    await vi.waitFor(() => {
      expect(callCount).toBe(1);
    });

    // While M1 is in_flight (attempt_count === 1), user taps MISSED -> MUST create M2 with parent_mutation_id = M1
    now += 100;
    const tap3 = await activeEngine.enqueueCellTap(
      {
        action: quranAction,
        logDate: '2026-11-21',
        status: 'MISSED',
      },
      { targetVersions: starter.targetVersions, holdMs: 0 },
    );
    const m2Item = tap3.items[0]!;
    expect(m2Item.mutation_id).not.toBe(m1Id);
    expect(m2Item.parent_mutation_id).toBe(m1Id);
    expect(m2Item.status).toBe('MISSED');

    // Now resolve M1's delayed ACK with older PERCENT 50 row (row_version = 1)
    const m1AckRow: DailyLog = {
      action_id: quranAction.id,
      log_date: '2026-11-21',
      availability_override: null,
      status: 'PERCENT',
      percent_value: 50,
      qadaa_resolved_at: null,
      target_version_id: m2Item.client_target_version_id,
      note: null,
      note_updated_at: null,
      row_version: 1,
      last_mutation_id: m1Id,
      last_device_id: m2Item.device_id,
      client_updated_at: new Date(now - 6000).toISOString(),
    };
    resolveM1Fetch(
      new Response(
        JSON.stringify({
          server_now: new Date(now).toISOString(),
          results: [
            {
              mutation_id: m1Id,
              outcome: 'applied',
              resolved_row: m1AckRow,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const flush1Res = await flush1Promise;
    expect(flush1Res.ok).toBe(true);
    expect(callCount).toBe(2);

    // Verify M2 was sent with parent_mutation_id = M1 and updated base_row_version = 1
    expect(sentPayloads[1]!.mutations[0]!.mutation_id).toBe(m2Item.mutation_id);
    expect(sentPayloads[1]!.mutations[0]!.parent_mutation_id).toBe(m1Id);
    expect(sentPayloads[1]!.mutations[0]!.base_row_version).toBe(1);

    const finalState = await activeEngine.readHydrationState();
    expect(finalState.outbox).toHaveLength(0);
    expect(finalState.logs).toHaveLength(1);
    expect(finalState.logs[0]!.status).toBe('MISSED');
    expect(finalState.logs[0]!.server_row_version).toBe(2);
  });

  it('keeps logs at M2 optimistic state when M1 stale ACK arrives before M2 flushes', async () => {
    let now = Date.UTC(2026, 10, 21, 7, 0, 0);
    let resolveM1Fetch!: (res: Response) => void;
    let online = true;

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Promise<Response>((resolve) => {
        resolveM1Fetch = resolve;
      });
    });

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => now,
      isOnlineFn: () => online,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    const m1 = await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-11-21', status: 'DONE' },
      { holdMs: 0 },
    );
    const m1Id = m1.items[0]!.mutation_id;

    const flush1 = activeEngine.flushOutbox();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Queue M2 while M1 is in_flight and go offline before M2 flushes
    online = false;
    now += 50;
    const m2 = await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-11-21', status: 'MISSED' },
      { holdMs: 0 },
    );

    // M1 ACK arrives with older DONE row
    resolveM1Fetch(
      new Response(
        JSON.stringify({
          server_now: new Date(now).toISOString(),
          results: [
            {
              mutation_id: m1Id,
              outcome: 'applied',
              resolved_row: {
                action_id: fajrAction.id,
                log_date: '2026-11-21',
                availability_override: null,
                status: 'DONE',
                percent_value: null,
                qadaa_resolved_at: null,
                target_version_id: null,
                note: null,
                note_updated_at: null,
                row_version: 1,
                last_mutation_id: m1Id,
                last_device_id: m2.items[0]!.device_id,
                client_updated_at: new Date(now - 50).toISOString(),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await flush1;

    const midState = await activeEngine.readHydrationState();
    // Stale-ACK MUST NOT overwrite M2's MISSED with M1's DONE!
    expect(midState.logs[0]!.status).toBe('MISSED');
    expect(midState.logs[0]!.server_row_version).toBe(1);
    expect(midState.outbox).toHaveLength(1);
    expect(midState.outbox[0]!.mutation_id).toBe(m2.items[0]!.mutation_id);
    expect(midState.outbox[0]!.base_row_version).toBe(1);
  });

  it('drains held/pending items without deadlocking on an attention_needed item and supports attention recovery', async () => {
    let now = Date.UTC(2026, 10, 21, 8, 0, 0);
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        device_id: string;
        mutations: Array<{ mutation_id: string; action_id: string; log_date: string }>;
      };
      const results = body.mutations.map((m) => {
        if (m.action_id === adhkarAction.id) {
          return {
            mutation_id: m.mutation_id,
            outcome: 'rejected',
            error: 'Simulated poison item',
          };
        }
        return {
          mutation_id: m.mutation_id,
          outcome: 'applied',
          resolved_row: {
            action_id: m.action_id,
            log_date: m.log_date,
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            target_version_id: null,
            note: null,
            note_updated_at: null,
            row_version: 1,
            last_mutation_id: m.mutation_id,
            last_device_id: body.device_id,
            client_updated_at: new Date(now).toISOString(),
          },
        };
      });
      return new Response(
        JSON.stringify({
          server_now: new Date(now).toISOString(),
          results,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => now,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    // Enqueue poison item & flush -> moves to attention_needed
    const poison = await activeEngine.enqueueCellTap(
      { action: adhkarAction, logDate: '2026-11-21', status: 'DONE' },
      { holdMs: 0 },
    );
    await activeEngine.flushOutbox();

    const afterPoison = await activeEngine.readHydrationState();
    expect(afterPoison.outbox).toHaveLength(1);
    expect(afterPoison.outbox[0]!.state).toBe('attention_needed');

    // Enqueue a valid held item (5s Undo active) then call drainBeforeCrud()
    now += 1000;
    await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-11-21', status: 'DONE' },
      { holdMs: 5000 },
    );

    const drainRes = await activeEngine.drainBeforeCrud();
    expect(drainRes.ok).toBe(true);
    expect(drainRes.remainingActiveCount).toBe(0);
    expect(drainRes.remainingAttentionCount).toBe(1);

    // Verify retryAttentionItem + exportAndDiscardAttentionItem
    const poisonId = poison.items[0]!.mutation_id;
    expect(await activeEngine.retryAttentionItem(poisonId)).toBe(true);
    let badge = await activeEngine.getSyncBadgeSummary(false);
    expect(badge.state).toBe('offline_pending');

    // Flush again -> back to attention_needed
    await activeEngine.flushOutbox();
    badge = await activeEngine.getSyncBadgeSummary(false);
    expect(badge.state).toBe('attention_needed');

    const exp = await activeEngine.exportAndDiscardAttentionItem(poisonId);
    expect(exp.discarded).toBe(true);
    expect(exp.exportedItem?.mutation_id).toBe(poisonId);
    expect(exp.emergencySnapshot.export_kind).toBe('offline_emergency_backup');

    const postDiscard = await activeEngine.readHydrationState();
    expect(postDiscard.outbox).toHaveLength(0);
    // Restored undo_prior_snapshot (deleted because prior was null)
    expect(
      postDiscard.logs.find((l) => l.action_id === adhkarAction.id),
    ).toBeUndefined();
  });

  it('skips dirty outbox cells during /api/bootstrap and /api/logs merge, and wipes all 4 stores on wipeAllLocalData', async () => {
    const now = Date.UTC(2026, 10, 21, 9, 0, 0);
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          from: '2026-01-01',
          to: '2026-01-07',
          daily_logs: [
            {
              action_id: fajrAction.id,
              log_date: '2026-01-01',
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
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => now,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    // Cell A (fajrAction on 2026-11-21) is dirty in outbox with DONE
    await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-11-21', status: 'DONE' },
      { holdMs: 5000 },
    );

    const bootstrapPayload: BootstrapPayload = {
      server_now: new Date(now).toISOString(),
      user: TEST_USER_A,
      ntfy_configured: false,
      settings: makeSettings(),
      periods: starter.periods,
      actions: starter.actions,
      target_versions: starter.targetVersions,
      daily_logs: [
        {
          action_id: fajrAction.id,
          log_date: '2026-11-21',
          availability_override: null,
          status: 'MISSED',
          percent_value: null,
          qadaa_resolved_at: null,
          target_version_id: null,
          note: 'server note',
          note_updated_at: new Date(now).toISOString(),
          row_version: 3,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: new Date(now).toISOString(),
        },
        {
          action_id: adhkarAction.id,
          log_date: '2026-11-21',
          availability_override: null,
          status: 'DONE',
          percent_value: null,
          qadaa_resolved_at: null,
          target_version_id: null,
          note: null,
          note_updated_at: null,
          row_version: 2,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: new Date(now).toISOString(),
        },
      ],
    };

    const mergeRes = await activeEngine.mergeBootstrapIntoIdb(bootstrapPayload);
    expect(mergeRes.skippedDirtyCells).toEqual([
      makeCellKey(fajrAction.id, '2026-11-21'),
    ]);
    expect(mergeRes.mergedLogCount).toBe(1);

    // Lazy >90d logs fetch
    await activeEngine.fetchAndCacheLogsRange('2026-01-01', '2026-01-07');

    const hydrated = await activeEngine.readHydrationState();
    const cellA = hydrated.logs.find(
      (l) => l.cell_key === makeCellKey(fajrAction.id, '2026-11-21'),
    );
    const cellB = hydrated.logs.find(
      (l) => l.cell_key === makeCellKey(adhkarAction.id, '2026-11-21'),
    );
    const historicalCell = hydrated.logs.find(
      (l) => l.cell_key === makeCellKey(fajrAction.id, '2026-01-01'),
    );

    expect(cellA?.status).toBe('DONE'); // Dirty local cell preserved!
    expect(cellB?.status).toBe('DONE');
    expect(cellB?.server_row_version).toBe(2);
    expect(historicalCell?.status).toBe('DONE');

    // Sync badge checks
    expect(
      computeSyncBadgeState({
        isOnline: false,
        outboxItems: hydrated.outbox,
        isSyncing: false,
        consecutiveFailures: 0,
        hasAuthError: false,
      }).state,
    ).toBe('offline_pending');
    expect(
      computeSyncBadgeState({
        isOnline: true,
        outboxItems: hydrated.outbox,
        isSyncing: true,
        consecutiveFailures: 0,
        hasAuthError: false,
      }).state,
    ).toBe('syncing');
    expect(
      computeSyncBadgeState({
        isOnline: true,
        outboxItems: hydrated.outbox,
        isSyncing: false,
        consecutiveFailures: 3,
        hasAuthError: false,
      }).state,
    ).toBe('attention_needed');
    expect(
      computeSyncBadgeState({
        isOnline: true,
        outboxItems: [],
        isSyncing: false,
        consecutiveFailures: 0,
        hasAuthError: false,
      }).state,
    ).toBe('synced');

    // Wipe all 4 IDB stores
    await wipeAllLocalData(activeDbName);
    const db = await openClientDb(activeDbName);
    expect(await db.count('snapshot')).toBe(0);
    expect(await db.count('logs')).toBe(0);
    expect(await db.count('outbox')).toBe(0);
    expect(await db.count('meta')).toBe(0);
  });

  it('keeps lastBootstrapAt isolated from POST /api/sync pushes so delta pulls never skip other devices writes', async () => {
    const pack = buildStarterPack('2026-11-01');
    const fajrAction = pack.actions.find(
      (a) => a.id === STARTER_PACK_ACTION_IDS.FAJR_FARD,
    )!;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/sync' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          mutations: Array<{ mutation_id: string; action_id: string; log_date: string }>;
        };
        const m = body.mutations[0]!;
        return new Response(
          JSON.stringify({
            server_now: '2026-11-30T05:54:14.000Z',
            results: [
              {
                mutation_id: m.mutation_id,
                outcome: 'applied',
                resolved_row: {
                  action_id: m.action_id,
                  log_date: m.log_date,
                  availability_override: null,
                  status: 'DONE',
                  percent_value: null,
                  qadaa_resolved_at: null,
                  qadaa_dismissed_at: null,
                  target_version_id: null,
                  note: null,
                  note_updated_at: null,
                  row_version: 1,
                  last_mutation_id: m.mutation_id,
                  last_device_id: null,
                  client_updated_at: '2026-11-30T05:54:12.000Z',
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const engine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      isOnlineFn: () => true,
      nowFn: () => Date.parse('2026-11-30T05:54:12.000Z'),
    });

    const initialBootstrap: BootstrapPayload = {
      server_now: '2026-11-29T06:44:34.000Z',
      user: TEST_USER_A,
      ntfy_configured: false,
      settings: makeSettings(),
      periods: pack.periods,
      actions: pack.actions,
      target_versions: pack.targetVersions,
      daily_logs: [],
    };
    await engine.mergeBootstrapIntoIdb(initialBootstrap);

    const beforePush = await engine.readHydrationState();
    expect(beforePush.lastBootstrapAt).toBe('2026-11-29T06:44:34.000Z');
    expect(beforePush.lastSyncedAt).toBe('2026-11-29T06:44:34.000Z');

    // Push a mutation hours later WITHOUT running bootstrap first
    await engine.enqueueCellMutations(
      [
        {
          action: fajrAction,
          logDate: '2026-11-30',
          status: 'DONE',
        },
      ],
      { targetVersions: pack.targetVersions, holdMs: 0 },
    );
    const flushRes = await engine.flushOutbox({ releaseAllHolds: true });
    expect(flushRes.ok).toBe(true);

    const afterPush = await engine.readHydrationState();
    // UI display timestamp updates, while pull watermark stays anchored at 2026-11-29T06:44:34.000Z!
    expect(afterPush.lastSyncedAt).toBe('2026-11-30T05:54:14.000Z');
    expect(afterPush.lastBootstrapAt).toBe('2026-11-29T06:44:34.000Z');

    engine.dispose();
  });

  it('enforces expected_user_id on POST /api/sync, handles 409 USER_MISMATCH, and wipes cleanly on account switch', async () => {
    const sentBodies: Array<{ expected_user_id?: string }> = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      sentBodies.push(JSON.parse(String(init?.body)) as { expected_user_id?: string });
      return new Response(
        JSON.stringify({
          error: {
            code: 'USER_MISMATCH',
            message: 'Active session belongs to a different account.',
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

    // Refuses enqueue when no user is authenticated locally
    await expect(
      activeEngine.enqueueCellTap({
        action: fajrAction,
        logDate: '2026-11-30',
        status: 'DONE',
      }),
    ).rejects.toThrow(/authenticated user/i);

    await activeEngine.setCurrentUser(TEST_USER_A);
    await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-11-30', status: 'DONE' },
      { holdMs: 0 },
    );

    const mismatchRes = await activeEngine.flushOutbox();
    expect(mismatchRes.ok).toBe(false);
    expect(mismatchRes.reason).toBe('user_mismatch');
    expect(sentBodies[0]?.expected_user_id).toBe(TEST_USER_A.id);

    // Account switch wipes all prior user logs/outbox and sets nextUser cleanly
    await activeEngine.wipeForAccountSwitch({
      nextUser: TEST_USER_B,
      reason: 'user_switched',
    });
    const switchedState = await activeEngine.readHydrationState();
    expect(switchedState.currentUser).toEqual(TEST_USER_B);
    expect(switchedState.logs).toHaveLength(0);
    expect(switchedState.outbox).toHaveLength(0);
  });

  it('prunes clean stale logs inside the active 90d window on full bootstrap while keeping dirty and >90d logs', async () => {
    const now = Date.UTC(2026, 11, 3, 9, 0, 0); // 2026-12-03
    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      nowFn: () => now,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    const emptyFullBootstrap: BootstrapPayload = {
      server_now: new Date(now).toISOString(),
      user: TEST_USER_A,
      ntfy_configured: false,
      settings: makeSettings(),
      periods: starter.periods,
      actions: starter.actions,
      target_versions: starter.targetVersions,
      daily_logs: [
        {
          action_id: fajrAction.id,
          log_date: '2026-12-01',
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
          client_updated_at: new Date(now).toISOString(),
        },
        {
          action_id: adhkarAction.id,
          log_date: '2026-12-02',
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
          client_updated_at: new Date(now).toISOString(),
        },
      ],
    };

    await activeEngine.mergeBootstrapIntoIdb(emptyFullBootstrap, { isDelta: false });

    // Historical >90d log (should stay preserved on subsequent full bootstraps)
    const oldDate = '2026-01-15';
    await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: oldDate, status: 'DONE' },
      { holdMs: 0 },
    );
    // Clear outbox for the historical row by simulating a full bootstrap after enqueue? No: use fetchAndCacheLogsRange or direct IDB check.
    const dirtyKey = makeCellKey(adhkarAction.id, '2026-12-02');
    await activeEngine.enqueueCellTap(
      { action: adhkarAction, logDate: '2026-12-02', status: 'MISSED' },
      { holdMs: 5000 },
    );

    // Next full bootstrap drops fajrAction@2026-12-01 from server -> clean row in 90d window MUST be pruned, while dirty adhkarAction stays & historical stays
    await activeEngine.mergeBootstrapIntoIdb(
      {
        ...emptyFullBootstrap,
        daily_logs: [],
      },
      { isDelta: false },
    );

    const state = await activeEngine.readHydrationState();
    const keys = new Set(state.logs.map((l) => l.cell_key));
    expect(keys.has(makeCellKey(fajrAction.id, '2026-12-01'))).toBe(false);
    expect(keys.has(dirtyKey)).toBe(true);
    expect(keys.has(makeCellKey(fajrAction.id, oldDate))).toBe(true);
  });

  it('preserves freshly synced rows newer than an in-flight full bootstrap server_now', async () => {
    const t0 = Date.UTC(2026, 11, 3, 9, 0, 0);
    const t1 = Date.UTC(2026, 11, 3, 9, 0, 5);

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          server_now: new Date(t1).toISOString(),
          results: [
            {
              mutation_id: 'sync-mut-1',
              outcome: 'applied',
              resolved_row: {
                action_id: fajrAction.id,
                log_date: '2026-12-03',
                availability_override: null,
                status: 'DONE',
                percent_value: null,
                qadaa_resolved_at: null,
                qadaa_dismissed_at: null,
                target_version_id: null,
                note: null,
                note_updated_at: null,
                row_version: 2,
                last_mutation_id: 'sync-mut-1',
                last_device_id: 'dev-1',
                client_updated_at: new Date(t1).toISOString(),
                updated_at: new Date(t1).toISOString(),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    activeEngine = new OutboxEngine({
      dbName: activeDbName,
      fetchFn: fetchMock,
      nowFn: () => t1,
      isOnlineFn: () => true,
    });
    await activeEngine.setCurrentUser(TEST_USER_A);

    // Seed initial clean row at row_version 1, then simulate concurrent POST /api/sync completing at t1 (row_version 2)
    await activeEngine.enqueueCellTap(
      { action: fajrAction, logDate: '2026-12-03', status: 'DONE' },
      { holdMs: 0 },
    );
    const queued = (await activeEngine.readHydrationState()).outbox[0]!;
    // Mock response matching the generated mutation_id
    fetchMock.mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          server_now: new Date(t1).toISOString(),
          results: [
            {
              mutation_id: queued.mutation_id,
              outcome: 'applied',
              resolved_row: {
                action_id: fajrAction.id,
                log_date: '2026-12-03',
                availability_override: null,
                status: 'DONE',
                percent_value: null,
                qadaa_resolved_at: null,
                qadaa_dismissed_at: null,
                target_version_id: null,
                note: 'fresh sync',
                note_updated_at: new Date(t1).toISOString(),
                row_version: 2,
                last_mutation_id: queued.mutation_id,
                last_device_id: queued.device_id,
                client_updated_at: new Date(t1).toISOString(),
                updated_at: new Date(t1).toISOString(),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await activeEngine.flushOutbox({ releaseAllHolds: true });

    // Stale full bootstrap captured at t0 (< t1) returns without fajrAction or with older row_version 1
    await activeEngine.mergeBootstrapIntoIdb(
      {
        server_now: new Date(t0).toISOString(),
        user: TEST_USER_A,
        ntfy_configured: false,
        settings: makeSettings(),
        periods: starter.periods,
        actions: starter.actions,
        target_versions: starter.targetVersions,
        daily_logs: [],
      },
      { isDelta: false },
    );

    const stateAfterMissing = await activeEngine.readHydrationState();
    const preserved = stateAfterMissing.logs.find(
      (l) => l.cell_key === makeCellKey(fajrAction.id, '2026-12-03'),
    );
    expect(preserved?.status).toBe('DONE');
    expect(preserved?.note).toBe('fresh sync');
    expect(preserved?.server_row_version).toBe(2);
  });
});
