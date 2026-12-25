'use client';

import React, { useState } from 'react';
import {
  computeAgeFromBirthYear,
  UserProfilePatchSchema,
  type UserGender,
  type UserProfilePatchInput,
} from '@/domain';
import { useMohasba } from '../../../store/mohasba-provider';
import { IconCheck } from '../../icons';
import {
  combinePhoneE164,
  PhoneLtrInput,
  splitPhoneE164,
} from '../../shared/phone-ltr-input';
import type { FeedbackMessage } from './google-shared';

interface ProfileIdentityCardProps {
  onStatusMessage?: (msg: string) => void;
}

export function ProfileIdentityCard({
  onStatusMessage,
}: ProfileIdentityCardProps) {
  const { currentUser, isOnline, updateProfile } = useMohasba();

  const userSyncKey = [
    currentUser?.id ?? '',
    currentUser?.display_name ?? '',
    currentUser?.birth_year ?? '',
    currentUser?.gender ?? '',
    currentUser?.telegram_handle ?? '',
    currentUser?.whatsapp_phone ?? '',
  ].join('|');

  const initialPhone = splitPhoneE164(currentUser?.whatsapp_phone);
  const [lastUserKey, setLastUserKey] = useState<string>(userSyncKey);
  const [displayNameDraft, setDisplayNameDraft] = useState<string>(
    () => currentUser?.display_name ?? '',
  );
  const [birthYearDraft, setBirthYearDraft] = useState<string>(() =>
    currentUser?.birth_year ? String(currentUser.birth_year) : '',
  );
  const [genderDraft, setGenderDraft] = useState<UserGender | ''>(
    () => currentUser?.gender ?? '',
  );
  const [telegramDraft, setTelegramDraft] = useState<string>(
    () => currentUser?.telegram_handle ?? '',
  );
  const [waCountry, setWaCountry] = useState<string>(initialPhone.countryCode);
  const [waLocal, setWaLocal] = useState<string>(initialPhone.localNumber);

  if (userSyncKey !== lastUserKey) {
    const nextPhone = splitPhoneE164(currentUser?.whatsapp_phone);
    setLastUserKey(userSyncKey);
    setDisplayNameDraft(currentUser?.display_name ?? '');
    setBirthYearDraft(
      currentUser?.birth_year ? String(currentUser.birth_year) : '',
    );
    setGenderDraft(currentUser?.gender ?? '');
    setTelegramDraft(currentUser?.telegram_handle ?? '');
    setWaCountry(nextPhone.countryCode);
    setWaLocal(nextPhone.localNumber);
  }

  const [profileBusy, setProfileBusy] = useState(false);
  const [profileFeedback, setProfileFeedback] =
    useState<FeedbackMessage | null>(null);

  const parsedBirthYear = birthYearDraft.trim()
    ? Number(birthYearDraft.trim())
    : null;
  const computedAge =
    parsedBirthYear && Number.isInteger(parsedBirthYear)
      ? computeAgeFromBirthYear(parsedBirthYear)
      : null;

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || profileBusy) return;
    setProfileFeedback(null);

    const candidate: UserProfilePatchInput = {
      display_name: displayNameDraft.trim() || null,
      birth_year: birthYearDraft.trim() ? Number(birthYearDraft.trim()) : null,
      gender: genderDraft || null,
      telegram_handle: telegramDraft.trim() || null,
      whatsapp_phone: combinePhoneE164(waCountry, waLocal),
    };
    const parsed = UserProfilePatchSchema.safeParse(candidate);
    if (!parsed.success) {
      setProfileFeedback({
        text:
          parsed.error.issues[0]?.message ??
          'تأكد من صحة بيانات الملف الشخصي المُدخلة.',
        isError: true,
      });
      return;
    }

    setProfileBusy(true);
    try {
      const res = await updateProfile(parsed.data);
      if (res.ok) {
        const msg = 'تم حفظ بيانات الملف الشخصي بنجاح.';
        setProfileFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else {
        setProfileFeedback({
          text: res.errorMessage ?? 'تعذر تحديث الملف الشخصي.',
          isError: true,
        });
      }
    } finally {
      setProfileBusy(false);
    }
  };

  return (
    <section
      className="settings-group"
      data-testid="settings-account-section"
      data-setting-id="account-display-name"
      aria-labelledby="account-identity-group"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="account-identity-group" className="settings-group-title">
            الهوية والملف الشخصي
          </h3>
          <p className="settings-group-desc">
            بيانات اختيارية خاصة بك لا تظهر لأي مستخدم آخر، وتساعد المطوّر في
            التواصل معك عند البلاغات.
          </p>
        </div>
        {currentUser && (
          <div className="settings-group-actions">
            {currentUser.is_owner && (
              <span className="rate-pill good">مدير السيرفر</span>
            )}
            <span className="target-tag nums" data-testid="settings-user-badge">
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
              <bdi dir="ltr">@{currentUser?.username ?? '—'}</bdi>
            </span>
          </div>
        </div>

        <form
          className="settings-row is-vertical gap-3"
          data-testid="account-profile-form"
          onSubmit={(e) => {
            void handleSaveProfile(e);
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full">
            <label className="field-label">
              <span>الاسم الظاهر (اختياري)</span>
              <input
                type="text"
                className="field-input min-h-[44px]"
                maxLength={60}
                data-testid="account-display-name-input"
                placeholder="مثال: أحمد ياسر"
                disabled={!isOnline || profileBusy}
                value={displayNameDraft}
                onChange={(e) => setDisplayNameDraft(e.target.value)}
              />
            </label>

            <label className="field-label">
              <span>
                سنة الميلاد (اختياري)
                {computedAge !== null ? ` · ${computedAge} سنة` : ''}
              </span>
              <input
                type="number"
                inputMode="numeric"
                dir="ltr"
                min={1920}
                max={new Date().getUTCFullYear() - 5}
                className="field-input nums min-h-[44px]"
                data-testid="account-birth-year-input"
                placeholder="1998"
                disabled={!isOnline || profileBusy}
                value={birthYearDraft}
                onChange={(e) => setBirthYearDraft(e.target.value)}
              />
            </label>

            <label className="field-label">
              <span>الجنس (اختياري)</span>
              <select
                className="field-select min-h-[44px]"
                data-testid="account-gender-select"
                disabled={!isOnline || profileBusy}
                value={genderDraft}
                onChange={(e) => setGenderDraft(e.target.value as UserGender | '')}
              >
                <option value="">غير محدد</option>
                <option value="male">ذكر</option>
                <option value="female">أنثى</option>
              </select>
            </label>

            <label className="field-label">
              <span>معرّف تيليجرام (اختياري)</span>
              <input
                type="text"
                dir="ltr"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="field-input nums min-h-[44px]"
                data-testid="account-telegram-input"
                placeholder="@username"
                maxLength={33}
                disabled={!isOnline || profileBusy}
                value={telegramDraft}
                onChange={(e) => setTelegramDraft(e.target.value)}
              />
            </label>
          </div>

          <div className="field-label w-full">
            <span>رقم واتساب للتواصل (اختياري)</span>
            <PhoneLtrInput
              countryCode={waCountry}
              localNumber={waLocal}
              disabled={!isOnline || profileBusy}
              testIdPrefix="account-whatsapp"
              onCountryCodeChange={setWaCountry}
              onLocalNumberChange={setWaLocal}
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 w-full">
            <button
              type="submit"
              className="btn btn-live min-h-[44px]"
              data-testid="account-display-name-save-btn"
              disabled={!isOnline || profileBusy}
              aria-busy={profileBusy}
            >
              {profileBusy ? (
                <span className="btn-spinner" aria-hidden="true" />
              ) : (
                <IconCheck size="sm" />
              )}
              <span>{profileBusy ? 'جاري الحفظ...' : 'حفظ الملف الشخصي'}</span>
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
  );
}
