import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUNDLED_NATURAL_SOUNDS,
  BUNDLED_NATURAL_SOUND_IDS,
  DEFAULT_ALARM_SOUND_ID,
  DEFAULT_PRAYER_QUIET_WINDOWS,
  MAX_CUSTOM_AUDIO_BYTES,
  MIN_CLIENT_VERSION,
  buildNativeSchedulerSnapshot,
  cloneDefaultPrayerQuietWindows,
  compareSemver,
  computePrayerTimesForDay,
  isClientVersionSupported,
  materializeQuietIntervals,
  mirrorSleepQuietWithLegacy,
  normalizeAlarmRuleDefaults,
  normalizeQuietSettingsFields,
  parseSemver,
  resolvePlayableSoundId,
  resolveTriggerAgainstQuietWindows,
  sliceRollingAlarmWindow,
  validateCustomAudioBytes,
  zonedWallClockToUtc,
  QuietWindowSchema,
  AlarmRuleSchema,
  type Action,
  type AlarmRule,
  type AppSettings,
  type DailyLog,
  type Period,
  type QuietWindow,
} from '@/domain';

const P_FAJR_ID = '11111111-1111-4111-8111-111111111111';
const P_DHUHR_ID = '22222222-2222-4222-8222-222222222222';
const P_ISHA_ID = '33333333-3333-4333-8333-333333333333';
const A_FAJR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const A_DHUHR_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const R_1_ID = '99999999-9999-4999-8999-999999999991';
const R_2_ID = '99999999-9999-4999-8999-999999999992';
const QW_SLEEP_ID = '77777777-7777-4777-8777-777777777771';
const QW_LECTURE_ID = '77777777-7777-4777-8777-777777777772';

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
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
    digest_enabled: false,
    digest_hhmm: '22:00',
    backup_reminder_enabled: true,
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

function makePeriod(overrides: Partial<Period> & { id: string; title: string }): Period {
  return {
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
    ntfy_offset_min: 20,
    active_from: '2026-01-01',
    archived_at: null,
    ...overrides,
  };
}

function makeAction(overrides: Partial<Action> & { id: string; period_id: string }): Action {
  return {
    title: 'صلاة الفجر جماعة',
    is_mosque_action: true,
    supports_percentage: false,
    include_in_normal_day_preset: true,
    analytics_role: 'core_jamaah',
    is_qadaa_eligible: true,
    bound_time_period_id: null,
    bound_time_period_ids: [],
    default_disabled_days: [],
    disabled_days_schedule: [],
    sort_order: 1,
    active_from: '2026-01-01',
    archived_at: null,
    ...overrides,
  };
}

describe('Semver & min_client_version helpers', () => {
  it('parses and compares strict semver versions safely', () => {
    expect(MIN_CLIENT_VERSION).toBe('2.2.0');
    expect(parseSemver('2.2.0')).toEqual({ major: 2, minor: 2, patch: 0, prerelease: [] });
    expect(parseSemver('2.2.1-beta.1')).toEqual({
      major: 2,
      minor: 2,
      patch: 1,
      prerelease: ['beta', '1'],
    });
    expect(parseSemver('invalid')).toBeNull();
    expect(parseSemver('2.2.0-alpha..1')).toBeNull();
    expect(compareSemver('2.1.9', '2.2.0')).toBe(-1);
    expect(compareSemver('2.2.0-alpha.1', '2.2.0')).toBe(-1);
    expect(compareSemver(' v2.2.0-alpha.1', '2.2.0')).toBe(-1);
    expect(compareSemver('2.2.0-alpha.1', '2.2.0-alpha.2')).toBe(-1);
    expect(compareSemver('2.2.0', '2.2.0')).toBe(0);
    expect(compareSemver('2.3.0', '2.2.0')).toBe(1);
    expect(isClientVersionSupported('2.1.9', '2.2.0')).toBe(false);
    expect(isClientVersionSupported('2.2.0-alpha.1', '2.2.0')).toBe(false);
    expect(isClientVersionSupported('2.2.0', '2.2.0')).toBe(true);
    expect(isClientVersionSupported('3.0.0', '2.2.0')).toBe(true);
    expect(isClientVersionSupported('not-a-ver', '2.2.0')).toBe(false);
  });
});

