import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { AppSettingsSchema, buildStarterPack } from '@/domain';
import { OutboxEngine, type BootstrapPayload } from '@/client/sync/outbox-engine';
import { runChunkedBackupImport } from '@/client/sync/import-runner';

function makeBootstrapPayload(
  epoch: number,
  dailyLogs: BootstrapPayload['daily_logs'],
): BootstrapPayload {
  const pack = buildStarterPack('2026-11-01');
  return {
    server_now: '2026-11-20T12:00:00.000Z',
    app_version: '2.1.6',
    web_push_configured: false,
    user: {
      id: '11111111-1111-4111-8111-111111111111',
      username: 'ahmed',
      display_name: 'أحمد',
      is_owner: true,
      has_password: true,
      google_linked: false,
      google_email: null,
    },
    ntfy_configured: false,
    settings: AppSettingsSchema.parse({
      id: 1,
      last_pruned_date: '2026-11-20',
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
      backup_reminder_enabled: false,
      onboarding_completed: true,
      workspace_epoch: epoch,
    }),
    periods: pack.periods,
    actions: pack.actions,
    target_versions: pack.targetVersions,
    daily_logs: dailyLogs,
  };
}

describe('v2.1.6 Client Sync & Import Hardening', () => {
  it('mergeBootstrapIntoIdb rejects delta payloads on workspace_epoch change even when outbox is empty so zombie logs cannot survive', async () => {
    const dbName = `mohasba-v216-delta-epoch-${crypto.randomUUID()}`;
    const engine = new OutboxEngine({ dbName });
    const pack = buildStarterPack('2026-11-01');
    const actionId = pack.actions[0]!.id;

    // 1. Seed epoch=1 with a real log
    const initialMerge = await engine.mergeBootstrapIntoIdb(
      makeBootstrapPayload(1, [
        {
          action_id: actionId,
          log_date: '2026-11-18',
          availability_override: null,
          status: 'DONE',
          percent_value: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
          target_version_id: null,
          note: 'old-epoch-log',
          note_updated_at: null,
          row_version: 1,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: '2026-11-18T10:00:00.000Z',
        },
      ]),
      { isDelta: false },
    );
    expect(initialMerge.applied).toBe(true);

    // 2. Simulate delta bootstrap arriving after another device reset to epoch=2
    //    while local outbox is empty (e.g. user undid their pending edit mid-flight)
    const deltaMerge = await engine.mergeBootstrapIntoIdb(
      makeBootstrapPayload(2, []),
      { isDelta: true },
    );
    expect(deltaMerge.applied).toBe(false);
    expect(deltaMerge.reason).toBe('epoch_requires_full_bootstrap');

    // Local epoch must NOT advance to 2 prematurely
    const midState = await engine.readHydrationState();
    expect(midState.workspaceEpoch).toBe(1);
    expect(midState.logs.length).toBe(1);

    // 3. Full bootstrap upgrade (isDelta: false) clears zombie logs and advances epoch to 2
    const fullMerge = await engine.mergeBootstrapIntoIdb(
      makeBootstrapPayload(2, []),
      { isDelta: false },
    );
    expect(fullMerge.applied).toBe(true);

    const finalState = await engine.readHydrationState();
    expect(finalState.workspaceEpoch).toBe(2);
    expect(finalState.logs.length).toBe(0);
  });

  it('runChunkedBackupImport splits large target_versions out of Chunk 1, merges target_id_remap, and bumps workspace_epoch only on the final chunk', async () => {
    const pack = buildStarterPack('2026-11-01');
    const actionId = pack.actions[0]!.id;
    const manyTargets = Array.from({ length: 600 }, (_, i) => ({
      id: `44444444-4444-4444-8444-${String(i + 1).padStart(12, '0')}`,
      action_id: actionId,
      effective_from: `2025-01-${String((i % 28) + 1).padStart(2, '0')}`,
      target_label: `هدف يومي رقم ${i + 1} بتفاصيل عربية كاملة`,
      target_value: i + 1,
      target_unit: 'صفحة',
      direction: 'level_up' as const,
    }));

    const sentChunks: Array<{
      payload: Record<string, unknown>;
      bumpWorkspaceEpoch?: boolean;
    }> = [];

    const res = await runChunkedBackupImport({
      snapshot: {
        schema_version: 1,
        settings: makeBootstrapPayload(1, []).settings,
        periods: pack.periods,
        actions: pack.actions,
        target_versions: manyTargets,
        daily_logs: [
          {
            action_id: actionId,
            log_date: '2026-11-18',
            availability_override: null,
            status: 'DONE',
            percent_value: null,
            qadaa_resolved_at: null,
            qadaa_dismissed_at: null,
            target_version_id: manyTargets[0]!.id,
            note: null,
            note_updated_at: null,
            row_version: 1,
            last_mutation_id: null,
            last_device_id: null,
            client_updated_at: '2026-11-18T10:00:00.000Z',
          },
        ],
      },
      importBackupChunk: async (payload, options) => {
        sentChunks.push({
          payload,
          bumpWorkspaceEpoch: options?.bumpWorkspaceEpoch,
        });
        const tvs = Array.isArray(payload.target_versions)
          ? (payload.target_versions as Array<{ id: string }>)
          : [];
        const remap: Record<string, string> = {};
        if (tvs.length > 0) {
          remap[tvs[0]!.id] = `99999999-9999-4999-8999-${String(sentChunks.length).padStart(12, '0')}`;
        }
        return {
          ok: true,
          data: {
            ok: true,
            remap_mode: 'deterministic_user_scope',
            target_id_remap: remap,
            workspace_epoch: options?.bumpWorkspaceEpoch ? 2 : 1,
          },
        };
      },
    });

    expect(res.ok).toBe(true);
    // Chunk 1 has settings + periods + actions and NO target_versions / NO daily_logs
    expect(sentChunks[0]?.payload.settings).toBeDefined();
    expect(sentChunks[0]?.payload.target_versions).toBeUndefined();
    expect(sentChunks[0]?.payload.daily_logs).toBeUndefined();
    expect(sentChunks[0]?.bumpWorkspaceEpoch).toBe(false);

    // Next 3 chunks carry 600 target_versions (250 + 250 + 100) with remap_mode
    const tvChunks = sentChunks.filter((c) => Array.isArray(c.payload.target_versions));
    expect(tvChunks.length).toBe(3);
    for (const c of tvChunks) {
      expect(c.payload.remap_mode).toBe('deterministic_user_scope');
      expect(c.bumpWorkspaceEpoch).toBe(false);
    }

    // Final chunk carries daily_logs + merged target_id_remap from all 3 target_versions chunks + bumpWorkspaceEpoch=true
    const lastChunk = sentChunks[sentChunks.length - 1]!;
    expect(Array.isArray(lastChunk.payload.daily_logs)).toBe(true);
    expect(lastChunk.payload.remap_mode).toBe('deterministic_user_scope');
    expect(
      Object.keys((lastChunk.payload.target_id_remap ?? {}) as Record<string, string>)
        .length,
    ).toBe(3);
    expect(lastChunk.bumpWorkspaceEpoch).toBe(true);
  });
});
