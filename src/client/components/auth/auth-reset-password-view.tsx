'use client';

import React from 'react';
import { openExternalUrl } from '../../runtime/external-url';
import { IconEye, IconEyeOff, IconLock } from '../icons';
import {
  AuthEmergencyExportSection,
  type PublicAuthConfigState,
} from './auth-gate-helpers';

interface AuthResetPasswordViewProps {
  isRecoveryCodeMode: boolean;
  isOnline: boolean;
  outboxCount: number;
  authConfig: PublicAuthConfigState;
  resetUsername: string;
  recoveryCodeInput: string;
  resetPassword: string;
  resetConfirmPassword: string;
  showPassword: boolean;
  busy: boolean;
  errorText: string | null;
  retryCountdown: number;
  hasSubmitHandler: boolean;
  onResetUsernameChange: (v: string) => void;
  onRecoveryCodeChange: (v: string) => void;
  onResetPasswordChange: (v: string) => void;
  onResetConfirmPasswordChange: (v: string) => void;
  onToggleShowPassword: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onReturnToLogin: () => void;
  onDownloadEmergencyExport?: () => Promise<void>;
  onClearLocalOfflineData?: () => Promise<void>;
}

export function AuthResetPasswordView({
  isRecoveryCodeMode,
  isOnline,
  outboxCount,
  authConfig,
  resetUsername,
  recoveryCodeInput,
  resetPassword,
  resetConfirmPassword,
  showPassword,
  busy,
  errorText,
  retryCountdown,
  hasSubmitHandler,
  onResetUsernameChange,
  onRecoveryCodeChange,
  onResetPasswordChange,
  onResetConfirmPasswordChange,
  onToggleShowPassword,
  onSubmit,
  onReturnToLogin,
  onDownloadEmergencyExport,
  onClearLocalOfflineData,
}: AuthResetPasswordViewProps) {
  return (
    <section
      className="panel auth-gate-wrap"
      data-testid="auth-gate"
      aria-label="إعادة تعيين كلمة المرور"
    >
      <div className="panel-header">
        <h2 className="panel-title flex items-center gap-2">
          <IconLock size="sm" />
          <span>
            {isRecoveryCodeMode
              ? 'استرداد الحساب بكود الاسترداد'
              : 'إعادة تعيين كلمة المرور'}
          </span>
        </h2>
      </div>

      <form
        onSubmit={onSubmit}
        className="p-4 flex flex-col gap-3"
        data-testid="auth-reset-password-form"
        noValidate
      >
        {isRecoveryCodeMode && (
          <div className="notice-bar">
            <span>
              استخدم أحد أكواد الاسترداد الثمانية التي حفظتها عند التسجيل.
              {authConfig.google_enabled
                ? ' إذا كان حسابك مرتبطاً بـ Google، يمكنك الدخول بـ Google مباشرة ثم تعيين كلمة مرور جديدة من الإعدادات.'
                : ''}
            </span>
          </div>
        )}
        {!isOnline && (
          <div
            className="confirm-banner"
            role="status"
            data-testid="auth-offline-notice"
          >
            <span>
              أنت غير متصل بالإنترنت حالياً — يلزم الاتصال لإعادة تعيين كلمة
              المرور.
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
            data-testid="auth-reset-username-input"
            placeholder="ahmed"
            value={resetUsername}
            onChange={(e) => onResetUsernameChange(e.target.value)}
          />
        </label>

        {isRecoveryCodeMode && (
          <label className="field-label">
            <span>كود الاسترداد (مرة واحدة)</span>
            <input
              type="text"
              dir="ltr"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              className="field-input nums"
              data-testid="auth-recovery-code-input"
              placeholder="XXXX-XXXX"
              value={recoveryCodeInput}
              onChange={(e) => onRecoveryCodeChange(e.target.value)}
            />
          </label>
        )}

        <label className="field-label">
          <span>كلمة المرور الجديدة</span>
          <div className="passcode-field-wrap">
            <input
              type={showPassword ? 'text' : 'password'}
              className="field-input passcode-input"
              autoComplete="new-password"
              data-testid="auth-reset-password-input"
              placeholder="••••••"
              value={resetPassword}
              onChange={(e) => onResetPasswordChange(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              className="btn btn-icon passcode-toggle-btn min-h-[44px] min-w-[44px]"
              aria-label={
                showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'
              }
              aria-pressed={showPassword}
              onClick={onToggleShowPassword}
            >
              {showPassword ? (
                <IconEyeOff size="sm" />
              ) : (
                <IconEye size="sm" />
              )}
            </button>
          </div>
          <span className="auth-field-help">8 أحرف على الأقل.</span>
        </label>

        <label className="field-label">
          <span>تأكيد كلمة المرور الجديدة</span>
          <input
            type={showPassword ? 'text' : 'password'}
            className="field-input"
            autoComplete="new-password"
            data-testid="auth-reset-confirm-input"
            placeholder="أعد كتابة كلمة المرور الجديدة"
            value={resetConfirmPassword}
            onChange={(e) => onResetConfirmPasswordChange(e.target.value)}
          />
        </label>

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
          data-testid="auth-reset-submit-btn"
          disabled={
            busy || !isOnline || retryCountdown > 0 || !hasSubmitHandler
          }
          aria-busy={busy}
        >
          {busy && <span className="btn-spinner" aria-hidden="true" />}
          <span>
            {busy ? 'جاري حفظ كلمة المرور...' : 'حفظ كلمة المرور والدخول'}
          </span>
        </button>

        <button
          type="button"
          className="btn auth-submit-btn"
          onClick={onReturnToLogin}
          disabled={busy}
        >
          العودة لتسجيل الدخول
        </button>

        {isRecoveryCodeMode && authConfig.support_url && (
          <a
            href={authConfig.support_url}
            target="_blank"
            rel="noopener noreferrer"
            className="panel-meta text-center underline text-xs"
            onClick={(e) => {
              e.preventDefault();
              if (authConfig.support_url) {
                void openExternalUrl(authConfig.support_url);
              }
            }}
          >
            تحتاج مساعدة إضافية؟ تواصل مع الدعم
          </a>
        )}

        <AuthEmergencyExportSection
          outboxCount={outboxCount}
          onDownloadEmergencyExport={onDownloadEmergencyExport}
          onClearLocalOfflineData={onClearLocalOfflineData}
        />
      </form>
    </section>
  );
}
