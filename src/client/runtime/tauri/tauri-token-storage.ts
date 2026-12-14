import { getConfiguredServerOrigin } from '../server-config';
import {
  registerNativeTokenStorage,
  type TokenStorageAdapter,
} from '../token-storage';
import { isTauriDesktopRuntime, tauriInvoke } from './tauri-invoke';

interface KeyringProbeResult {
  available: boolean;
  reason?: string | null;
}

interface KeyringTokenEntry {
  token: string;
  device_id: string | null;
}

const PROBE_TIMEOUT_RETRY_COOLDOWN_MS = 10_000;

let keyringAvailable: boolean | null = null;
let keyringUnavailableReason: string | null = null;
let lastProbeTimeoutAt = 0;
let inFlightProbe: Promise<KeyringProbeResult> | null = null;
const ramFallbackStore = new Map<string, KeyringTokenEntry>();
const ramFallbackOrigins = new Set<string>();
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

export function getTauriKeyringStatus(): {
  probed: boolean;
  available: boolean;
  ramFallbackActive: boolean;
  reason: string | null;
} {
  const activeOrigin = getConfiguredServerOrigin().trim();
  const originInRam = Boolean(activeOrigin && ramFallbackOrigins.has(activeOrigin));
  return {
    probed: keyringAvailable !== null,
    available: keyringAvailable === true && !originInRam,
    ramFallbackActive:
      isTauriDesktopRuntime() && (keyringAvailable === false || originInRam),
    reason: keyringUnavailableReason,
  };
}

export function subscribeTauriKeyringStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getNormalizedOriginOrThrow(): string {
  const origin = getConfiguredServerOrigin().trim();
  if (!origin) {
    throw new Error('Server origin is not configured.');
  }
  return origin;
}

export async function probeTauriKeyringAvailability(): Promise<KeyringProbeResult> {
  if (!isTauriDesktopRuntime()) {
    return { available: false, reason: 'not_tauri' };
  }
  if (inFlightProbe) {
    return inFlightProbe;
  }
  inFlightProbe = (async () => {
    try {
      const res = await tauriInvoke<KeyringProbeResult>('keyring_probe');
      keyringAvailable = Boolean(res.available);
      keyringUnavailableReason = res.available
        ? null
        : (res.reason ?? 'unavailable');
      if (keyringUnavailableReason === 'probe_timeout') {
        lastProbeTimeoutAt = Date.now();
      } else {
        lastProbeTimeoutAt = 0;
      }
      notifyListeners();
      return res;
    } catch (err) {
      keyringAvailable = false;
      keyringUnavailableReason =
        err instanceof Error ? err.message : 'keyring_probe_failed';
      notifyListeners();
      return { available: false, reason: keyringUnavailableReason };
    } finally {
      inFlightProbe = null;
    }
  })();
  return inFlightProbe;
}

async function ensureProbedBeforeAccess(): Promise<void> {
  if (keyringAvailable === null) {
    await probeTauriKeyringAvailability();
    return;
  }
  if (
    keyringUnavailableReason === 'probe_timeout' &&
    Date.now() - lastProbeTimeoutAt >= PROBE_TIMEOUT_RETRY_COOLDOWN_MS
  ) {
    await probeTauriKeyringAvailability();
  }
}

export function createTauriTokenStorageAdapter(): TokenStorageAdapter {
  const readEntry = async (): Promise<KeyringTokenEntry | null> => {
    await ensureProbedBeforeAccess();
    const origin = getNormalizedOriginOrThrow();
    if (keyringAvailable === false || ramFallbackOrigins.has(origin)) {
      const ramEntry = ramFallbackStore.get(origin);
      if (ramEntry) return ramEntry;
      if (
        keyringAvailable === false &&
        keyringUnavailableReason === 'probe_timeout'
      ) {
        // Throw transient error so token-storage does NOT cache `null` while OS vault is still locked
        throw new Error('OS keyring probe timed out; retry after unlock.');
      }
      return null;
    }
    // Let transient keyring read errors propagate so token-storage does NOT poison cache with null
    const entry = await tauriInvoke<KeyringTokenEntry | null>('keyring_get', {
      serverOrigin: origin,
    });
    return entry ?? null;
  };

  return {
    scopedPerOrigin: true,
    async getToken() {
      const entry = await readEntry();
      return entry?.token ?? null;
    },
    async getDeviceId() {
      const entry = await readEntry();
      return entry?.device_id ?? null;
    },
    async setToken(token: string, deviceId?: string | null) {
      await ensureProbedBeforeAccess();
      const origin = getNormalizedOriginOrThrow();
      const entry: KeyringTokenEntry = {
        token,
        device_id: deviceId ?? null,
      };
      if (keyringAvailable === false) {
        ramFallbackOrigins.add(origin);
        ramFallbackStore.set(origin, entry);
        notifyListeners();
        return;
      }
      try {
        await tauriInvoke<void>('keyring_set', {
          serverOrigin: origin,
          token,
          deviceId: deviceId ?? null,
        });
        ramFallbackOrigins.delete(origin);
        ramFallbackStore.delete(origin);
        notifyListeners();
      } catch {
        // Fail-closed per-origin: RAM-only fallback for this origin without breaking other server drawers
        ramFallbackOrigins.add(origin);
        keyringUnavailableReason = 'keyring_write_failed';
        ramFallbackStore.set(origin, entry);
        notifyListeners();
      }
    },
    async clearToken() {
      await ensureProbedBeforeAccess();
      const origin = getNormalizedOriginOrThrow();
      ramFallbackOrigins.delete(origin);
      ramFallbackStore.delete(origin);
      notifyListeners();
      if (keyringAvailable === false) return;
      try {
        await tauriInvoke<void>('keyring_clear', { serverOrigin: origin });
      } catch {
        // ignore missing entry errors
      }
    },
  };
}

export function registerTauriTokenStorage(): void {
  if (!isTauriDesktopRuntime()) return;
  registerNativeTokenStorage(createTauriTokenStorageAdapter());
  void probeTauriKeyringAvailability();
}
