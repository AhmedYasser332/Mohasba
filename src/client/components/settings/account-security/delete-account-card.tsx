'use client';

import Link from 'next/link';
import React, { useState } from 'react';
import { useMohasba } from '../../../store/mohasba-provider';
import { IconDownload } from '../../icons';
import { GoogleReauthBanner, type FeedbackMessage } from './google-shared';

interface DeleteAccountCardProps {
  hasPassword: boolean;
  needsGoogleReauth: boolean;
  reauthBusy: boolean;
  onStartGoogleReauth: () => void;
  onGoogleReauthConsumed: () => void;
  onEmergencyExport: () => Promise<void>;
  onStatusMessage?: (msg: string) => void;
}

export function DeleteAccountCard({
  hasPassword,
  needsGoogleReauth,
  reauthBusy,
  onStartGoogleReauth,
  onGoogleReauthConsumed,
  onEmergencyExport,
  onStatusMessage,
}: DeleteAccountCardProps) {
  const { currentUser, isOnline, deleteOwnAccount } = useMohasba();

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmUsername, setDeleteConfirmUsername] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteFeedback, setDeleteFeedback] =
    useState<FeedbackMessage | null>(null);

  const handleDeleteOwnAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || deleteBusy || currentUser?.is_owner) return;
    setDeleteFeedback(null);
    if (needsGoogleReauth) {
      setDeleteFeedback({
        text: 'أكّد هويتك عبر Google أولاً قبل حذف حسابك نهائياً.',
        isError: true,
      });
      return;
    }
    const requiresPassword = hasPassword;
    if (requiresPassword && !deletePassword) {
      setDeleteFeedback({
        text: 'أدخل كلمة المرور الحالية لتأكيد حذف الحساب نهائياً.',
        isError: true,
      });
      return;
    }
    if (
      !requiresPassword &&
      deleteConfirmUsername.trim().toLowerCase() !==
        (currentUser?.username ?? '').toLowerCase()
    ) {
      setDeleteFeedback({
        text: `اكتب اسم المستخدم (${currentUser?.username ?? ''}) بالضبط للتأكيد.`,
        isError: true,
      });
      return;
    }
    setDeleteBusy(true);
    try {
      const res = await deleteOwnAccount(
        requiresPassword
          ? { current_password: deletePassword }
          : { confirm_username: deleteConfirmUsername.trim() },
      );
      if (res.ok) {
        onStatusMessage?.('تم حذف حسابك وجميع بياناتك نهائياً.');
      } else {
        if (
          res.errorCode === 'CURRENT_PASSWORD_REQUIRED' ||
          res.errorCode === 'GOOGLE_REAUTH_REQUIRED'
        ) {
          onGoogleReauthConsumed();
        }
        setDeleteFeedback({
          text:
            res.errorCode === 'GOOGLE_REAUTH_REQUIRED'
              ? 'يلزم تأكيد هويتك عبر Google أولاً قبل حذف الحساب نهائياً.'
              : res.errorCode === 'CURRENT_PASSWORD_REQUIRED'
                ? 'انتهت صلاحية تحقق Google السريع — أدخل كلمة المرور الحالية لتأكيد الحذف.'
                : res.errorCode === 'INVALID_CURRENT_PASSWORD'
                  ? 'كلمة المرور الحالية غير صحيحة.'
                  : res.errorCode === 'OWNER_CANNOT_SELF_DELETE'
                    ? 'لا يمكن حذف حساب مدير السيرفر ذاتياً.'
                    : (res.errorMessage ?? 'تعذر حذف الحساب.'),
          isError: true,
        });
      }
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="account-delete-group"
      data-testid="settings-delete-account-section"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="account-delete-group" className="settings-group-title">
            حذف الحساب نهائياً
          </h3>
          <p className="settings-group-desc">
            حذف حسابك يزيل جميع فتراتك وأعمالك وسجلاتك اليومية نهائياً ولا يمكن
            التراجع عنه.
          </p>
        </div>
      </div>

      <div className="settings-group-body">
        <div className="settings-row is-vertical is-danger">
          {currentUser?.is_owner ? (
            <span className="panel-meta">
              حساب مدير السيرفر محمي من الحذف الذاتي للحفاظ على إدارة الخادم.
            </span>
          ) : !deleteOpen ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="settings-row-desc">
                ننصح بتنزيل نسخة احتياطية JSON قبل حذف الحساب.
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void onEmergencyExport();
                  }}
                >
                  <IconDownload size="sm" />
                  <span>تنزيل نسخة احتياطية JSON أولاً</span>
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  data-testid="delete-account-open-btn"
                  disabled={!isOnline}
                  onClick={() => {
                    setDeleteOpen(true);
                    setDeleteFeedback(null);
                  }}
                >
                  حذف حسابي نهائياً
                </button>
              </div>
            </div>
          ) : (
            <form
              className="flex flex-col gap-3"
              data-testid="delete-account-form"
              onSubmit={(e) => {
                void handleDeleteOwnAccount(e);
              }}
            >
              <p className="m-0 text-sm font-semibold">
                تأكيد الحذف النهائي لحساب{' '}
                <bdi dir="ltr">@{currentUser?.username}</bdi>
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void onEmergencyExport();
                  }}
                >
                  <IconDownload size="sm" />
                  <span>تنزيل نسخة احتياطية JSON أولاً</span>
                </button>
              </div>
              {needsGoogleReauth ? (
                <GoogleReauthBanner
                  message="لحماية حسابك من الحذف غير المقصود، أكّد هويتك عبر Google أولاً ثم اكتب اسم المستخدم للتأكيد النهائي."
                  testId="google-reauth-delete-btn"
                  isOnline={isOnline}
                  reauthBusy={reauthBusy}
                  onStartGoogleReauth={onStartGoogleReauth}
                />
              ) : hasPassword ? (
                <label className="field-label max-w-sm">
                  <span>أدخل كلمة المرور الحالية للتأكيد</span>
                  <input
                    type="password"
                    className="field-input"
                    autoComplete="current-password"
                    data-testid="delete-account-password-input"
                    disabled={deleteBusy}
                    value={deletePassword}
                    onChange={(e) => setDeletePassword(e.target.value)}
                  />
                </label>
              ) : (
                <label className="field-label max-w-sm">
                  <span>
                    اكتب اسم المستخدم{' '}
                    <bdi dir="ltr">({currentUser?.username})</bdi> للتأكيد
                  </span>
                  <input
                    type="text"
                    dir="ltr"
                    className="field-input nums"
                    data-testid="delete-account-username-input"
                    disabled={deleteBusy}
                    value={deleteConfirmUsername}
                    onChange={(e) => setDeleteConfirmUsername(e.target.value)}
                  />
                </label>
              )}

              {deleteFeedback && (
                <div className="status-note is-error" role="alert">
                  {deleteFeedback.text}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  className="btn btn-danger"
                  data-testid="delete-account-confirm-btn"
                  disabled={!isOnline || deleteBusy || needsGoogleReauth}
                >
                  {deleteBusy
                    ? 'جاري الحذف النهائي...'
                    : 'تأكيد حذف حسابي نهائياً'}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={deleteBusy}
                  onClick={() => {
                    setDeleteOpen(false);
                    setDeletePassword('');
                    setDeleteConfirmUsername('');
                    setDeleteFeedback(null);
                  }}
                >
                  إلغاء
                </button>
              </div>
            </form>
          )}
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-title">الخصوصية وشروط الاستخدام</span>
            <span className="settings-row-desc">
              اطّلع على سياسة حفظ البيانات وشروط استخدام جدول المحاسبة.
            </span>
          </div>
          <div className="settings-row-control">
            <Link href="/privacy" className="btn">
              سياسة الخصوصية
            </Link>
            <Link href="/terms" className="btn">
              شروط الاستخدام
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
