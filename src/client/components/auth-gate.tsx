'use client';

import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import {
  APP_VERSION,
  AR_STRINGS,
  DisplayNameSchema,
  LoginPasswordSchema,
  UsernameSchema,
  getNewPasswordValidationErrorAr,
  type AllowedAuthMethods,
  type AuthUser,
  type RegistrationMode,
} from '@/domain';
import {
  useOptionalMohasba,
  type CrudResponse,
} from '../store/mohasba-provider';
import { IconEye, IconEyeOff, IconLock } from './icons';

type AuthTab = 'login' | 'register';
type GateMode = 'standard' | 'google_signup' | 'reset_password' | 'recovery_code';

interface PublicAuthConfigState {
  google_enabled: boolean;
  registration_mode: RegistrationMode;
  allowed_auth_methods: AllowedAuthMethods;
  app_version: string;
  support_url: string | null;
}

interface GooglePendingInfo {
  email: string;
  suggested_display_name: string | null;
  suggested_username: string;
  invite_code: string | null;
}

export interface AuthGateProps {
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
    displayName?: string | null,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onCompleteGoogleSignup?: (payload: {
    username: string;
    display_name?: string | null;
    invite_code?: string;
  }) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onResetPasswordWithToken?: (payload: {
    username: string;
    token?: string;
    recovery_code?: string;
    new_password: string;
  }) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onDownloadEmergencyExport?: () => Promise<void>;
  onClearLocalOfflineData?: () => Promise<void>;
  onSuccess?: () => void;
}

const DEFAULT_AUTH_CONFIG: PublicAuthConfigState = {
  google_enabled: false,
  registration_mode: 'invite_only',
  allowed_auth_methods: 'both',
  app_version: APP_VERSION,
  support_url: null,
};

function GoogleGlyph() {
  return (
    <svg
      className="icon icon-sm"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.88-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1C6.23 6.86 8.88 4.75 12 4.75Z"
      />
    </svg>
  );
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
      return 'كود الدعوة غير صحيح أو منتهي الصلاحية.';
    case 'INVITE_EXHAUSTED':
      return 'كود الدعوة وصل للحد الأقصى للاستخدام.';
    case 'REGISTRATION_DISABLED':
      return 'إنشاء الحسابات الجديدة موقوف حالياً من الخادم.';
    case 'USER_LIMIT_REACHED':
      return 'تم الوصول إلى الحد الأقصى لعدد الحسابات على هذا الخادم.';
    case 'AUTH_METHOD_NOT_ALLOWED':
      return 'طريقة التسجيل المختارة غير متاحة حسب إعدادات الخادم.';
    case 'ACCOUNT_SUSPENDED':
      return 'هذا الحساب موقوف حالياً — تواصل مع مدير الخادم.';
    case 'GOOGLE_ACCOUNT_ALREADY_LINKED':
      return 'حساب Google هذا مرتبط بالفعل بحساب آخر.';
    case 'GOOGLE_PENDING_EXPIRED':
    case 'GOOGLE_PENDING_NOT_FOUND':
      return 'انتهت صلاحية جلسة التسجيل عبر Google — أعد المحاولة.';
    case 'INVALID_OR_EXPIRED_RESET_TOKEN':
      return 'رابط إعادة تعيين كلمة المرور غير صالح أو منتهي الصلاحية أو سبق استخدامه.';
    case 'INVALID_RECOVERY_CODE':
      return 'اسم المستخدم أو كود الاسترداد غير صحيح أو سبق استخدامه.';
    case 'RATE_LIMITED':
      return retryAfterSec && retryAfterSec > 0
        ? `محاولات متكررة — انتظر ${retryAfterSec} ثانية ثم أعد المحاولة.`
        : AR_STRINGS.errors.rateLimited;
    case 'NETWORK_ERROR':
      return 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.';
    case 'VALIDATION_ERROR':
      return 'تأكد من صحة الحقول المدخلة (اسم المستخدم 3-24 حرفاً إنجليزياً، وكلمة المرور 8 أحرف على الأقل وليست كلمة شائعة).';
    default:
      return fallbackMessage ?? 'تعذر إتمام العملية — حاول مرة أخرى.';
  }
}

