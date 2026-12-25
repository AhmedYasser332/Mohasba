'use client';

import React from 'react';
import { openExternalUrl } from '../../runtime/external-url';
import { isNativeRuntime } from '../../runtime/platform';
import { IconEye, IconEyeOff, IconLock } from '../icons';
import { LegalDocumentLinks } from '../legal/legal-modal';
import {
  AuthEmergencyExportSection,
  GoogleGlyph,
  type AuthTab,
  type PublicAuthConfigState,
} from './auth-gate-helpers';
import { TurnstileWidget } from './turnstile-widget';

interface AuthStandardViewProps {
  tab: AuthTab;
  isOnline: boolean;
  outboxCount: number;
  authConfig: PublicAuthConfigState;
  username: string;
  displayName: string;
  password: string;
  confirmPassword: string;
  inviteCode: string;
  showPassword: boolean;
  busy: boolean;
  errorText: string | null;
  retryCountdown: number;
  onSwitchTab: (next: AuthTab) => void;
  onUsernameChange: (v: string) => void;
  onUsernameBlur: () => void;
  onDisplayNameChange: (v: string) => void;
  onPasswordChange: (v: string) => void;
  onConfirmPasswordChange: (v: string) => void;
  onInviteCodeChange: (v: string) => void;
  onToggleShowPassword: () => void;
  onNavigateToGoogleStart: (withInviteCode?: string) => void;
  onOpenRecoveryMode: () => void;
  onSubmit: (e: React.FormEvent) => void;
  onDownloadEmergencyExport?: () => Promise<void>;
  onClearLocalOfflineData?: () => Promise<void>;
  turnstileToken?: string | null;
  turnstileResetNonce?: number;
  onTurnstileTokenChange?: (token: string | null) => void;
}

