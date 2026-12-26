'use client';

import React, { useRef, useState } from 'react';
import {
  computeAgeFromBirthYear,
  UserProfilePatchSchema,
  type AuthUser,
  type UserGender,
  type UserProfilePatchInput,
} from '@/domain';
import type { CrudResponse } from '../../store/mohasba-provider';
import { IconChevronRight } from '../icons';
import {
  combinePhoneE164,
  PhoneLtrInput,
  splitPhoneE164,
} from '../shared/phone-ltr-input';

interface OnboardingStep3ProfileProps {
  user: AuthUser | null;
  isOnline: boolean;
  busy: boolean;
  onBack: () => void;
  onSaveProfile?: (
    patch: UserProfilePatchInput,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onProfileSessionDismissed?: () => void;
  onProfileWarning?: (msg: string) => void;
  onProceedToFinish: () => Promise<boolean | void>;
}

export function OnboardingStep3Profile({
  user,
  isOnline,
  busy,
  onBack,
  onSaveProfile,
  onProfileSessionDismissed,
  onProfileWarning,
  onProceedToFinish,
}: OnboardingStep3ProfileProps) {
  const initialPhone = splitPhoneE164(user?.whatsapp_phone ?? null);
  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  const [birthYear, setBirthYear] = useState(
    user?.birth_year ? String(user.birth_year) : '',
  );
  const [gender, setGender] = useState<UserGender | ''>(user?.gender ?? '');
  const [telegramHandle, setTelegramHandle] = useState(
    user?.telegram_handle ?? '',
  );
  const [waCountry, setWaCountry] = useState(initialPhone.countryCode);
  const [waLocal, setWaLocal] = useState(initialPhone.localNumber);
  const [savingProfile, setSavingProfile] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Prevents duplicate profile PATCH if workspace init fails and user retries; resets on any edit
  const profileSavedRef = useRef(false);

  const isSubmitting = busy || savingProfile;

  const markDirty = () => {
    profileSavedRef.current = false;
    setErrorText(null);
  };

  const parsedBirthYear = birthYear.trim() ? Number(birthYear.trim()) : null;
  const computedAge =
    parsedBirthYear && Number.isInteger(parsedBirthYear)
      ? computeAgeFromBirthYear(parsedBirthYear)
      : null;

  const handleSaveAndFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorText(null);

    const waCombined = combinePhoneE164(waCountry, waLocal);
    const candidate: UserProfilePatchInput = {
      display_name: displayName.trim() || null,
      birth_year: birthYear.trim() ? Number(birthYear.trim()) : null,
      gender: gender || null,
      telegram_handle: telegramHandle.trim() || null,
      whatsapp_phone: waCombined,
      mark_onboarding_completed: true,
    };

    const parsed = UserProfilePatchSchema.safeParse(candidate);
    if (!parsed.success) {
      setErrorText(
        parsed.error.issues[0]?.message ??
          'تأكد من صحة البيانات المُدخلة (سنة الميلاد أو معرّف تيليجرام أو رقم واتساب).',
      );
      return;
    }

    setSavingProfile(true);
    let pendingDismiss = false;
    let pendingWarning: string | null = null;
    try {
      if (onSaveProfile && !profileSavedRef.current) {
        if (!isOnline) {
          pendingDismiss = true;
          pendingWarning =
            'تم بدء جدولك — لم يتم حفظ بيانات الملف الشخصي لعدم توفر اتصال ويمكنك استكمالها لاحقاً من الإعدادات.';
        } else {
          const res = await onSaveProfile(parsed.data);
          if (res.ok) {
            profileSavedRef.current = true;
          } else if (
            res.errorCode === 'VALIDATION_ERROR' ||
            res.errorCode === 'INVALID_INPUT' ||
            res.errorCode === 'BAD_REQUEST'
          ) {
            setErrorText(
              res.errorMessage ?? 'تأكد من صحة البيانات المدخلة وحاول مجدداً.',
            );
            return;
          } else {
            pendingDismiss = true;
            pendingWarning =
              'تم إعداد جدولك، لكن تعذر حفظ بيانات الملف الشخصي حالياً — يمكنك إضافتها لاحقاً من صفحة الحساب.';
          }
        }
      }
      const initOk = await onProceedToFinish();
      if (initOk !== false) {
        if (pendingDismiss) onProfileSessionDismissed?.();
        if (pendingWarning) onProfileWarning?.(pendingWarning);
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSkipAndFinish = async () => {
    if (isSubmitting) return;
    setErrorText(null);
    setSavingProfile(true);
    let pendingDismiss = false;
    try {
      if (onSaveProfile && isOnline && !profileSavedRef.current) {
        const res = await onSaveProfile({ mark_onboarding_completed: true });
        if (res.ok) {
          profileSavedRef.current = true;
        } else {
          pendingDismiss = true;
        }
      } else {
        pendingDismiss = true;
      }
      const initOk = await onProceedToFinish();
      if (initOk !== false && pendingDismiss) {
        onProfileSessionDismissed?.();
      }
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        void handleSaveAndFinish(e);
      }}
      className="flex flex-col gap-4 max-w-[560px] mx-auto w-full"
      data-testid="onboarding-step3-profile"
      noValidate
    >
      <div className="p-3 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-xs text-[var(--ink-secondary)] leading-relaxed">
        جميع هذه البيانات <strong>اختيارية تماماً</strong> ولا تظهر لأي مستخدم
        آخر. تُساعد فقط في تخصيص اسمك في التقارير وتسهيل تواصل المطوّر معك عند
        إرسال بلاغ أو اقتراح، ويمكنك تعديلها أو حذفها في أي وقت من صفحة الحساب.
      </div>

      <label className="field-label">
        <span>الاسم المعروض</span>
        <input
          type="text"
          className="field-input min-h-[44px]"
          maxLength={40}
          placeholder="مثال: أحمد"
          data-testid="onboarding-step3-display-name"
          value={displayName}
          disabled={isSubmitting}
          onChange={(e) => {
            markDirty();
            setDisplayName(e.target.value);
          }}
        />
      </label>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="field-label">
          <span>
            سنة الميلاد
            {computedAge !== null ? ` (العمر: ${computedAge} سنة)` : ''}
          </span>
          <input
            type="number"
            inputMode="numeric"
            dir="ltr"
            min={1930}
            max={new Date().getFullYear() - 7}
            className="field-input nums min-h-[44px]"
            placeholder="2000"
            value={birthYear}
            disabled={isSubmitting}
            onChange={(e) => {
              markDirty();
              setBirthYear(e.target.value);
            }}
          />
        </label>

        <label className="field-label">
          <span>الجنس</span>
          <select
            className="field-select min-h-[44px]"
            value={gender}
            disabled={isSubmitting}
            onChange={(e) => {
              markDirty();
              setGender(e.target.value as UserGender | '');
            }}
          >
            <option value="">غير محدد</option>
            <option value="male">ذكر</option>
            <option value="female">أنثى</option>
          </select>
        </label>
      </div>

      <label className="field-label">
        <span>حساب تيليجرام (اختياري)</span>
        <input
          type="text"
          dir="ltr"
          className="field-input nums min-h-[44px]"
          placeholder="@username"
          maxLength={33}
          value={telegramHandle}
          disabled={isSubmitting}
          onChange={(e) => {
            markDirty();
            setTelegramHandle(e.target.value);
          }}
        />
      </label>

      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-[var(--ink-secondary)]">
          رقم واتساب (اختياري)
        </span>
        <PhoneLtrInput
          countryCode={waCountry}
          localNumber={waLocal}
          disabled={isSubmitting}
          testIdPrefix="onboarding-step3-whatsapp"
          onCountryCodeChange={(v) => {
            markDirty();
            setWaCountry(v);
          }}
          onLocalNumberChange={(v) => {
            markDirty();
            setWaLocal(v);
          }}
        />
      </div>

      {errorText && (
        <div className="status-note is-error" role="alert">
          {errorText}
        </div>
      )}

      <div className="onboarding-footer pt-3 border-t border-[var(--border-hairline)]">
        <button
          type="submit"
          className="btn btn-live min-h-[44px]"
          data-testid="onboarding-step3-save-btn"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
        >
          {isSubmitting ? 'جاري التهيئة...' : 'حفظ وبدء التطبيق'}
        </button>

        <button
          type="button"
          className="btn min-h-[44px]"
          data-testid="onboarding-step3-skip-btn"
          disabled={isSubmitting}
          onClick={() => {
            void handleSkipAndFinish();
          }}
        >
          تخطي والبدء الآن
        </button>

        <button
          type="button"
          className="btn min-h-[44px]"
          data-testid="onboarding-step3-back-btn"
          disabled={isSubmitting}
          onClick={onBack}
        >
          <IconChevronRight size="sm" />
          <span>رجوع</span>
        </button>
      </div>
    </form>
  );
}
