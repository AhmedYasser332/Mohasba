'use client';

import React, { useEffect, useState } from 'react';
import {
  AR_STRINGS,
  LoginPasswordSchema,
  NewPasswordSchema,
  UsernameSchema,
  type AuthUser,
} from '@/domain';
import type { CrudResponse } from '../store/mohasba-provider';
import { IconDownload, IconEye, IconEyeOff, IconLock } from './icons';

type AuthTab = 'login' | 'register';

interface AuthGateProps {
  isOnline: boolean;
  outboxCount: number;
  onLogin: (
    username: string,
    password: string,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onRegister: (
    username: string,
    password: string,
    inviteCode: string,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onDownloadEmergencyExport: () => Promise<void>;
  onSuccess?: () => void;
}

function mapAuthErrorToArabic(
  code: string | undefined,
  fallbackMessage: string | undefined,
  retryAfterSec?: number,
): string {
  switch (code) {
    case 'INVALID_CREDENTIALS':
      return 'اسم المستخدم أو كلمة المرور غير صحيحة.';
    case 'USERNAME_TAKEN':
      return 'اسم المستخدم مستخدم بالفعل — جرّب اسماً آخر.';
    case 'INVALID_INVITE_CODE':
      return 'كود الدعوة غير صحيح.';
    case 'REGISTRATION_DISABLED':
      return 'إنشاء الحسابات الجديدة موقوف حالياً من الخادم.';
    case 'RATE_LIMITED':
      return retryAfterSec && retryAfterSec > 0
        ? `محاولات متكررة — انتظر ${retryAfterSec} ثانية ثم أعد المحاولة.`
        : AR_STRINGS.errors.rateLimited;
    case 'NETWORK_ERROR':
      return 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.';
    case 'VALIDATION_ERROR':
      return 'تأكد من صحة الحقول المدخلة (اسم المستخدم 3-24 حرفاً إنجليزياً، وكلمة المرور 6 أحرف على الأقل).';
    default:
      return fallbackMessage ?? 'تعذر إتمام العملية — حاول مرة أخرى.';
  }
}

export function AuthGate({
  isOnline,
  outboxCount,
  onLogin,
  onRegister,
  onDownloadEmergencyExport,
  onSuccess,
}: AuthGateProps) {
  const [tab, setTab] = useState<AuthTab>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [retryCountdown, setRetryCountdown] = useState<number>(0);

  useEffect(() => {
    if (retryCountdown <= 0) return;
    const timer = setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [retryCountdown]);

  const switchTab = (next: AuthTab) => {
    if (busy || next === tab) return;
    setTab(next);
    setErrorText(null);
    setShowPassword(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !isOnline || retryCountdown > 0) return;

    setErrorText(null);

    if (tab === 'login') {
      const normalizedUser = username.trim().toLowerCase();
      if (!normalizedUser) {
        setErrorText('أدخل اسم المستخدم.');
        return;
      }
      if (!LoginPasswordSchema.safeParse(password).success) {
        setErrorText('أدخل كلمة المرور.');
        return;
      }

      setBusy(true);
      try {
        const res = await onLogin(normalizedUser, password);
        if (res.ok) {
          setPassword('');
          setShowPassword(false);
          onSuccess?.();
        } else {
          if (res.errorCode === 'RATE_LIMITED' && res.retryAfterSec) {
            setRetryCountdown(res.retryAfterSec);
          }
          setErrorText(
            mapAuthErrorToArabic(
              res.errorCode,
              res.errorMessage,
              res.retryAfterSec,
            ),
          );
        }
      } finally {
        setBusy(false);
      }
      return;
    }

    // Registration validation
    const parsedUser = UsernameSchema.safeParse(username);
    if (!parsedUser.success) {
      setErrorText(
        'اسم المستخدم يجب أن يكون 3 إلى 24 حرفاً إنجليزياً صغيراً أو أرقاماً (ويمكن استخدام _ أو -) ويبدأ بحرف أو رقم.',
      );
      return;
    }
    if (!NewPasswordSchema.safeParse(password).success) {
      setErrorText('كلمة المرور يجب أن تكون 6 أحرف على الأقل (حتى 128 حرفاً).');
      return;
    }
    if (password !== confirmPassword) {
      setErrorText('كلمتا المرور غير متطابقتين.');
      return;
    }
    if (!inviteCode.trim()) {
      setErrorText('كود الدعوة مطلوب لإنشاء حساب جديد.');
      return;
    }

    setBusy(true);
    try {
      const res = await onRegister(
        parsedUser.data,
        password,
        inviteCode.trim(),
      );
      if (res.ok) {
        setPassword('');
        setConfirmPassword('');
        setInviteCode('');
        setShowPassword(false);
        onSuccess?.();
      } else {
        if (res.errorCode === 'RATE_LIMITED' && res.retryAfterSec) {
          setRetryCountdown(res.retryAfterSec);
        }
        setErrorText(
          mapAuthErrorToArabic(
            res.errorCode,
            res.errorMessage,
            res.retryAfterSec,
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="panel auth-gate-wrap"
      data-testid="auth-gate"
      aria-label="بوابة الحساب"
    >
      <div className="panel-header">
        <h2 className="panel-title flex items-center gap-2">
          <IconLock size="sm" />
          <span>{tab === 'login' ? 'تسجيل الدخول' : 'إنشاء حساب جديد'}</span>
        </h2>
      </div>

      <div
        className="auth-gate-tabs"
        role="tablist"
        aria-label="خيارات الدخول"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'login'}
          className={`auth-tab-btn ${tab === 'login' ? 'is-active' : ''}`}
          data-testid="auth-tab-login"
          onClick={() => switchTab('login')}
        >
          تسجيل الدخول
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'register'}
          className={`auth-tab-btn ${tab === 'register' ? 'is-active' : ''}`}
          data-testid="auth-tab-register"
          onClick={() => switchTab('register')}
        >
          إنشاء حساب جديد
        </button>
      </div>

      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="p-4 flex flex-col gap-3"
        noValidate
      >
        {!isOnline && (
          <div className="confirm-banner" role="status" data-testid="auth-offline-notice">
            <span>
              أنت غير متصل بالإنترنت حالياً — يلزم الاتصال لتسجيل الدخول أو إنشاء حساب.
            </span>
          </div>
        )}

        <label className="field-label">
          <span>اسم المستخدم</span>
          <input
            type="text"
            dir="ltr"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="username"
            className="field-input nums"
            data-testid="auth-username-input"
            placeholder="ahmed"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus
          />
          {tab === 'register' && (
            <span className="auth-field-help">
              من 3 إلى 24 حرفاً إنجليزياً صغيراً وأرقاماً (أو _ و -).
            </span>
          )}
        </label>

        <label className="field-label">
          <span>كلمة المرور</span>
          <div className="passcode-field-wrap">
            <input
              type={showPassword ? 'text' : 'password'}
              className="field-input passcode-input"
              autoComplete={
                tab === 'login' ? 'current-password' : 'new-password'
              }
              data-testid="auth-password-input"
              placeholder="••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-icon passcode-toggle-btn"
              aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? (
                <IconEyeOff size="sm" />
              ) : (
                <IconEye size="sm" />
              )}
            </button>
          </div>
          {tab === 'register' && (
            <span className="auth-field-help">6 أحرف على الأقل.</span>
          )}
        </label>

        {tab === 'register' && (
          <>
            <label className="field-label">
              <span>تأكيد كلمة المرور</span>
              <input
                type={showPassword ? 'text' : 'password'}
                className="field-input"
                autoComplete="new-password"
                data-testid="auth-confirm-password-input"
                placeholder="أعد كتابة كلمة المرور"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </label>

            <label className="field-label">
              <span>كود الدعوة</span>
              <input
                type="text"
                dir="ltr"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                className="field-input nums"
                data-testid="auth-invite-input"
                placeholder="INVITE-CODE"
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
              />
            </label>
          </>
        )}

        {(errorText || retryCountdown > 0) && (
          <div
            className="confirm-banner"
            role="alert"
            data-testid="auth-error-banner"
          >
            <span>
              {retryCountdown > 0
                ? `محاولات متكررة — انتظر ${retryCountdown} ثانية ثم أعد المحاولة.`
                : errorText}
            </span>
          </div>
        )}

        <button
          type="submit"
          className="btn btn-live auth-submit-btn"
          data-testid="auth-submit-btn"
          disabled={busy || !isOnline || retryCountdown > 0}
          aria-busy={busy}
        >
          {busy && <span className="btn-spinner" aria-hidden="true" />}
          <span>
            {busy
              ? tab === 'login'
                ? 'جاري تسجيل الدخول...'
                : 'جاري إنشاء الحساب...'
              : tab === 'login'
                ? 'دخول'
                : 'إنشاء الحساب والدخول'}
          </span>
        </button>

        {outboxCount > 0 && (
          <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-hairline)]">
            <span className="panel-meta nums">
              يوجد {outboxCount} تعديل محلي بانتظار المزامنة على هذا الجهاز. إذا بدّلت الحساب أو سجّلت بعد ترقية النظام فسيتم مسح هذه التعديلات ما لم تحفظ نسخة طوارئ أولاً.
            </span>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void onDownloadEmergencyExport();
              }}
            >
              <IconDownload size="sm" />
              <span>{AR_STRINGS.settings.exportEmergencyButton}</span>
            </button>
          </div>
        )}
      </form>
    </section>
  );
}
