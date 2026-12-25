'use client';

import React from 'react';
import {
  APP_VERSION,
  AR_STRINGS,
  type AllowedAuthMethods,
  type AuthUser,
  type RegistrationMode,
} from '@/domain';
import type { CrudResponse } from '../../store/mohasba-provider';

export type AuthTab = 'login' | 'register';
export type GateMode =
  | 'standard'
  | 'google_signup'
  | 'reset_password'
  | 'recovery_code';

export interface PublicAuthConfigState {
  google_enabled: boolean;
  registration_mode: RegistrationMode;
  allowed_auth_methods: AllowedAuthMethods;
  app_version: string;
  support_url: string | null;
  turnstile_site_key: string | null;
  feedback_enabled: boolean;
}

export interface GooglePendingInfo {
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
    turnstileToken?: string | null,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onCompleteGoogleSignup?: (payload: {
    username: string;
    display_name?: string | null;
    invite_code?: string;
    pending_token?: string;
    code_verifier?: string;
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

export const DEFAULT_AUTH_CONFIG: PublicAuthConfigState = {
  google_enabled: false,
  registration_mode: 'invite_only',
  allowed_auth_methods: 'both',
  app_version: APP_VERSION,
  support_url: null,
  turnstile_site_key: null,
  feedback_enabled: false,
};

export function GoogleGlyph() {
  return (
    <svg className="icon icon-sm" viewBox="0 0 24 24" aria-hidden="true">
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

export function mapAuthErrorToArabic(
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
    case 'TURNSTILE_REQUIRED':
      return 'يرجى إتمام التحقق الأمني أولاً قبل إنشاء الحساب.';
    case 'TURNSTILE_FAILED':
      return 'تعذر التحقق الأمني — أعد المحاولة.';
    case 'TURNSTILE_UNAVAILABLE':
    case 'TURNSTILE_MISCONFIGURED':
      return 'خدمة التحقق الأمني غير متاحة مؤقتاً — حاول بعد قليل.';
    case 'NETWORK_ERROR':
      return 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.';
    case 'VALIDATION_ERROR':
      return 'تأكد من صحة الحقول المدخلة (اسم المستخدم 3-24 حرفاً إنجليزياً، وكلمة المرور 8 أحرف على الأقل وليست كلمة شائعة).';
    default:
      return fallbackMessage ?? 'تعذر إتمام العملية — حاول مرة أخرى.';
  }
}

export function mapUrlAuthErrorToArabic(code: string): string {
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

export function scrubSearchParams(keysToRemove: readonly string[]): void {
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

export interface InitialAuthUrlState {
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

export function readInitialAuthUrlState(): InitialAuthUrlState {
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
      inviteFromUrl =
        window.sessionStorage.getItem('mohasba.pending-invite')?.trim() ?? '';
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
    errorText:
      !isGoogleSignup && authError ? mapUrlAuthErrorToArabic(authError) : null,
    isGoogleSignup,
    hasHashResetToken: false,
    paramsToScrub,
  };
}

export function AuthEmergencyExportSection({
  outboxCount,
  onDownloadEmergencyExport,
  onClearLocalOfflineData,
}: {
  outboxCount: number;
  onDownloadEmergencyExport?: () => Promise<void>;
  onClearLocalOfflineData?: () => Promise<void>;
}) {
  if (outboxCount <= 0) return null;
  return (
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
  );
}
