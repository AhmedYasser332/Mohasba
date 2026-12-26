'use client';

import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  computeAgeFromBirthYear,
  UserProfilePatchSchema,
  type AuthUser,
  type UserGender,
  type UserProfilePatchInput,
} from '@/domain';
import { useModalBodyLock } from '../../hooks/use-modal-body-lock';
import type { CrudResponse } from '../../store/mohasba-provider';
import {
  combinePhoneE164,
  PhoneLtrInput,
  splitPhoneE164,
} from '../shared/phone-ltr-input';

interface ProfileOnboardingModalProps {
  open: boolean;
  user: AuthUser;
  isOnline: boolean;
  onSaveProfile: (
    patch: UserProfilePatchInput,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  onSessionDismiss?: () => void;
}

export function ProfileOnboardingModal({
  open,
  user,
  isOnline,
  onSaveProfile,
  onSessionDismiss,
}: ProfileOnboardingModalProps) {
  const initialPhone = splitPhoneE164(user.whatsapp_phone);
  const [displayName, setDisplayName] = useState(user.display_name ?? '');
  const [birthYear, setBirthYear] = useState(
    user.birth_year ? String(user.birth_year) : '',
  );
  const [gender, setGender] = useState<UserGender | ''>(user.gender ?? '');
  const [telegramHandle, setTelegramHandle] = useState(
    user.telegram_handle ?? '',
  );
  const [waCountry, setWaCountry] = useState(initialPhone.countryCode);
  const [waLocal, setWaLocal] = useState(initialPhone.localNumber);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useModalBodyLock(open);

  if (!open) return null;

  const parsedBirthYear = birthYear.trim() ? Number(birthYear.trim()) : null;
  const computedAge =
    parsedBirthYear && Number.isInteger(parsedBirthYear)
      ? computeAgeFromBirthYear(parsedBirthYear)
      : null;

  const handleSkip = async () => {
    if (busy) return;
    if (!isOnline) {
      onSessionDismiss?.();
      return;
    }
    setBusy(true);
    setErrorText(null);
    try {
      const res = await onSaveProfile({ mark_onboarding_completed: true });
      if (!res.ok) {
        setErrorText(res.errorMessage ?? 'تعذر حفظ الخطوة الآن — حاول مرة أخرى.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !isOnline) return;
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

    setBusy(true);
    try {
      const res = await onSaveProfile(parsed.data);
      if (!res.ok) {
        setErrorText(res.errorMessage ?? 'تعذر حفظ الملف الشخصي.');
      }
    } finally {
      setBusy(false);
    }
  };

  const modalNode = (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal-card w-full max-w-[480px] max-h-[90dvh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-onboarding-title"
        data-testid="profile-onboarding-modal"
      >
        <div className="panel-header">
          <h2 id="profile-onboarding-title" className="panel-title m-0">
            استكمال الملف الشخصي (اختياري)
          </h2>
        </div>

        <form
          onSubmit={(e) => {
            void handleSave(e);
          }}
          className="p-4 flex flex-col gap-3"
          noValidate
        >
          <p className="text-xs text-[var(--ink-secondary)] leading-relaxed m-0">
            جميع الحقول التالية اختيارية تماماً ويمكنك تعديلها أو مسحها في أي وقت
            من الإعدادات. لا تظهر لأي مستخدم آخر، وتُستخدم فقط لتسهيل تواصل
            المطوّر معك عند إرسال بلاغ أو اقتراح.
          </p>

          <label className="field-label">
            <span>الاسم الظاهر</span>
            <input
              type="text"
              className="field-input min-h-[44px]"
              maxLength={60}
              placeholder="مثال: أحمد ياسر"
              disabled={busy || !isOnline}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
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
                min={1920}
                max={new Date().getUTCFullYear() - 5}
                className="field-input nums min-h-[44px]"
                placeholder="1998"
                disabled={busy || !isOnline}
                value={birthYear}
                onChange={(e) => setBirthYear(e.target.value)}
              />
            </label>

            <label className="field-label">
              <span>الجنس</span>
              <select
                className="field-select min-h-[44px]"
                disabled={busy || !isOnline}
                value={gender}
                onChange={(e) => setGender(e.target.value as UserGender | '')}
              >
                <option value="">غير محدد</option>
                <option value="male">ذكر</option>
                <option value="female">أنثى</option>
              </select>
            </label>
          </div>

          <label className="field-label">
            <span>حساب تيليجرام (للتواصل عند البلاغات)</span>
            <input
              type="text"
              dir="ltr"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="field-input nums min-h-[44px]"
              placeholder="@username"
              maxLength={33}
              disabled={busy || !isOnline}
              value={telegramHandle}
              onChange={(e) => setTelegramHandle(e.target.value)}
            />
          </label>

          <div className="field-label">
            <span>رقم واتساب (اختياري)</span>
            <PhoneLtrInput
              countryCode={waCountry}
              localNumber={waLocal}
              disabled={busy || !isOnline}
              testIdPrefix="onboarding-whatsapp"
              onCountryCodeChange={setWaCountry}
              onLocalNumberChange={setWaLocal}
            />
          </div>

          {errorText && (
            <div className="status-note is-error" role="alert">
              {errorText}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
            <button
              type="button"
              className="btn min-h-[44px]"
              data-testid="profile-onboarding-skip-btn"
              disabled={busy || (!isOnline && !onSessionDismiss)}
              onClick={() => {
                void handleSkip();
              }}
            >
              تخطي الآن
            </button>
            <button
              type="submit"
              className="btn btn-live min-h-[44px]"
              data-testid="profile-onboarding-save-btn"
              disabled={busy || !isOnline}
              aria-busy={busy}
            >
              {busy ? 'جاري الحفظ...' : 'حفظ والمتابعة'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );

  return typeof document !== 'undefined'
    ? createPortal(modalNode, document.body)
    : modalNode;
}
