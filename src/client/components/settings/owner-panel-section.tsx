'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  isSafeInternalHref,
  UsernameSchema,
  type AllowedAuthMethods,
  type AnnouncementDisplayMode,
  type AnnouncementItem,
  type OwnerInviteCode,
  type OwnerOverview,
  type OwnerUserSummary,
  type RegistrationMode,
} from '@/domain';
import { apiFetchJson } from '../../api/http-client';
import { useMohasba } from '../../store/mohasba-provider';
import { AppDialog } from '../app-dialog';
import {
  IconBell,
  IconCheck,
  IconCopy,
  IconCross,
  IconEdit,
  IconLock,
  IconLogOut,
  IconPlus,
  IconRefresh,
  IconTrash,
} from '../icons';

interface OwnerPanelSectionProps {
  onStatusMessage?: (msg: string) => void;
}

const REGISTRATION_MODE_OPTIONS: ReadonlyArray<{
  value: RegistrationMode;
  label: string;
}> = [
  { value: 'closed', label: 'مغلق' },
  { value: 'invite_only', label: 'بدعوة فقط' },
  { value: 'open', label: 'مفتوح للجميع' },
];

const ALLOWED_AUTH_OPTIONS: ReadonlyArray<{
  value: AllowedAuthMethods;
  label: string;
}> = [
  { value: 'both', label: 'Google + كلمة مرور' },
  { value: 'google_only', label: 'Google فقط' },
  { value: 'password_only', label: 'كلمة مرور فقط' },
];

const ANNOUNCEMENT_MODE_LABELS: Record<AnnouncementDisplayMode, string> = {
  bell_only: 'داخل الجرس فقط',
  banner: 'شريط علوي هادئ',
  modal: 'نافذة بارزة مرة واحدة',
};

function formatArabicDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ts));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function copyText(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = text;
  input.setAttribute('readonly', '');
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.appendChild(input);
  try {
    input.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(input);
  }
}

