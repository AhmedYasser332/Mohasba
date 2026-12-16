import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createCapacitorOAuthBridge,
  parseCapacitorOAuthCallbackUrl,
  type CapacitorOAuthDeps,
} from '@/client/runtime/capacitor/capacitor-oauth-bridge';
import {
  dispatchAndroidBackButton,
  pushBackButtonHandler,
  resetCapacitorBackButtonForTests,
  setDefaultBackNavigationHandler,
} from '@/client/runtime/capacitor/capacitor-back-button';
import {
  isCapacitorHapticsEnabled,
  setCapacitorHapticsDriverForTests,
  setCapacitorHapticsEnabled,
  triggerCapacitorHaptic,
} from '@/client/runtime/capacitor/capacitor-haptics';
import {
  setMohasbaSecureStoragePluginForTests,
  type MohasbaSecureStoragePluginContract,
} from '@/client/runtime/capacitor/capacitor-plugins';
import {
  createCapacitorTokenStorageAdapter,
  getCapacitorKeystoreStatus,
  probeCapacitorKeystoreAvailability,
  resetCapacitorKeystoreStateForTests,
} from '@/client/runtime/capacitor/capacitor-token-storage';
import {
  getConfiguredServerOrigin,
  setConfiguredServerOrigin,
} from '@/client/runtime/server-config';
import {
  getStoredDeviceToken,
  registerNativeTokenStorage,
  resetDefaultTokenStorageForTests,
  setStoredDeviceToken,
} from '@/client/runtime/token-storage';

function makeMemoryLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function installCapacitorWindowMock(platform: 'android' | 'ios' = 'android') {
  const localStorage = makeMemoryLocalStorage();
  const win = {
    location: { protocol: 'https:', origin: 'https://localhost', href: 'https://localhost/' },
    localStorage,
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => platform,
    },
  };
  vi.stubGlobal('window', win);
  return { localStorage };
}

