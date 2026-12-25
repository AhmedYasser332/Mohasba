'use client';

import React, { useEffect, useState } from 'react';
import {
  APP_VERSION,
  DisplayNameSchema,
  LoginPasswordSchema,
  UsernameSchema,
  getNewPasswordValidationErrorAr,
} from '@/domain';
import { apiFetch } from '../api/api-client';
import {
  clearRecoveredNativeGoogleError,
  clearRecoveredNativeGooglePending,
  peekRecoveredNativeGoogleError,
  peekRecoveredNativeGooglePending,
} from '../runtime/capacitor/capacitor-oauth-bridge';
import {
  getNativeOAuthBridge,
  hasNativeOAuthBridge,
} from '../runtime/native-oauth-bridge';
import { isNativeRuntime } from '../runtime/platform';
import { useOptionalMohasba } from '../store/mohasba-provider';
import {
  DEFAULT_AUTH_CONFIG,
  mapAuthErrorToArabic,
  readInitialAuthUrlState,
  scrubSearchParams,
  type AuthGateProps,
  type AuthTab,
  type GateMode,
  type GooglePendingInfo,
  type InitialAuthUrlState,
  type PublicAuthConfigState,
} from './auth/auth-gate-helpers';
import { AuthGoogleSignupView } from './auth/auth-google-signup-view';
import { AuthResetPasswordView } from './auth/auth-reset-password-view';
import { AuthStandardView } from './auth/auth-standard-view';
import { KeyringFallbackNotice } from './auth/keyring-fallback-notice';
import { ServerSelectorCard } from './auth/server-selector-card';
import {
  NativeOAuthWaitingBar,
  useNativeOAuthFlow,
} from './auth/use-native-oauth-flow';

export type { AuthGateProps } from './auth/auth-gate-helpers';

