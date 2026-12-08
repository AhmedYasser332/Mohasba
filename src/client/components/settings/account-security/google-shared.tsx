'use client';

import React from 'react';

export interface FeedbackMessage {
  text: string;
  isError: boolean;
}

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

export function mapGoogleLinkErrorToArabic(code: string): string {
  switch (code) {
    case 'google_cancelled':
      return 'تم إلغاء عملية ربط حساب Google.';
    case 'google_state_invalid':
      return 'انتهت صلاحية جلسة التحقق من Google أو تغيّر الرابط — أعد المحاولة.';
    case 'google_email_unverified':
      return 'البريد الإلكتروني في حساب Google غير موثّق.';
    case 'google_exchange_failed':
      return 'تعذر إتمام الاتصال بخدمة Google — حاول مرة أخرى.';
    case 'session_mismatch':
      return 'انتهت الجلسة أو تبدّل الحساب — سجّل الدخول ثم أعد المحاولة.';
    case 'google_already_linked':
      return 'حسابك مرتبط بالفعل بحساب Google آخر.';
    case 'google_sub_taken':
      return 'حساب Google هذا مرتبط بالفعل بحساب مستخدم آخر.';
    case 'google_link_failed':
      return 'تعذر حفظ ربط حساب Google — حاول مرة أخرى.';
    case 'google_reauth_mismatch':
      return 'حساب Google المختار لا يطابق الحساب المرتبط بهذا الحساب.';
    default:
      return 'تعذر إتمام التحقق عبر Google — حاول مرة أخرى.';
  }
}

export function readGoogleCallbackBanner(): FeedbackMessage | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const linked = url.searchParams.get('google_linked');
    const reauthed = url.searchParams.get('google_reauth');
    const errCode = url.searchParams.get('google_error')?.trim();
    if (linked === '1') {
      return {
        text: 'تم ربط حساب Google بحسابك بنجاح.',
        isError: false,
      };
    }
    if (reauthed === '1') {
      return {
        text: 'تم تأكيد هويتك عبر Google لمدة 10 دقائق — يمكنك الآن إتمام الإجراءات الحساسة بأمان.',
        isError: false,
      };
    }
    if (errCode) {
      return {
        text: mapGoogleLinkErrorToArabic(errCode),
        isError: true,
      };
    }
  } catch {
    return null;
  }
  return null;
}

interface GoogleReauthBannerProps {
  message: string;
  testId: string;
  isOnline: boolean;
  reauthBusy: boolean;
  onStartGoogleReauth: () => void;
  className?: string;
}

export function GoogleReauthBanner({
  message,
  testId,
  isOnline,
  reauthBusy,
  onStartGoogleReauth,
  className = 'confirm-banner flex flex-col gap-2',
}: GoogleReauthBannerProps) {
  return (
    <div className={className}>
      <span>{message}</span>
      <div>
        <button
          type="button"
          className="btn btn-live"
          data-testid={testId}
          disabled={!isOnline || reauthBusy}
          onClick={onStartGoogleReauth}
        >
          <GoogleGlyph />
          <span>
            {reauthBusy ? 'جاري التحويل لـ Google...' : 'تأكيد الهوية عبر Google'}
          </span>
        </button>
      </div>
    </div>
  );
}
