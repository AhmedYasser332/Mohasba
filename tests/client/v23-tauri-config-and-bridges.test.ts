import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  registerOriginSwitchCleanup,
  setConfiguredServerOrigin,
} from '@/client/runtime/server-config';
import {
  getStoredDeviceToken,
  registerNativeTokenStorage,
  resetDefaultTokenStorageForTests,
  setStoredDeviceToken,
} from '@/client/runtime/token-storage';

const TAURI_CONF_PATH = resolve(process.cwd(), 'src-tauri/tauri.conf.json');
const TAURI_RELEASE_CONF_PATH = resolve(
  process.cwd(),
  'src-tauri/tauri.release.conf.json',
);
const DEFAULT_CAP_PATH = resolve(
  process.cwd(),
  'src-tauri/capabilities/default.json',
);
const POPUP_CAP_PATH = resolve(
  process.cwd(),
  'src-tauri/capabilities/alarm-popup.json',
);
const POPUP_PERMS_PATH = resolve(
  process.cwd(),
  'src-tauri/permissions/alarm-popup-commands.toml',
);
const NSIS_HOOKS_PATH = resolve(
  process.cwd(),
  'src-tauri/nsis/installer-hooks.nsh',
);
const DESKTOP_ICO_PATH = resolve(
  process.cwd(),
  'src-tauri/icons/icon.ico',
);

const g = globalThis as Record<string, unknown>;
const origWindow = g.window;

function installMockNativeWindow() {
  const localStore = new Map<string, string>();
  g.window = {
    __TAURI_INTERNALS__: {},
    location: { protocol: 'http:', hostname: 'tauri.localhost', origin: 'http://tauri.localhost' },
    localStorage: {
      getItem: (k: string) => localStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        localStore.set(k, v);
      },
      removeItem: (k: string) => {
        localStore.delete(k);
      },
      clear: () => localStore.clear(),
    },
  };
  return { localStore };
}

