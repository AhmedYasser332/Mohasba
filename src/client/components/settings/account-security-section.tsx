'use client';

import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import { AR_STRINGS, DisplayNameSchema, NewPasswordSchema } from '@/domain';
import { apiFetchJson } from '../../api/http-client';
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
    case 'google_reauth_mismatch':
      return 'حساب Google المختار لا يطابق الحساب المرتبط بهذا الحساب.';
    default:
      return 'تعذر إتمام التحقق عبر Google — حاول مرة أخرى.';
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
    deleteOwnAccount,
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
  const [confirmSignOutAll, setConfirmSignOutAll] = useState(false);
  const [sessionFeedback, setSessionFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const [recoveryRemainingCount, setRecoveryRemainingCount] = useState<
    number | null
  >(null);
  const [googleReauthActive, setGoogleReauthActive] = useState(false);
  const [reauthBusy, setReauthBusy] = useState(false);
  const [regenPassword, setRegenPassword] = useState('');
  const [regenBusy, setRegenBusy] = useState(false);
  const [generatedCodes, setGeneratedCodes] = useState<string[] | null>(null);
  const [recoveryFeedback, setRecoveryFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const [confirmLinkGoogle, setConfirmLinkGoogle] = useState(false);
  const [linkPassword, setLinkPassword] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmUsername, setDeleteConfirmUsername] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      if (
        !url.searchParams.has('google_linked') &&
        !url.searchParams.has('google_reauth') &&
        !url.searchParams.has('google_error')
      ) {
        return;
      }
      url.searchParams.delete('google_linked');
      url.searchParams.delete('google_reauth');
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

  const currentUserId = currentUser?.id ?? null;

  useEffect(() => {
    if (!isOnline || !currentUserId) return;
    let cancelled = false;
    void apiFetchJson<{
      ok: true;
      remaining_count: number;
      google_reauth_active?: boolean;
    }>('/api/auth/recovery-codes', { method: 'GET' }).then((res) => {
      if (cancelled || !res.ok || !res.data) return;
      setRecoveryRemainingCount(res.data.remaining_count);
      setGoogleReauthActive(Boolean(res.data.google_reauth_active));
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, isOnline]);

  const effectiveGoogleConfigLoaded = !isOnline || googleConfigLoaded;
  const hasPassword = currentUser?.has_password !== false;
  const googleLinked = Boolean(currentUser?.google_linked);
  const needsGoogleReauth = !hasPassword && googleLinked && !googleReauthActive;
  const canSkipCurrentPassword = !hasPassword && googleLinked && googleReauthActive;

  const handleStartGoogleReauth = async () => {
    if (!isOnline || reauthBusy) return;
    setReauthBusy(true);
    setGoogleFeedback(null);
    try {
      const res = await apiFetchJson<{ authorize_url: string }>(
        '/api/auth/google/reauth-start',
        { method: 'POST' },
      );
      if (res.ok && res.data?.authorize_url) {
        window.location.assign(res.data.authorize_url);
        return;
      }
      setGoogleFeedback({
        text:
          (!res.ok ? res.errorMessage : undefined) ??
          'تعذر بدء تأكيد الهوية عبر Google.',
        isError: true,
      });
      setReauthBusy(false);
    } catch {
      setGoogleFeedback({
        text: 'تعذر الاتصال بالخادم لتأكيد الهوية عبر Google.',
        isError: true,
      });
      setReauthBusy(false);
    }
  };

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

  const handleStartGoogleLink = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!isOnline || googleBusy) return;
    if (!linkPassword) {
      setGoogleFeedback({
        text: 'أدخل كلمة المرور الحالية لتأكيد ربط حساب Google.',
        isError: true,
      });
      return;
    }
    setGoogleBusy(true);
    setGoogleFeedback(null);
    try {
      const res = await startGoogleLink(linkPassword);
      if (res.ok && res.data?.authorize_url) {
        setLinkPassword('');
        setConfirmLinkGoogle(false);
        window.location.assign(res.data.authorize_url);
        return;
      }
      if (res.errorCode === 'INVALID_CURRENT_PASSWORD') {
        setGoogleFeedback({
          text: 'كلمة المرور الحالية غير صحيحة.',
          isError: true,
        });
      } else if (res.errorCode === 'RATE_LIMITED') {
        setGoogleFeedback({
          text: res.retryAfterSec
            ? `محاولات متكررة — انتظر ${res.retryAfterSec} ثانية.`
            : 'محاولات متكررة — انتظر قليلاً قبل المحاولة مجدداً.',
          isError: true,
        });
      } else {
        setGoogleFeedback({
          text: res.errorMessage ?? 'تعذر بدء ربط حساب Google.',
          isError: true,
        });
      }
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

    if (needsGoogleReauth) {
      setPwFeedback({
        text: 'أكّد هويتك عبر Google أولاً قبل تعيين كلمة مرور جديدة.',
        isError: true,
      });
      return;
    }
    if (!canSkipCurrentPassword && !currentPassword) {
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
        canSkipCurrentPassword ? null : currentPassword,
        newPassword,
      );
      if (res.ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
        setGoogleReauthActive(false);
        const msg = hasPassword
          ? 'تم تحديث كلمة المرور بنجاح وإنهاء جميع الجلسات على الأجهزة الأخرى.'
          : 'تم تعيين كلمة المرور لحسابك بنجاح؛ يمكنك الآن الدخول بها أو فك ربط Google عند الحاجة.';
        setPwFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else if (res.errorCode === 'GOOGLE_REAUTH_REQUIRED') {
        setGoogleReauthActive(false);
        setPwFeedback({
          text: 'يلزم تأكيد هويتك عبر Google أولاً (صلاحية التحقق 10 دقائق).',
          isError: true,
        });
      } else if (res.errorCode === 'CURRENT_PASSWORD_REQUIRED') {
        setGoogleReauthActive(false);
        setPwFeedback({
          text: 'انتهت صلاحية تحقق Google السريع — أدخل كلمة المرور الحالية للمتابعة.',
          isError: true,
        });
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
          setGoogleReauthActive(false);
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

  const handleDeleteOwnAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || deleteBusy || currentUser?.is_owner) return;
    setDeleteFeedback(null);
    if (needsGoogleReauth) {
      setDeleteFeedback({
        text: 'أكّد هويتك عبر Google أولاً قبل حذف حسابك نهائياً.',
        isError: true,
      });
      return;
    }
    const requiresPassword = hasPassword;
    if (requiresPassword && !deletePassword) {
      setDeleteFeedback({
        text: 'أدخل كلمة المرور الحالية لتأكيد حذف الحساب نهائياً.',
        isError: true,
      });
      return;
    }
    if (!requiresPassword && deleteConfirmUsername.trim().toLowerCase() !== (currentUser?.username ?? '').toLowerCase()) {
      setDeleteFeedback({
        text: `اكتب اسم المستخدم (${currentUser?.username ?? ''}) بالضبط للتأكيد.`,
        isError: true,
      });
      return;
    }
    setDeleteBusy(true);
    try {
      const res = await deleteOwnAccount(
        requiresPassword
          ? { current_password: deletePassword }
          : { confirm_username: deleteConfirmUsername.trim() },
      );
      if (res.ok) {
        onStatusMessage?.('تم حذف حسابك وجميع بياناتك نهائياً.');
      } else {
        if (
          res.errorCode === 'CURRENT_PASSWORD_REQUIRED' ||
          res.errorCode === 'GOOGLE_REAUTH_REQUIRED'
        ) {
          setGoogleReauthActive(false);
        }
        setDeleteFeedback({
          text:
            res.errorCode === 'GOOGLE_REAUTH_REQUIRED'
              ? 'يلزم تأكيد هويتك عبر Google أولاً قبل حذف الحساب نهائياً.'
              : res.errorCode === 'CURRENT_PASSWORD_REQUIRED'
                ? 'انتهت صلاحية تحقق Google السريع — أدخل كلمة المرور الحالية لتأكيد الحذف.'
                : res.errorCode === 'INVALID_CURRENT_PASSWORD'
                  ? 'كلمة المرور الحالية غير صحيحة.'
                  : res.errorCode === 'OWNER_CANNOT_SELF_DELETE'
                    ? 'لا يمكن حذف حساب مدير السيرفر ذاتياً.'
                    : (res.errorMessage ?? 'تعذر حذف الحساب.'),
          isError: true,
        });
      }
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSignOutAllDevices = async () => {
    if (!isOnline || signOutAllBusy) return;
    setSignOutAllBusy(true);
    setSessionFeedback(null);
    try {
      const res = await signOutAllDevices();
      if (res.ok) {
        setConfirmSignOutAll(false);
        setGoogleReauthActive(false);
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
            <div className="settings-row is-vertical">
              <div className="flex flex-wrap items-center justify-between gap-3">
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
                  {googleEnabled && !confirmLinkGoogle && (
                    <button
                      type="button"
                      className="btn btn-live"
                      data-testid="google-link-start-btn"
                      disabled={!isOnline || googleBusy}
                      aria-busy={googleBusy}
                      onClick={() => {
                        setGoogleFeedback(null);
                        setConfirmLinkGoogle(true);
                      }}
                    >
                      <GoogleGlyph />
                      <span>ربط حساب Google</span>
                    </button>
                  )}
                </div>
              </div>

              {googleEnabled && confirmLinkGoogle && (
                <form
                  className="confirm-banner flex flex-col gap-2"
                  data-testid="google-link-confirm-form"
                  onSubmit={(e) => {
                    void handleStartGoogleLink(e);
                  }}
                >
                  <span>
                    أدخل كلمة مرورك الحالية لتأكيد هويتك قبل التحويل لربط حساب Google.
                  </span>
                  <input
                    type="password"
                    className="field-input max-w-xs"
                    dir="ltr"
                    autoComplete="current-password"
                    data-testid="google-link-password-input"
                    placeholder="كلمة المرور الحالية"
                    value={linkPassword}
                    disabled={googleBusy}
                    onChange={(e) => setLinkPassword(e.target.value)}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="submit"
                      className="btn btn-live"
                      data-testid="google-link-confirm-btn"
                      disabled={!isOnline || googleBusy || !linkPassword}
                      aria-busy={googleBusy}
                    >
                      <GoogleGlyph />
                      <span>
                        {googleBusy ? 'جاري التحويل...' : 'تأكيد والمتابعة إلى Google'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={googleBusy}
                      onClick={() => {
                        setConfirmLinkGoogle(false);
                        setLinkPassword('');
                        setGoogleFeedback(null);
                      }}
                    >
                      إلغاء
                    </button>
                  </div>
                </form>
              )}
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
                    : 'يتطلب تأكيد هويتك عبر Google أولاً لحماية حسابك قبل تعيين كلمة المرور.'}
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
                  {needsGoogleReauth && (
                    <div className="confirm-banner col-span-full flex flex-col gap-2">
                      <span>
                        لحماية حسابك المسجّل بـ Google فقط، أكّد هويتك عبر Google أولاً (صالح لمدة 10 دقائق).
                      </span>
                      <div>
                        <button
                          type="button"
                          className="btn btn-live"
                          data-testid="google-reauth-password-btn"
                          disabled={!isOnline || reauthBusy}
                          onClick={() => {
                            void handleStartGoogleReauth();
                          }}
                        >
                          <GoogleGlyph />
                          <span>
                            {reauthBusy
                              ? 'جاري التحويل لـ Google...'
                              : 'تأكيد الهوية عبر Google'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                  {!needsGoogleReauth && !canSkipCurrentPassword && (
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
                  {canSkipCurrentPassword && (
                    <div className="notice-bar col-span-full">
                      <span>
                        تم التحقق مؤخراً عبر Google — يمكنك تعيين كلمة مرور جديدة
                        مباشرة.
                      </span>
                    </div>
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
                    disabled={!isOnline || pwBusy || needsGoogleReauth}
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

          <div className="settings-row is-vertical">
            {confirmSignOutAll ? (
              <div className="confirm-banner" role="alert">
                <span>
                  سيتم إنهاء جميع الجلسات واشتراكات الإشعارات على الأجهزة الأخرى
                  مع إبقاء هذا الجهاز فقط متصلاً. هل تريد المتابعة؟
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="btn btn-live"
                    data-testid="signout-all-devices-confirm-btn"
                    disabled={!isOnline || signOutAllBusy}
                    onClick={() => {
                      void handleSignOutAllDevices();
                    }}
                  >
                    {signOutAllBusy ? 'جاري الإنهاء...' : 'تأكيد إنهاء الجلسات الأخرى'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={signOutAllBusy}
                    onClick={() => setConfirmSignOutAll(false)}
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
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
                    onClick={() => setConfirmSignOutAll(true)}
                  >
                    <IconLogOut size="sm" />
                    <span>تسجيل الخروج من كل الأجهزة الأخرى</span>
                  </button>
                </div>
              </div>
            )}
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

      {/* Group 5: One-Time Recovery Codes (M-08 Q1) */}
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
              <div className="confirm-banner flex flex-col gap-2">
                <span>
                  لحماية حسابك المسجّل بـ Google فقط، أكّد هويتك عبر Google أولاً قبل إنشاء أو تجديد أكواد الاسترداد.
                </span>
                <div>
                  <button
                    type="button"
                    className="btn btn-live"
                    data-testid="google-reauth-recovery-btn"
                    disabled={!isOnline || reauthBusy}
                    onClick={() => {
                      void handleStartGoogleReauth();
                    }}
                  >
                    <GoogleGlyph />
                    <span>
                      {reauthBusy
                        ? 'جاري التحويل لـ Google...'
                        : 'تأكيد الهوية عبر Google'}
                    </span>
                  </button>
                </div>
              </div>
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

      {/* Group 6: Self-Service Account Deletion & Legal Links (M-08 Q2, Q3) */}
      <section
        className="settings-group"
        aria-labelledby="account-delete-group"
        data-testid="settings-delete-account-section"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="account-delete-group" className="settings-group-title">
              حذف الحساب نهائياً
            </h3>
            <p className="settings-group-desc">
              حذف حسابك يزيل جميع فتراتك وأعمالك وسجلاتك اليومية نهائياً ولا
              يمكن التراجع عنه.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="settings-row is-vertical is-danger">
            {currentUser?.is_owner ? (
              <span className="panel-meta">
                حساب مدير السيرفر محمي من الحذف الذاتي للحفاظ على إدارة الخادم.
              </span>
            ) : !deleteOpen ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="settings-row-desc">
                  ننصح بتنزيل نسخة احتياطية JSON قبل حذف الحساب.
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void handleEmergencyExport();
                    }}
                  >
                    <IconDownload size="sm" />
                    <span>تنزيل نسخة احتياطية JSON أولاً</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    data-testid="delete-account-open-btn"
                    disabled={!isOnline}
                    onClick={() => {
                      setDeleteOpen(true);
                      setDeleteFeedback(null);
                    }}
                  >
                    حذف حسابي نهائياً
                  </button>
                </div>
              </div>
            ) : (
              <form
                className="flex flex-col gap-3"
                data-testid="delete-account-form"
                onSubmit={(e) => {
                  void handleDeleteOwnAccount(e);
                }}
              >
                <p className="m-0 text-sm font-semibold">
                  تأكيد الحذف النهائي لحساب{' '}
                  <bdi dir="ltr">@{currentUser?.username}</bdi>
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void handleEmergencyExport();
                    }}
                  >
                    <IconDownload size="sm" />
                    <span>تنزيل نسخة احتياطية JSON أولاً</span>
                  </button>
                </div>
                {needsGoogleReauth ? (
                  <div className="confirm-banner flex flex-col gap-2">
                    <span>
                      لحماية حسابك من الحذف غير المقصود، أكّد هويتك عبر Google أولاً ثم اكتب اسم المستخدم للتأكيد النهائي.
                    </span>
                    <div>
                      <button
                        type="button"
                        className="btn btn-live"
                        data-testid="google-reauth-delete-btn"
                        disabled={!isOnline || reauthBusy}
                        onClick={() => {
                          void handleStartGoogleReauth();
                        }}
                      >
                        <GoogleGlyph />
                        <span>
                          {reauthBusy
                            ? 'جاري التحويل لـ Google...'
                            : 'تأكيد الهوية عبر Google'}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : hasPassword ? (
                  <label className="field-label max-w-sm">
                    <span>أدخل كلمة المرور الحالية للتأكيد</span>
                    <input
                      type="password"
                      className="field-input"
                      autoComplete="current-password"
                      data-testid="delete-account-password-input"
                      disabled={deleteBusy}
                      value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)}
                    />
                  </label>
                ) : (
                  <label className="field-label max-w-sm">
                    <span>
                      اكتب اسم المستخدم{' '}
                      <bdi dir="ltr">({currentUser?.username})</bdi> للتأكيد
                    </span>
                    <input
                      type="text"
                      dir="ltr"
                      className="field-input nums"
                      data-testid="delete-account-username-input"
                      disabled={deleteBusy}
                      value={deleteConfirmUsername}
                      onChange={(e) => setDeleteConfirmUsername(e.target.value)}
                    />
                  </label>
                )}

                {deleteFeedback && (
                  <div className="status-note is-error" role="alert">
                    {deleteFeedback.text}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    className="btn btn-danger"
                    data-testid="delete-account-confirm-btn"
                    disabled={!isOnline || deleteBusy || needsGoogleReauth}
                  >
                    {deleteBusy ? 'جاري الحذف النهائي...' : 'تأكيد حذف حسابي نهائياً'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={deleteBusy}
                    onClick={() => {
                      setDeleteOpen(false);
                      setDeletePassword('');
                      setDeleteConfirmUsername('');
                      setDeleteFeedback(null);
                    }}
                  >
                    إلغاء
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">الخصوصية وشروط الاستخدام</span>
              <span className="settings-row-desc">
                اطّلع على سياسة حفظ البيانات وشروط استخدام جدول المحاسبة.
              </span>
            </div>
            <div className="settings-row-control">
              <Link href="/privacy" className="btn">
                سياسة الخصوصية
              </Link>
              <Link href="/terms" className="btn">
                شروط الاستخدام
              </Link>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
