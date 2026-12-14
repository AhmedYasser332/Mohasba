'use client';

import React, { useState } from 'react';
import { AR_STRINGS, getNewPasswordValidationErrorAr } from '@/domain';
import { useMohasba } from '../../../store/mohasba-provider';
import { IconLock } from '../../icons';
import { GoogleReauthBanner, type FeedbackMessage } from './google-shared';

interface PasswordCardProps {
  hasPassword: boolean;
  needsGoogleReauth: boolean;
  canSkipCurrentPassword: boolean;
  reauthBusy: boolean;
  onStartGoogleReauth: () => void;
  onGoogleReauthConsumed: () => void;
  onStatusMessage?: (msg: string) => void;
}

export function PasswordCard({
  hasPassword,
  needsGoogleReauth,
  canSkipCurrentPassword,
  reauthBusy,
  onStartGoogleReauth,
  onGoogleReauthConsumed,
  onStatusMessage,
}: PasswordCardProps) {
  const { isOnline, changePassword } = useMohasba();

  const [pwFormOpen, setPwFormOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<FeedbackMessage | null>(null);

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || pwBusy) return;
    setPwFeedback(null);

    if (needsGoogleReauth) {
      setPwFeedback({
        text: 'أكّد هويتك عبر Google أولاً قبل تعيين كلمة مرور جديدة.',
        isError: true,
      });
      return;
    }
    if (!canSkipCurrentPassword && !currentPassword) {
      setPwFeedback({ text: 'أدخل كلمة المرور الحالية.', isError: true });
      return;
    }
    const pwError = getNewPasswordValidationErrorAr(newPassword);
    if (pwError) {
      setPwFeedback({
        text: pwError,
        isError: true,
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwFeedback({
        text: 'كلمتا المرور الجديدتان غير متطابقتين.',
        isError: true,
      });
      return;
    }

    setPwBusy(true);
    try {
      const res = await changePassword(
        canSkipCurrentPassword ? null : currentPassword,
        newPassword,
      );
      if (res.ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
        onGoogleReauthConsumed();
        const msg = hasPassword
          ? 'تم تحديث كلمة المرور بنجاح وإنهاء جميع الجلسات على الأجهزة الأخرى.'
          : 'تم تعيين كلمة المرور لحسابك بنجاح؛ يمكنك الآن الدخول بها أو فك ربط Google عند الحاجة.';
        setPwFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else if (res.errorCode === 'GOOGLE_REAUTH_REQUIRED') {
        onGoogleReauthConsumed();
        setPwFeedback({
          text: 'يلزم تأكيد هويتك عبر Google أولاً (صلاحية التحقق 10 دقائق).',
          isError: true,
        });
      } else if (res.errorCode === 'CURRENT_PASSWORD_REQUIRED') {
        onGoogleReauthConsumed();
        setPwFeedback({
          text: 'انتهت صلاحية تحقق Google السريع — أدخل كلمة المرور الحالية للمتابعة.',
          isError: true,
        });
      } else if (res.errorCode === 'INVALID_CURRENT_PASSWORD') {
        setPwFeedback({
          text: 'كلمة المرور الحالية غير صحيحة.',
          isError: true,
        });
      } else if (res.errorCode === 'RATE_LIMITED') {
        setPwFeedback({
          text: res.retryAfterSec
            ? `محاولات متكررة — انتظر ${res.retryAfterSec} ثانية.`
            : AR_STRINGS.errors.rateLimited,
          isError: true,
        });
      } else {
        setPwFeedback({
          text: res.errorMessage ?? 'تعذر حفظ كلمة المرور.',
          isError: true,
        });
      }
    } finally {
      setPwBusy(false);
    }
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="account-password-group"
      data-setting-id="account-password"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="account-password-group" className="settings-group-title">
            كلمة المرور
          </h3>
          <p className="settings-group-desc">
            {hasPassword
              ? 'تغيير كلمة المرور يبقي جلستك الحالية مفتوحة وينهى جميع الجلسات على الأجهزة الأخرى فوراً.'
              : 'حسابك مسجّل عبر Google فقط — يمكنك تعيين كلمة مرور للدخول بها أو لفك ربط Google لاحقاً.'}
          </p>
        </div>
        <div className="settings-group-actions">
          <span className={`rate-pill ${hasPassword ? 'good' : 'warn'}`}>
            {hasPassword ? 'مُعيّنة' : 'غير مُعيّنة'}
          </span>
        </div>
      </div>

      <div className="settings-group-body">
        <div className="settings-row is-vertical">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="settings-row-info">
              <span className="settings-row-title">
                {hasPassword ? 'تغيير كلمة المرور' : 'تعيين كلمة مرور لحسابك'}
              </span>
              <span className="settings-row-desc">
                {hasPassword
                  ? 'استخدم كلمة مرور قوية لا تقل عن 8 أحرف.'
                  : 'يتطلب تأكيد هويتك عبر Google أولاً لحماية حسابك قبل تعيين كلمة المرور.'}
              </span>
            </div>
            <button
              type="button"
              className="btn"
              data-testid="change-password-toggle-btn"
              aria-expanded={pwFormOpen}
              disabled={!isOnline}
              onClick={() => {
                setPwFormOpen((prev) => !prev);
                setPwFeedback(null);
              }}
            >
              <IconLock size="sm" />
              <span>
                {pwFormOpen
                  ? 'إخفاء'
                  : hasPassword
                    ? 'تغيير كلمة المرور'
                    : 'تعيين كلمة مرور لحسابك'}
              </span>
            </button>
          </div>

          {pwFormOpen && (
            <form
              className="password-change-form"
              data-testid="change-password-form"
              onSubmit={(e) => {
                void handleSavePassword(e);
              }}
              noValidate
            >
              <div className="field-grid">
                {needsGoogleReauth && (
                  <GoogleReauthBanner
                    className="confirm-banner col-span-full flex flex-col gap-2"
                    message="لحماية حسابك المسجّل بـ Google فقط، أكّد هويتك عبر Google أولاً (صالح لمدة 10 دقائق)."
                    testId="google-reauth-password-btn"
                    isOnline={isOnline}
                    reauthBusy={reauthBusy}
                    onStartGoogleReauth={onStartGoogleReauth}
                  />
                )}
                {!needsGoogleReauth && !canSkipCurrentPassword && (
                  <label className="field-label">
                    <span>كلمة المرور الحالية</span>
                    <input
                      type="password"
                      className="field-input"
                      autoComplete="current-password"
                      data-testid="current-password-input"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                    />
                  </label>
                )}
                {canSkipCurrentPassword && (
                  <div className="notice-bar col-span-full">
                    <span>
                      تم التحقق مؤخراً عبر Google — يمكنك تعيين كلمة مرور جديدة
                      مباشرة.
                    </span>
                  </div>
                )}
                <label className="field-label">
                  <span>كلمة المرور الجديدة (8 أحرف على الأقل)</span>
                  <input
                    type="password"
                    className="field-input"
                    autoComplete="new-password"
                    data-testid="new-password-input"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  <span>تأكيد كلمة المرور الجديدة</span>
                  <input
                    type="password"
                    className="field-input"
                    autoComplete="new-password"
                    data-testid="confirm-new-password-input"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                  />
                </label>
              </div>

              {pwFeedback && (
                <div
                  className={`status-note ${pwFeedback.isError ? 'is-error' : ''}`}
                  data-testid="change-password-feedback"
                  role="status"
                >
                  {pwFeedback.text}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  className="btn btn-live"
                  data-testid="change-password-submit-btn"
                  disabled={!isOnline || pwBusy || needsGoogleReauth}
                  aria-busy={pwBusy}
                >
                  {pwBusy && (
                    <span className="btn-spinner" aria-hidden="true" />
                  )}
                  <span>
                    {pwBusy
                      ? 'جاري الحفظ...'
                      : hasPassword
                        ? 'حفظ كلمة المرور الجديدة'
                        : 'تعيين كلمة المرور'}
                  </span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
