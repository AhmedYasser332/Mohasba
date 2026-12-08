'use client';

import React, { useState } from 'react';
import { apiFetchJson } from '../../../api/http-client';
import { useMohasba } from '../../../store/mohasba-provider';
import { GoogleReauthBanner, type FeedbackMessage } from './google-shared';

interface RecoveryCodesCardProps {
  recoveryRemainingCount: number | null;
  setRecoveryRemainingCount: React.Dispatch<React.SetStateAction<number | null>>;
  needsGoogleReauth: boolean;
  canSkipCurrentPassword: boolean;
  reauthBusy: boolean;
  onStartGoogleReauth: () => void;
  onGoogleReauthConsumed: () => void;
}

export function RecoveryCodesCard({
  recoveryRemainingCount,
  setRecoveryRemainingCount,
  needsGoogleReauth,
  canSkipCurrentPassword,
  reauthBusy,
  onStartGoogleReauth,
  onGoogleReauthConsumed,
}: RecoveryCodesCardProps) {
  const { currentUser, isOnline } = useMohasba();

  const [regenPassword, setRegenPassword] = useState('');
  const [regenBusy, setRegenBusy] = useState(false);
  const [generatedCodes, setGeneratedCodes] = useState<string[] | null>(null);
  const [recoveryFeedback, setRecoveryFeedback] =
    useState<FeedbackMessage | null>(null);

  const handleRegenerateRecoveryCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || regenBusy) return;
    setRecoveryFeedback(null);
    if (needsGoogleReauth) {
      setRecoveryFeedback({
        text: 'أكّد هويتك عبر Google أولاً قبل تجديد أكواد الاسترداد.',
        isError: true,
      });
      return;
    }
    if (!canSkipCurrentPassword && !regenPassword) {
      setRecoveryFeedback({
        text: 'أدخل كلمة المرور الحالية لتجديد أكواد الاسترداد.',
        isError: true,
      });
      return;
    }
    setRegenBusy(true);
    try {
      const res = await apiFetchJson<{
        ok: true;
        recovery_codes: string[];
        remaining_count: number;
      }>('/api/auth/recovery-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          canSkipCurrentPassword ? {} : { current_password: regenPassword },
        ),
      });
      if (!res.ok) {
        if (
          res.errorCode === 'CURRENT_PASSWORD_REQUIRED' ||
          res.errorCode === 'GOOGLE_REAUTH_REQUIRED'
        ) {
          onGoogleReauthConsumed();
        }
        setRecoveryFeedback({
          text:
            res.errorCode === 'GOOGLE_REAUTH_REQUIRED'
              ? 'يلزم تأكيد هويتك عبر Google أولاً قبل تجديد أكواد الاسترداد.'
              : res.errorCode === 'CURRENT_PASSWORD_REQUIRED'
                ? 'انتهت صلاحية تحقق Google السريع — أدخل كلمة المرور الحالية للمتابعة.'
                : res.errorCode === 'INVALID_CURRENT_PASSWORD'
                  ? 'كلمة المرور الحالية غير صحيحة.'
                  : (res.errorMessage ?? 'تعذر تجديد أكواد الاسترداد.'),
          isError: true,
        });
      } else if (res.data) {
        setGeneratedCodes(res.data.recovery_codes);
        setRecoveryRemainingCount(res.data.remaining_count);
        setRegenPassword('');
        setRecoveryFeedback({
          text: 'تم إصدار 8 أكواد استرداد جديدة وإلغاء الأكواد السابقة — احفظها الآن.',
          isError: false,
        });
      }
    } finally {
      setRegenBusy(false);
    }
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="account-recovery-codes-group"
      data-testid="settings-recovery-codes-section"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="account-recovery-codes-group" className="settings-group-title">
            أكواد استرداد الحساب (مرة واحدة)
          </h3>
          <p className="settings-group-desc">
            احتفظ بـ 8 أكواد استرداد آمنة لاسترجاع حسابك إذا نسيت كلمة المرور
            دون الحاجة لبريد إلكتروني.
          </p>
        </div>
        {recoveryRemainingCount !== null && (
          <div className="settings-group-actions">
            <span
              className={`rate-pill nums ${
                recoveryRemainingCount > 2
                  ? 'good'
                  : recoveryRemainingCount > 0
                    ? 'warn'
                    : 'bad'
              }`}
            >
              المتبقي: {recoveryRemainingCount}
            </span>
          </div>
        )}
      </div>

      <div className="settings-group-body">
        <form
          className="settings-row is-vertical"
          onSubmit={(e) => {
            void handleRegenerateRecoveryCodes(e);
          }}
        >
          {needsGoogleReauth ? (
            <GoogleReauthBanner
              message="لحماية حسابك المسجّل بـ Google فقط، أكّد هويتك عبر Google أولاً قبل إنشاء أو تجديد أكواد الاسترداد."
              testId="google-reauth-recovery-btn"
              isOnline={isOnline}
              reauthBusy={reauthBusy}
              onStartGoogleReauth={onStartGoogleReauth}
            />
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              {!canSkipCurrentPassword && (
                <label className="field-label flex-1 min-w-[200px]">
                  <span>كلمة المرور الحالية للتأكيد</span>
                  <input
                    type="password"
                    className="field-input"
                    autoComplete="current-password"
                    placeholder="أدخل كلمة مرورك الحالية"
                    disabled={!isOnline || regenBusy}
                    value={regenPassword}
                    onChange={(e) => setRegenPassword(e.target.value)}
                  />
                </label>
              )}
              <button
                type="submit"
                className="btn btn-live"
                data-testid="regenerate-recovery-codes-btn"
                disabled={!isOnline || regenBusy}
                aria-busy={regenBusy}
              >
                {regenBusy
                  ? 'جاري الإنشاء...'
                  : recoveryRemainingCount && recoveryRemainingCount > 0
                    ? 'تجديد أكواد الاسترداد (8 أكواد)'
                    : 'إنشاء 8 أكواد استرداد'}
              </button>
            </div>
          )}

          {recoveryFeedback && (
            <div
              className={`status-note ${recoveryFeedback.isError ? 'is-error' : ''}`}
              role="status"
            >
              {recoveryFeedback.text}
            </div>
          )}

          {generatedCodes && generatedCodes.length > 0 && (
            <div className="flex flex-col gap-2 pt-1">
              <div
                dir="ltr"
                className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] font-mono text-sm text-center nums"
                data-testid="regenerated-recovery-codes-list"
              >
                {generatedCodes.map((code) => (
                  <span key={code}>{code}</span>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(generatedCodes.join('\n'))
                      .then(() =>
                        setRecoveryFeedback({
                          text: 'تم نسخ أكواد الاسترداد للحافظة.',
                          isError: false,
                        }),
                      )
                      .catch(() => {});
                  }}
                >
                  نسخ الأكواد
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    const blob = new Blob(
                      [
                        `Mohasba Tracker Recovery Codes (@${currentUser?.username ?? ''})\n\n` +
                          generatedCodes.join('\n') +
                          '\n',
                      ],
                      { type: 'text/plain;charset=utf-8' },
                    );
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `mohasba-recovery-codes-${currentUser?.username ?? 'account'}.txt`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  }}
                >
                  تنزيل ملف نصي (.txt)
                </button>
              </div>
            </div>
          )}
        </form>
      </div>
    </section>
  );
}
