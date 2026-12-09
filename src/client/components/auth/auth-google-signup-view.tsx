'use client';

import React from 'react';
import {
  AuthEmergencyExportSection,
  GoogleGlyph,
  type GooglePendingInfo,
  type PublicAuthConfigState,
} from './auth-gate-helpers';

interface AuthGoogleSignupViewProps {
  isOnline: boolean;
  outboxCount: number;
  authConfig: PublicAuthConfigState;
  googlePendingLoading: boolean;
  googlePending: GooglePendingInfo | null;
  googleUsername: string;
  googleDisplayName: string;
  googleInviteCode: string;
  busy: boolean;
  errorText: string | null;
  retryCountdown: number;
  hasSubmitHandler: boolean;
  onUsernameChange: (v: string) => void;
  onDisplayNameChange: (v: string) => void;
  onInviteCodeChange: (v: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onReturnToLogin: () => void;
  onDownloadEmergencyExport?: () => Promise<void>;
  onClearLocalOfflineData?: () => Promise<void>;
}

export function AuthGoogleSignupView({
  isOnline,
  outboxCount,
  authConfig,
  googlePendingLoading,
  googlePending,
  googleUsername,
  googleDisplayName,
  googleInviteCode,
  busy,
  errorText,
  retryCountdown,
  hasSubmitHandler,
  onUsernameChange,
  onDisplayNameChange,
  onInviteCodeChange,
  onSubmit,
  onReturnToLogin,
  onDownloadEmergencyExport,
  onClearLocalOfflineData,
}: AuthGoogleSignupViewProps) {
  return (
    <section
      className="panel auth-gate-wrap"
      data-testid="auth-gate"
      aria-label="إكمال التسجيل بحساب Google"
    >
      <div className="panel-header">
        <h2 className="panel-title flex items-center gap-2">
          <GoogleGlyph />
          <span>إكمال التسجيل بحساب Google</span>
        </h2>
      </div>

      {googlePendingLoading ? (
        <div className="p-4 flex flex-col gap-3">
          <span className="panel-meta">جاري التحقق من بيانات Google...</span>
        </div>
      ) : (
        <form
          onSubmit={onSubmit}
          className="p-4 flex flex-col gap-3"
          data-testid="auth-google-signup-form"
          noValidate
        >
          {!isOnline && (
            <div
              className="confirm-banner"
              role="status"
              data-testid="auth-offline-notice"
            >
              <span>
                أنت غير متصل بالإنترنت حالياً — يلزم الاتصال لإكمال إنشاء
                الحساب.
              </span>
            </div>
          )}

          {googlePending?.email && (
            <div className="panel-meta">
              البريد الموثّق:{' '}
              <bdi dir="ltr" className="nums font-semibold">
                {googlePending.email}
              </bdi>
            </div>
          )}

          <label className="field-label">
            <span>الاسم الظاهر (اختياري)</span>
            <input
              type="text"
              className="field-input"
              data-testid="auth-google-display-name-input"
              placeholder="أحمد ياسر"
              maxLength={60}
              value={googleDisplayName}
              onChange={(e) => onDisplayNameChange(e.target.value)}
            />
          </label>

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
              data-testid="auth-google-username-input"
              placeholder="ahmed"
              value={googleUsername}
              onChange={(e) => onUsernameChange(e.target.value)}
              autoFocus
            />
            <span className="auth-field-help">
              من 3 إلى 24 حرفاً إنجليزياً صغيراً وأرقاماً (أو _ و -).
            </span>
          </label>

          {authConfig.registration_mode === 'invite_only' && (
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
                data-testid="auth-google-invite-input"
                placeholder="INVITE-CODE"
                value={googleInviteCode}
                onChange={(e) => onInviteCodeChange(e.target.value)}
              />
            </label>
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
            data-testid="auth-google-complete-btn"
            disabled={
              busy || !isOnline || retryCountdown > 0 || !hasSubmitHandler
            }
            aria-busy={busy}
          >
            {busy && <span className="btn-spinner" aria-hidden="true" />}
            <span>
              {busy ? 'جاري إنشاء الحساب...' : 'إنشاء الحساب والدخول'}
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

          <AuthEmergencyExportSection
            outboxCount={outboxCount}
            onDownloadEmergencyExport={onDownloadEmergencyExport}
            onClearLocalOfflineData={onClearLocalOfflineData}
          />
        </form>
      )}
    </section>
  );
}
