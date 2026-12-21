'use client';

import { apiFetch } from '../../api/api-client';
import { getConfiguredServerOrigin } from '../server-config';
import {
  getMohasbaPushPlugin,
  isCapacitorAndroidRuntime,
  isCapacitorPluginAvailable,
  type NativeAndroidPushStatus,
} from './capacitor-plugins';

let lastSyncedKey: string | null = null;

function isPushPluginReady(): boolean {
  return isCapacitorAndroidRuntime() && isCapacitorPluginAvailable('MohasbaPush');
}

export async function getAndroidPushStatus(): Promise<NativeAndroidPushStatus | null> {
  if (!isPushPluginReady()) return null;
  try {
    return await getMohasbaPushPlugin().getPushStatus();
  } catch {
    return null;
  }
}

/**
 * Registers the current Android FCM token with the server (`POST /api/auth/native/devices/push-token`)
 * while deliberately omitting `announcements_enabled` so the server preserves any explicit user opt-out.
 */
export async function syncAndroidFcmTokenToServer(options?: {
  userId?: string | null;
  force?: boolean;
}): Promise<boolean> {
  if (!isPushPluginReady()) return false;
  try {
    const status = await getMohasbaPushPlugin().getPushStatus();
    if (!status.fcmCompiled || !status.fcmToken) {
      return false;
    }
    const origin = getConfiguredServerOrigin() || '';
    const userScope = options?.userId?.trim() ?? '';
    const dedupKey = `${origin}|${userScope}|${status.fcmToken}`;
    if (!options?.force && lastSyncedKey === dedupKey) {
      return true;
    }
    const res = await apiFetch(
      '/api/auth/native/devices/push-token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fcm_token: status.fcmToken }),
      },
      10_000,
    );
    await res.body?.cancel().catch(() => {});
    if (res.ok) {
      lastSyncedKey = dedupKey;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Clears the device's FCM token on the server during sign-out (best-effort).
 */
export async function unregisterAndroidFcmTokenFromServer(): Promise<void> {
  lastSyncedKey = null;
  if (!isPushPluginReady()) return;
  try {
    const res = await apiFetch(
      '/api/auth/native/devices/push-token',
      { method: 'DELETE' },
      6_000,
    );
    await res.body?.cancel().catch(() => {});
  } catch {
    // Best-effort; /api/auth/native/logout also clears fcm_token on the device row.
  }
}

/**
 * Persists the quiet-announcement FCM preference natively and syncs it to the server.
 */
export async function setAndroidAnnouncementsPushEnabled(
  enabled: boolean,
): Promise<{ ok: boolean; announcementsEnabled: boolean }> {
  if (!isPushPluginReady()) {
    return { ok: false, announcementsEnabled: enabled };
  }
  const updated = await getMohasbaPushPlugin().setAnnouncementsEnabled({
    enabled,
  });
  const status = await getMohasbaPushPlugin().getPushStatus().catch(() => null);
  if (status?.fcmCompiled && status.fcmToken) {
    try {
      const res = await apiFetch(
        '/api/auth/native/devices/push-token',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fcm_token: status.fcmToken,
            announcements_enabled: enabled,
          }),
        },
        10_000,
      );
      await res.body?.cancel().catch(() => {});
      if (res.ok) {
        lastSyncedKey = null;
      }
    } catch {
      // Native DataStore still enforces local filtering immediately even if offline.
    }
  }
  return updated;
}

/**
 * Mirrors IDB `pending_logout` state to native Android DataStore so background
 * FCM wakes and widgets stay silent while an offline logout is pending.
 */
export async function syncAndroidPendingLogoutMirror(
  pending: boolean,
): Promise<void> {
  if (!isPushPluginReady()) return;
  try {
    await getMohasbaPushPlugin().setPendingLogout({ pending });
  } catch {
    // Best-effort mirror
  }
}

export async function saveNativePendingOAuthPkce(
  payloadJson: string,
): Promise<boolean> {
  if (!isPushPluginReady()) return false;
  try {
    await getMohasbaPushPlugin().savePendingOAuthPkce({ payloadJson });
    return true;
  } catch {
    return false;
  }
}

export async function getNativePendingOAuthPkce(): Promise<string | null> {
  if (!isPushPluginReady()) return null;
  try {
    const res = await getMohasbaPushPlugin().getPendingOAuthPkce();
    return res.payloadJson ?? null;
  } catch {
    return null;
  }
}

export async function clearNativePendingOAuthPkce(): Promise<void> {
  if (!isPushPluginReady()) return;
  try {
    await getMohasbaPushPlugin().clearPendingOAuthPkce();
  } catch {
    // Ignore
  }
}

export async function consumeNativePendingOAuthCallbackUrl(): Promise<
  string | null
> {
  if (!isPushPluginReady()) return null;
  try {
    const res = await getMohasbaPushPlugin().consumePendingOAuthCallbackUrl();
    return res.url ?? null;
  } catch {
    return null;
  }
}

export function resetAndroidPushSyncMemo(): void {
  lastSyncedKey = null;
}

export function resetAndroidPushSyncMemoForTests(): void {
  lastSyncedKey = null;
}
