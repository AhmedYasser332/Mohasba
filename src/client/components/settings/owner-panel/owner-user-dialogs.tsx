'use client';

import React from 'react';
import type { OwnerUserSummary } from '@/domain';
import { AppDialog } from '../../app-dialog';
import { IconCheck, IconCopy, IconCross, IconTrash } from '../../icons';
import { copyText, formatArabicDateTime } from './owner-shared';

export interface OwnerResetModalData {
  username: string;
  token: string;
  resetUrl: string;
  expiresAt: string;
}

export type OwnerPendingUserConfirm =
  | { kind: 'suspend_user'; user: OwnerUserSummary }
  | { kind: 'signout_all_user'; user: OwnerUserSummary };

interface OwnerUserDialogsProps {
  isOnline: boolean;
  userBusyId: string | null;
  resetModalData: OwnerResetModalData | null;
  resetCopied: boolean;
  onCloseResetModal: () => void;
  onMarkResetCopied: () => void;
  pendingUserConfirm: OwnerPendingUserConfirm | null;
  onClosePendingConfirm: () => void;
  onExecutePendingConfirm: () => void;
  deleteDialogUser: OwnerUserSummary | null;
  deleteConfirmInput: string;
  deleteBusy: boolean;
  deleteError: string | null;
  onDeleteConfirmInputChange: (value: string) => void;
  onCloseDeleteDialog: () => void;
  onSubmitDeleteUser: (e: React.FormEvent) => void;
}

export function OwnerUserDialogs({
  isOnline,
  userBusyId,
  resetModalData,
  resetCopied,
  onCloseResetModal,
  onMarkResetCopied,
  pendingUserConfirm,
  onClosePendingConfirm,
  onExecutePendingConfirm,
  deleteDialogUser,
  deleteConfirmInput,
  deleteBusy,
  deleteError,
  onDeleteConfirmInputChange,
  onCloseDeleteDialog,
  onSubmitDeleteUser,
}: OwnerUserDialogsProps) {
  return (
    <>
      <AppDialog
        open={resetModalData !== null}
        onRequestClose={onCloseResetModal}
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
            onClick={onCloseResetModal}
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
                    onMarkResetCopied();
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
            onClick={onCloseResetModal}
          >
            إغلاق
          </button>
        </div>
      </AppDialog>

      <AppDialog
        open={pendingUserConfirm !== null}
        onRequestClose={onClosePendingConfirm}
        aria-labelledby="owner-confirm-user-action-title"
      >
        <div className="dialog-head">
          <h3 id="owner-confirm-user-action-title" className="dialog-title">
            {pendingUserConfirm?.kind === 'suspend_user'
              ? 'تأكيد تجميد الحساب'
              : 'تأكيد طرد جميع الجلسات'}
          </h3>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="إغلاق"
            onClick={onClosePendingConfirm}
          >
            <IconCross size="sm" />
          </button>
        </div>
        {pendingUserConfirm && (
          <div className="dialog-body">
            <p className="m-0 text-sm text-[var(--ink-secondary)] leading-relaxed">
              {pendingUserConfirm.kind === 'suspend_user' ? (
                <>
                  هل تريد تجميد حساب{' '}
                  <bdi dir="ltr">@{pendingUserConfirm.user.username}</bdi>؟ سيتم
                  إبطال جميع جلساته النشطة ومنعه من الدخول حتى تعيد تفعيله.
                </>
              ) : (
                <>
                  هل تريد إنهاء جميع جلسات وأجهزة إشعارات حساب{' '}
                  <bdi dir="ltr">@{pendingUserConfirm.user.username}</bdi> فوراً؟
                </>
              )}
            </p>
          </div>
        )}
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            onClick={onClosePendingConfirm}
          >
            إلغاء
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid={
              pendingUserConfirm ? 'owner-confirm-action-btn' : undefined
            }
            disabled={!isOnline || Boolean(userBusyId)}
            onClick={onExecutePendingConfirm}
          >
            <span>تأكيد التنفيذ</span>
          </button>
        </div>
      </AppDialog>

      <AppDialog
        open={deleteDialogUser !== null}
        canDismiss={!deleteBusy}
        onRequestClose={onCloseDeleteDialog}
        aria-labelledby="owner-delete-user-title"
      >
        <form onSubmit={onSubmitDeleteUser}>
          <div className="dialog-head">
            <h3 id="owner-delete-user-title" className="dialog-title">
              تأكيد الحذف النهائي للحساب
            </h3>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="إغلاق"
              disabled={deleteBusy}
              onClick={onCloseDeleteDialog}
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
                  onChange={(e) => onDeleteConfirmInputChange(e.target.value)}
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
              onClick={onCloseDeleteDialog}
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
    </>
  );
}
