'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  type AnnouncementItem,
  type BellNotificationItem,
} from '@/domain';
import type { OutboxEngine } from '../sync/outbox-engine';
import { fetchWithTimeout } from '../utils/fetch-with-timeout';
import type { AuthStatus, ProviderCoreRefs } from './mohasba-store-types';

interface UseBellNotificationsParams {
  engine: OutboxEngine;
  refs: Pick<
    ProviderCoreRefs,
    'mountedRef' | 'sessionEpochRef' | 'refreshBellRef'
  >;
  setEpochMismatch: React.Dispatch<
    React.SetStateAction<{ serverWorkspaceEpoch: number } | null>
  >;
  setAuthStatus: React.Dispatch<React.SetStateAction<AuthStatus>>;
}

export function useBellNotifications({
  engine,
  refs,
  setEpochMismatch,
  setAuthStatus,
}: UseBellNotificationsParams) {
  const { mountedRef, sessionEpochRef, refreshBellRef } = refs;
  const [bellNotifications, setBellNotifications] = useState<
    BellNotificationItem[]
  >([]);
  const [bellAnnouncements, setBellAnnouncements] = useState<
    AnnouncementItem[]
  >([]);
  const [bellUnreadCount, setBellUnreadCount] = useState(0);
  const [bellLoading, setBellLoading] = useState(false);

  const resetBellState = useCallback(() => {
    setBellNotifications([]);
    setBellAnnouncements([]);
    setBellUnreadCount(0);
    setBellLoading(false);
  }, []);

  const refreshBell = useCallback(async (): Promise<void> => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    const epoch = sessionEpochRef.current;
    if (mountedRef.current) {
      setBellLoading(true);
    }
    try {
      const res = await fetchWithTimeout('/api/notifications', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (epoch !== sessionEpochRef.current || !mountedRef.current) {
        return;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return;
      }
      const data = (await res.json()) as {
        notifications?: BellNotificationItem[];
        announcements?: AnnouncementItem[];
        unread_count?: number;
      };
      if (epoch !== sessionEpochRef.current || !mountedRef.current) {
        return;
      }
      setBellNotifications(
        Array.isArray(data.notifications) ? data.notifications : [],
      );
      setBellAnnouncements(
        Array.isArray(data.announcements) ? data.announcements : [],
      );
      setBellUnreadCount(
        typeof data.unread_count === 'number' ? data.unread_count : 0,
      );
    } catch {
      // Best-effort bell fetch; ignore network failures
    } finally {
      if (mountedRef.current) {
        setBellLoading(false);
      }
    }
  }, [mountedRef, sessionEpochRef]);

  useEffect(() => {
    refreshBellRef.current = refreshBell;
  }, [refreshBell, refreshBellRef]);

  const markBellRead = useCallback(
    async (payload: {
      notification_ids?: string[];
      announcement_ids?: string[];
      dismiss_announcement_ids?: string[];
      mark_all_read?: boolean;
    }): Promise<void> => {
      try {
        const res = await fetchWithTimeout('/api/notifications/read', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          if (refs.mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
          return;
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          void refreshBell();
          return;
        }
        const data = (await res.json()) as {
          notifications?: BellNotificationItem[];
          announcements?: AnnouncementItem[];
          unread_count?: number;
        };
        if (!refs.mountedRef.current) return;
        if (Array.isArray(data.notifications)) {
          setBellNotifications(data.notifications);
        }
        if (Array.isArray(data.announcements)) {
          setBellAnnouncements(data.announcements);
        }
        if (typeof data.unread_count === 'number') {
          setBellUnreadCount(data.unread_count);
        }
      } catch {
        // Ignore transient offline errors
      }
    },
    [engine, refs.mountedRef, refreshBell, setAuthStatus, setEpochMismatch],
  );

  return {
    bellNotifications,
    bellAnnouncements,
    bellUnreadCount,
    bellLoading,
    resetBellState,
    refreshBell,
    markBellRead,
  };
}
