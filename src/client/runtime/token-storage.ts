import { detectClientRuntime } from './platform';

/**
 * Pluggable device Bearer token storage adapter.
 * Security invariant (`design.md`): NEVER persists long-lived Bearer tokens in `localStorage`
 * or `IndexedDB`.
 * - Default fallback is in-memory ONLY (+ ephemeral `sessionStorage` strictly in `vite_native_dev`
 *   so local dev reloads stay usable without touching disk-persisted `localStorage`).
 * - Tauri v2 (v2.3) and Capacitor Android (v2.4) shells call `registerNativeTokenStorage(...)`
 *   at boot to back this with OS Keyring / Stronghold or Android EncryptedSharedPreferences.
 */

const SESSION_TOKEN_KEY = 'mohasba.native.dev.device_token';
const SESSION_DEVICE_ID_KEY = 'mohasba.native.dev.device_id';

export interface TokenStorageAdapter {
  getToken: () => Promise<string | null>;
  setToken: (token: string, deviceId?: string | null) => Promise<void>;
  clearToken: () => Promise<void>;
  getDeviceId?: () => Promise<string | null>;
}

let memoryToken: string | null = null;
let memoryDeviceId: string | null = null;

function canUseDevSessionStorage(): boolean {
  return (
    typeof window !== 'undefined' &&
    detectClientRuntime() === 'vite_native_dev' &&
    typeof window.sessionStorage !== 'undefined'
  );
}

const defaultStorageAdapter: TokenStorageAdapter = {
  async getToken() {
    if (memoryToken) return memoryToken;
    if (canUseDevSessionStorage()) {
      try {
        return window.sessionStorage.getItem(SESSION_TOKEN_KEY) || null;
      } catch {
        return null;
      }
    }
    return null;
  },
  async setToken(token: string, deviceId?: string | null) {
    memoryToken = token;
    memoryDeviceId = deviceId ?? null;
    if (canUseDevSessionStorage()) {
      try {
        window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
        if (deviceId) {
          window.sessionStorage.setItem(SESSION_DEVICE_ID_KEY, deviceId);
        } else {
          window.sessionStorage.removeItem(SESSION_DEVICE_ID_KEY);
        }
      } catch {
        // ignore storage errors
      }
    }
  },
  async clearToken() {
    memoryToken = null;
    memoryDeviceId = null;
    if (canUseDevSessionStorage()) {
      try {
        window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
        window.sessionStorage.removeItem(SESSION_DEVICE_ID_KEY);
      } catch {
        // ignore storage errors
      }
    }
  },
  async getDeviceId() {
    if (memoryDeviceId) return memoryDeviceId;
    if (canUseDevSessionStorage()) {
      try {
        return window.sessionStorage.getItem(SESSION_DEVICE_ID_KEY) || null;
      } catch {
        return null;
      }
    }
    return null;
  },
};

let activeAdapter: TokenStorageAdapter = defaultStorageAdapter;
let cachedToken: string | null | undefined = undefined;
let cachedDeviceId: string | null | undefined = undefined;

export function registerNativeTokenStorage(adapter: TokenStorageAdapter): void {
  activeAdapter = adapter;
  cachedToken = undefined;
  cachedDeviceId = undefined;
}

export async function getStoredDeviceToken(): Promise<string | null> {
  if (cachedToken !== undefined) {
    return cachedToken;
  }
  const token = await activeAdapter.getToken();
  cachedToken = token && token.trim().length > 0 ? token.trim() : null;
  return cachedToken;
}

export async function setStoredDeviceToken(
  token: string,
  deviceId?: string | null,
): Promise<void> {
  const clean = token.trim();
  const cleanDeviceId = deviceId ? deviceId.trim() : null;
  await activeAdapter.setToken(clean, cleanDeviceId);
  cachedToken = clean || null;
  cachedDeviceId = cleanDeviceId;
}

export async function clearStoredDeviceToken(): Promise<void> {
  await activeAdapter.clearToken();
  cachedToken = null;
  cachedDeviceId = null;
}

export async function getStoredDeviceTokenId(): Promise<string | null> {
  if (cachedDeviceId !== undefined) {
    return cachedDeviceId;
  }
  if (!activeAdapter.getDeviceId) {
    cachedDeviceId = null;
    return null;
  }
  const id = await activeAdapter.getDeviceId();
  cachedDeviceId = id && id.trim().length > 0 ? id.trim() : null;
  return cachedDeviceId;
}