describe('Natural non-musical audio catalog & validation', () => {
  it('ships 12 bundled CC0 natural WAV files with valid RIFF WAVE mono 16-bit headers', () => {
    expect(BUNDLED_NATURAL_SOUND_IDS.length).toBe(12);
    expect(BUNDLED_NATURAL_SOUNDS.length).toBe(12);

    for (const item of BUNDLED_NATURAL_SOUNDS) {
      const fullPath = path.resolve(
        process.cwd(),
        'public',
        item.relativePath.replace(/^\//, ''),
      );
      expect(fs.existsSync(fullPath)).toBe(true);
      const buf = fs.readFileSync(fullPath);
      expect(validateCustomAudioBytes(new Uint8Array(buf))).toEqual({
        ok: true,
        format: 'wav',
      });
      // Linear PCM (1), Mono (1), 16-bit
      expect(buf.readUInt16LE(20)).toBe(1);
      expect(buf.readUInt16LE(22)).toBe(1);
      expect(buf.readUInt16LE(34)).toBe(16);
    }
  });

  it('resolves playable sound IDs without ever silently muting missing custom_local files', () => {
    expect(resolvePlayableSoundId('silent', false)).toBe('silent');
    expect(resolvePlayableSoundId('custom_local', true)).toBe('custom_local');
    expect(resolvePlayableSoundId('custom_local', false)).toBe(
      DEFAULT_ALARM_SOUND_ID,
    );
    expect(resolvePlayableSoundId('soft_wood', false)).toBe('soft_wood');
    expect(resolvePlayableSoundId('unknown_future_sound', false)).toBe(
      DEFAULT_ALARM_SOUND_ID,
    );
  });

  it('validates custom audio magic bytes and rejects oversized/spoofed files', () => {
    expect(validateCustomAudioBytes(new Uint8Array(0))).toEqual({
      ok: false,
      code: 'EMPTY',
    });
    expect(
      validateCustomAudioBytes(new Uint8Array(MAX_CUSTOM_AUDIO_BYTES + 1)),
    ).toEqual({
      ok: false,
      code: 'TOO_LARGE',
    });

    const ogg = new Uint8Array([
      0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(validateCustomAudioBytes(ogg)).toEqual({ ok: true, format: 'ogg' });

    const id3 = new Uint8Array([
      0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(validateCustomAudioBytes(id3)).toEqual({ ok: true, format: 'mp3' });

    const m4a = new Uint8Array([
      0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20,
    ]);
    expect(validateCustomAudioBytes(m4a)).toEqual({ ok: true, format: 'm4a' });

    const htmlSpoof = new TextEncoder().encode('<html>not audio</html>');
    expect(validateCustomAudioBytes(htmlSpoof)).toEqual({
      ok: false,
      code: 'UNSUPPORTED_FORMAT',
    });

    // Reject UTF-16LE BOM (0xFF 0xFE) previously spoofable as MPEG Layer I
    const utf16Bom = new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x68, 0x00, 0x74, 0x00, 0x6d, 0x00, 0x6c, 0x00]);
    expect(validateCustomAudioBytes(utf16Bom)).toEqual({
      ok: false,
      code: 'UNSUPPORTED_FORMAT',
    });
  });
});

describe('AlarmRule & QuietWindow defaults, validation & legacy mirroring', () => {
  it('enforces confirmed 40/30/30/25/30 default prayer quiet durations', () => {
    expect(DEFAULT_PRAYER_QUIET_WINDOWS.fajr.duration_min).toBe(40);
    expect(DEFAULT_PRAYER_QUIET_WINDOWS.dhuhr.duration_min).toBe(30);
    expect(DEFAULT_PRAYER_QUIET_WINDOWS.asr.duration_min).toBe(30);
    expect(DEFAULT_PRAYER_QUIET_WINDOWS.maghrib.duration_min).toBe(25);
    expect(DEFAULT_PRAYER_QUIET_WINDOWS.isha.duration_min).toBe(30);
    expect(DEFAULT_PRAYER_QUIET_WINDOWS.fajr.behavior).toBe('defer');
  });

  it('defaults respect_prayer_quiet=false for prayer alarms and true for period/fixed_time', () => {
    const fajrAlarm = normalizeAlarmRuleDefaults({
      id: R_1_ID,
      title: 'منبّه الفجر',
      anchor_type: 'prayer',
      prayer_anchor: 'FAJR',
      offset_min: 0,
      alert_style: 'alarm',
    });
    expect(fajrAlarm.respect_prayer_quiet).toBe(false);
    expect(fajrAlarm.only_if_unlogged).toBe(false);

    const periodAlarm = normalizeAlarmRuleDefaults({
      id: R_2_ID,
      title: 'تذكير الظهر',
      anchor_type: 'period',
      period_id: P_DHUHR_ID,
      period_edge: 'end',
      offset_min: -20,
    });
    expect(periodAlarm.respect_prayer_quiet).toBe(true);
    expect(periodAlarm.only_if_unlogged).toBe(true);

    // Reject identical start/end quiet window
    expect(
      QuietWindowSchema.safeParse({
        id: QW_SLEEP_ID,
        label: 'Invalid',
        kind: 'custom',
        enabled: true,
        start_hhmm: '10:00',
        end_hhmm: '10:00',
        days_of_week: [0, 1],
        behavior: 'skip',
      }).success,
    ).toBe(false);

    // Reject only_if_unlogged on fixed_time
    expect(
      AlarmRuleSchema.safeParse({
        id: R_1_ID,
        title: 'Fixed',
        anchor_type: 'fixed_time',
        fixed_hhmm: '21:00',
        only_if_unlogged: true,
        respect_prayer_quiet: true,
      }).success,
    ).toBe(false);
  });

  it('mirrors first enabled sleep quiet window with legacy quiet_start_hhmm/quiet_end_hhmm', () => {
    const lectureWin: QuietWindow = {
      id: QW_LECTURE_ID,
      label: 'محاضرة الجامعة',
      kind: 'custom',
      enabled: true,
      start_hhmm: '09:00',
      end_hhmm: '12:00',
      days_of_week: [0, 1, 2, 3, 4],
      behavior: 'skip',
    };
    const sleepWin: QuietWindow = {
      id: QW_SLEEP_ID,
      label: 'ساعات النوم',
      kind: 'sleep',
      enabled: true,
      start_hhmm: '23:00',
      end_hhmm: '04:00',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      behavior: 'skip',
    };

    // Editing quiet_windows updates legacy columns
    const res1 = mirrorSleepQuietWithLegacy({
      existingQuietWindows: [],
      existingLegacyStart: null,
      existingLegacyEnd: null,
      patchQuietWindows: [lectureWin, sleepWin],
    });
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.quiet_start_hhmm).toBe('23:00');
      expect(res1.quiet_end_hhmm).toBe('04:00');
    }

    // Editing legacy columns updates sleep window without touching lecture window
    const res2 = mirrorSleepQuietWithLegacy({
      existingQuietWindows: [lectureWin, sleepWin],
      existingLegacyStart: '23:00',
      existingLegacyEnd: '04:00',
      patchLegacyStart: '23:30',
      patchLegacyEnd: '04:15',
    });
    expect(res2.ok).toBe(true);
    if (res2.ok) {
      expect(res2.quiet_windows).toHaveLength(2);
      expect(res2.quiet_windows.find((w) => w.id === QW_LECTURE_ID)?.start_hhmm).toBe('09:00');
      expect(res2.quiet_windows.find((w) => w.id === QW_SLEEP_ID)?.start_hhmm).toBe('23:30');
      expect(res2.quiet_windows.find((w) => w.id === QW_SLEEP_ID)?.end_hhmm).toBe('04:15');
    }

    // At 20 custom windows with no sleep slot: returns explicit limit error (never silently nulls legacy!)
    const twentyCustom: QuietWindow[] = Array.from({ length: 20 }, (_, i) => ({
      id: `77777777-7777-4777-8777-${String(i + 1).padStart(12, '0')}`,
      label: `Win ${i + 1}`,
      kind: 'custom',
      enabled: true,
      start_hhmm: '09:00',
      end_hhmm: '10:00',
      days_of_week: [1],
      behavior: 'skip',
    }));
    const overflow = mirrorSleepQuietWithLegacy({
      existingQuietWindows: twentyCustom,
      existingLegacyStart: null,
      existingLegacyEnd: null,
      patchLegacyStart: '23:00',
      patchLegacyEnd: '04:00',
    });
    expect(overflow).toEqual({
      ok: false,
      errorCode: 'QUIET_WINDOWS_LIMIT_REACHED',
    });

    // Element-by-element normalization preserves valid windows when 1 entry is malformed or duplicate
    const partialCorrupt = normalizeQuietSettingsFields({
      quiet_windows: [lectureWin, { bad: true }, lectureWin],
    });
    expect(partialCorrupt.quiet_windows).toHaveLength(1);
    expect(partialCorrupt.quiet_windows[0]?.id).toBe(QW_LECTURE_ID);

    // Safe IDB hydration normalization for legacy pre-v2.2 settings (seeds sleep window if legacy start/end present)
    const hydrated = normalizeQuietSettingsFields({
      quiet_start_hhmm: '23:00',
      quiet_end_hhmm: '04:00',
    });
    expect(hydrated.prayer_quiet_enabled).toBe(true);
    expect(hydrated.prayer_quiet_windows.fajr.duration_min).toBe(40);
    expect(hydrated.quiet_windows).toHaveLength(1);
    expect(hydrated.quiet_windows[0]?.kind).toBe('sleep');
    expect(hydrated.quiet_windows[0]?.start_hhmm).toBe('23:00');

    // Half-null legacy clear normalizes both to null
    const cleared = mirrorSleepQuietWithLegacy({
      existingQuietWindows: [sleepWin],
      existingLegacyStart: '23:00',
      existingLegacyEnd: '04:00',
      patchLegacyStart: null,
    });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect(cleared.quiet_start_hhmm).toBeNull();
      expect(cleared.quiet_end_hhmm).toBeNull();
      expect(cleared.quiet_windows[0]?.enabled).toBe(false);
    }
  });
});

