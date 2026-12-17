import { describe, expect, it, vi } from 'vitest';
import { TUTORIAL_STEPS } from '@/client/components/onboarding-tutorial-steps';
import { getTutorialDismissedKey } from '@/client/components/onboarding-tutorial';
import { buildGlobalShortcutFromEvent } from '@/client/components/settings/desktop-hotkeys-quick-cards';
import { describePeriodWindowOffsetsAr } from '@/client/components/views/now-view/period-offset-hint';
import {
  emitAndroidUpdateResult,
  emitServerVersionDetected,
  getLastAndroidUpdateResult,
  getLatestDetectedServerVersion,
  isValidStrictSemver,
  subscribeAndroidUpdateResult,
  subscribeServerVersionDetected,
} from '@/client/runtime/client-update-bus';
import { buildStarterPack, type AppSettings, type Period } from '@/domain';

describe('v2.4.2 client regressions (QF-013, QF-014, QF-017, QF-018)', () => {
  it('QF-013: unified 9-step tour orders Now steps strictly top-to-bottom and scopes dismissal by userId', () => {
    expect(TUTORIAL_STEPS).toHaveLength(9);
    const nowIds = TUTORIAL_STEPS.filter((s) => s.view === 'now').map((s) => s.id);
    expect(nowIds).toEqual([
      'now-periods',
      'now-period-header',
      'now-bulk-actions',
      'now-logging',
    ]);
    expect(getTutorialDismissedKey('user-a')).not.toBe(
      getTutorialDismissedKey('user-b'),
    );
  });

  it('QF-014: describes non-zero morning period offsets clearly with localized Dhuhr time', () => {
    const basePeriod = buildStarterPack('2026-01-01').periods[0]!;
    const morningPeriod: Period = {
      ...basePeriod,
      id: 'p-morning',
      title: 'الصباح',
      side: 'TIME_BOUND',
      start_anchor: 'SUNRISE',
      start_offset_min: 15,
      end_anchor: 'DHUHR',
      end_offset_min: -10,
    };
    const settings = {
      rollover_mode: 'FAJR',
      iana_timezone: 'Africa/Cairo',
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
    } as unknown as AppSettings;

    const hint = describePeriodWindowOffsetsAr(
      morningPeriod,
      settings,
      '2026-12-16',
    );
    expect(hint).not.toBeNull();
    expect(hint?.shortLabel).toContain('الشروق +15د');
    expect(hint?.shortLabel).toContain('الظهر −10د');
    expect(hint?.tooltipDescription).toContain('11:51');

    const zeroOffsetPeriod: Period = {
      ...morningPeriod,
      start_offset_min: 0,
      end_offset_min: 0,
    };
    expect(
      describePeriodWindowOffsetsAr(zeroOffsetPeriod, settings, '2026-12-16'),
    ).toBeNull();
  });

  it('QF-017: buildGlobalShortcutFromEvent maps physical punctuation codes layout-independently (Arabic و == Comma)', () => {
    expect(
      buildGlobalShortcutFromEvent({
        ctrlKey: true,
        altKey: true,
        shiftKey: false,
        metaKey: false,
        code: 'Comma',
      }),
    ).toBe('Ctrl+Alt+,');

    expect(
      buildGlobalShortcutFromEvent({
        ctrlKey: true,
        altKey: true,
        shiftKey: false,
        metaKey: false,
        code: 'Period',
      }),
    ).toBe('Ctrl+Alt+.');

    expect(
      buildGlobalShortcutFromEvent({
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        code: 'Comma',
      }),
    ).toBeNull();
  });

  it('QF-018: client-update-bus validates strict SemVer server versions and broadcasts cached Android update results', () => {
    expect(isValidStrictSemver('2.4.2')).toBe(true);
    expect(isValidStrictSemver('2.4.2-rc1')).toBe(false);
    expect(isValidStrictSemver('invalid')).toBe(false);

    const received: string[] = [];
    const unsub = subscribeServerVersionDetected((v) => received.push(v));
    emitServerVersionDetected('not-a-version');
    emitServerVersionDetected('v9.8.7');
    emitServerVersionDetected('9.8.7'); // deduplicated
    unsub();

    expect(received).toEqual(['9.8.7']);
    expect(getLatestDetectedServerVersion()).toBe('9.8.7');

    const onAndroid = vi.fn();
    const unsubAndroid = subscribeAndroidUpdateResult(onAndroid);
    emitAndroidUpdateResult({
      enabled: true,
      currentVersion: '2.4.1',
      currentVersionCode: 20401,
      updateAvailable: true,
      latestVersion: '2.4.2',
      latestVersionCode: 20402,
      apkUrl: 'https://github.com/AhmedYasser332/Mohasba/releases/download/v2.4.2/mohasba-android-v2.4.2.apk',
      sha256: 'a'.repeat(64),
      minAndroidSdk: 24,
      incompatibleSdk: false,
      publishedAt: '2026-12-17T06:00:00Z',
    });
    unsubAndroid();

    expect(onAndroid).toHaveBeenCalledTimes(1);
    expect(getLastAndroidUpdateResult()?.latestVersion).toBe('2.4.2');
  });
});