export function AuthStandardView({
  tab,
  isOnline,
  outboxCount,
  authConfig,
  username,
  displayName,
  password,
  confirmPassword,
  inviteCode,
  showPassword,
  busy,
  errorText,
  retryCountdown,
  onSwitchTab,
  onUsernameChange,
  onUsernameBlur,
  onDisplayNameChange,
  onPasswordChange,
  onConfirmPasswordChange,
  onInviteCodeChange,
  onToggleShowPassword,
  onNavigateToGoogleStart,
  onOpenRecoveryMode,
  onSubmit,
  onDownloadEmergencyExport,
  onClearLocalOfflineData,
  turnstileToken = null,
  turnstileResetNonce = 0,
  onTurnstileTokenChange,
}: AuthStandardViewProps) {
  const showPasswordRegisterForm =
    tab === 'register' &&
    authConfig.registration_mode !== 'closed' &&
    authConfig.allowed_auth_methods !== 'google_only';
  const showTurnstileWidget =
    !isNativeRuntime() &&
    showPasswordRegisterForm &&
    Boolean(authConfig.turnstile_site_key);
  const showRegisterInviteField =
    tab === 'register' && authConfig.registration_mode === 'invite_only';
  const showRegisterGoogleButton =
    tab === 'register' &&
    authConfig.registration_mode !== 'closed' &&
    authConfig.allowed_auth_methods !== 'password_only' &&
    authConfig.google_enabled;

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

      {/* Public App Intro & Privacy Pledge (M-08 Q3 — Google OAuth verification readiness) */}
      <div className="px-4 pt-3 pb-1 text-xs text-[var(--ink-secondary)] leading-relaxed">
        <strong>جدول المحاسبة</strong> — تطبيق يومي وأسبوعي لمتابعة العبادات
        والأوراد يعمل أوفلاين ويزامن جدولك بأمان. بدون إعلانات أو تتبع، مع تحكم
        كامل في تصدير بياناتك أو حذفها في أي وقت.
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
          onClick={() => onSwitchTab('login')}
        >
          تسجيل الدخول
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'register'}
          className={`auth-tab-btn ${tab === 'register' ? 'is-active' : ''}`}
          data-testid="auth-tab-register"
          onClick={() => onSwitchTab('register')}
        >
          إنشاء حساب جديد
        </button>
      </div>

      <form onSubmit={onSubmit} className="p-4 flex flex-col gap-3" noValidate>
        {!isOnline && (
          <div
            className="confirm-banner"
            role="status"
            data-testid="auth-offline-notice"
          >
            <span>
              أنت غير متصل بالإنترنت حالياً — يلزم الاتصال لتسجيل الدخول أو
              إنشاء حساب.
            </span>
          </div>
        )}

        {tab === 'register' && authConfig.registration_mode === 'closed' && (
          <div
            className="confirm-banner"
            role="status"
            data-testid="auth-registration-closed"
          >
            <span>
              إنشاء الحسابات الجديدة مغلق حالياً من إدارة الخادم. إذا كان لديك
              حساب حالي، يمكنك تسجيل الدخول من التبويب المجاور.
            </span>
          </div>
        )}

        {tab === 'register' &&
          authConfig.registration_mode !== 'closed' &&
          authConfig.allowed_auth_methods === 'google_only' &&
          !authConfig.google_enabled && (
            <div
              className="confirm-banner"
              role="status"
              data-testid="auth-google-not-configured-notice"
            >
              <span>
                سياسة الخادم تشترط التسجيل بحساب Google، لكن خدمة Google غير
                مفعّلة حالياً على هذا الخادم.
              </span>
            </div>
          )}

        {showRegisterInviteField && !showPasswordRegisterForm && (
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
              onChange={(e) => onInviteCodeChange(e.target.value)}
            />
            <span className="auth-field-help">
              اطلب كود الدعوة من مشرف المجموعة.
            </span>
          </label>
        )}

        {showRegisterGoogleButton && showPasswordRegisterForm && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="btn btn-live auth-submit-btn"
              data-testid="auth-google-signup-btn"
              disabled={busy || !isOnline}
              onClick={() =>
                onNavigateToGoogleStart(
                  authConfig.registration_mode === 'invite_only'
                    ? inviteCode
                    : undefined,
                )
              }
            >
              <GoogleGlyph />
              <span>التسجيل السريع بحساب Google</span>
            </button>
            <div className="panel-meta text-center text-xs">
              أو أنشئ حساباً باسم مستخدم وكلمة مرور
            </div>
          </div>
        )}

        {(tab === 'login' || showPasswordRegisterForm) && (
          <>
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
                onChange={(e) => onUsernameChange(e.target.value)}
                onBlur={onUsernameBlur}
                autoFocus
              />
              {tab === 'register' && (
                <span className="auth-field-help">
                  من 3 إلى 24 حرفاً إنجليزياً صغيراً وأرقاماً (أو _ و -).
                </span>
              )}
            </label>

            {showPasswordRegisterForm && (
              <label className="field-label">
                <span>الاسم الظاهر (اختياري)</span>
                <input
                  type="text"
                  className="field-input"
                  data-testid="auth-display-name-input"
                  placeholder="أحمد ياسر"
                  maxLength={60}
                  value={displayName}
                  onChange={(e) => onDisplayNameChange(e.target.value)}
                />
              </label>
            )}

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
                  onChange={(e) => onPasswordChange(e.target.value)}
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
              {tab === 'register' && (
                <span className="auth-field-help">8 أحرف على الأقل.</span>
              )}
            </label>

            {showPasswordRegisterForm && (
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
                    onChange={(e) => onConfirmPasswordChange(e.target.value)}
                  />
                </label>

                {showRegisterInviteField && (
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
                      onChange={(e) => onInviteCodeChange(e.target.value)}
                    />
                    <span className="auth-field-help">
                      اطلب كود الدعوة من مشرف المجموعة.
                    </span>
                  </label>
                )}
              </>
            )}
          </>
        )}

        {showTurnstileWidget &&
          authConfig.turnstile_site_key &&
          onTurnstileTokenChange && (
            <TurnstileWidget
              siteKey={authConfig.turnstile_site_key}
              action="register"
              resetNonce={turnstileResetNonce}
              onTokenChange={onTurnstileTokenChange}
            />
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

        {(tab === 'login' || showPasswordRegisterForm) && (
          <button
            type="submit"
            className="btn btn-live auth-submit-btn"
            data-testid="auth-submit-btn"
            disabled={
              busy ||
              !isOnline ||
              retryCountdown > 0 ||
              (showTurnstileWidget && !turnstileToken)
            }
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
        )}

        {tab === 'login' && authConfig.google_enabled && (
          <button
            type="button"
            className="btn auth-submit-btn"
            data-testid="auth-google-signin-btn"
            disabled={busy || !isOnline}
            onClick={() => onNavigateToGoogleStart()}
          >
            <GoogleGlyph />
            <span>الدخول بحساب Google</span>
          </button>
        )}

        {showRegisterGoogleButton && !showPasswordRegisterForm && (
          <button
            type="button"
            className="btn btn-live auth-submit-btn"
            data-testid="auth-google-signup-btn"
            disabled={busy || !isOnline}
            onClick={() =>
              onNavigateToGoogleStart(
                authConfig.registration_mode === 'invite_only'
                  ? inviteCode
                  : undefined,
              )
            }
          >
            <GoogleGlyph />
            <span>التسجيل بحساب Google</span>
          </button>
        )}

        {tab === 'login' && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              className="panel-meta underline text-xs cursor-pointer bg-transparent border-0 p-1 min-h-[36px]"
              data-testid="auth-forgot-password-btn"
              onClick={onOpenRecoveryMode}
            >
              نسيت كلمة المرور؟ استرداد الحساب بكود الاسترداد
            </button>
          </div>
        )}

        <AuthEmergencyExportSection
          outboxCount={outboxCount}
          onDownloadEmergencyExport={onDownloadEmergencyExport}
          onClearLocalOfflineData={onClearLocalOfflineData}
        />

        <div className="flex flex-wrap items-center justify-center gap-3 pt-2 border-t border-[var(--border-hairline)] text-xs panel-meta">
          <LegalDocumentLinks variant="inline" />
          {authConfig.support_url && (
            <a
              href={authConfig.support_url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
              onClick={(e) => {
                e.preventDefault();
                if (authConfig.support_url) {
                  void openExternalUrl(authConfig.support_url);
                }
              }}
            >
              الدعم
            </a>
          )}
        </div>
      </form>
    </section>
  );
}
