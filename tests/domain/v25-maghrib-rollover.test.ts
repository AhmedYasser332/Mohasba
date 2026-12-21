import { describe, expect, it } from 'vitest';
import { getHijriDateParts } from '@/domain/hijri';
import {
  computePrayerTimesForDay,
  resolveActiveWindow,
  resolveIslamicDate,
  resolveIslamicDayEndInstant,
  resolvePeriodWindowsForDay,
  zonedWallClockToUtc,
  type PrayerSettingsInput,
} from '@/domain/prayer-engine';
import { resolveNightlyDigestWindow } from '@/domain/reminders';
import { cloneDefaultPrayerQuietWindows } from '@/domain/scheduler/alarm-types';
import type { AppSettings, Period } from '@/domain/types';

const CAIRO_MAGHRIB: PrayerSettingsInput = {
  rollover_mode: 'MAGHRIB',
  iana_timezone: 'Africa/Cairo',
  latitude: 30.0444,
  longitude: 31.2357,
  calc_method: 'Egyptian',
  asr_madhhab: 'Shafi',
  prayer_offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
};

const LONDON_MAGHRIB: PrayerSettingsInput = {
  rollover_mode: 'MAGHRIB',
  iana_timezone: 'Europe/London',
  latitude: 51.5072,
  longitude: -0.1276,
  calc_method: 'MWL',
  asr_madhhab: 'Shafi',
  prayer_offsets: { fajr: 0, sunrise: 0, dhuhr: 0, asr: 0, maghrib: 0, isha: 0 },
};

function makeAppSettings(
  overrides: Partial<AppSettings> = {},
): AppSettings {
  return {
    id: 1,
    rollover_mode: 'MAGHRIB',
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
    digest_enabled: true,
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
    workspace_epoch: 1,
    web_push_enabled: true,
    app_badge_mode: 'current_period',
    last_seen_changelog_version: null,
    prayer_quiet_enabled: true,
    prayer_quiet_windows: cloneDefaultPrayerQuietWindows(),
    quiet_windows: [],
    ...overrides,
  };
}

function makePeriod(overrides: Partial<Period>): Period {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    title: 'فترة',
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
    ntfy_offset_min: 25,
    active_from: '2026-01-01',
    archived_at: null,
    ...overrides,
  };
}

