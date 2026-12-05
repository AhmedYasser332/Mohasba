import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  computePrayerTimesForDay,
  computeRemainingCountsForBadge,
  makeCellKey,
  resolvePeriodWindowsForDay,
  type Action,
  type DailyLog,
  type Period,
  type PrayerSettingsInput,
} from '@/domain';
import { formatHhmmInTz } from '@/client/components/cell-display';
import { formatInstant12hAr } from '@/client/components/settings/period-schedule-fields';
import { closeClientDb, setMetaValue } from '@/client/db/idb';
import { OutboxEngine } from '@/client/sync/outbox-engine';

const BASE_OFFSETS = {
  fajr: 0,
  sunrise: 0,
  dhuhr: 0,
  asr: 0,
  maghrib: 0,
  isha: 0,
};

describe('v2.1.2 Batch B Reliability & Domain Invariants', () => {
  it('computePrayerTimesForDay returns finite timestamps at polar latitudes (|lat| >= 66)', () => {
    const tromso: PrayerSettingsInput = {
      rollover_mode: 'FAJR',
      iana_timezone: 'Europe/Oslo',
      latitude: 78.2232, // Svalbard
      longitude: 15.6267,
      calc_method: 'MWL',
      asr_madhhab: 'Shafi',
      prayer_offsets: BASE_OFFSETS,
    };

    for (const isoDate of ['2026-06-21', '2026-12-21']) {
      const pt = computePrayerTimesForDay(isoDate, tromso);
      expect(Number.isFinite(pt.fajr)).toBe(true);
      expect(Number.isFinite(pt.sunrise)).toBe(true);
      expect(Number.isFinite(pt.dhuhr)).toBe(true);
      expect(Number.isFinite(pt.asr)).toBe(true);
      expect(Number.isFinite(pt.maghrib)).toBe(true);
      expect(Number.isFinite(pt.isha)).toBe(true);
    }
  });

  it('resolvePeriodWindowsForDay keeps endInstant > startInstant when a post-midnight FIXED_TIME window crosses midnight', () => {
    const settings: PrayerSettingsInput = {
      rollover_mode: 'FAJR',
      iana_timezone: 'Africa/Cairo',
      latitude: 30.0444,
      longitude: 31.2357,
      calc_method: 'Egyptian',
      asr_madhhab: 'Shafi',
      prayer_offsets: BASE_OFFSETS,
    };
    const period: Period = {
      id: '00000000-0000-4000-8000-000000000099',
      title: 'قيام',
      side: 'TIME_BOUND',
      sort_order: 1,
      start_anchor: 'FIXED_TIME',
      start_offset_min: 0,
      start_fixed_hhmm: '02:00',
      end_anchor: 'FIXED_TIME',
      end_offset_min: 0,
      end_fixed_hhmm: '01:00',
      ntfy_enabled: false,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 15,
      active_from: '2026-01-01',
      archived_at: null,
    };
    const windows = resolvePeriodWindowsForDay('2026-06-15', [period], settings);
    expect(windows).toHaveLength(1);
    expect(windows[0]!.endInstant).toBeGreaterThan(windows[0]!.startInstant);
  });

  it('formatHhmmInTz and formatInstant12hAr never throw on invalid IANA timezone or NaN', () => {
    expect(formatHhmmInTz(Date.now(), 'Africa/Ca')).toBe('--:--');
    expect(formatHhmmInTz(Number.NaN, 'Africa/Cairo')).toBe('--:--');
    expect(formatInstant12hAr(Date.now(), 'Not/A_Zone')).toBe('--:--');
    expect(formatInstant12hAr(Number.NaN, 'Africa/Cairo')).toBe('--:--');
  });

  it('computeRemainingCountsForBadge counts overnight Isha window accurately under MIDNIGHT rollover', () => {
    const settings: PrayerSettingsInput = {
      rollover_mode: 'MIDNIGHT',
      iana_timezone: 'Africa/Cairo',
      latitude: 30.0444,
      longitude: 31.2357,
      calc_method: 'Egyptian',
      asr_madhhab: 'Shafi',
      prayer_offsets: BASE_OFFSETS,
    };
    const ishaPeriod: Period = {
      id: '00000000-0000-4000-8000-000000000010',
      title: 'العشاء',
      side: 'TIME_BOUND',
      sort_order: 1,
      start_anchor: 'ISHA',
      start_offset_min: 0,
      start_fixed_hhmm: null,
      end_anchor: 'FAJR',
      end_offset_min: 0,
      end_fixed_hhmm: null,
      ntfy_enabled: false,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 15,
      active_from: '2026-11-01',
      archived_at: null,
    };
    const ishaAction: Action = {
      id: '10000000-0000-4000-8000-000000000010',
      period_id: ishaPeriod.id,
      bound_time_period_id: null,
      bound_time_period_ids: [],
      title: 'صلاة العشاء',
      sort_order: 1,
      is_mosque_action: true,
      is_qadaa_eligible: true,
      supports_percentage: false,
      include_in_normal_day_preset: true,
      analytics_role: 'core_jamaah',
      default_disabled_days: [],
      disabled_days_schedule: [],
      active_from: '2026-11-01',
      archived_at: null,
    };
    // 01:00 Africa/Cairo on 2026-11-21 (23:00 UTC on 2026-11-20) -> Isha from 2026-11-20 is still open!
    const nowMs = Date.parse('2026-11-20T23:00:00.000Z');
    const logsByKey = new Map<string, DailyLog>([
      // Already logged on 2026-11-21 (today), but NOT on 2026-11-20 (active overnight window)
      [
        makeCellKey(ishaAction.id, '2026-11-21'),
        {
          action_id: ishaAction.id,
          log_date: '2026-11-21',
          availability_override: null,
          status: 'DONE',
          percent_value: null,
          qadaa_resolved_at: null,
          qadaa_dismissed_at: null,
          target_version_id: null,
          note: null,
          note_updated_at: null,
          row_version: 1,
          last_mutation_id: null,
          last_device_id: null,
          client_updated_at: '2026-11-20T23:00:00.000Z',
        },
      ],
    ]);

    const res = computeRemainingCountsForBadge({
      nowMs,
      todayIslamicDate: '2026-11-21',
      settings,
      periods: [ishaPeriod],
      actions: [ishaAction],
      logsByKey,
    });
    expect(res.todayTotalRemaining).toBe(0);
    expect(res.activePeriodRemaining).toBe(1);
  });

  it('OutboxEngine undo of a held tap does not wipe an earlier offline pending edit (REL-P2-04)', async () => {
    const dbName = `mohasba-rel-p2-04-${crypto.randomUUID()}`;
    const engine = new OutboxEngine({
      dbName,
      isOnlineFn: () => false,
    });
    const action: Action = {
      id: '10000000-0000-4000-8000-000000000020',
      period_id: '00000000-0000-4000-8000-000000000020',
      bound_time_period_id: null,
      bound_time_period_ids: [],
      title: 'ورد القرآن',
      sort_order: 1,
      is_mosque_action: false,
      is_qadaa_eligible: false,
      supports_percentage: false,
      include_in_normal_day_preset: true,
      analytics_role: 'core_habit',
      default_disabled_days: [],
      disabled_days_schedule: [],
      active_from: '2026-01-01',
      archived_at: null,
    };

    try {
      await setMetaValue(
        'current_user_id',
        '11111111-1111-4111-8111-111111111111',
        dbName,
      );
      // Tap 1 offline: already promoted to 'pending' (committed past undo window)
      await engine.enqueueCellMutations(
        [{ action, logDate: '2026-11-20', status: 'DONE' }],
        { targetVersions: [], holdMs: 0 },
      );
      const afterFirst = await engine.readHydrationState();
      expect(afterFirst.outbox).toHaveLength(1);
      expect(afterFirst.outbox[0]!.state).toBe('pending');
      expect(afterFirst.logs[0]!.status).toBe('DONE');

      // Tap 2 offline with Undo hold (5s): marks MISSED
      const second = await engine.enqueueCellMutations(
        [{ action, logDate: '2026-11-20', status: 'MISSED' }],
        { targetVersions: [], holdMs: 5000 },
      );
      expect(second.items).toHaveLength(1);
      expect(second.items[0]!.state).toBe('held');
      expect(second.items[0]!.parent_mutation_id).toBe(
        afterFirst.outbox[0]!.mutation_id,
      );

      // Undo Tap 2 -> MUST restore Tap 1's DONE status and keep Tap 1 pending!
      const undoRes = await engine.undoMutation(second.items[0]!.mutation_id);
      expect(undoRes.undoneCount).toBe(1);

      const afterUndo = await engine.readHydrationState();
      expect(afterUndo.outbox).toHaveLength(1);
      expect(afterUndo.outbox[0]!.mutation_id).toBe(
        afterFirst.outbox[0]!.mutation_id,
      );
      expect(afterUndo.outbox[0]!.status).toBe('DONE');
      expect(afterUndo.logs[0]!.status).toBe('DONE');
    } finally {
      engine.dispose();
      await closeClientDb(dbName);
    }
  });
});
