import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveAccessibleSection } from '@/client/components/settings/settings-nav-config';
import { searchSettingsIndex } from '@/client/components/settings/settings-search-index';
import {
  getAndroidAlarmPrefs,
  updateAndroidAlarmPrefs,
} from '@/client/runtime/capacitor/capacitor-alarm-prefs';
import { isCapacitorHapticsEnabled } from '@/client/runtime/capacitor/capacitor-haptics';
import {
  setMohasbaAlarmSchedulerPluginForTests,
  setMohasbaAppUpdaterPluginForTests,
  type MohasbaAlarmSchedulerPluginContract,
  type MohasbaAppUpdaterPluginContract,
} from '@/client/runtime/capacitor/capacitor-plugins';
import {
  checkAndroidApkUpdate,
  downloadAndVerifyAndroidApk,
  getAndroidUpdaterCapabilities,
  installVerifiedAndroidApk,
} from '@/client/runtime/capacitor/capacitor-updater';

describe('v2.4 Android Settings visibility, search & updater adapters', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
      },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
  });

  afterEach(() => {
    setMohasbaAlarmSchedulerPluginForTests(null);
    setMohasbaAppUpdaterPluginForTests(null);
    vi.stubGlobal('window', originalWindow);
  });

  it('exposes the android settings section and search entries strictly on Android runtime', () => {
    expect(
      resolveAccessibleSection('android', {
        isOwner: false,
        isDesktopSurface: false,
        isAndroidSurface: true,
        isNative: true,
        hideDesktopOnlyControls: true,
      }),
    ).toBe('android');

    expect(
      resolveAccessibleSection('android', {
        isOwner: true,
        isDesktopSurface: true,
        isAndroidSurface: false,
        isNative: true,
        hideDesktopOnlyControls: false,
      }),
    ).toBe('general');

    const androidHits = searchSettingsIndex('ويدجت', {
      isOwner: false,
      isDesktopSurface: false,
      isAndroidSurface: true,
      isNative: true,
      hideDesktopOnlyControls: true,
    });
    expect(androidHits.some((e) => e.id === 'android-widgets')).toBe(true);

    const webHits = searchSettingsIndex('ويدجت', {
      isOwner: false,
      isDesktopSurface: false,
      isAndroidSurface: false,
      isNative: false,
      hideDesktopOnlyControls: false,
    });
    expect(webHits.some((e) => e.sectionKey === 'android')).toBe(false);
  });

  it('syncs hapticsEnabled into local haptics toggle when loading or updating alarm prefs', async () => {
    const mockScheduler: MohasbaAlarmSchedulerPluginContract = {
      getAlarmPrefs: vi.fn().mockResolvedValue({
        autoSilenceSec: 120,
        gentleVolumeRampEnabled: true,
        desktopPriorityDelaySec: 15,
        alarmVolume: 0.85,
        alarmVibrate: true,
        hapticsEnabled: false,
        mutedUntilMs: null,
        alarmPrivacyMode: true,
      }),
      updateAlarmPrefs: vi.fn().mockResolvedValue({
        autoSilenceSec: 180,
        gentleVolumeRampEnabled: true,
        desktopPriorityDelaySec: 10,
        alarmVolume: 0.9,
        alarmVibrate: true,
        hapticsEnabled: true,
        mutedUntilMs: null,
        alarmPrivacyMode: true,
      }),
      rescheduleAlarms: vi.fn().mockResolvedValue({ scheduledCount: 12 }),
      cancelAllAlarms: vi.fn().mockResolvedValue({ ok: true }),
      testNaturalSound: vi.fn().mockResolvedValue({ ok: true }),
      getReliabilityStatus: vi.fn(),
      openReliabilitySetting: vi.fn(),
    };
    setMohasbaAlarmSchedulerPluginForTests(mockScheduler);

    const loaded = await getAndroidAlarmPrefs();
    expect(loaded.hapticsEnabled).toBe(false);
    expect(isCapacitorHapticsEnabled()).toBe(false);

    const updated = await updateAndroidAlarmPrefs({ hapticsEnabled: true });
    expect(updated.autoSilenceSec).toBe(180);
    expect(isCapacitorHapticsEnabled()).toBe(true);
  });

  it('delegates GitHub APK check/download/install cleanly through MohasbaAppUpdater', async () => {
    const sha = 'a'.repeat(64);
    const mockUpdater: MohasbaAppUpdaterPluginContract = {
      getUpdateCapabilities: vi.fn().mockResolvedValue({
        enabled: true,
        flavor: 'github',
        currentVersion: '2.4.0',
        currentVersionCode: 20400,
        canRequestPackageInstalls: true,
      }),
      checkForUpdate: vi.fn().mockResolvedValue({
        enabled: true,
        updateAvailable: true,
        currentVersion: '2.4.0',
        currentVersionCode: 20400,
        latestVersion: '2.4.1',
        latestVersionCode: 20401,
        apkUrl:
          'https://github.com/AhmedYasser332/Mohasba/releases/download/v2.4.1/mohasba-android-v2.4.1.apk',
        sha256: sha,
        minAndroidSdk: 24,
        publishedAt: '2026-12-16T00:00:00Z',
        incompatibleSdk: false,
      }),
      downloadAndVerifyUpdate: vi.fn().mockResolvedValue({
        ok: true,
        verifiedSha256: sha,
        errorCode: null,
        errorMessage: null,
      }),
      installVerifiedUpdate: vi.fn().mockResolvedValue({
        ok: true,
        needsUnknownSourcesPermission: false,
        errorCode: null,
        errorMessage: null,
      }),
      openUnknownSourcesSettings: vi.fn().mockResolvedValue({ ok: true }),
    };
    setMohasbaAppUpdaterPluginForTests(mockUpdater);

    const caps = await getAndroidUpdaterCapabilities();
    expect(caps?.enabled).toBe(true);
    expect(caps?.flavor).toBe('github');

    const check = await checkAndroidApkUpdate();
    expect(check?.updateAvailable).toBe(true);

    const dl = await downloadAndVerifyAndroidApk({
      apkUrl: check!.apkUrl!,
      sha256: check!.sha256!,
      versionCode: check!.latestVersionCode!,
      minAndroidSdk: check!.minAndroidSdk!,
    });
    expect(dl.ok).toBe(true);
    expect(dl.verifiedSha256).toBe(sha);

    const inst = await installVerifiedAndroidApk();
    expect(inst.ok).toBe(true);
  });
});
