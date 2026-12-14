'use client';

import React, { useState } from 'react';
import { DisplayNameSchema } from '@/domain';
import { useMohasba } from '../../../store/mohasba-provider';
import { IconCheck } from '../../icons';
import type { FeedbackMessage } from './google-shared';

interface ProfileIdentityCardProps {
  onStatusMessage?: (msg: string) => void;
}

export function ProfileIdentityCard({
  onStatusMessage,
}: ProfileIdentityCardProps) {
  const { currentUser, isOnline, updateProfile } = useMohasba();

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
  const [profileFeedback, setProfileFeedback] =
    useState<FeedbackMessage | null>(null);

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
        const msg =
          trimmed.length > 0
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
              <bdi dir="ltr">@{currentUser?.username ?? '—'}</bdi>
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
  );
}
