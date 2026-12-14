import { describe, expect, it, vi } from 'vitest';
import { apiFetchJson } from '@/client/api/http-client';
import {
  cloneDefaultPrayerQuietWindows,
  isPeriodReminderDue,
  isWithinDispatchWindow,
  resolveNightlyDigestWindow,
  resolvePeriodReminderTriggerInstant,
  type AppSettings,
  type Period,
} from '@/domain';
import { streamDailyLogsKeyset } from '@/server/db/pagination';
import { buildStreamingExportStream } from '@/server/services/export-import-service';

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    id: 1,
    rollover_mode: 'FAJR',
    iana_timezone: 'Africa/Cairo',
    city_name: 'القاهرة',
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
    ntfy_master_enabled: true,
    quiet_start_hhmm: '23:00',
    quiet_end_hhmm: '03:30',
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
    app_badge_mode: 'off',
    last_seen_changelog_version: null,
    show_hijri_date: true,
    prayer_quiet_enabled: true,
    prayer_quiet_windows: cloneDefaultPrayerQuietWindows(),
    quiet_windows: [],
    updated_at: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

function makePeriod(overrides: Partial<Period> = {}): Period {
  return {
    id: '00000000-0000-4000-8000-000000000010',
    title: 'الفجر',
    side: 'TIME_BOUND',
    sort_order: 1,
    start_anchor: 'FAJR',
    start_offset_min: 0,
    start_fixed_hhmm: null,
    end_anchor: 'SUNRISE',
    end_offset_min: 0,
    end_fixed_hhmm: null,
    ntfy_enabled: true,
    ntfy_mode: 'pre_expiry',
    ntfy_offset_min: 15,
    active_from: '2026-11-01',
    archived_at: null,
    created_at: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('Batch C: Domain reminders portability + keyset streaming export', () => {
  it('computes pre_expiry and post_start reminder triggers purely in domain', () => {
    const startInstant = Date.parse('2026-11-28T03:00:00.000Z');
    const endInstant = Date.parse('2026-11-28T04:30:00.000Z');

    const preWindow = {
      startInstant,
      endInstant,
      period: makePeriod({ ntfy_mode: 'pre_expiry', ntfy_offset_min: 15 }),
    };
    expect(resolvePeriodReminderTriggerInstant(preWindow)).toBe(
      endInstant - 15 * 60_000,
    );
    expect(isPeriodReminderDue(preWindow, endInstant - 16 * 60_000)).toBe(false);
    expect(isPeriodReminderDue(preWindow, endInstant - 15 * 60_000)).toBe(true);
    expect(isPeriodReminderDue(preWindow, endInstant)).toBe(false);

    const postWindow = {
      startInstant,
      endInstant,
      period: makePeriod({ ntfy_mode: 'post_start', ntfy_offset_min: 10 }),
    };
    expect(resolvePeriodReminderTriggerInstant(postWindow)).toBe(
      startInstant + 10 * 60_000,
    );
    expect(isPeriodReminderDue(postWindow, startInstant + 10 * 60_000)).toBe(true);

    const disabledWindow = {
      startInstant,
      endInstant,
      period: makePeriod({ ntfy_enabled: false }),
    };
    expect(resolvePeriodReminderTriggerInstant(disabledWindow)).toBeNull();
    expect(isPeriodReminderDue(disabledWindow, startInstant + 20 * 60_000)).toBe(
      false,
    );
  });

  it('resolves nightly digest window cleanly across post-midnight FAJR rollover', () => {
    const settings = makeSettings({
      rollover_mode: 'FAJR',
      digest_enabled: true,
      digest_hhmm: '01:00',
    });
    const win = resolveNightlyDigestWindow('2026-11-28', settings);
    expect(win).not.toBeNull();
    expect(win!.digestInstant).toBeLessThan(win!.dayEndInstant);
    expect(
      isWithinDispatchWindow(
        win!.digestInstant + 60_000,
        win!.digestInstant,
        win!.dayEndInstant,
      ),
    ).toBe(true);
    expect(
      resolveNightlyDigestWindow(
        '2026-11-28',
        makeSettings({ digest_enabled: false }),
      ),
    ).toBeNull();
  });

  it('streams paginated daily_logs pages in order via streamDailyLogsKeyset', async () => {
    const pages = [
      [
        {
          action_id: '00000000-0000-4000-8000-0000000000aa',
          log_date: '2026-11-27',
          status: 'DONE',
          percent_value: null,
          availability_override: null,
          target_version_id: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
          in_mosque: false,
          note: null,
          note_updated_at: null,
          row_version: 1,
          client_updated_at: '2026-11-27T10:00:00.000Z',
          last_mutation_id: null,
          last_device_id: null,
        },
        {
          action_id: '00000000-0000-4000-8000-0000000000aa',
          log_date: '2026-11-28',
          status: 'MISSED',
          percent_value: null,
          availability_override: null,
          target_version_id: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
          in_mosque: false,
          note: null,
          note_updated_at: null,
          row_version: 1,
          client_updated_at: '2026-11-28T10:00:00.000Z',
          last_mutation_id: null,
          last_device_id: null,
        },
      ],
      [
        {
          action_id: '00000000-0000-4000-8000-0000000000bb',
          log_date: '2026-11-28',
          status: 'DONE',
          percent_value: null,
          availability_override: null,
          target_version_id: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
          in_mosque: true,
          note: 'الحمد لله',
          note_updated_at: '2026-11-28T11:00:00.000Z',
          row_version: 1,
          client_updated_at: '2026-11-28T11:00:00.000Z',
          last_mutation_id: null,
          last_device_id: null,
        },
      ],
    ];

    let callIdx = 0;
    const mockSupabase = {
      from: vi.fn(() => {
        const query = {
          select: vi.fn(() => query),
          eq: vi.fn(() => query),
          order: vi.fn(() => query),
          limit: vi.fn(() => query),
          or: vi.fn(() => query),
          then: (resolve: (val: unknown) => void) =>
            resolve({ data: pages[callIdx++] ?? [], error: null }),
        };
        return query;
      }),
    };

    const collected: string[] = [];
    for await (const page of streamDailyLogsKeyset(
      mockSupabase as never,
      '00000000-0000-4000-8000-000000000999',
      undefined,
      2,
    )) {
      collected.push(...page.map((r) => `${r.log_date}:${r.action_id}`));
    }

    expect(collected).toEqual([
      '2026-11-27:00000000-0000-4000-8000-0000000000aa',
      '2026-11-28:00000000-0000-4000-8000-0000000000aa',
      '2026-11-28:00000000-0000-4000-8000-0000000000bb',
    ]);
  });

  it('produces valid ExportSnapshot JSON from buildStreamingExportStream', async () => {
    const settingsRow = makeSettings();
    const logRow = {
      action_id: '00000000-0000-4000-8000-0000000000aa',
      log_date: '2026-11-28',
      status: 'DONE',
      percent_value: null,
      availability_override: null,
      target_version_id: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
      in_mosque: false,
      note: 'ملاحظة',
      note_updated_at: '2026-11-28T10:00:00.000Z',
      row_version: 1,
      client_updated_at: '2026-11-28T10:00:00.000Z',
      last_mutation_id: null,
      last_device_id: null,
    };

    const mockSupabase = {
      from: vi.fn((table: string) => {
        const query = {
          select: vi.fn(() => query),
          eq: vi.fn(() => query),
          order: vi.fn(() => query),
          limit: vi.fn(() => query),
          or: vi.fn(() => query),
          update: vi.fn(() => query),
          maybeSingle: vi.fn(async () => ({
            data: table === 'app_settings' ? settingsRow : null,
            error: null,
          })),
          single: vi.fn(async () => ({
            data: table === 'app_settings' ? settingsRow : null,
            error: null,
          })),
          then: (resolve: (val: unknown) => void) => {
            if (table === 'daily_logs') {
              resolve({ data: [logRow], error: null });
              return;
            }
            resolve({ data: [], error: null });
          },
        };
        return query;
      }),
    };

    const { exportedAt, stream } = await buildStreamingExportStream({
      supabase: mockSupabase as never,
      userId: '00000000-0000-4000-8000-000000000999',
    });
    expect(typeof exportedAt).toBe('string');

    const text = await new Response(stream).text();
    const parsed = JSON.parse(text) as {
      schema_version: number;
      exported_at: string;
      settings: AppSettings;
      periods: unknown[];
      actions: unknown[];
      target_versions: unknown[];
      daily_logs: Array<{ action_id: string; note: string | null }>;
      counts: { daily_logs: number };
    };

    expect(parsed.schema_version).toBe(1);
    expect(parsed.exported_at).toBe(exportedAt);
    expect(parsed.settings.iana_timezone).toBe('Africa/Cairo');
    expect(parsed.daily_logs).toHaveLength(1);
    expect(parsed.daily_logs[0]?.action_id).toBe(logRow.action_id);
    expect(parsed.daily_logs[0]?.note).toBe('ملاحظة');
    expect(parsed.counts.daily_logs).toBe(1);
  });

  it('apiFetchJson sends CSRF header, parses errors, and handles network failures cleanly', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, value: 42 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: 'INVITE_CODE_EXISTS', message: 'duplicate' },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    try {
      const okRes = await apiFetchJson<{ ok: boolean; value: number }>(
        '/api/test',
        { method: 'POST', body: JSON.stringify({ a: 1 }) },
      );
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.data.value).toBe(42);
      }
      const sentHeaders = new Headers(fetchSpy.mock.calls[0]?.[1]?.headers);
      expect(sentHeaders.get('X-Requested-With')).toBe('fetch');
      expect(sentHeaders.get('Content-Type')).toBe('application/json');

      const errRes = await apiFetchJson('/api/test');
      expect(errRes.ok).toBe(false);
      if (!errRes.ok) {
        expect(errRes.status).toBe(409);
        expect(errRes.errorCode).toBe('INVITE_CODE_EXISTS');
        expect(errRes.isNetworkError).toBe(false);
      }

      const netRes = await apiFetchJson('/api/test');
      expect(netRes.ok).toBe(false);
      if (!netRes.ok) {
        expect(netRes.isNetworkError).toBe(true);
        expect(netRes.errorCode).toBe('NETWORK_ERROR');
      }
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