export function AuthGate({
  isOnline,
  outboxCount,
  onLogin,
  onRegister,
  onCompleteGoogleSignup,
  onResetPasswordWithToken,
  onDownloadEmergencyExport,
  onClearLocalOfflineData,
  onSuccess,
}: AuthGateProps) {
  const mohasbaCtx = useOptionalMohasba();
  const completeGoogleSignupFn =
    onCompleteGoogleSignup ?? mohasbaCtx?.completeGoogleSignup;
  const resetPasswordWithTokenFn =
    onResetPasswordWithToken ?? mohasbaCtx?.resetPasswordWithToken;

  const [initialUrlState] = useState<InitialAuthUrlState>(() =>
    readInitialAuthUrlState(),
  );
  const [initialRecoveredNativePending] = useState(() =>
    peekRecoveredNativeGooglePending(),
  );
  const [initialRecoveredNativeError] = useState(() =>
    peekRecoveredNativeGoogleError(),
  );
  const initialRecoveredSuggestedUser =
    initialRecoveredNativePending?.googleEmail
      .split('@')[0]
      ?.toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .slice(0, 24) ?? '';

  const [authConfig, setAuthConfig] =
    useState<PublicAuthConfigState>(DEFAULT_AUTH_CONFIG);
  const [serverConfigNonce, setServerConfigNonce] = useState(0);
  const [mode, setMode] = useState<GateMode>(() =>
    initialRecoveredNativePending ? 'google_signup' : initialUrlState.mode,
  );
  const [tab, setTab] = useState<AuthTab>(initialUrlState.tab);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(initialUrlState.inviteCode);
  const [showPassword, setShowPassword] = useState(false);

  const [googlePendingLoading, setGooglePendingLoading] = useState(() =>
    initialRecoveredNativePending ? false : initialUrlState.isGoogleSignup,
  );
  const [googlePending, setGooglePending] = useState<GooglePendingInfo | null>(
    () =>
      initialRecoveredNativePending
        ? {
            email: initialRecoveredNativePending.googleEmail,
            suggested_username: initialRecoveredSuggestedUser,
            suggested_display_name: initialRecoveredNativePending.googleName,
            invite_code: null,
          }
        : null,
  );
  const [nativeGooglePending, setNativeGooglePending] = useState<{
    pendingToken: string;
    codeVerifier: string;
  } | null>(() =>
    initialRecoveredNativePending
      ? {
          pendingToken: initialRecoveredNativePending.pendingToken,
          codeVerifier: initialRecoveredNativePending.codeVerifier,
        }
      : null,
  );
  const [googleUsername, setGoogleUsername] = useState(
    () => initialRecoveredSuggestedUser,
  );
  const [googleDisplayName, setGoogleDisplayName] = useState(
    () => initialRecoveredNativePending?.googleName ?? '',
  );
  const [googleInviteCode, setGoogleInviteCode] = useState(() =>
    initialRecoveredNativePending ? '' : initialUrlState.inviteCode,
  );

  const [resetToken, setResetToken] = useState(initialUrlState.resetToken);
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [resetUsername, setResetUsername] = useState(
    initialUrlState.resetUsername,
  );
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  const [busy, setBusy] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState(0);
  const nativeOAuth = useNativeOAuthFlow();
  const [errorText, setErrorText] = useState<string | null>(
    initialUrlState.errorText ?? initialRecoveredNativeError,
  );
  const [retryCountdown, setRetryCountdown] = useState<number>(0);

  useEffect(() => {
    if (retryCountdown <= 0) return;
    const timer = setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [retryCountdown]);

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    const controller = new AbortController();

    async function loadConfig() {
      try {
        const res = await apiFetch('/api/auth/config', {
          method: 'GET',
          signal: controller.signal,
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as Partial<PublicAuthConfigState>;
        if (cancelled) return;
        setAuthConfig({
          google_enabled: Boolean(data.google_enabled),
          registration_mode:
            data.registration_mode === 'closed' ||
            data.registration_mode === 'invite_only' ||
            data.registration_mode === 'open'
              ? data.registration_mode
              : DEFAULT_AUTH_CONFIG.registration_mode,
          allowed_auth_methods:
            data.allowed_auth_methods === 'both' ||
            data.allowed_auth_methods === 'google_only' ||
            data.allowed_auth_methods === 'password_only'
              ? data.allowed_auth_methods
              : DEFAULT_AUTH_CONFIG.allowed_auth_methods,
          app_version:
            typeof data.app_version === 'string' && data.app_version.trim()
              ? data.app_version
              : APP_VERSION,
          support_url:
            typeof data.support_url === 'string' && data.support_url.trim()
              ? data.support_url.trim()
              : null,
          turnstile_site_key:
            typeof data.turnstile_site_key === 'string' &&
            data.turnstile_site_key.trim()
              ? data.turnstile_site_key.trim()
              : null,
          feedback_enabled: Boolean(data.feedback_enabled),
        });
      } catch {
        // Offline or aborted: keep safe defaults
      }
    }

    void loadConfig();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isOnline, serverConfigNonce]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    if (initialRecoveredNativePending) {
      clearRecoveredNativeGooglePending();
    }
    if (initialRecoveredNativeError) {
      clearRecoveredNativeGoogleError();
    }

    if (typeof window !== 'undefined') {
      if (initialUrlState.hasHashResetToken) {
        try {
          window.history.replaceState(
            null,
            '',
            `${window.location.pathname}${window.location.search}`,
          );
        } catch {
          // ignore
        }
      } else if (initialUrlState.paramsToScrub.length > 0) {
        scrubSearchParams(initialUrlState.paramsToScrub);
      }

      if (initialUrlState.isGoogleSignup && !initialUrlState.hasHashResetToken) {
        void (async () => {
          try {
            const res = await apiFetch('/api/auth/google/pending', {
              method: 'GET',
              signal: controller.signal,
            });
            if (cancelled) return;
            if (!res.ok) {
              scrubSearchParams(['google_signup']);
              setMode('standard');
              setErrorText(
                'انتهت صلاحية جلسة التسجيل عبر Google — أعد المحاولة.',
              );
              return;
            }
            const pendingData = (await res.json()) as GooglePendingInfo;
            if (cancelled) return;
            setGooglePending(pendingData);
            setGoogleUsername(pendingData.suggested_username ?? '');
            setGoogleDisplayName(pendingData.suggested_display_name ?? '');
            setGoogleInviteCode(
              pendingData.invite_code ?? initialUrlState.inviteCode ?? '',
            );
          } catch {
            if (!cancelled) {
              scrubSearchParams(['google_signup']);
              setMode('standard');
              setErrorText('تعذر تحميل بيانات التسجيل عبر Google.');
            }
          } finally {
            if (!cancelled) {
              setGooglePendingLoading(false);
            }
          }
        })();
      }
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    initialRecoveredNativeError,
    initialRecoveredNativePending,
    initialUrlState,
    serverConfigNonce,
  ]);

  const switchTab = (next: AuthTab) => {
    if (busy || next === tab) return;
    setTab(next);
    setErrorText(null);
    setShowPassword(false);
  };

  const navigateToGoogleStart = (withInviteCode?: string) => {
    if (busy || !isOnline || typeof window === 'undefined') return;
    const trimmedInvite = withInviteCode?.trim() ?? '';
    if (isNativeRuntime()) {
      const bridge = getNativeOAuthBridge();
      if (!bridge) {
        setErrorText(
          'تسجيل الدخول بـ Google داخل التطبيقات الأصلية سيكون متاحاً في إصدار سطح المكتب وأندرويد (v2.3) — استخدم اسم المستخدم وكلمة المرور حالياً.',
        );
        return;
      }
      setBusy(true);
      setErrorText(null);
      void nativeOAuth
        .run({
          purpose: 'login',
          inviteCode: trimmedInvite || undefined,
        })
        .then(async (res) => {
          if (!res) return;
          if (!res.ok) {
            setErrorText(
              res.errorMessage ?? 'تعذر إتمام تسجيل الدخول عبر Google.',
            );
            return;
          }
          if (res.pendingToken && res.codeVerifier) {
            const email = res.googleEmail ?? '';
            const suggestedUser = email
              .split('@')[0]
              ?.toLowerCase()
              .replace(/[^a-z0-9_-]/g, '')
              .slice(0, 24) ?? '';
            setNativeGooglePending({
              pendingToken: res.pendingToken,
              codeVerifier: res.codeVerifier,
            });
            setGooglePending({
              email,
              suggested_username: suggestedUser,
              suggested_display_name: res.googleName ?? null,
              invite_code: trimmedInvite || null,
            });
            setGoogleUsername(suggestedUser);
            setGoogleDisplayName(res.googleName ?? '');
            setGoogleInviteCode(trimmedInvite);
            setGooglePendingLoading(false);
            setMode('google_signup');
            return;
          }
          if (res.authenticatedUser && mohasbaCtx?.finalizeNativeOAuthLogin) {
            await mohasbaCtx.finalizeNativeOAuthLogin(res.authenticatedUser);
            onSuccess?.();
          }
        })
        .finally(() => {
          setBusy(false);
        });
      return;
    }
    const target = trimmedInvite
      ? `/api/auth/google/start?invite=${encodeURIComponent(trimmedInvite)}`
      : '/api/auth/google/start';
    window.location.assign(target);
  };

  const handleReturnToLogin = () => {
    if (busy) return;
    scrubSearchParams(['google_signup']);
    setGooglePending(null);
    setNativeGooglePending(null);
    setResetToken('');
    setResetPassword('');
    setResetConfirmPassword('');
    setMode('standard');
    setTab('login');
    setErrorText(null);
    setShowPassword(false);
  };

  const handleStandardSubmit = async (e: React.FormEvent) => {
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

    if (authConfig.registration_mode === 'closed') {
      setErrorText('إنشاء الحسابات الجديدة موقوف حالياً من الخادم.');
      return;
    }
    if (authConfig.allowed_auth_methods === 'google_only') {
      setErrorText('التسجيل متاح عبر حساب Google فقط حسب إعدادات الخادم.');
      return;
    }

    const parsedUser = UsernameSchema.safeParse(username);
    if (!parsedUser.success) {
      setErrorText(
        'اسم المستخدم يجب أن يكون 3 إلى 24 حرفاً إنجليزياً صغيراً أو أرقاماً (ويمكن استخدام _ أو -) ويبدأ بحرف أو رقم.',
      );
      return;
    }

    const trimmedDisplay = displayName.trim();
    if (trimmedDisplay.length > 0) {
      const parsedDisplay = DisplayNameSchema.safeParse(trimmedDisplay);
      if (!parsedDisplay.success) {
        setErrorText(
          'الاسم الظاهر يجب أن يكون بين 1 و 60 حرفاً بدون محارف تحكم.',
        );
        return;
      }
    }

    const registerPwError = getNewPasswordValidationErrorAr(password);
    if (registerPwError) {
      setErrorText(registerPwError);
      return;
    }
    if (password !== confirmPassword) {
      setErrorText('كلمتا المرور غير متطابقتين.');
      return;
    }

    const effectiveInvite =
      authConfig.registration_mode === 'invite_only' ? inviteCode.trim() : '';
    if (authConfig.registration_mode === 'invite_only' && !effectiveInvite) {
      setErrorText('كود الدعوة مطلوب لإنشاء حساب جديد.');
      return;
    }

    const requiresTurnstile =
      !isNativeRuntime() && Boolean(authConfig.turnstile_site_key);
    if (requiresTurnstile && !turnstileToken) {
      setErrorText('يرجى إتمام التحقق الأمني أولاً قبل إنشاء الحساب.');
      return;
    }

    setBusy(true);
    try {
      const res = await onRegister(
        parsedUser.data,
        password,
        effectiveInvite,
        trimmedDisplay.length > 0 ? trimmedDisplay : null,
        requiresTurnstile ? turnstileToken : null,
      );
      if (res.ok) {
        setPassword('');
        setConfirmPassword('');
        setInviteCode('');
        setDisplayName('');
        setShowPassword(false);
        setTurnstileToken(null);
        onSuccess?.();
      } else {
        if (requiresTurnstile) {
          setTurnstileToken(null);
          setTurnstileResetNonce((n) => n + 1);
        }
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

  const handleGoogleCompleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !isOnline || retryCountdown > 0 || !completeGoogleSignupFn) {
      return;
    }
    setErrorText(null);

    const parsedUser = UsernameSchema.safeParse(googleUsername);
    if (!parsedUser.success) {
      setErrorText(
        'اسم المستخدم يجب أن يكون 3 إلى 24 حرفاً إنجليزياً صغيراً أو أرقاماً (ويمكن استخدام _ أو -) ويبدأ بحرف أو رقم.',
      );
      return;
    }

    const trimmedDisplay = googleDisplayName.trim();
    if (trimmedDisplay.length > 0) {
      const parsedDisplay = DisplayNameSchema.safeParse(trimmedDisplay);
      if (!parsedDisplay.success) {
        setErrorText(
          'الاسم الظاهر يجب أن يكون بين 1 و 60 حرفاً بدون محارف تحكم.',
        );
        return;
      }
    }

    const effectiveInvite =
      authConfig.registration_mode === 'invite_only'
        ? googleInviteCode.trim()
        : '';
    if (authConfig.registration_mode === 'invite_only' && !effectiveInvite) {
      setErrorText('كود الدعوة مطلوب لإتمام إنشاء الحساب.');
      return;
    }

    setBusy(true);
    try {
      const res = await completeGoogleSignupFn({
        username: parsedUser.data,
        display_name: trimmedDisplay.length > 0 ? trimmedDisplay : null,
        invite_code: effectiveInvite,
        ...(nativeGooglePending
          ? {
              pending_token: nativeGooglePending.pendingToken,
              code_verifier: nativeGooglePending.codeVerifier,
            }
          : {}),
      });
      if (res.ok) {
        scrubSearchParams(['google_signup']);
        setGooglePending(null);
        setNativeGooglePending(null);
        setMode('standard');
        onSuccess?.();
      } else {
        if (res.errorCode === 'RATE_LIMITED' && res.retryAfterSec) {
          setRetryCountdown(res.retryAfterSec);
        }
        if (
          res.errorCode === 'GOOGLE_PENDING_EXPIRED' ||
          res.errorCode === 'GOOGLE_PENDING_NOT_FOUND' ||
          res.errorCode === 'INVALID_OR_EXPIRED_PENDING' ||
          res.errorCode === 'ATTEMPTS_EXCEEDED'
        ) {
          scrubSearchParams(['google_signup']);
          setGooglePending(null);
          setNativeGooglePending(null);
          setMode('standard');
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

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !isOnline || retryCountdown > 0 || !resetPasswordWithTokenFn) {
      return;
    }
    setErrorText(null);

    const normalizedUser = resetUsername.trim().toLowerCase();
    if (!normalizedUser) {
      setErrorText('أدخل اسم المستخدم المرتبط بالحساب.');
      return;
    }
    const isRecoveryCodeMode = mode === 'recovery_code';
    if (isRecoveryCodeMode) {
      if (!recoveryCodeInput.trim()) {
        setErrorText('أدخل كود الاسترداد (مثال: XXXX-XXXX).');
        return;
      }
    } else if (!resetToken.trim()) {
      setErrorText('رابط إعادة تعيين كلمة المرور غير صالح.');
      return;
    }
    const resetPwError = getNewPasswordValidationErrorAr(resetPassword);
    if (resetPwError) {
      setErrorText(resetPwError);
      return;
    }
    if (resetPassword !== resetConfirmPassword) {
      setErrorText('كلمتا المرور غير متطابقتين.');
      return;
    }

    setBusy(true);
    try {
      const res = await resetPasswordWithTokenFn(
        isRecoveryCodeMode
          ? {
              username: normalizedUser,
              recovery_code: recoveryCodeInput.trim(),
              new_password: resetPassword,
            }
          : {
              username: normalizedUser,
              token: resetToken,
              new_password: resetPassword,
            },
      );
      if (res.ok) {
        setResetToken('');
        setRecoveryCodeInput('');
        setResetPassword('');
        setResetConfirmPassword('');
        setShowPassword(false);
        setMode('standard');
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

  if (mode === 'reset_password' || mode === 'recovery_code') {
    return (
      <AuthResetPasswordView
        isRecoveryCodeMode={mode === 'recovery_code'}
        isOnline={isOnline}
        outboxCount={outboxCount}
        authConfig={authConfig}
        resetUsername={resetUsername}
        recoveryCodeInput={recoveryCodeInput}
        resetPassword={resetPassword}
        resetConfirmPassword={resetConfirmPassword}
        showPassword={showPassword}
        busy={busy}
        errorText={errorText}
        retryCountdown={retryCountdown}
        hasSubmitHandler={Boolean(resetPasswordWithTokenFn)}
        onResetUsernameChange={setResetUsername}
        onRecoveryCodeChange={setRecoveryCodeInput}
        onResetPasswordChange={setResetPassword}
        onResetConfirmPasswordChange={setResetConfirmPassword}
        onToggleShowPassword={() => setShowPassword((prev) => !prev)}
        onSubmit={(e) => {
          void handleResetPasswordSubmit(e);
        }}
        onReturnToLogin={handleReturnToLogin}
        onDownloadEmergencyExport={onDownloadEmergencyExport}
        onClearLocalOfflineData={onClearLocalOfflineData}
      />
    );
  }

  if (mode === 'google_signup') {
    return (
      <AuthGoogleSignupView
        isOnline={isOnline}
        outboxCount={outboxCount}
        authConfig={authConfig}
        googlePendingLoading={googlePendingLoading}
        googlePending={googlePending}
        googleUsername={googleUsername}
        googleDisplayName={googleDisplayName}
        googleInviteCode={googleInviteCode}
        busy={busy}
        errorText={errorText}
        retryCountdown={retryCountdown}
        hasSubmitHandler={Boolean(completeGoogleSignupFn)}
        onUsernameChange={setGoogleUsername}
        onDisplayNameChange={setGoogleDisplayName}
        onInviteCodeChange={setGoogleInviteCode}
        onSubmit={(e) => {
          void handleGoogleCompleteSubmit(e);
        }}
        onReturnToLogin={handleReturnToLogin}
        onDownloadEmergencyExport={onDownloadEmergencyExport}
        onClearLocalOfflineData={onClearLocalOfflineData}
      />
    );
  }

  const effectiveAuthConfig: PublicAuthConfigState =
    isNativeRuntime() && !hasNativeOAuthBridge()
      ? { ...authConfig, google_enabled: false }
      : authConfig;

  return (
    <>
      <KeyringFallbackNotice />
      <NativeOAuthWaitingBar
        waiting={nativeOAuth.oauthWaiting}
        onCancel={nativeOAuth.cancel}
      />
      <ServerSelectorCard
        onBeforeServerSwitch={onClearLocalOfflineData}
        onServerOriginChanged={() => {
          nativeOAuth.cancel();
          setNativeGooglePending(null);
          setServerConfigNonce((n) => n + 1);
        }}
      />
      <AuthStandardView
      tab={tab}
      isOnline={isOnline}
      outboxCount={outboxCount}
      authConfig={effectiveAuthConfig}
      username={username}
      displayName={displayName}
      password={password}
      confirmPassword={confirmPassword}
      inviteCode={inviteCode}
      showPassword={showPassword}
      busy={busy}
      errorText={errorText}
      retryCountdown={retryCountdown}
      onSwitchTab={switchTab}
      onUsernameChange={setUsername}
      onUsernameBlur={() => setUsername((prev) => prev.trim().toLowerCase())}
      onDisplayNameChange={setDisplayName}
      onPasswordChange={setPassword}
      onConfirmPasswordChange={setConfirmPassword}
      onInviteCodeChange={setInviteCode}
      onToggleShowPassword={() => setShowPassword((prev) => !prev)}
      onNavigateToGoogleStart={navigateToGoogleStart}
      onOpenRecoveryMode={() => {
        setErrorText(null);
        setResetUsername(username.trim().toLowerCase());
        setMode('recovery_code');
      }}
      onSubmit={(e) => {
        void handleStandardSubmit(e);
      }}
      onDownloadEmergencyExport={onDownloadEmergencyExport}
      onClearLocalOfflineData={onClearLocalOfflineData}
      turnstileToken={turnstileToken}
      turnstileResetNonce={turnstileResetNonce}
      onTurnstileTokenChange={setTurnstileToken}
    />
    </>
  );
}