describe('v2.5 Maghrib-to-Maghrib Day Rollover (Night-First Sharia Day)', () => {
  it('rolls islamicDate at exact Maghrib(D) to D+1 and ends islamicDate D at Maghrib(D)', () => {
    const thuPrayers = computePrayerTimesForDay('2026-04-02', CAIRO_MAGHRIB);
    const friPrayers = computePrayerTimesForDay('2026-04-03', CAIRO_MAGHRIB);

    // 1 minute before Thursday Maghrib -> still Thursday
    expect(resolveIslamicDate(thuPrayers.maghrib - 60_000, CAIRO_MAGHRIB)).toBe(
      '2026-04-02',
    );
    // Exact Thursday Maghrib -> rolls over to Friday (ليلة الجمعة)
    expect(resolveIslamicDate(thuPrayers.maghrib, CAIRO_MAGHRIB)).toBe(
      '2026-04-03',
    );
    // Friday 01:00 AM -> still Friday
    const fri0100 = zonedWallClockToUtc('2026-04-03', '01:00', 'Africa/Cairo');
    expect(resolveIslamicDate(fri0100, CAIRO_MAGHRIB)).toBe('2026-04-03');
    // Friday Asr -> still Friday
    expect(resolveIslamicDate(friPrayers.asr, CAIRO_MAGHRIB)).toBe('2026-04-03');
    // Friday Maghrib -> rolls over to Saturday
    expect(resolveIslamicDate(friPrayers.maghrib, CAIRO_MAGHRIB)).toBe(
      '2026-04-04',
    );

    // Day boundary ends at Maghrib(D)
    expect(resolveIslamicDayEndInstant('2026-04-03', CAIRO_MAGHRIB)).toBe(
      friPrayers.maghrib,
    );
    expect(resolveIslamicDayEndInstant('2026-04-02', CAIRO_MAGHRIB)).toBe(
      thuPrayers.maghrib,
    );
  });

  it('anchors MAGHRIB(>=0), ISHA, FAJR..ASR, pre-Maghrib negative offset, evening FIXED_TIME, and Qiyam FIXED_TIME strictly within [Maghrib(D-1), Maghrib(D))', () => {
    const thuPrayers = computePrayerTimesForDay('2026-04-02', CAIRO_MAGHRIB);
    const friPrayers = computePrayerTimesForDay('2026-04-03', CAIRO_MAGHRIB);

    const periods: Period[] = [
      makePeriod({
        id: 'p-maghrib',
        title: 'المغرب',
        sort_order: 1,
        start_anchor: 'MAGHRIB',
        start_offset_min: 0,
        end_anchor: 'ISHA',
        end_offset_min: 0,
      }),
      makePeriod({
        id: 'p-isha',
        title: 'العشاء والليل',
        sort_order: 2,
        start_anchor: 'ISHA',
        start_offset_min: 0,
        end_anchor: 'FAJR',
        end_offset_min: 0,
      }),
      makePeriod({
        id: 'p-evening-fixed',
        title: 'مراجعة مسائية',
        sort_order: 3,
        start_anchor: 'FIXED_TIME',
        start_fixed_hhmm: '22:00',
        end_anchor: 'FIXED_TIME',
        end_fixed_hhmm: '23:30',
      }),
      makePeriod({
        id: 'p-qiyam-fixed',
        title: 'قيام الليل',
        sort_order: 4,
        start_anchor: 'FIXED_TIME',
        start_fixed_hhmm: '01:00',
        end_anchor: 'FAJR',
        end_offset_min: 0,
      }),
      makePeriod({
        id: 'p-fajr',
        title: 'الفجر',
        sort_order: 5,
        start_anchor: 'FAJR',
        end_anchor: 'SUNRISE',
      }),
      makePeriod({
        id: 'p-pre-maghrib',
        title: 'أذكار قبيل المغرب',
        sort_order: 6,
        start_anchor: 'MAGHRIB',
        start_offset_min: -30,
        end_anchor: 'MAGHRIB',
        end_offset_min: 0,
      }),
    ];

    const windows = resolvePeriodWindowsForDay(
      '2026-04-03',
      periods,
      CAIRO_MAGHRIB,
      thuPrayers.maghrib + 5 * 60_000,
    );
    const byId = new Map(windows.map((w) => [w.periodId, w]));

    // MAGHRIB(0) -> Thursday Maghrib..Thursday Isha
    expect(byId.get('p-maghrib')?.startInstant).toBe(thuPrayers.maghrib);
    expect(byId.get('p-maghrib')?.endInstant).toBe(thuPrayers.isha);

    // ISHA -> Thursday Isha..Friday Fajr (cross-midnight)
    expect(byId.get('p-isha')?.startInstant).toBe(thuPrayers.isha);
    expect(byId.get('p-isha')?.endInstant).toBe(friPrayers.fajr);

    // FIXED_TIME 22:00 -> Thursday 22:00..23:30
    expect(byId.get('p-evening-fixed')?.startInstant).toBe(
      zonedWallClockToUtc('2026-04-02', '22:00', 'Africa/Cairo'),
    );
    expect(byId.get('p-evening-fixed')?.endInstant).toBe(
      zonedWallClockToUtc('2026-04-02', '23:30', 'Africa/Cairo'),
    );

    // FIXED_TIME 01:00 -> Friday 01:00..Friday Fajr
    expect(byId.get('p-qiyam-fixed')?.startInstant).toBe(
      zonedWallClockToUtc('2026-04-03', '01:00', 'Africa/Cairo'),
    );
    expect(byId.get('p-qiyam-fixed')?.endInstant).toBe(friPrayers.fajr);

    // FAJR -> Friday Fajr..Friday Sunrise
    expect(byId.get('p-fajr')?.startInstant).toBe(friPrayers.fajr);
    expect(byId.get('p-fajr')?.endInstant).toBe(friPrayers.sunrise);

    // Pre-Maghrib negative offset (MAGHRIB - 30) -> stays on Friday (D), NOT Thursday (D-1)
    expect(byId.get('p-pre-maghrib')?.startInstant).toBe(
      friPrayers.maghrib - 30 * 60_000,
    );
    expect(byId.get('p-pre-maghrib')?.endInstant).toBe(friPrayers.maghrib);

    // Active window 5 min after Thursday Maghrib is Friday's Maghrib window
    const active = resolveActiveWindow(
      thuPrayers.maghrib + 5 * 60_000,
      periods,
      CAIRO_MAGHRIB,
    );
    expect(active.islamicDate).toBe('2026-04-03');
    expect(active.primaryWindow?.periodId).toBe('p-maghrib');
    expect(active.primaryWindow?.islamicDate).toBe('2026-04-03');
  });

  it('skips emitting FIXED_TIME on the 1-day DST fall-back / autumn sunset drift gap without creating 24h zombie windows or collisions', () => {
    // Europe/London DST ends 2026-10-25 (clocks fall back 1h):
    // Maghrib(2026-10-24) ~ 17:48 BST, Maghrib(2026-10-25) ~ 16:46 GMT.
    // A FIXED_TIME 17:15..17:45 falls < Maghrib(Oct 24) AND >= Maghrib(Oct 25).
    const fixedPeriod = makePeriod({
      id: 'p-dst-gap',
      title: 'ورد الغروب الثابت',
      start_anchor: 'FIXED_TIME',
      start_fixed_hhmm: '17:15',
      end_anchor: 'FIXED_TIME',
      end_fixed_hhmm: '17:45',
    });

    const w24 = resolvePeriodWindowsForDay(
      '2026-10-24',
      [fixedPeriod],
      LONDON_MAGHRIB,
    );
    const w25 = resolvePeriodWindowsForDay(
      '2026-10-25',
      [fixedPeriod],
      LONDON_MAGHRIB,
    );
    const w26 = resolvePeriodWindowsForDay(
      '2026-10-26',
      [fixedPeriod],
      LONDON_MAGHRIB,
    );

    // Oct 24 emits Oct 24 17:15..17:45
    expect(w24).toHaveLength(1);
    expect(w24[0]!.endInstant - w24[0]!.startInstant).toBe(30 * 60_000);

    // Oct 25 skips cleanly (no 24h zombie window!)
    expect(w25).toHaveLength(0);

    // Oct 26 emits Oct 25 17:15..17:45 (30 min, no collision with Oct 24)
    expect(w26).toHaveLength(1);
    expect(w26[0]!.endInstant - w26[0]!.startInstant).toBe(30 * 60_000);
    expect(w26[0]!.startInstant).toBeGreaterThan(w24[0]!.endInstant);
  });

  it('summarizes civilDate in resolveNightlyDigestWindow for both pre-Maghrib and post-Maghrib digest times', () => {
    const preMaghribSettings = makeAppSettings({ digest_hhmm: '17:00' });
    const preDigest = resolveNightlyDigestWindow('2026-04-02', preMaghribSettings);
    const thuPrayers = computePrayerTimesForDay('2026-04-02', CAIRO_MAGHRIB);
    expect(preDigest).not.toBeNull();
    expect(preDigest!.digestInstant).toBe(
      zonedWallClockToUtc('2026-04-02', '17:00', 'Africa/Cairo'),
    );
    expect(preDigest!.dayEndInstant).toBe(thuPrayers.maghrib);

    const postMaghribSettings = makeAppSettings({ digest_hhmm: '22:00' });
    const postDigest = resolveNightlyDigestWindow('2026-04-02', postMaghribSettings);
    expect(postDigest).not.toBeNull();
    expect(postDigest!.digestInstant).toBe(
      zonedWallClockToUtc('2026-04-02', '22:00', 'Africa/Cairo'),
    );
    expect(postDigest!.dayEndInstant).toBe(
      zonedWallClockToUtc('2026-04-03', '00:00', 'Africa/Cairo'),
    );
  });

  it('aligns Maghrib rollover with Hijri date advancement', () => {
    const thuPrayers = computePrayerTimesForDay('2026-04-02', CAIRO_MAGHRIB);
    const beforeMaghribDate = resolveIslamicDate(
      thuPrayers.maghrib - 60_000,
      CAIRO_MAGHRIB,
    );
    const afterMaghribDate = resolveIslamicDate(
      thuPrayers.maghrib + 60_000,
      CAIRO_MAGHRIB,
    );
    const hijriBefore = getHijriDateParts(beforeMaghribDate);
    const hijriAfter = getHijriDateParts(afterMaghribDate);
    expect(beforeMaghribDate).toBe('2026-04-02');
    expect(afterMaghribDate).toBe('2026-04-03');
    expect(hijriBefore).not.toBeNull();
    expect(hijriAfter).not.toBeNull();
    expect(hijriAfter!.day).not.toBe(hijriBefore!.day);
  });
});
