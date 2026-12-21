import type { AuthUser } from '@/domain';
import { syncAndroidPendingLogoutMirror } from '../runtime/capacitor/capacitor-push';
import { clearCapacitorWidgetState } from '../runtime/capacitor/capacitor-scheduler-bridge';
import { isNativeRuntime } from '../runtime/platform';
import { clearDesktopSchedulerState } from '../runtime/tauri/tauri-scheduler-bridge';
import type { OutboxEngine } from '../sync/outbox-engine';
import { clearDebugEvents } from '../observability/debug-log';
import { clearUiLocalStorageKeys } from './mohasba-store-helpers';

/**
 * Applies an authenticated user onto local IndexedDB & native runtime caches.
 * Preserves local IDB + pending offline `outbox` when the *same* user re-authenticates;
 * wipes cleanly only when switching accounts or clearing stale unattributed local data.
 */
export async function applyAuthenticatedUserToLocalState(params: {
  engine: OutboxEngine;
  user: AuthUser;
  resetClientSessionState: () => void;
}): Promise<{ wiped: boolean }> {
  const { engine, user, resetClientSessionState } = params;
  const existingState = await engine.readHydrationState();
  const switchingAccount =
    existingState.currentUser !== null &&
    existingState.currentUser.id !== user.id;
  const hasStaleUnattributed =
    existingState.currentUser === null &&
    (existingState.settings !== null ||
      existingState.logs.length > 0 ||
      existingState.outbox.length > 0);

  if (switchingAccount || hasStaleUnattributed) {
    if (isNativeRuntime()) {
      await clearDesktopSchedulerState().catch(() => {});
      await clearCapacitorWidgetState().catch(() => {});
    }
    clearDebugEvents();
    clearUiLocalStorageKeys();
    resetClientSessionState();
    await engine.wipeForAccountSwitch({
      nextUser: user,
      reason: switchingAccount ? 'user_switched' : 'login',
    });
    await syncAndroidPendingLogoutMirror(false).catch(() => {});
    return { wiped: true };
  }

  await engine.setCurrentUser(user, { broadcast: true });
  await engine.setPendingLogout(false);
  await syncAndroidPendingLogoutMirror(false).catch(() => {});
  return { wiped: false };
}
