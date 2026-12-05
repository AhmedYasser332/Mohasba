'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AR_STRINGS, DisplayNameSchema, NewPasswordSchema } from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { downloadJsonBlob } from '../../utils/download';
import {
  IconCheck,
  IconDownload,
  IconExpiredAlert,
  IconLock,
  IconLogOut,
} from '../icons';

interface AccountSecuritySectionProps {
  onStatusMessage?: (msg: string) => void;
}

function GoogleGlyph() {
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

function mapGoogleLinkErrorToArabic(code: string): string {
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
    default:
      return 'تعذر ربط حساب Google — حاول مرة أخرى.';
  }
}

function readGoogleCallbackBanner(): {
  text: string;
  isError: boolean;
} | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const linked = url.searchParams.get('google_linked');
    const errCode = url.searchParams.get('google_error')?.trim();
    if (linked === '1') {
      return {
        text: 'تم ربط حساب Google بحسابك بنجاح.',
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

function triggerJsonDownload(filename: string, data: unknown): void {
  downloadJsonBlob(data, filename);
}

export function AccountSecuritySection({
  onStatusMessage,
}: AccountSecuritySectionProps) {
  const {
    currentUser,
    isOnline,
    isIosA2hsPromptVisible,
    syncBadge,
    buildOfflineExport,
    updateProfile,
    startGoogleLink,
    unlinkGoogle,
    changePassword,
    signOutAllDevices,
    signOut,
  } = useMohasba();

  const [displayNameDraft, setDisplayNameDraft] = useState<string>(
    () => currentUser?.display_name ?? '',
  );
  const [lastUserKey, setLastUserKey] = useState<string>(
    () => `${currentUser?.id ?? ''}:${currentUser?.display_name ?? ''}`,
  );
  const currentUserKey = `${currentUser?.id ?? ''}:${currentUser?.display_name ?? ''}`;
  if (currentUserKey !== lastUserKey) {
    setLastUserKey(currentUserKey);
    setDisplayNameDraft(currentUser?.display_name ?? '');
  }

  const [profileBusy, setProfileBusy] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [googleConfigLoaded, setGoogleConfigLoaded] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [confirmUnlinkGoogle, setConfirmUnlinkGoogle] = useState(false);
  const [googleFeedback, setGoogleFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(() => readGoogleCallbackBanner());
  const notifiedMountBannerRef = useRef(false);

  const [pwFormOpen, setPwFormOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const [signOutAllBusy, setSignOutAllBusy] = useState(false);
  const [sessionFeedback, setSessionFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (
        !url.searchParams.has('google_linked') &&
        !url.searchParams.has('google_error')
      ) {
        return;
      }
      url.searchParams.delete('google_linked');
      url.searchParams.delete('google_error');
      const nextSearch = url.searchParams.toString();
      const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`;
      window.history.replaceState(null, '', nextUrl);
    } catch {
      // Ignore history errors
    }
  }, []);

  useEffect(() => {
    if (!notifiedMountBannerRef.current) {
      notifiedMountBannerRef.current = true;
      if (googleFeedback) {
        onStatusMessage?.(googleFeedback.text);
      }
    }
  }, [googleFeedback, onStatusMessage]);

  useEffect(() => {
    if (!isOnline) {
      return;
    }
    const controller = new AbortController();
    fetch('/api/auth/config', {
      method: 'GET',
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as { google_enabled?: boolean };
        setGoogleEnabled(Boolean(json.google_enabled));
      })
      .catch(() => {})
      .finally(() => {
        if (!controller.signal.aborted) {
          setGoogleConfigLoaded(true);
        }
      });

    return () => controller.abort();
  }, [isOnline]);

  const effectiveGoogleConfigLoaded = !isOnline || googleConfigLoaded;
  const hasPassword = currentUser?.has_password !== false;
  const googleLinked = Boolean(currentUser?.google_linked);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || profileBusy) return;
    setProfileFeedback(null);

    const trimmed = displayNameDraft.trim();
    if (trimmed.length > 0) {
      const parsed = DisplayNameSchema.safeParse(trimmed);
      if (!parsed.success) {
        setProfileFeedback({
          text: 'الاسم الظاهر يجب أن يكون بين 1 و 60 حرفاً بدون رموز تحكم.',
          isError: true,
        });
        return;
      }
    }

    setProfileBusy(true);
    try {
      const res = await updateProfile(trimmed.length > 0 ? trimmed : null);
      if (res.ok) {
        const msg = trimmed.length > 0
          ? 'تم حفظ الاسم الظاهر بنجاح.'
          : 'تم مسح الاسم الظاهر؛ سيظهر اسم المستخدم بدلاً منه.';
        setProfileFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else {
        setProfileFeedback({
          text: res.errorMessage ?? 'تعذر تحديث الاسم الظاهر.',
          isError: true,
        });
      }
    } finally {
      setProfileBusy(false);
    }
  };

  const handleStartGoogleLink = async () => {
    if (!isOnline || googleBusy) return;
    setGoogleBusy(true);
    setGoogleFeedback(null);
    try {
      const res = await startGoogleLink();
      if (res.ok && res.data?.authorize_url) {
        window.location.assign(res.data.authorize_url);
        return;
      }
      setGoogleFeedback({
        text: res.errorMessage ?? 'تعذر بدء ربط حساب Google.',
        isError: true,
      });
      setGoogleBusy(false);
    } catch {
      setGoogleFeedback({
        text: 'تعذر الاتصال بالخادم لبدء ربط حساب Google.',
        isError: true,
      });
      setGoogleBusy(false);
    }
  };

  const [unlinkPassword, setUnlinkPassword] = useState('');

  const handleConfirmUnlinkGoogle = async () => {
    if (!isOnline || googleBusy || !hasPassword) return;
    if (!unlinkPassword) {
      setGoogleFeedback({
        text: 'أدخل كلمة المرور الحالية لتأكيد فك ربط Google.',
        isError: true,
      });
      return;
    }
    setGoogleBusy(true);
    setGoogleFeedback(null);
    try {
      const res = await unlinkGoogle(unlinkPassword);
      if (res.ok) {
        setConfirmUnlinkGoogle(false);
        setUnlinkPassword('');
        const msg = 'تم فك ربط حساب Google عن حسابك بنجاح.';
        setGoogleFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else if (res.errorCode === 'PASSWORD_REQUIRED_BEFORE_UNLINK') {
        setGoogleFeedback({
          text: 'ضع كلمة مرور لحسابك أولاً قبل فك ربط Google.',
          isError: true,
        });
      } else if (res.errorCode === 'INVALID_CURRENT_PASSWORD') {
        setGoogleFeedback({
          text: 'كلمة المرور الحالية غير صحيحة.',
          isError: true,
        });
      } else {
        setGoogleFeedback({
          text: res.errorMessage ?? 'تعذر فك ربط حساب Google.',
          isError: true,
        });
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || pwBusy) return;
    setPwFeedback(null);

    if (hasPassword && !currentPassword) {
      setPwFeedback({ text: 'أدخل كلمة المرور الحالية.', isError: true });
      return;
    }
    const parsedPw = NewPasswordSchema.safeParse(newPassword);
    if (!parsedPw.success) {
      setPwFeedback({
        text: 'كلمة المرور الجديدة يجب أن تكون بين 6 و 128 حرفاً.',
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
        hasPassword ? currentPassword : null,
        newPassword,
      );
      if (res.ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
        const msg = hasPassword
          ? 'تم تحديث كلمة المرور بنجاح وإنهاء جميع الجلسات على الأجهزة الأخرى.'
          : 'تم تعيين كلمة المرور لحسابك بنجاح؛ يمكنك الآن الدخول بها أو فك ربط Google عند الحاجة.';
        setPwFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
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

  const handleSignOutAllDevices = async () => {
    if (!isOnline || signOutAllBusy) return;
    setSignOutAllBusy(true);
    setSessionFeedback(null);
    try {
      const res = await signOutAllDevices();
      if (res.ok) {
        const msg =
          'تم إنهاء جميع الجلسات على الأجهزة الأخرى بنجاح مع إبقاء هذا الجهاز مسجّلاً.';
        setSessionFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else {
        setSessionFeedback({
          text: res.errorMessage ?? 'تعذر إنهاء الجلسات على الأجهزة الأخرى.',
          isError: true,
        });
      }
    } finally {
      setSignOutAllBusy(false);
    }
  };

  const handleEmergencyExport = async () => {
    const data = await buildOfflineExport();
    triggerJsonDownload(
      `mohasba-emergency-${new Date().toISOString().slice(0, 10)}.json`,
      data,
    );
    setSessionFeedback({
      text: `تم تنزيل نسخة الطوارئ المحلية (${data.daily_logs.length} سجل / ${data.pending_outbox.length} معلق).`,
      isError: false,
    });
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const res = await signOut();
      if (res.ok) {
        setConfirmSignOut(false);
        onStatusMessage?.('تم تسجيل الخروج بنجاح ومسح البيانات المحلية.');
      } else {
        onStatusMessage?.(res.errorMessage ?? 'تعذر تسجيل الخروج.');
      }
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="settings-sections-stack">
      {/* Group 1: Identity & Profile */}
      <section
        className="settings-group"
        data-testid="settings-account-section"
        aria-labelledby="account-identity-group"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="account-identity-group" className="settings-group-title">
              الهوية والملف الشخصي
            </h3>
            <p className="settings-group-desc">
              اسم المستخدم الثابت للدخول والاسم الظاهر المعروض في التطبيق.
            </p>
          </div>
          {currentUser && (
            <div className="settings-group-actions">
              {currentUser.is_owner && (
                <span className="rate-pill good">مدير السيرفر</span>
              )}
              <span
                className="target-tag nums"
                data-testid="settings-user-badge"
              >
                <bdi dir="ltr">@{currentUser.username}</bdi>
              </span>
            </div>
          )}
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">اسم المستخدم</span>
              <span className="settings-row-desc">
                معرّف ثابت لتسجيل الدخول واستعادة الحساب ولا يتغير ذاتياً.
              </span>
            </div>
            <div className="settings-row-control">
              <span className="account-username-badge nums">
                <bdi dir="ltr">
                  @{currentUser?.username ?? '—'}
                </bdi>
              </span>
            </div>
          </div>

          <form
            className="settings-row is-vertical"
            data-testid="account-profile-form"
            onSubmit={(e) => {
              void handleSaveProfile(e);
            }}
          >
            <div className="account-profile-row">
              <label className="field-label flex-1 min-w-0">
                <span>الاسم الظاهر (اختياري)</span>
                <input
                  type="text"
                  className="field-input"
                  maxLength={60}
                  data-testid="account-display-name-input"
                  placeholder="مثال: أحمد ياسر"
                  disabled={!isOnline || profileBusy}
                  value={displayNameDraft}
                  onChange={(e) => setDisplayNameDraft(e.target.value)}
                />
              </label>
              <button
                type="submit"
                className="btn btn-live"
                data-testid="account-display-name-save-btn"
                disabled={!isOnline || profileBusy}
                aria-busy={profileBusy}
              >
                {profileBusy ? (
                  <span className="btn-spinner" aria-hidden="true" />
                ) : (
                  <IconCheck size="sm" />
                )}
                <span>{profileBusy ? 'جاري الحفظ...' : 'حفظ الاسم'}</span>
              </button>
            </div>
            {profileFeedback && (
              <div
                className={`status-note ${profileFeedback.isError ? 'is-error' : ''}`}
                data-testid="account-profile-feedback"
                role="status"
              >
                {profileFeedback.text}
              </div>
            )}
          </form>
        </div>
      </section>

      {/* Group 2: Google Account Linking */}
      <section
        className="settings-group"
        data-testid="settings-google-link-section"
        aria-labelledby="account-google-group"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="account-google-group" className="settings-group-title">
              ربط حساب Google
            </h3>
            <p className="settings-group-desc">
              سجّل الدخول بنقرة واحدة عبر Google دون التأثير على بيانات جدولك أو حسابك الحالي.
            </p>
          </div>
          <div className="settings-group-actions">
            <span className={`rate-pill ${googleLinked ? 'good' : 'warn'}`}>
              {googleLinked ? 'مرتبط' : 'غير مرتبط'}
            </span>
          </div>
        </div>

        <div className="settings-group-body">
          {googleFeedback && (
            <div className="settings-row is-vertical">
              <div
                className={`status-note ${googleFeedback.isError ? 'is-error' : ''}`}
                data-testid="google-link-feedback"
                role="status"
              >
                {googleFeedback.text}
              </div>
            </div>
          )}

          {googleLinked ? (
            <div className="settings-row is-vertical">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="settings-row-info">
                  <span className="settings-row-title flex items-center gap-2">
                    <GoogleGlyph />
                    <span>الحساب المرتبط</span>
                  </span>
                  <span className="settings-row-desc">
                    {currentUser?.google_email ? (
                      <bdi dir="ltr">{currentUser.google_email}</bdi>
                    ) : (
                      'حساب Google مرتبط بهذا الحساب.'
                    )}
                  </span>
                </div>
                <div className="settings-row-control">
                  {!confirmUnlinkGoogle && (
                    <button
                      type="button"
                      className="btn"
                      data-testid="google-unlink-btn"
                      disabled={!isOnline || googleBusy || !hasPassword}
                      onClick={() => setConfirmUnlinkGoogle(true)}
                    >
                      فك ربط Google
                    </button>
                  )}
                </div>
              </div>

              {!hasPassword && (
                <div
                  className="notice-bar"
                  data-testid="google-unlink-password-hint"
                  role="note"
                >
                  <span>ضع كلمة مرور لحسابك أولاً قبل فك ربط Google</span>
                </div>
              )}

              {confirmUnlinkGoogle && hasPassword && (
                <div className="confirm-banner flex flex-col gap-2" role="alert">
                  <span>
                    هل تريد فك ربط حساب Google؟ أدخل كلمة مرورك الحالية للتأكيد.
                  </span>
                  <input
                    type="password"
                    className="field-input max-w-xs"
                    dir="ltr"
                    autoComplete="current-password"
                    placeholder="كلمة المرور الحالية"
                    value={unlinkPassword}
                    disabled={googleBusy}
                    onChange={(e) => setUnlinkPassword(e.target.value)}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-danger"
                      data-testid="google-unlink-confirm-btn"
                      disabled={!isOnline || googleBusy || !unlinkPassword}
                      onClick={() => {
                        void handleConfirmUnlinkGoogle();
                      }}
                    >
                      {googleBusy ? 'جاري فك الربط...' : 'تأكيد فك الربط'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={googleBusy}
                      onClick={() => {
                        setConfirmUnlinkGoogle(false);
                        setUnlinkPassword('');
                      }}
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-title flex items-center gap-2">
                  <GoogleGlyph />
                  <span>تسجيل الدخول عبر Google</span>
                </span>
                <span className="settings-row-desc">
                  {googleEnabled
                    ? 'اربط حسابك في Google لتسجيل الدخول السريع من أي جهاز.'
                    : effectiveGoogleConfigLoaded
                      ? 'ربط Google غير مفعّل في إعدادات الخادم حالياً.'
                      : 'جاري التحقق من إعدادات Google...'}
                </span>
              </div>
              <div className="settings-row-control">
                {googleEnabled && (
                  <button
                    type="button"
                    className="btn btn-live"
                    data-testid="google-link-start-btn"
                    disabled={!isOnline || googleBusy}
                    aria-busy={googleBusy}
                    onClick={() => {
                      void handleStartGoogleLink();
                    }}
                  >
                    <GoogleGlyph />
                    <span>
                      {googleBusy ? 'جاري التحويل...' : 'ربط حساب Google'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Group 3: Password (Set or Change) */}
      <section
        className="settings-group"
        aria-labelledby="account-password-group"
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
                  {hasPassword
                    ? 'تغيير كلمة المرور'
                    : 'تعيين كلمة مرور لحسابك'}
                </span>
                <span className="settings-row-desc">
                  {hasPassword
                    ? 'استخدم كلمة مرور قوية لا تقل عن 6 أحرف.'
                    : 'لن يُطلب منك كلمة مرور حالية عند التعيين لأول مرة.'}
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
                  {hasPassword && (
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
                  <label className="field-label">
                    <span>كلمة المرور الجديدة (6 أحرف على الأقل)</span>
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
                    disabled={!isOnline || pwBusy}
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

      {/* Group 4: Sessions & Sign Out */}
      <section
        className="settings-group"
        aria-labelledby="account-sessions-group"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="account-sessions-group" className="settings-group-title">
              الجلسات وتسجيل الخروج
            </h3>
            <p className="settings-group-desc">
              إدارة الجلسات المفتوحة على أجهزتك الأخرى أو الخروج الآمن من هذا المتصفح.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          {sessionFeedback && (
            <div className="settings-row is-vertical">
              <div
                className={`status-note ${sessionFeedback.isError ? 'is-error' : ''}`}
                data-testid="account-session-feedback"
                role="status"
              >
                {sessionFeedback.text}
              </div>
            </div>
          )}

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">
                تسجيل الخروج من كل الأجهزة الأخرى
              </span>
              <span className="settings-row-desc">
                يبطل جميع جلساتك واشتراكات الإشعارات على الأجهزة الأخرى ويبقي هذا الجهاز فقط متصلاً.
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn"
                data-testid="signout-all-devices-btn"
                disabled={!isOnline || signOutAllBusy}
                aria-busy={signOutAllBusy}
                onClick={() => {
                  void handleSignOutAllDevices();
                }}
              >
                <IconLogOut size="sm" />
                <span>
                  {signOutAllBusy
                    ? 'جاري الإنهاء...'
                    : 'تسجيل الخروج من كل الأجهزة الأخرى'}
                </span>
              </button>
            </div>
          </div>

          {isIosA2hsPromptVisible && (
            <div className="settings-row is-vertical">
              <div className="confirm-banner" role="note">
                <strong>{AR_STRINGS.sync.iosAddToHomeTitle}</strong>
                <span>{AR_STRINGS.sync.iosAddToHomeBody}</span>
              </div>
            </div>
          )}

          {syncBadge.activeCount > 0 && (
            <div className="settings-row is-vertical">
              <div
                className="confirm-banner"
                data-testid="signout-unsynced-warning"
                role="alert"
              >
                <div className="flex items-center gap-2">
                  <IconExpiredAlert size="sm" />
                  <span>{AR_STRINGS.settings.signOutUnsyncedWarning}</span>
                </div>
                <div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void handleEmergencyExport();
                    }}
                  >
                    <IconDownload size="sm" />
                    <span>{AR_STRINGS.settings.exportEmergencyButton}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="settings-row is-vertical">
            {confirmSignOut ? (
              <div
                className="confirm-banner"
                data-testid="signout-confirm-banner"
                role="alert"
              >
                <span>
                  هل تريد تأكيد تسجيل الخروج؟ سيتم إنهاء الجلسة ومسح البيانات المخزنة محلياً على هذا المتصفح.
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-danger"
                    data-testid="signout-confirm-btn"
                    disabled={signingOut}
                    onClick={() => {
                      void handleSignOut();
                    }}
                  >
                    <IconLogOut size="sm" />
                    <span>
                      {signingOut
                        ? 'جاري تسجيل الخروج...'
                        : 'تأكيد تسجيل الخروج'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={signingOut}
                    onClick={() => setConfirmSignOut(false)}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="settings-row-info">
                  <span className="settings-row-title">
                    تسجيل الخروج من هذا الجهاز
                  </span>
                  <span className="settings-row-desc">
                    تسجيل الخروج يمسح البيانات المخزنة محلياً على هذا المتصفح بعد إنهاء الجلسة.
                  </span>
                </div>

                <button
                  type="button"
                  className="btn btn-danger"
                  data-testid="signout-btn"
                  disabled={signingOut}
                  onClick={() => setConfirmSignOut(true)}
                >
                  <IconLogOut size="sm" />
                  <span>{AR_STRINGS.settings.signOutButton}</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
