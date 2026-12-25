'use client';

import React, { useState } from 'react';
import {
  computeAgeFromBirthYear,
  UsernameSchema,
  type OwnerUserSummary,
} from '@/domain';
import { apiFetchJson } from '../../../api/http-client';
import {
  IconCheck,
  IconEdit,
  IconLock,
  IconLogOut,
  IconTrash,
} from '../../icons';
import { formatArabicDateTime, mapOwnerErrorMessage } from './owner-shared';
import {
  OwnerUserDialogs,
  type OwnerPendingUserConfirm,
  type OwnerResetModalData,
} from './owner-user-dialogs';

interface OwnerUsersCardProps {
  currentUserId: string;
  isOnline: boolean;
  users: OwnerUserSummary[];
  setUsers: React.Dispatch<React.SetStateAction<OwnerUserSummary[]>>;
  usersTotal: number;
  usersHasMore: boolean;
  userSearchQuery: string;
  setUserSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  userStatusFilter: 'all' | 'active' | 'suspended';
  setUserStatusFilter: React.Dispatch<
    React.SetStateAction<'all' | 'active' | 'suspended'>
  >;
  userPage: number;
  setUserPage: React.Dispatch<React.SetStateAction<number>>;
  onQueryUsersPage: (opts?: {
    q?: string;
    status?: 'all' | 'active' | 'suspended';
    page?: number;
  }) => Promise<void>;
  onDecrementOverviewUsers: () => void;
  onFeedback: (text: string, isError?: boolean) => void;
}

export function OwnerUsersCard({
  currentUserId,
  isOnline,
  users,
  setUsers,
  usersTotal,
  usersHasMore,
  userSearchQuery,
  setUserSearchQuery,
  userStatusFilter,
  setUserStatusFilter,
  userPage,
  setUserPage,
  onQueryUsersPage,
  onDecrementOverviewUsers,
  onFeedback,
}: OwnerUsersCardProps) {
  const [userBusyId, setUserBusyId] = useState<string | null>(null);
  const [editingUsernameUserId, setEditingUsernameUserId] = useState<
    string | null
  >(null);
  const [usernameDraft, setUsernameDraft] = useState('');
  const [resetModalData, setResetModalData] =
    useState<OwnerResetModalData | null>(null);
  const [resetCopied, setResetCopied] = useState(false);
  const [pendingUserConfirm, setPendingUserConfirm] =
    useState<OwnerPendingUserConfirm | null>(null);
  const [deleteDialogUser, setDeleteDialogUser] =
    useState<OwnerUserSummary | null>(null);
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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
        onFeedback(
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
        onFeedback(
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
      onFeedback(`تم طرد جميع جلسات @${user.username} بنجاح.`);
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
        onFeedback(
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
      onFeedback(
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
      onFeedback(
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
        onFeedback(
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
      onFeedback(`تم تعديل اسم المستخدم إلى @${parsed.data}.`);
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
      onDecrementOverviewUsers();
      setDeleteDialogUser(null);
      setDeleteConfirmInput('');
      onFeedback(`تم حذف حساب @${deletedUsername} وجميع بياناته نهائياً.`);
    } finally {
      setDeleteBusy(false);
    }
  };

  const executePendingUserConfirm = async () => {
    const action = pendingUserConfirm;
    if (!action) return;
    setPendingUserConfirm(null);
    if (action.kind === 'suspend_user') {
      await handleToggleUserActive(action.user);
    } else if (action.kind === 'signout_all_user') {
      await handleOwnerSignoutAllUser(action.user);
    }
  };

  return (
    <>
      <section className="settings-group" aria-labelledby="owner-users-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-users-group" className="settings-group-title">
              إدارة حسابات الأصدقاء
            </h3>
            <p className="settings-group-desc">
              بيانات إدارية فقط — الخصوصية محفوظة 100% ولا تظهر أي عبادات أو
              ملاحظات.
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
                  void onQueryUsersPage({ q: userSearchQuery, page: 1 });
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
                void onQueryUsersPage({ status: nextStatus, page: 1 });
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
                void onQueryUsersPage({
                  q: userSearchQuery,
                  status: userStatusFilter,
                  page: 1,
                });
              }}
            >
              بحث
            </button>
          </div>

          <div className="owner-list-stack">
            {users.map((u) => {
              const isSelf = u.is_owner || u.id === currentUserId;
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
                      <span
                        className={`rate-pill ${u.is_active ? 'good' : 'bad'}`}
                      >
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
                    {(() => {
                      const age = computeAgeFromBirthYear(u.birth_year);
                      return age !== null ? <span>العمر: {age} سنة</span> : null;
                    })()}
                    {u.gender && (
                      <span>{u.gender === 'male' ? 'ذكر' : 'أنثى'}</span>
                    )}
                    {u.telegram_handle && (
                      <span>
                        تيليجرام: <bdi dir="ltr">{u.telegram_handle}</bdi>
                      </span>
                    )}
                    {u.whatsapp_phone && (
                      <span>
                        واتساب: <bdi dir="ltr">{u.whatsapp_phone}</bdi>
                      </span>
                    )}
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
                          setPendingUserConfirm({
                            kind: 'signout_all_user',
                            user: u,
                          });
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
                            setPendingUserConfirm({
                              kind: 'suspend_user',
                              user: u,
                            });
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
                  void onQueryUsersPage({ page: nextPage });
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
                  void onQueryUsersPage({ page: nextPage });
                }}
              >
                الصفحة التالية
              </button>
            </div>
          )}
        </div>
      </section>

      <OwnerUserDialogs
        isOnline={isOnline}
        userBusyId={userBusyId}
        resetModalData={resetModalData}
        resetCopied={resetCopied}
        onCloseResetModal={() => setResetModalData(null)}
        onMarkResetCopied={() => setResetCopied(true)}
        pendingUserConfirm={pendingUserConfirm}
        onClosePendingConfirm={() => setPendingUserConfirm(null)}
        onExecutePendingConfirm={() => {
          void executePendingUserConfirm();
        }}
        deleteDialogUser={deleteDialogUser}
        deleteConfirmInput={deleteConfirmInput}
        deleteBusy={deleteBusy}
        deleteError={deleteError}
        onDeleteConfirmInputChange={setDeleteConfirmInput}
        onCloseDeleteDialog={() => {
          if (!deleteBusy) {
            setDeleteDialogUser(null);
            setDeleteConfirmInput('');
            setDeleteError(null);
          }
        }}
        onSubmitDeleteUser={(e) => {
          void handleConfirmDeleteUser(e);
        }}
      />
    </>
  );
}