function mapUrlAuthErrorToArabic(code: string): string {
  switch (code) {
    case 'google_cancelled':
      return 'تم إلغاء تسجيل الدخول عبر Google.';
    case 'google_state_invalid':
      return 'انتهت صلاحية جلسة التحقق من Google أو تغيّر الرابط — أعد المحاولة.';
    case 'google_email_unverified':
      return 'البريد الإلكتروني في حساب Google غير موثّق.';
    case 'google_exchange_failed':
      return 'تعذر إتمام الاتصال بـ Google — حاول مرة أخرى.';
    case 'account_suspended':
      return 'هذا الحساب موقوف حالياً — تواصل مع مدير الخادم.';
    case 'registration_closed':
      return 'إنشاء الحسابات الجديدة مغلق حالياً من الخادم.';
    case 'google_signup_disabled':
      return 'التسجيل بحساب Google غير متاح حالياً — استخدم اسم المستخدم وكلمة المرور.';
    case 'session_mismatch':
      return 'انتهت الجلسة أو تبدّل الحساب — سجّل الدخول ثم أعد المحاولة.';
    default:
      return 'تعذر إتمام تسجيل الدخول عبر Google — حاول مرة أخرى.';
  }
}

function scrubSearchParams(keysToRemove: readonly string[]): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    let changed = false;
    for (const key of keysToRemove) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (changed) {
      const nextSearch = url.searchParams.toString();
      const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`;
      window.history.replaceState(null, '', nextUrl);
    }
  } catch {
    // Ignore history replace failures
  }
}

interface InitialAuthUrlState {
  mode: GateMode;
  tab: AuthTab;
  inviteCode: string;
  resetToken: string;
  resetUsername: string;
  errorText: string | null;
  isGoogleSignup: boolean;
  hasHashResetToken: boolean;
  paramsToScrub: string[];
}

function readInitialAuthUrlState(): InitialAuthUrlState {
  if (typeof window === 'undefined') {
    return {
      mode: 'standard',
      tab: 'login',
      inviteCode: '',
      resetToken: '',
      resetUsername: '',
      errorText: null,
      isGoogleSignup: false,
      hasHashResetToken: false,
      paramsToScrub: [],
    };
  }

  const rawHash = window.location.hash.replace(/^#/, '');
  const hashParams = new URLSearchParams(rawHash);
  const tokenFromHash = hashParams.get('reset_token')?.trim() ?? '';
  const userFromHash = hashParams.get('user')?.trim().toLowerCase() ?? '';

  if (tokenFromHash) {
    return {
      mode: 'reset_password',
      tab: 'login',
      inviteCode: '',
      resetToken: tokenFromHash,
      resetUsername: userFromHash,
      errorText: null,
      isGoogleSignup: false,
      hasHashResetToken: true,
      paramsToScrub: [],
    };
  }

  const searchParams = new URLSearchParams(window.location.search);
  const authError = searchParams.get('auth_error')?.trim() ?? '';
  let inviteFromUrl = searchParams.get('invite')?.trim() ?? '';
  const isGoogleSignup = searchParams.get('google_signup') === '1';

  const paramsToScrub: string[] = [];
  if (authError) paramsToScrub.push('auth_error');
  if (inviteFromUrl) {
    paramsToScrub.push('invite');
    try {
      window.sessionStorage.setItem('mohasba.pending-invite', inviteFromUrl);
    } catch {
      // ignore storage errors
    }
  } else {
    try {
      inviteFromUrl = window.sessionStorage.getItem('mohasba.pending-invite')?.trim() ?? '';
    } catch {
      // ignore
    }
  }

  return {
    mode: isGoogleSignup ? 'google_signup' : 'standard',
    tab: inviteFromUrl && !isGoogleSignup ? 'register' : 'login',
    inviteCode: inviteFromUrl,
    resetToken: '',
    resetUsername: '',
    errorText: !isGoogleSignup && authError ? mapUrlAuthErrorToArabic(authError) : null,
    isGoogleSignup,
    hasHashResetToken: false,
    paramsToScrub,
  };
}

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

  const [authConfig, setAuthConfig] =
    useState<PublicAuthConfigState>(DEFAULT_AUTH_CONFIG);
  const [mode, setMode] = useState<GateMode>(initialUrlState.mode);
  const [tab, setTab] = useState<AuthTab>(initialUrlState.tab);

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(initialUrlState.inviteCode);
  const [showPassword, setShowPassword] = useState(false);

  const [googlePendingLoading, setGooglePendingLoading] = useState(
    initialUrlState.isGoogleSignup,
  );
  const [googlePending, setGooglePending] = useState<GooglePendingInfo | null>(
    null,
  );
  const [googleUsername, setGoogleUsername] = useState('');
  const [googleDisplayName, setGoogleDisplayName] = useState('');
  const [googleInviteCode, setGoogleInviteCode] = useState(
    initialUrlState.inviteCode,
  );

  const [resetToken, setResetToken] = useState(initialUrlState.resetToken);
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [resetUsername, setResetUsername] = useState(
    initialUrlState.resetUsername,
  );
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(
    initialUrlState.errorText,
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
    let cancelled = false;
    const controller = new AbortController();

    async function loadConfig() {
      try {
        const res = await fetch('/api/auth/config', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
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
        });
      } catch {
        // Offline or aborted: keep safe defaults
      }
    }

    void loadConfig();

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
            const res = await fetch('/api/auth/google/pending', {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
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
  }, [initialUrlState]);

  const switchTab = (next: AuthTab) => {
    if (busy || next === tab) return;
    setTab(next);
    setErrorText(null);
    setShowPassword(false);
  };

  const navigateToGoogleStart = (withInviteCode?: string) => {
    if (busy || !isOnline || typeof window === 'undefined') return;
    const trimmedInvite = withInviteCode?.trim() ?? '';
    const target = trimmedInvite
      ? `/api/auth/google/start?invite=${encodeURIComponent(trimmedInvite)}`
      : '/api/auth/google/start';
    window.location.assign(target);
  };

  const handleReturnToLogin = () => {
    if (busy) return;
    scrubSearchParams(['google_signup']);
    setGooglePending(null);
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

    setBusy(true);
    try {
      const res = await onRegister(
        parsedUser.data,
        password,
        effectiveInvite,
        trimmedDisplay.length > 0 ? trimmedDisplay : null,
      );
      if (res.ok) {
        setPassword('');
        setConfirmPassword('');
        setInviteCode('');
        setDisplayName('');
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
      });
      if (res.ok) {
        scrubSearchParams(['google_signup']);
        setGooglePending(null);
        setMode('standard');
        onSuccess?.();
      } else {
        if (res.errorCode === 'RATE_LIMITED' && res.retryAfterSec) {
          setRetryCountdown(res.retryAfterSec);
        }
        if (
          res.errorCode === 'GOOGLE_PENDING_EXPIRED' ||
          res.errorCode === 'GOOGLE_PENDING_NOT_FOUND'
        ) {
          scrubSearchParams(['google_signup']);
          setGooglePending(null);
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

  const renderEmergencyExportSection = () =>
    outboxCount > 0 ? (
      <div className="flex flex-col gap-2 pt-2 border-t border-[var(--border-hairline)]">
        <span className="panel-meta nums">
          يوجد {outboxCount} تعديل محلي بانتظار المزامنة على هذا الجهاز. سجّل الدخول
          بنفس الحساب لإكمال مزامنتها تلقائياً، أو نزّل نسخة طوارئ قبل مسح البيانات
          المحلية.
        </span>
        <div className="flex flex-wrap gap-2">
          {onDownloadEmergencyExport && (
            <button
              type="button"
              className="btn min-h-[44px]"
              data-testid="auth-emergency-export-btn"
              onClick={() => {
                void onDownloadEmergencyExport();
              }}
            >
              <span>تنزيل نسخة الطوارئ (JSON)</span>
            </button>
          )}
          {onClearLocalOfflineData && (
            <button
              type="button"
              className="btn min-h-[44px]"
              data-testid="auth-clear-local-data-btn"
              onClick={() => {
                void onClearLocalOfflineData();
              }}
            >
              <span>مسح البيانات المحلية والمتابعة لحساب آخر</span>
            </button>
          )}
        </div>
      </div>
    ) : null;

  if (mode === 'reset_password' || mode === 'recovery_code') {
    const isRecoveryCodeMode = mode === 'recovery_code';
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
          onSubmit={(e) => {
            void handleResetPasswordSubmit(e);
          }}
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
              onChange={(e) => setResetUsername(e.target.value)}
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
                onChange={(e) => setRecoveryCodeInput(e.target.value)}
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
                onChange={(e) => setResetPassword(e.target.value)}
                autoFocus
              />
              <button
                type="button"
                className="btn btn-icon passcode-toggle-btn min-h-[44px] min-w-[44px]"
                aria-label={
                  showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'
                }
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
              onChange={(e) => setResetConfirmPassword(e.target.value)}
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
              busy || !isOnline || retryCountdown > 0 || !resetPasswordWithTokenFn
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
            onClick={handleReturnToLogin}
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
            >
              تحتاج مساعدة إضافية؟ تواصل مع الدعم
            </a>
          )}

          {renderEmergencyExportSection()}
        </form>
      </section>
    );
  }

  if (mode === 'google_signup') {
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
            onSubmit={(e) => {
              void handleGoogleCompleteSubmit(e);
            }}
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
                onChange={(e) => setGoogleDisplayName(e.target.value)}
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
                onChange={(e) => setGoogleUsername(e.target.value)}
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
                  onChange={(e) => setGoogleInviteCode(e.target.value)}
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
                busy || !isOnline || retryCountdown > 0 || !completeGoogleSignupFn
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
              onClick={handleReturnToLogin}
              disabled={busy}
            >
              العودة لتسجيل الدخول
            </button>

            {renderEmergencyExportSection()}
          </form>
        )}
      </section>
    );
  }

  const showPasswordRegisterForm =
    tab === 'register' &&
    authConfig.registration_mode !== 'closed' &&
    authConfig.allowed_auth_methods !== 'google_only';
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
          void handleStandardSubmit(e);
        }}
        className="p-4 flex flex-col gap-3"
        noValidate
      >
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
              onChange={(e) => setInviteCode(e.target.value)}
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
                navigateToGoogleStart(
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
                onChange={(e) => setUsername(e.target.value)}
                onBlur={() => setUsername((prev) => prev.trim().toLowerCase())}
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
                  onChange={(e) => setDisplayName(e.target.value)}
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
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-icon passcode-toggle-btn min-h-[44px] min-w-[44px]"
                  aria-label={
                    showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'
                  }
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
                    onChange={(e) => setConfirmPassword(e.target.value)}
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
                      onChange={(e) => setInviteCode(e.target.value)}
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
        )}

        {tab === 'login' && authConfig.google_enabled && (
          <button
            type="button"
            className="btn auth-submit-btn"
            data-testid="auth-google-signin-btn"
            disabled={busy || !isOnline}
            onClick={() => navigateToGoogleStart()}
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
              navigateToGoogleStart(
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
              onClick={() => {
                setErrorText(null);
                setResetUsername(username.trim().toLowerCase());
                setMode('recovery_code');
              }}
            >
              نسيت كلمة المرور؟ استرداد الحساب بكود الاسترداد
            </button>
          </div>
        )}

        {renderEmergencyExportSection()}

        <div className="flex flex-wrap items-center justify-center gap-3 pt-2 border-t border-[var(--border-hairline)] text-xs panel-meta">
          <Link href="/privacy" className="underline">
            سياسة الخصوصية
          </Link>
          <Link href="/terms" className="underline">
            شروط الاستخدام
          </Link>
          {authConfig.support_url && (
            <a
              href={authConfig.support_url}
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              الدعم
            </a>
          )}
        </div>
      </form>
    </section>
  );
}