describe('Quiet resolution & NativeSchedulerSnapshot', () => {
  it('defers overlapping period reminders to +1m after prayer quiet and respects bypass_sleep_quiet ONLY on sleep windows', () => {
    const settings = makeSettings({
      quiet_windows: [
        {
          id: QW_SLEEP_ID,
          label: 'ساعات النوم',
          kind: 'sleep',
          enabled: true,
          start_hhmm: '23:00',
          end_hhmm: '05:00',
          days_of_week: [0, 1, 2, 3, 4, 5, 6],
          behavior: 'skip',
        },
        {
          id: QW_LECTURE_ID,
          label: 'محاضرة',
          kind: 'custom',
          enabled: true,
          start_hhmm: '10:00',
          end_hhmm: '12:00',
          days_of_week: [0, 1, 2, 3, 4, 5, 6],
          behavior: 'skip',
        },
      ],
    });

    const intervals = materializeQuietIntervals({
      startCivilDate: '2026-06-15',
      endCivilDate: '2026-06-15',
      settings,
    });

    const prayers = computePrayerTimesForDay('2026-06-15', settings);
    // 10m after Dhuhr lands inside Dhuhr's 30m prayer quiet window -> deferred to Dhuhr + 31m
    const duringDhuhr = prayers.dhuhr + 10 * 60_000;
    const resolvedDhuhr = resolveTriggerAgainstQuietWindows({
      triggerInstantMs: duringDhuhr,
      windowEndInstantMs: prayers.asr,
      respectPrayerQuiet: true,
      bypassSleepQuiet: false,
      intervals,
    });
    expect(resolvedDhuhr.status).toBe('scheduled');
    if (resolvedDhuhr.status === 'scheduled') {
      expect(resolvedDhuhr.deferredByQuiet).toBe(true);
      expect(resolvedDhuhr.triggerInstantMs).toBe(prayers.dhuhr + 31 * 60_000);
    }

    // Fajr prayer alarm (respect_prayer_quiet=false, bypass_sleep_quiet=true) fires at exact Fajr!
    const atFajr = resolveTriggerAgainstQuietWindows({
      triggerInstantMs: prayers.fajr,
      windowEndInstantMs: null,
      respectPrayerQuiet: false,
      bypassSleepQuiet: true,
      intervals,
    });
    expect(atFajr.status).toBe('scheduled');
    if (atFajr.status === 'scheduled') {
      expect(atFajr.deferredByQuiet).toBe(false);
      expect(atFajr.triggerInstantMs).toBe(prayers.fajr);
    }

    // bypass_sleep_quiet=true does NOT bypass custom lecture quiet window (10:30)
    const duringLecture = zonedWallClockToUtc('2026-06-15', '10:30', 'Africa/Cairo');
    const resolvedLecture = resolveTriggerAgainstQuietWindows({
      triggerInstantMs: duringLecture,
      windowEndInstantMs: null,
      respectPrayerQuiet: false,
      bypassSleepQuiet: true,
      intervals,
    });
    expect(resolvedLecture.status).toBe('skipped');
  });

  it('drops period alarm if deferred past period end, but keeps intentional period_edge=end positive offset', () => {
    const interval = {
      startMs: 1_000_000,
      endMs: 2_000_000,
      source: 'prayer' as const,
      behavior: 'defer' as const,
      label: 'هدوء الصلاة',
    };

    // Started before windowEnd (1_800_000) and deferred to 2_060_000 >= windowEnd -> dropped
    const dropped = resolveTriggerAgainstQuietWindows({
      triggerInstantMs: 1_500_000,
      windowEndInstantMs: 1_800_000,
      respectPrayerQuiet: true,
      bypassSleepQuiet: false,
      intervals: [interval],
    });
    expect(dropped.status).toBe('skipped');

    // Intentional positive offset after period end (2_500_000 > 1_800_000), no collision -> kept
    const kept = resolveTriggerAgainstQuietWindows({
      triggerInstantMs: 2_500_000,
      windowEndInstantMs: 1_800_000,
      respectPrayerQuiet: true,
      bypassSleepQuiet: false,
      intervals: [interval],
    });
    expect(kept.status).toBe('scheduled');
  });

  it('binds pre-Fajr period alarm to target period islamicDate (not D-1), auto-suppresses period_legacy, and slices rolling Android window', () => {
    const settings = makeSettings({ rollover_mode: 'FAJR' });
    const fajrPeriod = makePeriod({
      id: P_FAJR_ID,
      title: 'الفجر',
      start_anchor: 'FAJR',
      end_anchor: 'SUNRISE',
      ntfy_enabled: true,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 20,
    });
    const dhuhrPeriod = makePeriod({
      id: P_DHUHR_ID,
      title: 'الظهر',
      sort_order: 2,
      start_anchor: 'DHUHR',
      end_anchor: 'ASR',
      ntfy_enabled: true,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 20,
    });
    const ishaPeriod = makePeriod({
      id: P_ISHA_ID,
      title: 'العشاء',
      sort_order: 3,
      start_anchor: 'ISHA',
      end_anchor: 'FAJR',
      ntfy_enabled: false,
      ntfy_mode: null,
    });

    const fajrAction = makeAction({ id: A_FAJR_ID, period_id: P_FAJR_ID });
    const dhuhrAction = makeAction({
      id: A_DHUHR_ID,
      period_id: P_DHUHR_ID,
      title: 'صلاة الظهر',
    });

    // Yesterday's Fajr was already logged DONE; today's (2026-06-15) Fajr is NOT logged!
    const yesterdayDoneLog: DailyLog = {
      action_id: A_FAJR_ID,
      log_date: '2026-06-14',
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
      client_updated_at: '2026-06-14T03:00:00.000Z',
    };

    // Custom alarm: 15m BEFORE Fajr period start, only_if_unlogged=true
    const preFajrRule: AlarmRule = normalizeAlarmRuleDefaults({
      id: R_1_ID,
      title: 'استعداد الفجر',
      anchor_type: 'period',
      period_id: P_FAJR_ID,
      period_edge: 'start',
      offset_min: -15,
      only_if_unlogged: true,
      alert_style: 'alarm',
      sound_id: 'custom_local',
    });

    const prayersToday = computePrayerTimesForDay('2026-06-15', settings);
    // Evaluate 45 minutes before today's Fajr (still islamicDate 2026-06-14 under FAJR rollover!)
    const nowMs = prayersToday.fajr - 45 * 60_000;

    const snapshot = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 14,
      settings,
      periods: [fajrPeriod, dhuhrPeriod, ishaPeriod],
      actions: [fajrAction, dhuhrAction],
      targetVersions: [],
      dailyLogs: [yesterdayDoneLog],
      alarmRules: [preFajrRule],
      hasLocalCustomAudio: false,
    });

    // Pre-Fajr rule MUST fire for 2026-06-15 (NOT suppressed by 2026-06-14 DONE log!)
    const todaysPreFajr = snapshot.alarms.find(
      (a) => a.ruleId === R_1_ID && a.islamicDate === '2026-06-15',
    );
    expect(todaysPreFajr).toBeDefined();
    expect(todaysPreFajr?.triggerInstantMs).toBe(prayersToday.fajr - 15 * 60_000);
    // Missing custom_local falls back to water_drop (never silent!)
    expect(todaysPreFajr?.soundId).toBe(DEFAULT_ALARM_SOUND_ID);

    // Legacy period reminder for P_FAJR_ID MUST be auto-suppressed because R_1_ID covers P_FAJR_ID
    const legacyFajr = snapshot.alarms.filter(
      (a) => a.source === 'period_legacy' && a.periodId === P_FAJR_ID,
    );
    expect(legacyFajr).toHaveLength(0);

    // Legacy period reminder for P_DHUHR_ID (no custom rule) MUST still be emitted
    const legacyDhuhr = snapshot.alarms.filter(
      (a) => a.source === 'period_legacy' && a.periodId === P_DHUHR_ID,
    );
    expect(legacyDhuhr.length).toBeGreaterThan(0);

    // Rolling 3-day slice for Android stays tightly bounded
    const rolling3d = sliceRollingAlarmWindow(snapshot, 3, 150);
    expect(rolling3d.length).toBeGreaterThan(0);
    expect(rolling3d.length).toBeLessThan(snapshot.alarms.length);
  });

  it('handles DST spring-forward collapsed quiet windows without throwing or emitting invalid intervals', () => {
    // America/New_York springs forward on 2026-03-08 (02:00 -> 03:00)
    const dstSettings = makeSettings({
      iana_timezone: 'America/New_York',
      latitude: 40.7128,
      longitude: -74.006,
      calc_method: 'ISNA',
      prayer_quiet_enabled: false,
      quiet_windows: [
        {
          id: QW_LECTURE_ID,
          label: 'DST Gap',
          kind: 'custom',
          enabled: true,
          start_hhmm: '02:10',
          end_hhmm: '02:45',
          days_of_week: [0, 1, 2, 3, 4, 5, 6],
          behavior: 'skip',
        },
      ],
    });

    const intervals = materializeQuietIntervals({
      startCivilDate: '2026-03-08',
      endCivilDate: '2026-03-08',
      settings: dstSettings,
    });
    for (const iv of intervals) {
      expect(iv.endMs).toBeGreaterThan(iv.startMs);
    }
  });

  it('respects per-weekday legacy suppression, multi-bound-last-only, and suppresses nightly_digest when all tasks logged', () => {
    const settings = makeSettings({
      rollover_mode: 'MIDNIGHT',
      ntfy_multi_bound_last_only: true,
      digest_enabled: true,
      digest_hhmm: '22:00',
    });
    const dhuhrPeriod = makePeriod({
      id: P_DHUHR_ID,
      title: 'الظهر',
      sort_order: 1,
      start_anchor: 'DHUHR',
      end_anchor: 'ASR',
      ntfy_enabled: true,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 15,
    });
    const ishaPeriod = makePeriod({
      id: P_ISHA_ID,
      title: 'العشاء',
      sort_order: 2,
      start_anchor: 'ISHA',
      end_anchor: 'FAJR',
      ntfy_enabled: true,
      ntfy_mode: 'pre_expiry',
      ntfy_offset_min: 15,
    });
    const dailyGroupId = '44444444-4444-4444-8444-444444444444';
    const dailyGroup = makePeriod({
      id: dailyGroupId,
      title: 'يومي',
      side: 'DAILY_GROUP',
      sort_order: 3,
      start_anchor: null,
      end_anchor: null,
      ntfy_enabled: false,
      ntfy_mode: null,
    });
    const flexAction = makeAction({
      id: A_DHUHR_ID,
      period_id: dailyGroupId,
      bound_time_period_id: P_DHUHR_ID,
      bound_time_period_ids: [P_DHUHR_ID, P_ISHA_ID],
    });

    // Friday-only custom alarm on Isha (weekday 5)
    const fridayIshaRule = normalizeAlarmRuleDefaults({
      id: R_2_ID,
      title: 'عشاء الجمعة',
      anchor_type: 'period',
      period_id: P_ISHA_ID,
      period_edge: 'end',
      offset_min: -20,
      days_of_week: [5],
      only_if_unlogged: true,
    });

    // Monday 2026-06-15 08:00 Cairo
    const nowMs = zonedWallClockToUtc('2026-06-15', '08:00', 'Africa/Cairo');
    const snap = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 7,
      settings,
      periods: [dhuhrPeriod, ishaPeriod, dailyGroup],
      actions: [flexAction],
      targetVersions: [],
      dailyLogs: [],
      alarmRules: [fridayIshaRule],
    });

    // Multi-bound-last-only: flexAction only triggers on Isha (latest), NOT Dhuhr
    expect(snap.alarms.filter((a) => a.periodId === P_DHUHR_ID)).toHaveLength(0);
    // Partial weekday suppression: Monday (weekday 1) still emits legacy Isha, Friday (2026-06-19) emits custom only
    expect(
      snap.alarms.some(
        (a) => a.source === 'period_legacy' && a.periodId === P_ISHA_ID && a.islamicDate === '2026-06-15',
      ),
    ).toBe(true);
    expect(
      snap.alarms.some(
        (a) => a.source === 'period_legacy' && a.periodId === P_ISHA_ID && a.islamicDate === '2026-06-19',
      ),
    ).toBe(false);

    // When today's action is logged DONE, yesterday (2026-06-14) is STILL an unlogged 48h catch-up item ->
    // nightly_digest MUST fire pointing to /?view=qadaa&tab=catchup (exact parity with cron-window-eval.ts)!
    const doneToday: DailyLog = {
      action_id: A_DHUHR_ID,
      log_date: '2026-06-15',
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
      client_updated_at: '2026-06-15T07:00:00.000Z',
    };
    const snapCatchup = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 1,
      settings,
      periods: [dhuhrPeriod, ishaPeriod, dailyGroup],
      actions: [flexAction],
      targetVersions: [],
      dailyLogs: [doneToday],
      alarmRules: [],
    });
    const catchupDigest = snapCatchup.alarms.find(
      (a) => a.source === 'nightly_digest' && a.islamicDate === '2026-06-15',
    );
    expect(catchupDigest?.deepLinkUrl).toBe('/?view=qadaa&tab=catchup');

    // When active_from is today and today is DONE (0 catch-up, 0 unlogged), nightly_digest IS suppressed!
    const snapDone = buildNativeSchedulerSnapshot({
      nowMs,
      horizonDays: 1,
      settings,
      periods: [dhuhrPeriod, ishaPeriod, dailyGroup],
      actions: [{ ...flexAction, active_from: '2026-06-15' }],
      targetVersions: [],
      dailyLogs: [doneToday],
      alarmRules: [],
    });
    expect(
      snapDone.alarms.some(
        (a) => a.source === 'nightly_digest' && a.islamicDate === '2026-06-15',
      ),
    ).toBe(false);
  });
});