describe('v2.3 Tauri v2 Config Security Pins & Cross-Origin Token Isolation', () => {
  afterEach(() => {
    resetDefaultTokenStorageForTests();
    if (origWindow === undefined) {
      delete g.window;
    } else {
      g.window = origWindow;
    }
  });

  it('pins useHttpsScheme:false and visible:false on both windows and keeps createUpdaterArtifacts split across release overlay', () => {
    const baseConf = JSON.parse(readFileSync(TAURI_CONF_PATH, 'utf8')) as {
      identifier: string;
      app: {
        withGlobalTauri: boolean;
        windows: Array<{
          label: string;
          visible?: boolean;
          focus?: boolean;
          useHttpsScheme?: boolean;
          height?: number;
        }>;
      };
      bundle: {
        createUpdaterArtifacts?: boolean;
        resources?: Record<string, string>;
      };
      plugins?: {
        updater?: {
          pubkey?: string;
          endpoints?: string[];
          windows?: { installMode?: string };
        };
      };
    };
    const releaseConf = JSON.parse(
      readFileSync(TAURI_RELEASE_CONF_PATH, 'utf8'),
    ) as { bundle: { createUpdaterArtifacts?: boolean } };

    expect(baseConf.identifier).toBe('me.medolingo.mohasba.desktop');
    expect(baseConf.app.withGlobalTauri).toBe(false);
    expect(baseConf.bundle.createUpdaterArtifacts).toBe(false);
    expect(releaseConf.bundle.createUpdaterArtifacts).toBe(true);
    expect(baseConf.bundle.resources).toEqual({
      '../public/sounds/natural/': 'sounds/natural/',
    });

    const mainWin = baseConf.app.windows.find((w) => w.label === 'main');
    const popupWin = baseConf.app.windows.find((w) => w.label === 'alarm-popup');
    expect(mainWin?.useHttpsScheme).toBe(false);
    expect(mainWin?.visible).toBe(false);
    expect(popupWin?.useHttpsScheme).toBe(false);
    expect(popupWin?.visible).toBe(false);
    expect(popupWin?.focus).toBe(false);
    expect(popupWin?.height).toBeGreaterThanOrEqual(330);
    expect(baseConf.plugins?.updater?.windows?.installMode).toBe('passive');
    expect(baseConf.plugins?.updater?.endpoints?.[0]).toContain('latest.json');
  });

  it('keeps productName Mohasba and configures UTF-8 BOM bilingual NSIS Start Menu hooks and brand icon', () => {
    const baseConf = JSON.parse(readFileSync(TAURI_CONF_PATH, 'utf8')) as {
      productName?: string;
      bundle?: {
        windows?: {
          nsis?: {
            installerHooks?: string;
            installerIcon?: string;
          };
        };
      };
    };

    expect(baseConf.productName).toBe('Mohasba');
    expect(baseConf.bundle?.windows?.nsis?.installerHooks).toBe('./nsis/installer-hooks.nsh');
    expect(baseConf.bundle?.windows?.nsis?.installerIcon).toBe('icons/icon.ico');

    const rawBytes = readFileSync(NSIS_HOOKS_PATH);
    // NSIS 3.x Unicode requires UTF-8 BOM (EF BB BF) for Arabic string literals
    expect(rawBytes[0]).toBe(0xef);
    expect(rawBytes[1]).toBe(0xbb);
    expect(rawBytes[2]).toBe(0xbf);

    const nshText = rawBytes.subarray(3).toString('utf8');
    expect(nshText).toContain('!macro NSIS_HOOK_POSTINSTALL');
    expect(nshText).toContain('!macro NSIS_HOOK_POSTUNINSTALL');
    expect(nshText).toContain('!macroend');
    expect(nshText).toContain('SetOutPath "$INSTDIR"');
    expect(nshText).toContain('${MAINBINARYNAME}.exe');
    expect(nshText).toContain('!insertmacro SetLnkAppUserModelId "$SMPROGRAMS\\جدول المحاسبة.lnk"');
    expect(nshText).toContain('Delete "$SMPROGRAMS\\جدول المحاسبة.lnk"');

    const icoBytes = readFileSync(DESKTOP_ICO_PATH);
    expect(icoBytes.length).toBeGreaterThan(4096);
    // ICO header: reserved=0x0000, type=0x0001 (icon), count >= 4 resolutions
    expect(icoBytes.readUInt16LE(0)).toBe(0);
    expect(icoBytes.readUInt16LE(2)).toBe(1);
    expect(icoBytes.readUInt16LE(4)).toBeGreaterThanOrEqual(4);
  });

  it('enforces least-privilege capabilities on main and alarm-popup windows', () => {
    const mainCap = JSON.parse(readFileSync(DEFAULT_CAP_PATH, 'utf8')) as {
      windows: string[];
      permissions: string[];
    };
    const popupCap = JSON.parse(readFileSync(POPUP_CAP_PATH, 'utf8')) as {
      windows: string[];
      permissions: string[];
    };

    expect(mainCap.windows).toEqual(['main']);
    for (const forbidden of [
      'updater:default',
      'process:allow-restart',
      'dialog:allow-open',
      'opener:allow-open-url',
      'global-shortcut:default',
    ]) {
      expect(mainCap.permissions).not.toContain(forbidden);
    }

    expect(popupCap.windows).toEqual(['alarm-popup']);
    expect(popupCap.permissions).toContain('alarm-popup-commands');
    for (const forbidden of [
      'core:window:allow-hide',
      'core:window:allow-set-focus',
      'main-commands',
      'updater:default',
      'opener:allow-open-url',
    ]) {
      expect(popupCap.permissions).not.toContain(forbidden);
    }

    const popupPermsToml = readFileSync(POPUP_PERMS_PATH, 'utf8');
    expect(popupPermsToml).toContain('allow-get-active-alarm');
    expect(popupPermsToml).toContain('allow-alarm-snooze');
    expect(popupPermsToml).toContain('allow-alarm-dismiss');
    expect(popupPermsToml).toContain('allow-alarm-open-main');
    expect(popupPermsToml).toContain('allow-alarm-confirm-followup');
    expect(popupPermsToml).not.toMatch(/keyring|oauth|prefs|updater|sync-scheduler/i);
  });

  it('preserves per-origin keyring drawers across server switches while invalidating in-memory token cache', async () => {
    const { localStore } = installMockNativeWindow();
    const drawers = new Map<string, { token: string; deviceId: string | null }>();

    registerNativeTokenStorage({
      scopedPerOrigin: true,
      async getToken() {
        const origin = localStore.get('mohasba.native.server_origin') ?? 'https://mohasba.medolingo.me';
        return drawers.get(origin)?.token ?? null;
      },
      async setToken(token, deviceId) {
        const origin = localStore.get('mohasba.native.server_origin') ?? 'https://mohasba.medolingo.me';
        drawers.set(origin, { token, deviceId: deviceId ?? null });
      },
      async clearToken() {
        const origin = localStore.get('mohasba.native.server_origin') ?? 'https://mohasba.medolingo.me';
        drawers.delete(origin);
      },
      async getDeviceId() {
        const origin = localStore.get('mohasba.native.server_origin') ?? 'https://mohasba.medolingo.me';
        return drawers.get(origin)?.deviceId ?? null;
      },
    });

    await setConfiguredServerOrigin('https://test.medolingo.me');
    await setStoredDeviceToken('mhb_dev.staging.tok', 'dev-staging');
    expect(await getStoredDeviceToken()).toBe('mhb_dev.staging.tok');

    // Switching to production must NOT leak staging token AND must NOT delete staging drawer
    await setConfiguredServerOrigin('https://mohasba.medolingo.me');
    expect(await getStoredDeviceToken()).toBeNull();
    expect(drawers.get('https://test.medolingo.me')?.token).toBe('mhb_dev.staging.tok');

    await setStoredDeviceToken('mhb_dev.prod.tok', 'dev-prod');
    expect(await getStoredDeviceToken()).toBe('mhb_dev.prod.tok');

    // Switching back to staging restores staging token cleanly
    await setConfiguredServerOrigin('https://test.medolingo.me');
    expect(await getStoredDeviceToken()).toBe('mhb_dev.staging.tok');
  });

  it('prevents concurrent stale getStoredDeviceToken reads from clobbering a fresher setStoredDeviceToken write', async () => {
    installMockNativeWindow();
    let resolveSlowRead!: (val: string | null) => void;
    const slowReadPromise = new Promise<string | null>((resolve) => {
      resolveSlowRead = resolve;
    });
    let currentToken: string | null = null;
    let firstRead = true;

    registerNativeTokenStorage({
      scopedPerOrigin: true,
      async getToken() {
        if (firstRead) {
          firstRead = false;
          return slowReadPromise;
        }
        return currentToken;
      },
      async setToken(token) {
        currentToken = token;
      },
      async clearToken() {
        currentToken = null;
      },
    });

    await setConfiguredServerOrigin('https://mohasba.medolingo.me');
    const inFlightRead = getStoredDeviceToken();
    await setStoredDeviceToken('mhb_dev.fresh.tok', 'dev-fresh');
    // Stale read resolves with null AFTER fresh login write
    resolveSlowRead(null);
    await inFlightRead;

    // Cache MUST still hold the fresh token (zero clobber)
    expect(await getStoredDeviceToken()).toBe('mhb_dev.fresh.tok');
  });

  it('invokes originSwitchCleanup on server origin change to wipe Rust scheduler state', async () => {
    installMockNativeWindow();
    let cleanupCalls = 0;
    registerOriginSwitchCleanup(async () => {
      cleanupCalls += 1;
    });

    await setConfiguredServerOrigin('https://mohasba.medolingo.me');
    const baseline = cleanupCalls;
    // Re-setting same origin does not trigger cleanup
    await setConfiguredServerOrigin('https://mohasba.medolingo.me');
    expect(cleanupCalls).toBe(baseline);

    // Switching to staging triggers cleanup once
    await setConfiguredServerOrigin('https://test.medolingo.me');
    expect(cleanupCalls).toBe(baseline + 1);
  });
});
