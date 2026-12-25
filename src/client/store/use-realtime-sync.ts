'use client';

import { useEffect, useRef } from 'react';
import {
  createRealtimeClient,
  type RealtimeClientHandle,
} from '../sync/realtime-client';
import type { AuthStatus } from './mohasba-store-types';

const SYNC_DEBOUNCE_MS = 150;

export const REALTIME_ALARM_ACK_EVENT = 'mohasba:realtime-alarm-ack';
export const REALTIME_FEEDBACK_UPDATE_EVENT = 'mohasba:realtime-feedback-update';

export function useRealtimeSync(params: {
  authStatus: AuthStatus;
  isOnline: boolean;
  refreshBootstrap: (options: {
    full: boolean;
    flushAfter?: boolean;
  }) => Promise<boolean>;
  refreshBell: () => Promise<void>;
}): void {
  const { authStatus, isOnline, refreshBootstrap, refreshBell } = params;

  const refreshBootstrapRef = useRef(refreshBootstrap);
  const refreshBellRef = useRef(refreshBell);
  useEffect(() => {
    refreshBootstrapRef.current = refreshBootstrap;
  }, [refreshBootstrap]);
  useEffect(() => {
    refreshBellRef.current = refreshBell;
  }, [refreshBell]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    if (authStatus !== 'unlocked' || !isOnline) {
      return;
    }

    let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleSyncPull = () => {
      if (syncDebounceTimer !== null) return;
      syncDebounceTimer = setTimeout(() => {
        syncDebounceTimer = null;
        void refreshBootstrapRef.current({ full: false, flushAfter: false });
      }, SYNC_DEBOUNCE_MS);
    };

    const client: RealtimeClientHandle = createRealtimeClient({
      onSyncNeeded: () => {
        scheduleSyncPull();
      },
      onAnnouncementNeeded: () => {
        void refreshBellRef.current();
      },
      onAlarmAck: (event) => {
        try {
          window.dispatchEvent(
            new CustomEvent(REALTIME_ALARM_ACK_EVENT, { detail: event }),
          );
        } catch {
          // ignore
        }
      },
      onFeedbackUpdate: (event) => {
        try {
          window.dispatchEvent(
            new CustomEvent(REALTIME_FEEDBACK_UPDATE_EVENT, { detail: event }),
          );
        } catch {
          // ignore
        }
      },
    });

    const syncConnectionToVisibility = () => {
      if (document.visibilityState === 'visible') {
        client.start();
      } else {
        client.stop();
      }
    };

    syncConnectionToVisibility();
    document.addEventListener('visibilitychange', syncConnectionToVisibility);

    return () => {
      document.removeEventListener(
        'visibilitychange',
        syncConnectionToVisibility,
      );
      client.stop();
      if (syncDebounceTimer !== null) {
        clearTimeout(syncDebounceTimer);
        syncDebounceTimer = null;
      }
    };
  }, [authStatus, isOnline]);
}