function mapOwnerErrorMessage(
  code: string | null,
  message: string | null,
  isNetworkError: boolean,
  fallback: string,
): string {
  if (isNetworkError) {
    return 'تعذر الاتصال بالخادم — تحقق من الإنترنت وحاول مجدداً.';
  }
  switch (code) {
    case 'INVITE_CODE_EXISTS':
      return 'كود الدعوة هذا موجود بالفعل — اختر كوداً آخر.';
    case 'USERNAME_TAKEN':
      return 'اسم المستخدم مستخدم بالفعل.';
    case 'RESERVED_OWNER_USERNAME':
      return 'لا يمكن استخدام اسم المستخدم المحجوز لمدير السيرفر.';
    case 'CANNOT_MODIFY_SELF':
    case 'CANNOT_DELETE_SELF':
      return 'لا يمكنك تعديل أو حذف حساب المدير من هنا.';
    case 'USER_SUSPENDED':
      return 'لا يمكن إنشاء رابط استعادة لحساب مجمّد — فعّل الحساب أولاً.';
    case 'INVALID_CTA_HREF':
      return 'رابط الزر يجب أن يكون مساراً داخلياً يبدأ بـ / مثل /?view=settings';
    case 'CONFIRM_USERNAME_MISMATCH':
      return 'اسم المستخدم المؤكّد غير مطابق.';
    default:
      return message ?? fallback;
  }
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

  // System Policy form
  const [regModeDraft, setRegModeDraft] = useState<RegistrationMode>('invite_only');
  const [authMethodsDraft, setAuthMethodsDraft] =
    useState<AllowedAuthMethods>('both');
  const [maxUsersDraft, setMaxUsersDraft] = useState<string>('');
  const [policyBusy, setPolicyBusy] = useState(false);

  // Invite Create form
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [inviteNoteInput, setInviteNoteInput] = useState('');
  const [inviteMaxUsesInput, setInviteMaxUsesInput] = useState('');
  const [inviteExpiresInput, setInviteExpiresInput] = useState('');
  const [inviteCreateBusy, setInviteCreateBusy] = useState(false);
  const [inviteBusyId, setInviteBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // User Management state (server-side search + filter + pagination)
  const [userSearchQuery, setUserSearchQuery] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<
    'all' | 'active' | 'suspended'
  >('all');
  const [userPage, setUserPage] = useState(1);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersHasMore, setUsersHasMore] = useState(false);
  const [userBusyId, setUserBusyId] = useState<string | null>(null);
  const [editingUsernameUserId, setEditingUsernameUserId] = useState<
    string | null
  >(null);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [resetModalData, setResetModalData] = useState<{
    username: string;
    token: string;
    resetUrl: string;
    expiresAt: string;
  } | null>(null);
  const [resetCopied, setResetCopied] = useState(false);
  const [deleteDialogUser, setDeleteDialogUser] =
    useState<OwnerUserSummary | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Announcements state
  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annMode, setAnnMode] = useState<AnnouncementDisplayMode>('bell_only');
  const [annCtaLabel, setAnnCtaLabel] = useState('');
  const [annCtaHref, setAnnCtaHref] = useState('');
  const [annExpires, setAnnExpires] = useState('');
  const [annActive, setAnnActive] = useState(true);
  const [annBusy, setAnnBusy] = useState(false);
  const [annBusyId, setAnnBusyId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<
    | { kind: 'suspend_user'; user: OwnerUserSummary }
    | { kind: 'signout_all_user'; user: OwnerUserSummary }
    | { kind: 'delete_invite'; invite: OwnerInviteCode }
    | { kind: 'delete_announcement'; announcement: AnnouncementItem }
    | null
  >(null);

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
  }, [applyOwnerSnapshot, currentUser?.is_owner, isOnline, loadAllOwnerSnapshot]);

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
  }, [applyOwnerSnapshot, currentUser?.is_owner, isOnline, loadAllOwnerSnapshot]);

  if (!currentUser?.is_owner) {
    return null;
  }

  const announceFeedback = (text: string, isError = false) => {
    setFeedback({ text, isError });
    if (!isError) {
      onStatusMessage?.(text);
    }
  };

  const handleSaveSystemPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || policyBusy) return;

    let parsedMaxUsers: number | null = null;
    const trimmedMax = maxUsersDraft.trim();
    if (trimmedMax.length > 0) {
      const n = Number(trimmedMax);
      if (!Number.isInteger(n) || n < 1 || n > 10000) {
        announceFeedback(
          'الحد الأقصى للمستخدمين يجب أن يكون رقماً صحيحاً من 1 إلى 10000 أو فارغاً.',
          true,
        );
        return;
      }
      parsedMaxUsers = n;
    }

    if (
      authMethodsDraft === 'google_only' &&
      overview &&
      !overview.system.google_oauth_configured
    ) {
      announceFeedback(
        'لا يمكن تفعيل "Google فقط" قبل إعداد بيانات Google OAuth في ملف البيئة على السيرفر.',
        true,
      );
      return;
    }

    setPolicyBusy(true);
    try {
      const res = await apiFetchJson<{
        system?: {
          registration_mode: RegistrationMode;
          allowed_auth_methods: AllowedAuthMethods;
          max_users: number | null;
        };
      }>('/api/owner/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          registration_mode: regModeDraft,
          allowed_auth_methods: authMethodsDraft,
          max_users: parsedMaxUsers,
        }),
      });
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حفظ سياسة التسجيل.',
          ),
          true,
        );
        return;
      }
      if (res.data.system) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                system: { ...prev.system, ...res.data.system },
              }
            : prev,
        );
      }
      announceFeedback('تم تحديث سياسة التسجيل والدخول بنجاح.');
    } finally {
      setPolicyBusy(false);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || inviteCreateBusy) return;

    const codeTrimmed = inviteCodeInput.trim().toUpperCase();
    if (codeTrimmed && !/^[A-Z0-9_-]{4,48}$/.test(codeTrimmed)) {
      announceFeedback(
        'كود الدعوة يجب أن يكون 4–48 حرفاً إنجليزياً كبيراً أو أرقاماً أو _ أو -.',
        true,
      );
      return;
    }

    let maxUses: number | null = null;
    if (inviteMaxUsesInput.trim().length > 0) {
      const n = Number(inviteMaxUsesInput.trim());
      if (!Number.isInteger(n) || n < 1 || n > 10000) {
        announceFeedback('حد الاستخدامات يجب أن يكون رقماً صحيحاً >= 1.', true);
        return;
      }
      maxUses = n;
    }

    let expiresIso: string | null = null;
    if (inviteExpiresInput.trim()) {
      const d = new Date(inviteExpiresInput.trim());
      if (Number.isNaN(d.getTime())) {
        announceFeedback('تاريخ الانتهاء غير صالح.', true);
        return;
      }
      expiresIso = d.toISOString();
    }

    setInviteCreateBusy(true);
    try {
      const res = await apiFetchJson<{ invite?: OwnerInviteCode }>(
        '/api/owner/invites',
        {
          method: 'POST',
          body: JSON.stringify({
            ...(codeTrimmed ? { code: codeTrimmed } : {}),
            note: inviteNoteInput.trim() || null,
            max_uses: maxUses,
            expires_at: expiresIso,
          }),
        },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر إنشاء كود الدعوة.',
          ),
          true,
        );
        return;
      }
      if (res.data.invite) {
        setInvites((prev) => [res.data.invite!, ...prev]);
      }
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              system: { ...prev.system, using_env_invite_fallback: false },
            }
          : prev,
      );
      setInviteCodeInput('');
      setInviteNoteInput('');
      setInviteMaxUsesInput('');
      setInviteExpiresInput('');
      announceFeedback('تم إنشاء كود الدعوة بنجاح.');
    } finally {
      setInviteCreateBusy(false);
    }
  };

  const handleToggleInviteActive = async (inv: OwnerInviteCode) => {
    if (!isOnline || inviteBusyId) return;
    setInviteBusyId(inv.id);
    try {
      const res = await apiFetchJson<{ invite?: OwnerInviteCode }>(
        `/api/owner/invites/${encodeURIComponent(inv.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ is_active: !inv.is_active }),
        },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر تحديث حالة كود الدعوة.',
          ),
          true,
        );
        return;
      }
      if (res.data.invite) {
        setInvites((prev) =>
          prev.map((item) => (item.id === inv.id ? res.data.invite! : item)),
        );
      }
      announceFeedback(
        inv.is_active ? 'تم تعطيل كود الدعوة.' : 'تم تفعيل كود الدعوة.',
      );
    } finally {
      setInviteBusyId(null);
    }
  };

  const handleDeleteInvite = async (inv: OwnerInviteCode) => {
    if (!isOnline || inviteBusyId) return;
    setInviteBusyId(inv.id);
    try {
      const res = await apiFetchJson(
        `/api/owner/invites/${encodeURIComponent(inv.id)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حذف كود الدعوة.',
          ),
          true,
        );
        return;
      }
      setInvites((prev) => prev.filter((item) => item.id !== inv.id));
      announceFeedback('تم حذف كود الدعوة.');
    } finally {
      setInviteBusyId(null);
    }
  };

  const handleCopyInvite = async (
    key: string,
    text: string,
    message: string,
  ) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedId(key);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 2000);
      announceFeedback(message);
    } else {
      announceFeedback('تعذر النسخ التلقائي للحافظة.', true);
    }
  };

  const handleGenerateResetLink = async (user: OwnerUserSummary) => {
    if (!isOnline || userBusyId || !user.is_active) return;
    setUserBusyId(user.id);
    try {
      const res = await apiFetchJson<{
        token: string;
        reset_url: string;
        expires_at: string;
      }>(`/api/owner/users/${encodeURIComponent(user.id)}/reset-token`, {
        method: 'POST',
      });
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر إنشاء رابط الاستعادة.',
          ),
          true,
        );
        return;
      }
      setResetCopied(false);
      setResetModalData({
        username: user.username,
        token: res.data.token,
        resetUrl: res.data.reset_url,
        expiresAt: res.data.expires_at,
      });
    } finally {
      setUserBusyId(null);
    }
  };

  const handleOwnerSignoutAllUser = async (user: OwnerUserSummary) => {
    if (!isOnline || userBusyId) return;
    setUserBusyId(user.id);
    try {
      const res = await apiFetchJson(
        `/api/owner/users/${encodeURIComponent(user.id)}/signout-all`,
        { method: 'POST' },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر طرد جلسات المستخدم.',
          ),
          true,
        );
        return;
      }
      setUsers((prev) =>
        prev.map((u) =>
          u.id === user.id ? { ...u, web_push_device_count: 0 } : u,
        ),
      );
      announceFeedback(`تم طرد جميع جلسات @${user.username} بنجاح.`);
    } finally {
      setUserBusyId(null);
    }
  };

  const handleToggleUserActive = async (user: OwnerUserSummary) => {
    if (!isOnline || userBusyId) return;
    setUserBusyId(user.id);
    try {
      const res = await apiFetchJson<{ user?: OwnerUserSummary }>(
        `/api/owner/users/${encodeURIComponent(user.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ is_active: !user.is_active }),
        },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر تغيير حالة الحساب.',
          ),
          true,
        );
        return;
      }
      if (res.data.user) {
        setUsers((prev) =>
          prev.map((u) => (u.id === user.id ? res.data.user! : u)),
        );
      }
      announceFeedback(
        user.is_active
          ? `تم تجميد حساب @${user.username} وإبطال جلساته.`
          : `تم إعادة تفعيل حساب @${user.username}.`,
      );
    } finally {
      setUserBusyId(null);
    }
  };

  const handleSaveUsernameEdit = async (user: OwnerUserSummary) => {
    if (!isOnline || userBusyId) return;
    const parsed = UsernameSchema.safeParse(usernameDraft);
    if (!parsed.success) {
      announceFeedback(
        'اسم المستخدم يجب أن يكون 3-24 حرفاً إنجليزياً صغيراً أو رقماً أو _ أو -.',
        true,
      );
      return;
    }
    setUserBusyId(user.id);
    try {
      const res = await apiFetchJson<{ user?: OwnerUserSummary }>(
        `/api/owner/users/${encodeURIComponent(user.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ username: parsed.data }),
        },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر تعديل اسم المستخدم.',
          ),
          true,
        );
        return;
      }
      if (res.data.user) {
        setUsers((prev) =>
          prev.map((u) => (u.id === user.id ? res.data.user! : u)),
        );
      }
      setEditingUsernameUserId(null);
      announceFeedback(`تم تعديل اسم المستخدم إلى @${parsed.data}.`);
    } finally {
      setUserBusyId(null);
    }
  };

  const handleConfirmDeleteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteDialogUser || !isOnline || deleteBusy) return;
    const normalizedConfirm = deleteConfirmInput.trim().replace(/^@/, '');
    if (normalizedConfirm !== deleteDialogUser.username) {
      setDeleteError(
        `اكتب ${deleteDialogUser.username} بالضبط لتأكيد الحذف النهائي.`,
      );
      return;
    }

    setDeleteBusy(true);
    setDeleteError(null);
    try {
      const res = await apiFetchJson(
        `/api/owner/users/${encodeURIComponent(deleteDialogUser.id)}`,
        {
          method: 'DELETE',
          body: JSON.stringify({ confirm_username: normalizedConfirm }),
        },
      );
      if (!res.ok) {
        setDeleteError(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حذف الحساب نهائياً.',
          ),
        );
        return;
      }
      const deletedUsername = deleteDialogUser.username;
      setUsers((prev) => prev.filter((u) => u.id !== deleteDialogUser.id));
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
      setDeleteDialogUser(null);
      setDeleteConfirmInput('');
      announceFeedback(`تم حذف حساب @${deletedUsername} وجميع بياناته نهائياً.`);
    } finally {
      setDeleteBusy(false);
    }
  };

  const resetAnnouncementForm = () => {
    setEditingAnnId(null);
    setAnnTitle('');
    setAnnBody('');
    setAnnMode('bell_only');
    setAnnCtaLabel('');
    setAnnCtaHref('');
    setAnnExpires('');
    setAnnActive(true);
  };

  const handleSaveAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || annBusy) return;

    const title = annTitle.trim();
    const body = annBody.trim();
    if (!title || !body) {
      announceFeedback('أدخل عنوان الإعلان ونصّه.', true);
      return;
    }

    const ctaHref = annCtaHref.trim();
    const ctaLabel = annCtaLabel.trim();
    if (ctaHref && !isSafeInternalHref(ctaHref)) {
      announceFeedback(
        'رابط الزر يجب أن يكون مساراً داخلياً آمناً يبدأ بـ / مثل /?view=settings',
        true,
      );
      return;
    }

    let expiresAt: string | null = null;
    if (annExpires.trim()) {
      const d = new Date(annExpires.trim());
      if (Number.isNaN(d.getTime())) {
        announceFeedback('تاريخ انتهاء الإعلان غير صالح.', true);
        return;
      }
      expiresAt = d.toISOString();
    }

    setAnnBusy(true);
    try {
      const payload = {
        title,
        body,
        display_mode: annMode,
        cta_href: ctaHref || null,
        cta_label: ctaHref ? ctaLabel || null : null,
        expires_at: expiresAt,
        is_active: annActive,
      };
      const url = editingAnnId
        ? `/api/owner/announcements/${encodeURIComponent(editingAnnId)}`
        : '/api/owner/announcements';
      const method = editingAnnId ? 'PATCH' : 'POST';

      const res = await apiFetchJson<{ announcement?: AnnouncementItem }>(url, {
        method,
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حفظ الإعلان.',
          ),
          true,
        );
        return;
      }
      if (res.data.announcement) {
        if (editingAnnId) {
          setAnnouncements((prev) =>
            prev.map((a) =>
              a.id === editingAnnId ? res.data.announcement! : a,
            ),
          );
        } else {
          setAnnouncements((prev) => [res.data.announcement!, ...prev]);
        }
      }
      resetAnnouncementForm();
      announceFeedback(
        editingAnnId ? 'تم تحديث الإعلان بنجاح.' : 'تم نشر الإعلان بنجاح.',
      );
    } finally {
      setAnnBusy(false);
    }
  };

  const handleToggleAnnouncement = async (ann: AnnouncementItem) => {
    if (!isOnline || annBusyId) return;
    setAnnBusyId(ann.id);
    try {
      const res = await apiFetchJson<{ announcement?: AnnouncementItem }>(
        `/api/owner/announcements/${encodeURIComponent(ann.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ is_active: !ann.is_active }),
        },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر تحديث حالة الإعلان.',
          ),
          true,
        );
        return;
      }
      if (res.data.announcement) {
        setAnnouncements((prev) =>
          prev.map((a) => (a.id === ann.id ? res.data.announcement! : a)),
        );
      }
      announceFeedback(
        ann.is_active ? 'تم إيقاف الإعلان.' : 'تم تفعيل الإعلان.',
      );
    } finally {
      setAnnBusyId(null);
    }
  };

  const handleDeleteAnnouncement = async (ann: AnnouncementItem) => {
    if (!isOnline || annBusyId) return;
    setAnnBusyId(ann.id);
    try {
      const res = await apiFetchJson(
        `/api/owner/announcements/${encodeURIComponent(ann.id)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        announceFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حذف الإعلان.',
          ),
          true,
        );
        return;
      }
      setAnnouncements((prev) => prev.filter((a) => a.id !== ann.id));
      if (editingAnnId === ann.id) {
        resetAnnouncementForm();
      }
      announceFeedback('تم حذف الإعلان.');
    } finally {
      setAnnBusyId(null);
    }
  };

  const executePendingConfirm = async () => {
    const action = pendingConfirm;
    if (!action) return;
    setPendingConfirm(null);
    if (action.kind === 'suspend_user') {
      await handleToggleUserActive(action.user);
    } else if (action.kind === 'signout_all_user') {
      await handleOwnerSignoutAllUser(action.user);
    } else if (action.kind === 'delete_invite') {
      await handleDeleteInvite(action.invite);
    } else if (action.kind === 'delete_announcement') {
      await handleDeleteAnnouncement(action.announcement);
    }
  };

  return (
    <div className="settings-sections-stack" data-testid="settings-owner-section">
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

      {/* 1) Server Health KPIs */}
      <section className="settings-group" aria-labelledby="owner-health-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-health-group" className="settings-group-title">
              صحة السيرفر والخدمات
            </h3>
            <p className="settings-group-desc">
              مؤشرات تشغيل عامة بدون الاطلاع على أي سجلات عبادات أو ملاحظات شخصية.
            </p>
          </div>
          <div className="settings-group-actions">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="owner-refresh-btn"
              disabled={!isOnline || loading}
              onClick={() => {
                void fetchAllOwnerData();
              }}
            >
              <IconRefresh size="sm" />
              <span>{loading ? 'جاري التحديث...' : 'تحديث'}</span>
            </button>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <div className="owner-kpi-grid nums" data-testid="owner-kpi-grid">
            <div className="owner-kpi-cell">
              <span className="panel-meta">إجمالي الحسابات</span>
              <strong>{overview ? overview.health.total_users : '—'}</strong>
            </div>
            <div className="owner-kpi-cell">
              <span className="panel-meta">النشطون آخر 7 أيام</span>
              <strong>{overview ? overview.health.active_7d_users : '—'}</strong>
            </div>
            <div className="owner-kpi-cell">
              <span className="panel-meta">أجهزة Web Push</span>
              <strong>{overview ? overview.health.web_push_devices : '—'}</strong>
            </div>
            <div className="owner-kpi-cell">
              <span className="panel-meta">آخر تشغيل Cron</span>
              <strong className="owner-kpi-time">
                {overview?.health.last_cron_tick_at
                  ? formatArabicDateTime(overview.health.last_cron_tick_at)
                  : 'لم يعمل بعد'}
              </strong>
            </div>
          </div>

          {overview && (
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rate-pill ${overview.system.google_oauth_configured ? 'good' : 'warn'}`}
              >
                <bdi dir="ltr">Google OAuth</bdi>:{' '}
                {overview.system.google_oauth_configured ? 'مُعدّ' : 'غير مُعدّ'}
              </span>
              <span
                className={`rate-pill ${overview.system.web_push_configured ? 'good' : 'warn'}`}
              >
                <bdi dir="ltr">Web Push (VAPID)</bdi>:{' '}
                {overview.system.web_push_configured ? 'مُعدّ' : 'غير مُعدّ'}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* 2) Registration & Auth Policy */}
      <section className="settings-group" aria-labelledby="owner-policy-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-policy-group" className="settings-group-title">
              سياسة التسجيل والدخول
            </h3>
            <p className="settings-group-desc">
              التحكم في استقبال الأعضاء الجدد وطرق التسجيل المسموحة على هذا الخادم.
            </p>
          </div>
        </div>

        <form
          className="settings-group-body"
          onSubmit={(e) => {
            void handleSaveSystemPolicy(e);
          }}
        >
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title" id="owner-reg-mode-label">
                وضع التسجيل الجديد
              </span>
              <span className="settings-row-desc">
                يحدد ما إذا كان التسجيل متاحاً للجميع أو بكود دعوة أو مغلقاً بالكامل.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="owner-reg-mode-label"
              >
                {REGISTRATION_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={regModeDraft === opt.value}
                    className="pref-seg-btn"
                    data-testid={`owner-reg-mode-${opt.value}`}
                    onClick={() => setRegModeDraft(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title" id="owner-auth-methods-label">
                طرق المصادقة (لطرق التسجيل الجديد)
              </span>
              <span className="settings-row-desc">
                يُطبّق لطرق التسجيل الجديد فقط؛ الحسابات الحالية تحتفظ بقدرتها على الدخول.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="owner-auth-methods-label"
              >
                {ALLOWED_AUTH_OPTIONS.map((opt) => {
                  const disabledGoogleOnly =
                    opt.value === 'google_only' &&
                    overview !== null &&
                    !overview.system.google_oauth_configured &&
                    authMethodsDraft !== 'google_only';
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={authMethodsDraft === opt.value}
                      disabled={disabledGoogleOnly}
                      title={
                        disabledGoogleOnly
                          ? 'يجب إعداد Google OAuth في ملف البيئة أولاً'
                          : undefined
                      }
                      className="pref-seg-btn"
                      data-testid={`owner-auth-methods-${opt.value}`}
                      onClick={() => setAuthMethodsDraft(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {authMethodsDraft === 'google_only' &&
                overview &&
                !overview.system.google_oauth_configured && (
                  <p className="status-note is-error m-0 mt-1" role="alert">
                    تنبيه: <bdi dir="ltr">Google OAuth</bdi> غير مُعدّ على الخادم — اختر طريقة أخرى لتجنب إغلاق التسجيل.
                  </p>
                )}
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label htmlFor="owner-max-users-input" className="settings-row-title">
                الحد الأقصى لعدد الحسابات (اختياري)
              </label>
              <span className="settings-row-desc">
                اتركه فارغاً للسماح بعدد غير محدود، أو ضع رقماً يوقف التسجيل الجديد عند بلوغه.
              </span>
            </div>
            <div className="settings-row-control">
              <input
                id="owner-max-users-input"
                type="number"
                min={1}
                max={10000}
                className="field-input nums owner-cap-input"
                dir="ltr"
                placeholder="بلا حد"
                value={maxUsersDraft}
                onChange={(e) => setMaxUsersDraft(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-live"
                data-testid="owner-save-policy-btn"
                disabled={!isOnline || policyBusy}
                aria-busy={policyBusy}
              >
                <IconCheck size="sm" />
                <span>{policyBusy ? 'جاري الحفظ...' : 'حفظ السياسة'}</span>
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* 3) Invite Codes & Links */}
      <section className="settings-group" aria-labelledby="owner-invites-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-invites-group" className="settings-group-title">
              أكواد وروابط الدعوة
            </h3>
            <p className="settings-group-desc">
              أنشئ أكواد دعوة مخصصة أو تلقائية مع تتبع من سجّل بكل كود ونسخ رابط دعوة مباشر.
            </p>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          {overview && (
            <div
              className="notice-bar"
              data-testid="owner-env-fallback-notice"
              role="note"
            >
              <span>
                {overview.system.using_env_invite_fallback
                  ? 'ملاحظة: الكود الثابت في متغير البيئة (INVITE_CODE) ما زال فعالاً حتى تنشئ أول كود دعوة من هنا.'
                  : 'أكواد قاعدة البيانات مفعّلة — تم تعطيل الكود الثابت من ملف البيئة تلقائياً.'}
              </span>
            </div>
          )}

          <form
            className="owner-subform"
            onSubmit={(e) => {
              void handleCreateInvite(e);
            }}
          >
            <div className="field-grid">
              <label className="field-label">
                <span>الكود (اختياري — اتركه فارغاً للتوليد التلقائي)</span>
                <input
                  type="text"
                  className="field-input nums"
                  dir="ltr"
                  maxLength={48}
                  placeholder="MOHASBA-2026"
                  value={inviteCodeInput}
                  onChange={(e) =>
                    setInviteCodeInput(e.target.value.toUpperCase())
                  }
                />
              </label>
              <label className="field-label">
                <span>ملاحظة تذكيرية (اختياري)</span>
                <input
                  type="text"
                  className="field-input"
                  maxLength={120}
                  placeholder="دعوة مجموعة المسجد"
                  value={inviteNoteInput}
                  onChange={(e) => setInviteNoteInput(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>الحد الأقصى للاستخدام (اختياري)</span>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  className="field-input nums"
                  dir="ltr"
                  placeholder="غير محدود"
                  value={inviteMaxUsesInput}
                  onChange={(e) => setInviteMaxUsesInput(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>تاريخ الانتهاء (اختياري)</span>
                <input
                  type="datetime-local"
                  className="field-input nums"
                  dir="ltr"
                  value={inviteExpiresInput}
                  onChange={(e) => setInviteExpiresInput(e.target.value)}
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="btn btn-live"
                data-testid="owner-create-invite-btn"
                disabled={!isOnline || inviteCreateBusy}
              >
                <IconPlus size="sm" />
                <span>
                  {inviteCreateBusy ? 'جاري الإنشاء...' : 'إنشاء كود دعوة'}
                </span>
              </button>
            </div>
          </form>

          {invites.length === 0 ? (
            <div className="empty-state">
              <span>لا توجد أكواد دعوة في قاعدة البيانات بعد.</span>
            </div>
          ) : (
            <div className="owner-list-stack">
              {invites.map((inv) => {
                const isExhausted =
                  inv.max_uses !== null && inv.uses_count >= inv.max_uses;
                const isExpired =
                  Boolean(inv.expires_at) &&
                  Date.parse(inv.expires_at!) <= nowSnapshotMs;
                const directLink =
                  typeof window !== 'undefined'
                    ? `${window.location.origin}/?invite=${encodeURIComponent(inv.code)}`
                    : `/?invite=${encodeURIComponent(inv.code)}`;
                const rowBusy = inviteBusyId === inv.id;

                return (
                  <div
                    key={inv.id}
                    className="owner-item-card"
                    data-testid={`owner-invite-card-${inv.code}`}
                  >
                    <div className="owner-item-head">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <strong className="owner-code-chip nums">
                          <bdi dir="ltr">{inv.code}</bdi>
                        </strong>
                        <span
                          className={`rate-pill ${
                            inv.is_active && !isExhausted && !isExpired
                              ? 'good'
                              : 'warn'
                          }`}
                        >
                          {!inv.is_active
                            ? 'معطّل'
                            : isExpired
                              ? 'منتهي'
                              : isExhausted
                                ? 'مكتمل'
                                : 'نشط'}
                        </span>
                        <span className="count-chip nums">
                          <bdi dir="ltr">
                            {inv.uses_count} / {inv.max_uses ?? '∞'}
                          </bdi>
                        </span>
                      </div>
                      <div className="owner-item-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void handleCopyInvite(
                              `code-${inv.id}`,
                              inv.code,
                              'تم نسخ كود الدعوة.',
                            );
                          }}
                        >
                          {copiedId === `code-${inv.id}` ? (
                            <IconCheck size="sm" />
                          ) : (
                            <IconCopy size="sm" />
                          )}
                          <span>نسخ الكود</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void handleCopyInvite(
                              `link-${inv.id}`,
                              directLink,
                              'تم نسخ رابط الدعوة المباشر.',
                            );
                          }}
                        >
                          {copiedId === `link-${inv.id}` ? (
                            <IconCheck size="sm" />
                          ) : (
                            <IconCopy size="sm" />
                          )}
                          <span>نسخ رابط الدعوة المباشر</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            void handleToggleInviteActive(inv);
                          }}
                        >
                          {inv.is_active ? 'تعطيل' : 'تفعيل'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label={`حذف كود ${inv.code}`}
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            setPendingConfirm({ kind: 'delete_invite', invite: inv });
                          }}
                        >
                          <IconTrash size="sm" />
                        </button>
                      </div>
                    </div>

                    {(inv.note || inv.expires_at) && (
                      <div className="owner-item-meta">
                        {inv.note && <span>{inv.note}</span>}
                        {inv.expires_at && (
                          <span className="nums">
                            ينتهي: {formatArabicDateTime(inv.expires_at)}
                          </span>
                        )}
                      </div>
                    )}

                    {inv.used_by.length > 0 && (
                      <div className="owner-used-by">
                        <span className="panel-meta">سجّل به:</span>
                        {inv.used_by.map((u) => (
                          <span key={`${inv.id}-${u.username}`} className="target-tag">
                            {u.display_name ? `${u.display_name} (` : ''}
                            <bdi dir="ltr">@{u.username}</bdi>
                            {u.display_name ? ')' : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 4) Friend Account Management (100% Privacy — Admin Metadata Only) */}
      <section className="settings-group" aria-labelledby="owner-users-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-users-group" className="settings-group-title">
              إدارة حسابات الأصدقاء
            </h3>
            <p className="settings-group-desc">
              بيانات إدارية فقط — الخصوصية محفوظة 100% ولا تظهر أي عبادات أو ملاحظات أو روابط ntfy.
            </p>
          </div>
          <div className="settings-group-actions">
            <span className="count-chip nums">
              {usersTotal || users.length} حساب
            </span>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <input
              type="search"
              className="field-input flex-1 min-w-[180px]"
              placeholder="ابحث باسم المستخدم أو الاسم..."
              value={userSearchQuery}
              onChange={(e) => setUserSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  setUserPage(1);
                  void fetchOwnerUsersPage({ q: userSearchQuery, page: 1 }).then(
                    (res) => {
                      if (res.ok && !res.stale) {
                        setUsers(res.users);
                        setUsersTotal(res.total);
                        setUsersHasMore(res.has_more);
                      }
                    },
                  );
                }
              }}
            />
            <select
              className="field-select"
              aria-label="تصفية حالة الحساب"
              value={userStatusFilter}
              onChange={(e) => {
                const nextStatus = e.target.value as
                  | 'all'
                  | 'active'
                  | 'suspended';
                setUserStatusFilter(nextStatus);
                setUserPage(1);
                void fetchOwnerUsersPage({
                  status: nextStatus,
                  page: 1,
                }).then((res) => {
                  if (res.ok && !res.stale) {
                    setUsers(res.users);
                    setUsersTotal(res.total);
                    setUsersHasMore(res.has_more);
                  }
                });
              }}
            >
              <option value="all">الكل</option>
              <option value="active">النشطون فقط</option>
              <option value="suspended">المجمّدون فقط</option>
            </select>
            <button
              type="button"
              className="btn btn-sm"
              disabled={!isOnline}
              onClick={() => {
                setUserPage(1);
                void fetchOwnerUsersPage({
                  q: userSearchQuery,
                  status: userStatusFilter,
                  page: 1,
                }).then((res) => {
                  if (res.ok && !res.stale) {
                    setUsers(res.users);
                    setUsersTotal(res.total);
                    setUsersHasMore(res.has_more);
                  }
                });
              }}
            >
              بحث
            </button>
          </div>

          <div className="owner-list-stack">
            {users.map((u) => {
              const isSelf = u.is_owner || u.id === currentUser.id;
              const isBusy = userBusyId === u.id;
              const isEditingUsername = editingUsernameUserId === u.id;

              return (
                <div
                  key={u.id}
                  className="owner-item-card"
                  data-testid={`owner-user-card-${u.username}`}
                >
                  <div className="owner-item-head">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <strong className="text-sm">
                        {u.display_name ? u.display_name : `@${u.username}`}
                      </strong>
                      <span className="target-tag nums">
                        <bdi dir="ltr">@{u.username}</bdi>
                      </span>
                      {u.is_owner && (
                        <span className="rate-pill good">مدير السيرفر</span>
                      )}
                      <span className={`rate-pill ${u.is_active ? 'good' : 'bad'}`}>
                        {u.is_active ? 'نشط' : 'مجمّد'}
                      </span>
                      {u.google_linked && (
                        <span className="count-chip">Google</span>
                      )}
                      {u.has_password && (
                        <span className="count-chip">كلمة مرور</span>
                      )}
                    </div>
                  </div>

                  <div className="owner-item-meta nums">
                    <span>انضم: {formatArabicDateTime(u.created_at)}</span>
                    <span>
                      آخر ظهور:{' '}
                      {u.last_seen_at
                        ? formatArabicDateTime(u.last_seen_at)
                        : 'غير مسجّل'}
                    </span>
                    {u.invited_by_code && (
                      <span>
                        بكود: <bdi dir="ltr">{u.invited_by_code}</bdi>
                      </span>
                    )}
                    <span>
                      أجهزة <bdi dir="ltr">Push</bdi>: {u.web_push_device_count}
                    </span>
                    <span>
                      <bdi dir="ltr">ntfy</bdi>:{' '}
                      {u.ntfy_configured ? 'مُعدّ' : 'غير مُعدّ'}
                    </span>
                  </div>

                  {isEditingUsername && !isSelf && (
                    <div className="owner-inline-edit">
                      <input
                        type="text"
                        className="field-input nums"
                        dir="ltr"
                        maxLength={24}
                        aria-label={`تعديل اسم المستخدم لـ ${u.username}`}
                        value={usernameDraft}
                        onChange={(e) => setUsernameDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-live"
                        disabled={!isOnline || isBusy}
                        onClick={() => {
                          void handleSaveUsernameEdit(u);
                        }}
                      >
                        <IconCheck size="sm" />
                        <span>حفظ</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() => setEditingUsernameUserId(null)}
                      >
                        إلغاء
                      </button>
                    </div>
                  )}

                  {!isSelf && (
                    <div className="owner-item-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!isOnline || isBusy || !u.is_active}
                        onClick={() => {
                          void handleGenerateResetLink(u);
                        }}
                      >
                        <IconLock size="sm" />
                        <span>رابط استعادة كلمة مرور (30 دقيقة)</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!isOnline || isBusy}
                        onClick={() => {
                          setPendingConfirm({ kind: 'signout_all_user', user: u });
                        }}
                      >
                        <IconLogOut size="sm" />
                        <span>طرد كل الجلسات</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!isOnline || isBusy}
                        onClick={() => {
                          if (u.is_active) {
                            setPendingConfirm({ kind: 'suspend_user', user: u });
                          } else {
                            void handleToggleUserActive(u);
                          }
                        }}
                      >
                        {u.is_active ? 'تجميد الحساب' : 'تفعيل الحساب'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={!isOnline || isBusy}
                        onClick={() => {
                          setEditingUsernameUserId(u.id);
                          setUsernameDraft(u.username);
                        }}
                      >
                        <IconEdit size="sm" />
                        <span>
                          تعديل <bdi dir="ltr">@username</bdi>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={!isOnline || isBusy}
                        onClick={() => {
                          setDeleteDialogUser(u);
                          setDeleteConfirmInput('');
                          setDeleteError(null);
                        }}
                      >
                        <IconTrash size="sm" />
                        <span>حذف نهائي</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {(userPage > 1 || usersHasMore) && (
            <div className="flex items-center justify-between gap-2 mt-3 pt-2 border-t border-[var(--border-hairline)]">
              <button
                type="button"
                className="btn btn-sm"
                disabled={!isOnline || userPage <= 1}
                onClick={() => {
                  const nextPage = Math.max(1, userPage - 1);
                  setUserPage(nextPage);
                  void fetchOwnerUsersPage({ page: nextPage }).then((res) => {
                    if (res.ok && !res.stale) {
                      setUsers(res.users);
                      setUsersTotal(res.total);
                      setUsersHasMore(res.has_more);
                    }
                  });
                }}
              >
                الصفحة السابقة
              </button>
              <span className="panel-meta nums">
                صفحة {userPage} (الإجمالي: {usersTotal})
              </span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!isOnline || !usersHasMore}
                onClick={() => {
                  const nextPage = userPage + 1;
                  setUserPage(nextPage);
                  void fetchOwnerUsersPage({ page: nextPage }).then((res) => {
                    if (res.ok && !res.stale) {
                      setUsers(res.users);
                      setUsersTotal(res.total);
                      setUsersHasMore(res.has_more);
                    }
                  });
                }}
              >
                الصفحة التالية
              </button>
            </div>
          )}
        </div>
      </section>

      {/* 5) Server Announcements */}
      <section className="settings-group" aria-labelledby="owner-announcements-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-announcements-group" className="settings-group-title">
              إعلانات السيرفر
            </h3>
            <p className="settings-group-desc">
              نشر تنبيهات أو توجيهات للأعضاء داخل الجرس أو كشريط علوي هادئ أو نافذة مرة واحدة.
            </p>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <form
            className="owner-subform"
            onSubmit={(e) => {
              void handleSaveAnnouncement(e);
            }}
          >
            <div className="field-grid">
              <label className="field-label">
                <span>عنوان الإعلان</span>
                <input
                  type="text"
                  className="field-input"
                  maxLength={120}
                  placeholder="مثال: تفعيل إشعارات المتصفح المباشرة"
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>طريقة العرض</span>
                <select
                  className="field-select"
                  value={annMode}
                  onChange={(e) =>
                    setAnnMode(e.target.value as AnnouncementDisplayMode)
                  }
                >
                  <option value="bell_only">داخل الجرس فقط</option>
                  <option value="banner">شريط علوي هادئ</option>
                  <option value="modal">نافذة بارزة مرة واحدة</option>
                </select>
              </label>
            </div>

            <label className="field-label">
              <span>نص الإعلان</span>
              <textarea
                className="field-textarea"
                maxLength={1000}
                placeholder="تفاصيل التحديث أو التنبيه للأعضاء..."
                value={annBody}
                onChange={(e) => setAnnBody(e.target.value)}
              />
            </label>

            <div className="field-grid-3">
              <label className="field-label">
                <span>نص الزر الداخلي (اختياري)</span>
                <input
                  type="text"
                  className="field-input"
                  maxLength={60}
                  placeholder="افتح الإعدادات"
                  value={annCtaLabel}
                  onChange={(e) => setAnnCtaLabel(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>مسار الزر الداخلي (اختياري)</span>
                <input
                  type="text"
                  className="field-input nums"
                  dir="ltr"
                  maxLength={256}
                  placeholder="/?view=settings&section=ntfy"
                  value={annCtaHref}
                  onChange={(e) => setAnnCtaHref(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>تاريخ الانتهاء (اختياري)</span>
                <input
                  type="datetime-local"
                  className="field-input nums"
                  dir="ltr"
                  value={annExpires}
                  onChange={(e) => setAnnExpires(e.target.value)}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={annActive}
                  onChange={(e) => setAnnActive(e.target.checked)}
                />
                <span>إعلان نشط ومفعّل</span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                {editingAnnId && (
                  <button
                    type="button"
                    className="btn"
                    onClick={resetAnnouncementForm}
                  >
                    إلغاء التعديل
                  </button>
                )}
                <button
                  type="submit"
                  className="btn btn-live"
                  data-testid="owner-save-announcement-btn"
                  disabled={!isOnline || annBusy}
                >
                  <IconBell size="sm" />
                  <span>
                    {annBusy
                      ? 'جاري الحفظ...'
                      : editingAnnId
                        ? 'حفظ تعديل الإعلان'
                        : 'نشر الإعلان'}
                  </span>
                </button>
              </div>
            </div>
          </form>

          {announcements.length === 0 ? (
            <div className="empty-state">
              <span>لا توجد إعلانات حالياً.</span>
            </div>
          ) : (
            <div className="owner-list-stack">
              {announcements.map((ann) => {
                const rowBusy = annBusyId === ann.id;
                return (
                  <div key={ann.id} className="owner-item-card">
                    <div className="owner-item-head">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <strong>{ann.title}</strong>
                        <span className="count-chip">
                          {ANNOUNCEMENT_MODE_LABELS[ann.display_mode]}
                        </span>
                        <span
                          className={`rate-pill ${ann.is_active ? 'good' : 'warn'}`}
                        >
                          {ann.is_active ? 'نشط' : 'موقوف'}
                        </span>
                      </div>
                      <div className="owner-item-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            setEditingAnnId(ann.id);
                            setAnnTitle(ann.title);
                            setAnnBody(ann.body);
                            setAnnMode(ann.display_mode);
                            setAnnCtaLabel(ann.cta_label ?? '');
                            setAnnCtaHref(ann.cta_href ?? '');
                            setAnnExpires(toDatetimeLocalValue(ann.expires_at));
                            setAnnActive(ann.is_active);
                          }}
                        >
                          <IconEdit size="sm" />
                          <span>تعديل</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            void handleToggleAnnouncement(ann);
                          }}
                        >
                          {ann.is_active ? 'إيقاف' : 'تفعيل'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label={`حذف إعلان ${ann.title}`}
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            setPendingConfirm({
                              kind: 'delete_announcement',
                              announcement: ann,
                            });
                          }}
                        >
                          <IconTrash size="sm" />
                        </button>
                      </div>
                    </div>

                    <p className="m-0 text-xs text-[var(--ink-secondary)]">
                      {ann.body}
                    </p>

                    {(ann.cta_href || ann.expires_at) && (
                      <div className="owner-item-meta">
                        {ann.cta_href && (
                          <span>
                            الزر: {ann.cta_label ?? 'فتح'} (
                            <bdi dir="ltr">{ann.cta_href}</bdi>)
                          </span>
                        )}
                        {ann.expires_at && (
                          <span className="nums">
                            ينتهي: {formatArabicDateTime(ann.expires_at)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* One-time Reset Token Dialog */}
      <AppDialog
        open={resetModalData !== null}
        onRequestClose={() => setResetModalData(null)}
        aria-labelledby="owner-reset-dialog-title"
      >
        <div className="dialog-head">
          <h3 id="owner-reset-dialog-title" className="dialog-title">
            رابط استعادة كلمة المرور (مرة واحدة)
          </h3>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="إغلاق"
            onClick={() => setResetModalData(null)}
          >
            <IconCross size="sm" />
          </button>
        </div>
        {resetModalData && (
          <div className="dialog-body">
            <div className="notice-bar" role="note">
              <span>
                يظهر هذا الرابط مرة واحدة فقط وينتهي خلال 30 دقيقة (
                <span className="nums">
                  {formatArabicDateTime(resetModalData.expiresAt)}
                </span>
                ) للحساب <bdi dir="ltr">@{resetModalData.username}</bdi>.
              </span>
            </div>

            <label className="field-label">
              <span>رابط الاستعادة المباشر</span>
              <input
                type="text"
                readOnly
                dir="ltr"
                className="field-input nums ntfy-url-input"
                value={resetModalData.resetUrl}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>

            <label className="field-label">
              <span>الرمز (Token)</span>
              <input
                type="text"
                readOnly
                dir="ltr"
                className="field-input nums ntfy-url-input"
                value={resetModalData.token}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
          </div>
        )}
        <div className="dialog-foot">
          {resetModalData && (
            <button
              type="button"
              className="btn btn-live"
              onClick={() => {
                void copyText(resetModalData.resetUrl).then((ok) => {
                  if (ok) {
                    setResetCopied(true);
                  }
                });
              }}
            >
              {resetCopied ? <IconCheck size="sm" /> : <IconCopy size="sm" />}
              <span>
                {resetCopied ? 'تم نسخ الرابط' : 'نسخ رابط الاستعادة'}
              </span>
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => setResetModalData(null)}
          >
            إغلاق
          </button>
        </div>
      </AppDialog>

      {/* Destructive / High-Impact Owner Action Confirmation Dialog */}
      <AppDialog
        open={pendingConfirm !== null}
        onRequestClose={() => setPendingConfirm(null)}
        aria-labelledby="owner-confirm-action-title"
      >
        <div className="dialog-head">
          <h3 id="owner-confirm-action-title" className="dialog-title">
            {pendingConfirm?.kind === 'suspend_user'
              ? 'تأكيد تجميد الحساب'
              : pendingConfirm?.kind === 'signout_all_user'
                ? 'تأكيد طرد جميع الجلسات'
                : pendingConfirm?.kind === 'delete_invite'
                  ? 'تأكيد حذف كود الدعوة'
                  : 'تأكيد حذف الإعلان'}
          </h3>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="إغلاق"
            onClick={() => setPendingConfirm(null)}
          >
            <IconCross size="sm" />
          </button>
        </div>
        {pendingConfirm && (
          <div className="dialog-body">
            <p className="m-0 text-sm text-[var(--ink-secondary)] leading-relaxed">
              {pendingConfirm.kind === 'suspend_user' ? (
                <>
                  هل تريد تجميد حساب{' '}
                  <bdi dir="ltr">@{pendingConfirm.user.username}</bdi>؟ سيتم
                  إبطال جميع جلساته النشطة ومنعه من الدخول حتى تعيد تفعيله.
                </>
              ) : pendingConfirm.kind === 'signout_all_user' ? (
                <>
                  هل تريد إنهاء جميع جلسات وأجهزة إشعارات حساب{' '}
                  <bdi dir="ltr">@{pendingConfirm.user.username}</bdi> فوراً؟
                </>
              ) : pendingConfirm.kind === 'delete_invite' ? (
                <>
                  هل تريد حذف كود الدعوة{' '}
                  <bdi dir="ltr">{pendingConfirm.invite.code}</bdi> نهائياً؟ لن
                  يتمكن أحد من التسجيل باستخدامه بعد الحذف.
                </>
              ) : (
                <>
                  هل تريد حذف الإعلان «{pendingConfirm.announcement.title}»
                  نهائياً من السيرفر؟
                </>
              )}
            </p>
          </div>
        )}
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            onClick={() => setPendingConfirm(null)}
          >
            إلغاء
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid="owner-confirm-action-btn"
            disabled={!isOnline || Boolean(userBusyId || inviteBusyId || annBusyId)}
            onClick={() => {
              void executePendingConfirm();
            }}
          >
            <span>تأكيد التنفيذ</span>
          </button>
        </div>
      </AppDialog>

      {/* Permanent Delete User Confirmation Dialog */}
      <AppDialog
        open={deleteDialogUser !== null}
        canDismiss={!deleteBusy}
        onRequestClose={() => {
          if (!deleteBusy) {
            setDeleteDialogUser(null);
            setDeleteConfirmInput('');
            setDeleteError(null);
          }
        }}
        aria-labelledby="owner-delete-user-title"
      >
        <form
          onSubmit={(e) => {
            void handleConfirmDeleteUser(e);
          }}
        >
          <div className="dialog-head">
            <h3 id="owner-delete-user-title" className="dialog-title">
              تأكيد الحذف النهائي للحساب
            </h3>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="إغلاق"
              disabled={deleteBusy}
              onClick={() => setDeleteDialogUser(null)}
            >
              <IconCross size="sm" />
            </button>
          </div>
          {deleteDialogUser && (
            <div className="dialog-body">
              <div className="status-note is-error" role="alert">
                سيتم حذف حساب{' '}
                <bdi dir="ltr">@{deleteDialogUser.username}</bdi> وجميع فتراته
                وأعماله وسجلاته واشتراكاته نهائياً ولا يمكن التراجع عن ذلك.
              </div>
              <label className="field-label">
                <span>
                  اكتب <bdi dir="ltr">{deleteDialogUser.username}</bdi> للتأكيد
                </span>
                <input
                  type="text"
                  className="field-input nums"
                  dir="ltr"
                  autoComplete="off"
                  placeholder={deleteDialogUser.username}
                  value={deleteConfirmInput}
                  onChange={(e) => setDeleteConfirmInput(e.target.value)}
                />
              </label>
              {deleteError && (
                <div className="status-note is-error" role="alert">
                  {deleteError}
                </div>
              )}
            </div>
          )}
          <div className="dialog-foot">
            <button
              type="button"
              className="btn"
              disabled={deleteBusy}
              onClick={() => setDeleteDialogUser(null)}
            >
              إلغاء
            </button>
            <button
              type="submit"
              className="btn btn-danger"
              disabled={deleteBusy}
            >
              <IconTrash size="sm" />
              <span>{deleteBusy ? 'جاري الحذف...' : 'حذف نهائي'}</span>
            </button>
          </div>
        </form>
      </AppDialog>
    </div>
  );
}
