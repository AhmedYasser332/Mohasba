export interface ClientUpdateRequiredInfo {
  minClientVersion: string;
  appVersion: string | null;
  message?: string | null;
}

type Listener = (info: ClientUpdateRequiredInfo | null) => void;

let currentUpdateInfo: ClientUpdateRequiredInfo | null = null;
const listeners = new Set<Listener>();

export function notifyClientUpdateRequired(
  info: ClientUpdateRequiredInfo,
): void {
  currentUpdateInfo = info;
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