describe('v2.4 Capacitor Android Runtime Adapters', () => {
  beforeEach(() => {
    installCapacitorWindowMock('android');
    resetDefaultTokenStorageForTests();
    resetCapacitorKeystoreStateForTests();
    resetCapacitorBackButtonForTests();
    setMohasbaSecureStoragePluginForTests(null);
    setCapacitorHapticsDriverForTests(null);
    setConfiguredServerOrigin('https://mohasba.medolingo.me');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('isolates Keystore Bearer tokens per serverOrigin and fails closed to RAM-only without touching localStorage', async () => {
    const vault = new Map<string, { token: string; deviceId: string | null }>();
    let failWrites = false;

    const mockPlugin: MohasbaSecureStoragePluginContract = {
      async probe() {
        return { available: !failWrites, degradedToMemory: failWrites, reason: null };
      },
      async getToken({ serverOrigin }) {
        const entry = vault.get(serverOrigin) ?? null;
        return {
          token: entry?.token ?? null,
          deviceId: entry?.deviceId ?? null,
          degradedToMemory: false,
        };
      },
      async setToken({ serverOrigin, token, deviceId }) {
        if (failWrites) {
          throw new Error('KeyStoreException');
        }
        vault.set(serverOrigin, { token, deviceId: deviceId ?? null });
        return { ok: true, degradedToMemory: false };
      },
      async clearToken({ serverOrigin }) {
        vault.delete(serverOrigin);
        return { ok: true };
      },
    };

    setMohasbaSecureStoragePluginForTests(mockPlugin);
    registerNativeTokenStorage(createCapacitorTokenStorageAdapter());

    const probe = await probeCapacitorKeystoreAvailability();
    expect(probe.available).toBe(true);
    expect(getCapacitorKeystoreStatus().degradedToMemory).toBe(false);

    // Store Prod token
    await setStoredDeviceToken('mhs_dt_prod.secret', 'dev-prod-1');
    expect(await getStoredDeviceToken()).toBe('mhs_dt_prod.secret');

    // Switch to Staging origin -> isolated drawer returns null, Prod stays untouched
    setConfiguredServerOrigin('https://test.medolingo.me');
    expect(await getStoredDeviceToken()).toBeNull();
    await setStoredDeviceToken('mhs_dt_staging.secret', 'dev-stg-1');
    expect(await getStoredDeviceToken()).toBe('mhs_dt_staging.secret');

    // Switch back to Prod -> Prod token intact
    setConfiguredServerOrigin('https://mohasba.medolingo.me');
    expect(await getStoredDeviceToken()).toBe('mhs_dt_prod.secret');

    // Simulate Keystore write failure -> fails closed into process RAM, NEVER writes to localStorage
    failWrites = true;
    await setStoredDeviceToken('mhs_dt_ram_only.secret', 'dev-ram-1');
    expect(getCapacitorKeystoreStatus().degradedToMemory).toBe(true);
    expect(await getStoredDeviceToken()).toBe('mhs_dt_ram_only.secret');

    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i)!;
      const v = window.localStorage.getItem(k) ?? '';
      expect(v).not.toContain('mhs_dt_');
    }
  });

  it('executes Custom Tabs PKCE Google OAuth flow and survives browserFinished arriving slightly before appUrlOpen', async () => {
    expect(
      parseCapacitorOAuthCallbackUrl('mohasba://oauth/callback?ticket=tok123'),
    ).toEqual({ matched: true, ticket: 'tok123', error: null });
    expect(
      parseCapacitorOAuthCallbackUrl('mohasba://oauth/callback-evil?ticket=tok123'),
    ).toEqual({ matched: false });
    expect(
      parseCapacitorOAuthCallbackUrl('https://evil.example/?ticket=tok123'),
    ).toEqual({ matched: false });

    const vault = new Map<string, { token: string; deviceId: string | null }>();
    setMohasbaSecureStoragePluginForTests({
      async probe() {
        return { available: true, degradedToMemory: false };
      },
      async getToken({ serverOrigin }) {
        const entry = vault.get(serverOrigin) ?? null;
        return {
          token: entry?.token ?? null,
          deviceId: entry?.deviceId ?? null,
          degradedToMemory: false,
        };
      },
      async setToken({ serverOrigin, token, deviceId }) {
        vault.set(serverOrigin, { token, deviceId: deviceId ?? null });
        return { ok: true, degradedToMemory: false };
      },
      async clearToken({ serverOrigin }) {
        vault.delete(serverOrigin);
        return { ok: true };
      },
    });
    registerNativeTokenStorage(createCapacitorTokenStorageAdapter());

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/native/google/start')) {
        return new Response(
          JSON.stringify({
            ok: true,
            authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?mock=1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/auth/native/google/exchange')) {
        return new Response(
          JSON.stringify({
            status: 'authenticated',
            device_token: 'mhs_dt_oauth.secret123456',
            device_id: 'dev-android-oauth',
            user: {
              id: 'u1',
              username: 'ahmed',
              displayName: 'أحمد',
              isOwner: true,
              hasPassword: true,
              googleLinked: true,
              googleEmail: 'ahmed@example.com',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    let urlCb: ((e: { url: string }) => void) | null = null;
    let finishCb: (() => void) | null = null;
    const closeSpy = vi.fn(async () => {});

    const deps: CapacitorOAuthDeps = {
      openBrowser: async () => {
        // Simulate Custom Tab closing slightly BEFORE appUrlOpen fires!
        finishCb?.();
        setTimeout(() => {
          urlCb?.({ url: 'mohasba://oauth/callback?ticket=tkt-xyz' });
        }, 15);
      },
      closeBrowser: closeSpy,
      onAppUrlOpen: async (cb) => {
        urlCb = cb;
        // Simulate a stale retained appUrlOpen replayed synchronously upon addListener BEFORE openBrowser()
        cb({ url: 'mohasba://oauth/callback?error=stale_retained' });
        return { remove: async () => {} };
      },
      onBrowserFinished: async (cb) => {
        finishCb = cb;
        return { remove: async () => {} };
      },
    };

    const bridge = createCapacitorOAuthBridge(deps, { browserCloseGraceMs: 200 });
    const result = await bridge.startGoogleOAuth({ purpose: 'login' });

    expect(result.ok).toBe(true);
    expect(result.authenticatedUser?.username).toBe('ahmed');
    expect(getConfiguredServerOrigin()).toBe('https://mohasba.medolingo.me');
    expect(await getStoredDeviceToken()).toBe('mhs_dt_oauth.secret123456');
    expect(closeSpy).toHaveBeenCalled();
  });

  it('walks hardware back-button handlers LIFO and falls back to minimizeApp cleanly', async () => {
    const events: string[] = [];
    const minimizeSpy = vi.fn(async () => {
      events.push('minimize');
    });
    resetCapacitorBackButtonForTests(minimizeSpy);

    const removeBottom = pushBackButtonHandler(() => {
      events.push('bottom-pass');
      return false;
    });
    const removeTop = pushBackButtonHandler(() => {
      events.push('top-close-modal');
      return true;
    });

    expect(await dispatchAndroidBackButton()).toBe('consumed');
    expect(events).toEqual(['top-close-modal']);

    removeTop();
    setDefaultBackNavigationHandler(() => {
      events.push('navigate-now');
      return true;
    });
    expect(await dispatchAndroidBackButton()).toBe('consumed');
    expect(events).toEqual(['top-close-modal', 'bottom-pass', 'navigate-now']);

    setDefaultBackNavigationHandler(null);
    removeBottom();
    expect(await dispatchAndroidBackButton()).toBe('minimized');
    expect(minimizeSpy).toHaveBeenCalledTimes(1);
  });

  it('gates Capacitor Haptics by runtime and user preference', async () => {
    const impactSpy = vi.fn(async () => {});
    const notifSpy = vi.fn(async () => {});
    setCapacitorHapticsDriverForTests({
      impact: impactSpy,
      notification: notifSpy,
    });

    expect(isCapacitorHapticsEnabled()).toBe(true);
    expect(await triggerCapacitorHaptic('light')).toBe(true);
    expect(await triggerCapacitorHaptic('success')).toBe(true);
    expect(impactSpy).toHaveBeenCalledTimes(1);
    expect(notifSpy).toHaveBeenCalledTimes(1);

    setCapacitorHapticsEnabled(false);
    expect(isCapacitorHapticsEnabled()).toBe(false);
    expect(await triggerCapacitorHaptic('medium')).toBe(false);
    expect(impactSpy).toHaveBeenCalledTimes(1);
  });

  it('does not mark keystoreAvailable=true on empty read before probe and cleans up listeners on early OAuth cancel', async () => {
    setMohasbaSecureStoragePluginForTests({
      async probe() {
        return { available: false, degradedToMemory: true, reason: 'broken' };
      },
      async getToken() {
        return { token: null, deviceId: null, degradedToMemory: false };
      },
      async setToken() {
        return { ok: true, degradedToMemory: true };
      },
      async clearToken() {
        return { ok: true };
      },
    });
    registerNativeTokenStorage(createCapacitorTokenStorageAdapter());

    // Empty read before probe MUST NOT flip keystoreAvailable=true
    expect(await getStoredDeviceToken()).toBeNull();
    expect(getCapacitorKeystoreStatus().probed).toBe(false);
    expect(getCapacitorKeystoreStatus().available).toBe(false);

    // Early OAuth cancel during listener registration MUST remove late handle and NEVER open browser
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            ok: true,
            authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth?mock=2',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const removeSpy = vi.fn(async () => {});
    const openSpy = vi.fn(async () => {});
    let releaseListener!: () => void;
    const listenerGate = new Promise<void>((r) => {
      releaseListener = r;
    });
    let enteredListener!: () => void;
    const enteredPromise = new Promise<void>((r) => {
      enteredListener = r;
    });

    const bridge = createCapacitorOAuthBridge({
      openBrowser: openSpy,
      closeBrowser: async () => {},
      onAppUrlOpen: async () => {
        enteredListener();
        await listenerGate;
        return { remove: removeSpy };
      },
      onBrowserFinished: async () => ({ remove: async () => {} }),
    });

    const flowPromise = bridge.startGoogleOAuth({ purpose: 'login' });
    // Cancel strictly while onAppUrlOpen is awaiting
    await enteredPromise;
    await bridge.cancelGoogleOAuth?.();
    releaseListener();

    const res = await flowPromise;
    await new Promise((r) => setTimeout(r, 0));
    expect(res.ok).toBe(false);
    expect(openSpy).not.toHaveBeenCalled();
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });
});
