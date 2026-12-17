import type { NativeAndroidUpdateCheckResult } from './capacitor/capacitor-plugins';

export interface ClientUpdateRequiredInfo {
  minClientVersion: string;
  appVersion: string | null;
  message?: string | null;
}

type Listener = (info: ClientUpdateRequiredInfo | null) => void;
type ServerVersionListener = (version: string) => void;
type AndroidUpdateListener = (
  result: NativeAndroidUpdateCheckResult | null,
) => void;

const STRICT_SEMVER_RE = /^\d+\.\d+\.\d+$/;

let currentUpdateInfo: ClientUpdateRequiredInfo | null = null;
const listeners = new Set<Listener>();

let latestServerVersion: string | null = null;
const serverVersionListeners = new Set<ServerVersionListener>();

let lastAndroidUpdateResult: NativeAndroidUpdateCheckResult | null = null;
const androidUpdateListeners = new Set<AndroidUpdateListener>();

export function isValidStrictSemver(version: string | null | undefined): boolean {
  return typeof version === 'string' && STRICT_SEMVER_RE.test(version.trim());
}

export function emitServerVersionDetected(
  rawVersion: string | null | undefined,
): void {
  if (!rawVersion) return;
  const clean = rawVersion.trim().replace(/^v/i, '');
  if (!STRICT_SEMVER_RE.test(clean)) return;
  if (latestServerVersion === clean) return;
  latestServerVersion = clean;
  for (const listener of serverVersionListeners) {
    try {
      listener(clean);
    } catch {
      // ignore listener errors
    }
  }
}

export function getLatestDetectedServerVersion(): string | null {
  return latestServerVersion;
}

export function subscribeServerVersionDetected(
  listener: ServerVersionListener,
): () => void {
  serverVersionListeners.add(listener);
  return () => {
    serverVersionListeners.delete(listener);
  };
}

export function emitAndroidUpdateResult(
  result: NativeAndroidUpdateCheckResult | null,
): void {
  lastAndroidUpdateResult = result;
  for (const listener of androidUpdateListeners) {
    try {
      listener(result);
    } catch {
      // ignore listener errors
    }
  }
}

export function getLastAndroidUpdateResult(): NativeAndroidUpdateCheckResult | null {
  return lastAndroidUpdateResult;
}

export function subscribeAndroidUpdateResult(
  listener: AndroidUpdateListener,
): () => void {
  androidUpdateListeners.add(listener);
  return () => {
    androidUpdateListeners.delete(listener);
  };
}

export function notifyClientUpdateRequired(
  info: ClientUpdateRequiredInfo,
): void {
  currentUpdateInfo = info;
  if (info.appVersion) {
    emitServerVersionDetected(info.appVersion);
  }
  for (const listener of listeners) {
    try {
      listener(info);
    } catch {
      // ignore listener errors
    }
  }
}

export function clearClientUpdateRequired(): void {
  if (currentUpdateInfo === null) return;
  currentUpdateInfo = null;
  for (const listener of listeners) {
    try {
      listener(null);
    } catch {
      // ignore listener errors
    }
  }
}

export function getClientUpdateRequiredState(): ClientUpdateRequiredInfo | null {
  return currentUpdateInfo;
}

export function subscribeClientUpdateRequired(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
