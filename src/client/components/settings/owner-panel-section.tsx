'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AllowedAuthMethods,
  AnnouncementItem,
  OwnerInviteCode,
  OwnerOverview,
  OwnerUserSummary,
  RegistrationMode,
} from '@/domain';
import { apiFetchJson } from '../../api/http-client';
import { useMohasba } from '../../store/mohasba-provider';
import { OwnerAnnouncementsCard } from './owner-panel/owner-announcements-card';
import { OwnerFeedbackInboxCard } from './owner-panel/owner-feedback-inbox-card';
import { OwnerHealthPolicyCards } from './owner-panel/owner-health-policy-cards';
import { OwnerInvitesCard } from './owner-panel/owner-invites-card';
import { OwnerRuntimeLimitsCard } from './owner-panel/owner-runtime-limits-card';
import { OwnerUsersCard } from './owner-panel/owner-users-card';

interface OwnerPanelSectionProps {
  onStatusMessage?: (msg: string) => void;
}

export function OwnerPanelSection({
  onStatusMessage,
}: OwnerPanelSectionProps) {
  const { currentUser, isOnline } = useMohasba();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const [overview, setOverview] = useState<OwnerOverview | null>(null);
  const [invites, setInvites] = useState<OwnerInviteCode[]>([]);
  const [users, setUsers] = useState<OwnerUserSummary[]>([]);
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>([]);
  const [nowSnapshotMs, setNowSnapshotMs] = useState<number>(() => Date.now());

  // System Policy form state (hydrated from overview)
  const [regModeDraft, setRegModeDraft] =
    useState<RegistrationMode>('invite_only');
  const [authMethodsDraft, setAuthMethodsDraft] =
    useState<AllowedAuthMethods>('both');
  const [maxUsersDraft, setMaxUsersDraft] = useState<string>('');

  // Server-side user search + filter + pagination
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<
    'all' | 'active' | 'suspended'
  >('all');
  const [userPage, setUserPage] = useState(1);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersHasMore, setUsersHasMore] = useState(false);

  const userSearchQueryRef = useRef(userSearchQuery);
  const userStatusFilterRef = useRef(userStatusFilter);
  const userPageRef = useRef(userPage);
  const usersReqSeqRef = useRef(0);

  useEffect(() => {
    userSearchQueryRef.current = userSearchQuery;
    userStatusFilterRef.current = userStatusFilter;
    userPageRef.current = userPage;
  }, [userPage, userSearchQuery, userStatusFilter]);

  const fetchOwnerUsersPage = useCallback(
    async (opts?: {
      q?: string;
      status?: 'all' | 'active' | 'suspended';
      page?: number;
    }) => {
      const seq = ++usersReqSeqRef.current;
      const q = (opts?.q ?? userSearchQueryRef.current).trim();
      const status = opts?.status ?? userStatusFilterRef.current;
      const page = opts?.page ?? userPageRef.current;
      const params = new URLSearchParams({
        page: String(page),
        limit: '50',
        status,
      });
      if (q) params.set('q', q);
      const usrRes = await apiFetchJson<{
        users?: OwnerUserSummary[];
        total?: number;
        page?: number;
        has_more?: boolean;
      }>(`/api/owner/users?${params.toString()}`);
      if (!usrRes.ok) {
        return { ok: false as const, stale: seq !== usersReqSeqRef.current };
      }
      const usrJson = usrRes.data;
      return {
        ok: true as const,
        stale: seq !== usersReqSeqRef.current,
        users: usrJson.users ?? [],
        total: usrJson.total ?? (usrJson.users ?? []).length,
        page: usrJson.page ?? page,
        has_more: Boolean(usrJson.has_more),
      };
    },
    [],
  );

  const handleQueryUsersPage = useCallback(
    async (opts?: {
      q?: string;
      status?: 'all' | 'active' | 'suspended';
      page?: number;
    }) => {
      const res = await fetchOwnerUsersPage(opts);
      if (res.ok && !res.stale) {
        setUsers(res.users);
        setUsersTotal(res.total);
        setUsersHasMore(res.has_more);
      }
    },
    [fetchOwnerUsersPage],
  );

  const loadAllOwnerSnapshot = useCallback(async () => {
    const [ovRes, invRes, usrPageRes, annRes] = await Promise.all([
      apiFetchJson<OwnerOverview>('/api/owner/overview'),
      apiFetchJson<{ invites?: OwnerInviteCode[] }>('/api/owner/invites'),
      fetchOwnerUsersPage(),
      apiFetchJson<{ announcements?: AnnouncementItem[] }>(
        '/api/owner/announcements',
      ),
    ]);

    if (!ovRes.ok || !invRes.ok || !usrPageRes.ok || !annRes.ok) {
      return { ok: false as const };
    }

    return {
      ok: true as const,
      ovJson: ovRes.data,
      invites: invRes.data.invites ?? [],
      users: usrPageRes.users,
      usersTotal: usrPageRes.total,
      usersHasMore: usrPageRes.has_more,
      usersStale: usrPageRes.stale,
      announcements: annRes.data.announcements ?? [],
    };
  }, [fetchOwnerUsersPage]);

  const applyOwnerSnapshot = useCallback(
    (snap: {
      ovJson: OwnerOverview;
      invites: OwnerInviteCode[];
      users: OwnerUserSummary[];
      usersTotal?: number;
      usersHasMore?: boolean;
      usersStale?: boolean;
      announcements: AnnouncementItem[];
    }) => {
      setOverview(snap.ovJson);
      setRegModeDraft(snap.ovJson.system.registration_mode);
      setAuthMethodsDraft(snap.ovJson.system.allowed_auth_methods);
      setMaxUsersDraft(
        snap.ovJson.system.max_users !== null
          ? String(snap.ovJson.system.max_users)
          : '',
      );
      setInvites(snap.invites);
      if (!snap.usersStale) {
        setUsers(snap.users);
        setUsersTotal(snap.usersTotal ?? snap.users.length);
        setUsersHasMore(Boolean(snap.usersHasMore));
      }
      setAnnouncements(snap.announcements);
      setNowSnapshotMs(Date.now());
    },
    [],
  );

  const fetchAllOwnerData = useCallback(async () => {
    if (!currentUser?.is_owner || !isOnline) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const snap = await loadAllOwnerSnapshot();
      if (!snap.ok) {
        setLoadError('تعذر تحميل بيانات لوحة إدارة السيرفر.');
        return;
      }
      applyOwnerSnapshot(snap);
    } catch {
      setLoadError('تعذر الاتصال بالخادم لتحميل بيانات الإدارة.');
    } finally {
      setLoading(false);
    }
  }, [
    applyOwnerSnapshot,
    currentUser?.is_owner,
    isOnline,
    loadAllOwnerSnapshot,
  ]);

  useEffect(() => {
    if (!currentUser?.is_owner || !isOnline) return;
    let cancelled = false;
    void loadAllOwnerSnapshot()
      .then((snap) => {
        if (cancelled) return;
        if (!snap.ok) {
          setLoadError('تعذر تحميل بيانات لوحة إدارة السيرفر.');
          return;
        }
        setLoadError(null);
        applyOwnerSnapshot(snap);
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError('تعذر الاتصال بالخادم لتحميل بيانات الإدارة.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    applyOwnerSnapshot,
    currentUser?.is_owner,
    isOnline,
    loadAllOwnerSnapshot,
  ]);

  const handleDecrementOverviewUsers = useCallback(() => {
    setOverview((prev) =>
      prev
        ? {
            ...prev,
            health: {
              ...prev.health,
              total_users: Math.max(0, prev.health.total_users - 1),
            },
          }
        : prev,
    );
  }, []);

  if (!currentUser?.is_owner) {
    return null;
  }

  const announceFeedback = (text: string, isError = false) => {
    setFeedback({ text, isError });
    if (!isError) {
      onStatusMessage?.(text);
    }
  };

  return (
    <div
      className="settings-sections-stack"
      data-testid="settings-owner-section"
    >
      {feedback && (
        <div
          className={`status-note ${feedback.isError ? 'is-error' : ''}`}
          data-testid="owner-feedback"
          role="status"
        >
          {feedback.text}
        </div>
      )}

      {loadError && (
        <div className="status-note is-error" role="alert">
          {loadError}
        </div>
      )}

      <OwnerHealthPolicyCards
        isOnline={isOnline}
        loading={loading}
        overview={overview}
        setOverview={setOverview}
        regModeDraft={regModeDraft}
        setRegModeDraft={setRegModeDraft}
        authMethodsDraft={authMethodsDraft}
        setAuthMethodsDraft={setAuthMethodsDraft}
        maxUsersDraft={maxUsersDraft}
        setMaxUsersDraft={setMaxUsersDraft}
        onRefresh={() => {
          void fetchAllOwnerData();
        }}
        onFeedback={announceFeedback}
      />

      <OwnerRuntimeLimitsCard
        isOnline={isOnline}
        overview={overview}
        setOverview={setOverview}
        onFeedback={announceFeedback}
      />

      <OwnerFeedbackInboxCard
        isOnline={isOnline}
        onFeedback={announceFeedback}
      />

      <OwnerInvitesCard
        isOnline={isOnline}
        overview={overview}
        setOverview={setOverview}
        invites={invites}
        setInvites={setInvites}
        nowSnapshotMs={nowSnapshotMs}
        onFeedback={announceFeedback}
      />

      <OwnerUsersCard
        currentUserId={currentUser.id}
        isOnline={isOnline}
        users={users}
        setUsers={setUsers}
        usersTotal={usersTotal}
        usersHasMore={usersHasMore}
        userSearchQuery={userSearchQuery}
        setUserSearchQuery={setUserSearchQuery}
        userStatusFilter={userStatusFilter}
        setUserStatusFilter={setUserStatusFilter}
        userPage={userPage}
        setUserPage={setUserPage}
        onQueryUsersPage={handleQueryUsersPage}
        onDecrementOverviewUsers={handleDecrementOverviewUsers}
        onFeedback={announceFeedback}
      />

      <OwnerAnnouncementsCard
        isOnline={isOnline}
        announcements={announcements}
        setAnnouncements={setAnnouncements}
        onFeedback={announceFeedback}
      />
    </div>
  );
}
