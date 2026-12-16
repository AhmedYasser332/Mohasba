import { getConfiguredServerOrigin } from '../server-config';
import {
  registerNativeTokenStorage,
  type TokenStorageAdapter,
} from '../token-storage';
import {
  getMohasbaSecureStoragePlugin,
  isCapacitorNativeRuntime,
  type SecureStorageProbeResponse,
} from './capacitor-plugins';

interface KeystoreTokenEntry {
  token: string;
  deviceId: string | null;
}

let keystoreAvailable: boolean | null = null;
let keystoreReason: string | null = null;
let inFlightProbe: Promise<SecureStorageProbeResponse> | null = null;
const ramFallbackStore = new Map<string, KeystoreTokenEntry>();
const degradedOrigins = new Set<string>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

function getNormalizedOriginOrThrow(): string {
  const origin = getConfiguredServerOrigin().trim().toLowerCase().replace(/\/+$/, '');
  if (!origin) {
    throw new Error('Server origin is not configured.');
  }
  return origin;
}

export function getCapacitorKeystoreStatus(): {
  probed: boolean;
  available: boolean;
  degradedToMemory: boolean;
  reason: string | null;
} {
  const activeOrigin = getConfiguredServerOrigin()
    .trim()
    .toLowerCase()
    .replace(/\/+$/, '');
  const originDegraded = Boolean(activeOrigin && degradedOrigins.has(activeOrigin));
  return {
    probed: keystoreAvailable !== null,
    available: keystoreAvailable === true && !originDegraded,
    degradedToMemory:
      isCapacitorNativeRuntime() && (keystoreAvailable === false || originDegraded),
    reason: keystoreReason,
  };
}

export function subscribeCapacitorKeystoreStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function probeCapacitorKeystoreAvailability(): Promise<SecureStorageProbeResponse> {
  if (!isCapacitorNativeRuntime()) {
    return { available: false, degradedToMemory: false, reason: 'not_capacitor' };
  }
  if (inFlightProbe) return inFlightProbe;
  inFlightProbe = (async () => {
    try {
      const origin = getConfiguredServerOrigin().trim();
      const res = await getMohasbaSecureStoragePlugin().probe({
        serverOrigin: origin || undefined,
      });
      keystoreAvailable = Boolean(res.available);
      keystoreReason = res.available ? null : (res.reason ?? 'keystore_unavailable');
      if (res.degradedToMemory && origin) {
        degradedOrigins.add(origin.toLowerCase().replace(/\/+$/, ''));
      }
      notifyListeners();
      return res;
    } catch (err) {
      keystoreAvailable = false;
      keystoreReason = err instanceof Error ? err.message : 'keystore_probe_failed';
      notifyListeners();
      return {
        available: false,
        degradedToMemory: true,
        reason: keystoreReason,
      };
    } finally {
      inFlightProbe = null;
    }
  })();
  return inFlightProbe;
}

export function createCapacitorTokenStorageAdapter(): TokenStorageAdapter {
  const readEntry = async (): Promise<KeystoreTokenEntry | null> => {
    const origin = getNormalizedOriginOrThrow();
    const ramEntry = ramFallbackStore.get(origin);
    if (ramEntry) return ramEntry;

    const res = await getMohasbaSecureStoragePlugin().getToken({
      serverOrigin: origin,
    });
    const hasToken = Boolean(res.token && res.token.trim().length > 0);
    if (res.degradedToMemory) {
      if (!degradedOrigins.has(origin)) {
        degradedOrigins.add(origin);
        notifyListeners();
      }
    } else if (hasToken) {
      // Only confirm keystoreAvailable when an encrypted token was genuinely decrypted
      const changed =
        degradedOrigins.delete(origin) ||
        keystoreAvailable !== true ||
        keystoreReason !== null;
      keystoreAvailable = true;
      keystoreReason = null;
      if (changed) notifyListeners();
    }
    if (!hasToken) {
      return null;
    }
    return {
      token: res.token!.trim(),
      deviceId: res.deviceId ? res.deviceId.trim() : null,
    };
  };

  return {
    scopedPerOrigin: true,
    async getToken() {
      const entry = await readEntry();
      return entry?.token ?? null;
    },
    async getDeviceId() {
      const entry = await readEntry();
      return entry?.deviceId ?? null;
    },
    async setToken(token: string, deviceId?: string | null) {
      const origin = getNormalizedOriginOrThrow();
      const cleanToken = token.trim();
      const cleanDeviceId = deviceId ? deviceId.trim() : null;
      try {
        const res = await getMohasbaSecureStoragePlugin().setToken({
          serverOrigin: origin,
          token: cleanToken,
          deviceId: cleanDeviceId,
        });
        if (res.degradedToMemory) {
          degradedOrigins.add(origin);
          ramFallbackStore.set(origin, {
            token: cleanToken,
            deviceId: cleanDeviceId,
          });
        } else {
          degradedOrigins.delete(origin);
          ramFallbackStore.delete(origin);
          keystoreAvailable = true;
          keystoreReason = null;
        }
        notifyListeners();
      } catch {
        // Fail-closed: await disk purge before returning so a delayed clear cannot race a subsequent retry write,
        // and keep the new token strictly in process RAM (NEVER localStorage/IndexedDB).
        await getMohasbaSecureStoragePlugin()
          .clearToken({ serverOrigin: origin })
          .catch(() => {});
        degradedOrigins.add(origin);
        keystoreAvailable = false;
        keystoreReason = 'keystore_write_failed';
        ramFallbackStore.set(origin, {
          token: cleanToken,
          deviceId: cleanDeviceId,
        });
        notifyListeners();
      }
    },
    async clearToken() {
      const origin = getNormalizedOriginOrThrow();
      ramFallbackStore.delete(origin);
      degradedOrigins.delete(origin);
      notifyListeners();
      try {
        await getMohasbaSecureStoragePlugin().clearToken({
          serverOrigin: origin,
        });
      } catch {
        // ignore clear error
      }
    },
  };
}

export function registerCapacitorTokenStorage(): void {
  if (!isCapacitorNativeRuntime()) return;
  registerNativeTokenStorage(createCapacitorTokenStorageAdapter());
  void probeCapacitorKeystoreAvailability();
}

export function resetCapacitorKeystoreStateForTests(): void {
  keystoreAvailable = null;
  keystoreReason = null;
  inFlightProbe = null;
  ramFallbackStore.clear();
  degradedOrigins.clear();
  listeners.clear();
}
