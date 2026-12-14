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
const SERVER_ORIGIN_STORAGE_KEY = 'mohasba.native.server_origin';

export interface TokenStorageAdapter {
  getToken: () => Promise<string | null>;
  setToken: (token: string, deviceId?: string | null) => Promise<void>;
  clearToken: () => Promise<void>;
  getDeviceId?: () => Promise<string | null>;
  /** True when the adapter maintains isolated per-origin drawers (e.g. OS Keyring). */
  scopedPerOrigin?: boolean;
}

let memoryTokenByOrigin = new Map<string, string>();
let memoryDeviceIdByOrigin = new Map<string, string | null>();
let originResolver: (() => string) | null = null;

/**
 * Allows `server-config.ts` to register the canonical origin resolver without introducing
 * a circular module dependency, preventing `'__default__'` vs default-origin key drift.
 */
export function registerTokenOriginResolver(resolver: () => string): void {
  originResolver = resolver;
}

function readCurrentOriginCacheKey(): string {
  if (originResolver) {
    const resolved = originResolver().trim();
    if (resolved.length > 0) {
      return resolved.toLowerCase().replace(/\/+$/, '');
    }
  }
  if (typeof window === 'undefined') return '__default__';
  try {
    const raw = window.localStorage.getItem(SERVER_ORIGIN_STORAGE_KEY);
    if (raw && raw.trim().length > 0) {
      return raw.trim().toLowerCase().replace(/\/+$/, '');
    }
  } catch {
    // ignore storage errors
  }
  return '__default__';
}

function canUseDevSessionStorage(): boolean {
  return (
    typeof window !== 'undefined' &&
    detectClientRuntime() === 'vite_native_dev' &&
    typeof window.sessionStorage !== 'undefined'
  );
}

const defaultStorageAdapter: TokenStorageAdapter = {
  async getToken() {
    const originKey = readCurrentOriginCacheKey();
    const inMem = memoryTokenByOrigin.get(originKey);
    if (inMem) return inMem;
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
    const originKey = readCurrentOriginCacheKey();
    memoryTokenByOrigin.set(originKey, token);
    memoryDeviceIdByOrigin.set(originKey, deviceId ?? null);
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
    const originKey = readCurrentOriginCacheKey();
    memoryTokenByOrigin.delete(originKey);
    memoryDeviceIdByOrigin.delete(originKey);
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
    const originKey = readCurrentOriginCacheKey();
    const inMem = memoryDeviceIdByOrigin.get(originKey);
    if (inMem) return inMem;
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
let cachedOriginKey: string | undefined = undefined;
let cachedToken: string | null | undefined = undefined;
let cachedDeviceId: string | null | undefined = undefined;
let cacheEpoch = 0;

function ensureCacheMatchesOrigin(): string {
  const originKey = readCurrentOriginCacheKey();
  if (cachedOriginKey !== originKey) {
    cacheEpoch += 1;
    cachedOriginKey = originKey;
    cachedToken = undefined;
    cachedDeviceId = undefined;
  }
  return originKey;
}

/**
 * Invalidates the in-memory token cache WITHOUT deleting persisted credentials from
 * the previous server's OS Keyring drawer (used synchronously on server origin switches).
 */
export function invalidateStoredTokenCache(): void {
  cacheEpoch += 1;
  cachedOriginKey = undefined;
  cachedToken = undefined;
  cachedDeviceId = undefined;
}

export function isTokenStorageScopedPerOrigin(): boolean {
  return activeAdapter.scopedPerOrigin === true;
}

export function registerNativeTokenStorage(adapter: TokenStorageAdapter): void {
  activeAdapter = adapter;
  invalidateStoredTokenCache();
}

export function resetDefaultTokenStorageForTests(): void {
  activeAdapter = defaultStorageAdapter;
  memoryTokenByOrigin = new Map();
  memoryDeviceIdByOrigin = new Map();
  invalidateStoredTokenCache();
}

export async function getStoredDeviceToken(): Promise<string | null> {
  const originKey = ensureCacheMatchesOrigin();
  if (cachedToken !== undefined) {
    return cachedToken;
  }
  const startEpoch = cacheEpoch;
  let token: string | null;
  try {
    token = await activeAdapter.getToken();
  } catch {
    // Transient keyring read/timeout error: do NOT poison cache with `null`
    return null;
  }
  const normalized = token && token.trim().length > 0 ? token.trim() : null;
  if (cacheEpoch === startEpoch && readCurrentOriginCacheKey() === originKey) {
    cachedOriginKey = originKey;
    cachedToken = normalized;
  }
  return normalized;
}

export async function setStoredDeviceToken(
  token: string,
  deviceId?: string | null,
): Promise<void> {
  const originKey = ensureCacheMatchesOrigin();
  const writeEpoch = ++cacheEpoch;
  const clean = token.trim();
  const cleanDeviceId = deviceId ? deviceId.trim() : null;
  await activeAdapter.setToken(clean, cleanDeviceId);
  if (cacheEpoch === writeEpoch && readCurrentOriginCacheKey() === originKey) {
    cachedOriginKey = originKey;
    cachedToken = clean || null;
    cachedDeviceId = cleanDeviceId;
  }
}

export async function clearStoredDeviceToken(): Promise<void> {
  const originKey = ensureCacheMatchesOrigin();
  const clearEpoch = ++cacheEpoch;
  await activeAdapter.clearToken();
  if (cacheEpoch === clearEpoch && readCurrentOriginCacheKey() === originKey) {
    cachedOriginKey = originKey;
    cachedToken = null;
    cachedDeviceId = null;
  }
}

export async function getStoredDeviceTokenId(): Promise<string | null> {
  const originKey = ensureCacheMatchesOrigin();
  if (cachedDeviceId !== undefined) {
    return cachedDeviceId;
  }
  if (!activeAdapter.getDeviceId) {
    cachedDeviceId = null;
    return null;
  }
  const startEpoch = cacheEpoch;
  let id: string | null;
  try {
    id = await activeAdapter.getDeviceId();
  } catch {
    return null;
  }
  const normalized = id && id.trim().length > 0 ? id.trim() : null;
  if (cacheEpoch === startEpoch && readCurrentOriginCacheKey() === originKey) {
    cachedOriginKey = originKey;
    cachedDeviceId = normalized;
  }
  return normalized;
}
