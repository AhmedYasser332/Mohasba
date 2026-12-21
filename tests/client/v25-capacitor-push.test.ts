import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetAndroidPushSyncMemoForTests,
  setAndroidAnnouncementsPushEnabled,
  syncAndroidFcmTokenToServer,
  unregisterAndroidFcmTokenFromServer,
} from '../../src/client/runtime/capacitor/capacitor-push';
import {
  setMohasbaPushPluginForTests,
  type MohasbaPushPluginContract,
} from '../../src/client/runtime/capacitor/capacitor-plugins';

describe('v2.5 Capacitor Android FCM push bridge', () => {
  const fetchSpy = vi.fn();
  let mockPlugin: MohasbaPushPluginContract;

  beforeEach(() => {
    vi.restoreAllMocks();
    resetAndroidPushSyncMemoForTests();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => 'https://mohasba.medolingo.me',
        setItem: () => {},
        removeItem: () => {},
      },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'android',
      },
    });
    mockPlugin = {
      getPushStatus: vi.fn(async () => ({
        fcmCompiled: true,
        fcmToken: 'fcm-token-abc123456',
        announcementsEnabled: true,
      })),
      setAnnouncementsEnabled: vi.fn(async ({ enabled }) => ({
        ok: true,
        announcementsEnabled: enabled,
      })),
      setPendingLogout: vi.fn(async () => ({ ok: true })),
      savePendingOAuthPkce: vi.fn(async () => ({ ok: true })),
      getPendingOAuthPkce: vi.fn(async () => ({ payloadJson: null })),
      clearPendingOAuthPkce: vi.fn(async () => ({ ok: true })),
      consumePendingOAuthCallbackUrl: vi.fn(async () => ({ url: null })),
    };
    setMohasbaPushPluginForTests(mockPlugin);
  });

  afterEach(() => {
    setMohasbaPushPluginForTests(null);
    resetAndroidPushSyncMemoForTests();
    vi.unstubAllGlobals();
  });

  it('registers fcm_token WITHOUT announcements_enabled and deduplicates repeat calls', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const first = await syncAndroidFcmTokenToServer();
    const second = await syncAndroidFcmTokenToServer();

    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://mohasba.medolingo.me/api/auth/native/devices/push-token');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({ fcm_token: 'fcm-token-abc123456' });
    expect('announcements_enabled' in body).toBe(false);
  });

  it('updates native preference and forwards announcements_enabled on explicit toggle', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const res = await setAndroidAnnouncementsPushEnabled(false);

    expect(res).toEqual({ ok: true, announcementsEnabled: false });
    expect(mockPlugin.setAnnouncementsEnabled).toHaveBeenCalledWith({ enabled: false });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchSpy.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body).toEqual({
      fcm_token: 'fcm-token-abc123456',
      announcements_enabled: false,
    });
  });

  it('sends DELETE on sign-out and clears deduplication memo', async () => {
    fetchSpy.mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    await syncAndroidFcmTokenToServer();
    await unregisterAndroidFcmTokenFromServer();
    await syncAndroidFcmTokenToServer();

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect((fetchSpy.mock.calls[1] as [string, RequestInit])[1].method).toBe('DELETE');
  });

  it('re-registers FCM token when userId changes on the same origin', async () => {
    fetchSpy.mockImplementation(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    await syncAndroidFcmTokenToServer({ userId: 'user-a' });
    await syncAndroidFcmTokenToServer({ userId: 'user-a' });
    await syncAndroidFcmTokenToServer({ userId: 'user-b' });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
