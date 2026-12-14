import { flushPendingIdbTransactions } from '../../db/idb';
import { isTauriDesktopRuntime, tauriInvoke, tauriListen } from './tauri-invoke';

export type DesktopUpdateStateKind =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'up_to_date'
  | 'unsupported_package'
  | 'error';

export interface DesktopUpdateStatus {
  state: DesktopUpdateStateKind;
  version: string | null;
  notes: string | null;
  progressPercent: number | null;
  error: string | null;
  releaseUrl: string;
  canAutoInstallOnQuit: boolean;
}

const DEFAULT_RELEASE_URL =
  'https://github.com/AhmedYasser332/Mohasba/releases/latest';

const DEFAULT_STATUS: DesktopUpdateStatus = {
  state: 'idle',
  version: null,
  notes: null,
  progressPercent: null,
  error: null,
  releaseUrl: DEFAULT_RELEASE_URL,
  canAutoInstallOnQuit: false,
};

let currentStatus: DesktopUpdateStatus = DEFAULT_STATUS;
const listeners = new Set<() => void>();
let bridgeInitialized = false;

function emitStatus(next: DesktopUpdateStatus): void {
  currentStatus = next;
  for (const listener of listeners) {
    listener();
  }
}

export function formatTauriError(err: unknown, fallback: string): string {
  if (typeof err === 'string' && err.trim().length > 0) return err.trim();
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  return fallback;
}

export function subscribeDesktopUpdateStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getDesktopUpdateStatusSnapshot(): DesktopUpdateStatus {
  return currentStatus;
}

export function getDesktopUpdateStatusServerSnapshot(): DesktopUpdateStatus {
  return DEFAULT_STATUS;
}

/**
 * Registers Rust `mohasba://update-status` and `mohasba://prepare-quit` listeners
 * once per Tauri desktop session.
 */
export function initDesktopUpdaterBridge(): () => void {
  if (!isTauriDesktopRuntime() || bridgeInitialized) {
    return () => {};
  }
  bridgeInitialized = true;
  let active = true;
  const unlisteners: Array<() => void> = [];

  void tauriInvoke<DesktopUpdateStatus>('updater_get_status')
    .then((st) => {
      if (active && st) emitStatus(st);
    })
    .catch(() => {});

  void tauriListen<DesktopUpdateStatus>('mohasba://update-status', (st) => {
    if (active && st) emitStatus(st);
  })
    .then((fn) => {
      if (active) unlisteners.push(fn);
      else fn();
    })
    .catch(() => {});

  void tauriListen<unknown>('mohasba://prepare-quit', () => {
    if (!active) return;
    void (async () => {
      try {
        await flushPendingIdbTransactions();
      } catch {
        // Best effort — still acknowledge so Rust never waits full 1.5s unnecessarily
      }
      await tauriInvoke<void>('updater_prepare_quit_ack').catch(() => {});
    })();
  })
    .then((fn) => {
      if (active) unlisteners.push(fn);
      else fn();
    })
    .catch(() => {});

  return () => {
    active = false;
    bridgeInitialized = false;
    for (const fn of unlisteners) fn();
  };
}

export async function checkDesktopUpdatesNow(
  autoDownload?: boolean,
): Promise<DesktopUpdateStatus> {
  if (!isTauriDesktopRuntime()) return DEFAULT_STATUS;
  const st = await tauriInvoke<DesktopUpdateStatus>('updater_check_now', {
    autoDownload: autoDownload ?? null,
  });
  emitStatus(st);
  return st;
}

export async function downloadDesktopUpdate(): Promise<DesktopUpdateStatus> {
  if (!isTauriDesktopRuntime()) return DEFAULT_STATUS;
  const st = await tauriInvoke<DesktopUpdateStatus>('updater_download_staged');
  emitStatus(st);
  return st;
}

export async function installDesktopUpdateAndRestart(): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await tauriInvoke<void>('updater_install_and_restart');
}

export async function openDesktopReleasesPage(): Promise<void> {
  if (!isTauriDesktopRuntime()) {
    if (typeof window !== 'undefined') {
      window.open(DEFAULT_RELEASE_URL, '_blank', 'noopener,noreferrer');
    }
    return;
  }
  await tauriInvoke<void>('updater_open_releases_page');
}
