'use client';

import React, { useState } from 'react';
import {
  DEFAULT_OWNER_RUNTIME_LIMITS,
  OWNER_RUNTIME_LIMIT_BOUNDS,
  OWNER_SETTING_HINTS_AR,
  resolveEffectiveRuntimeLimits,
  validateCrossFieldRuntimeLimits,
  type OwnerOverview,
  type OwnerRuntimeLimitOverrides,
  type OwnerRuntimeLimits,
} from '@/domain';
import { apiFetchJson } from '../../../api/http-client';
import { IconCheck, IconRefresh } from '../../icons';
import { InfoHint } from '../../shared/info-hint';
import { mapOwnerErrorMessage } from './owner-shared';

type NumericLimitKey = keyof typeof OWNER_RUNTIME_LIMIT_BOUNDS;

interface OwnerRuntimeLimitsCardProps {
  isOnline: boolean;
  overview: OwnerOverview | null;
  setOverview: React.Dispatch<React.SetStateAction<OwnerOverview | null>>;
  onFeedback: (text: string, isError?: boolean) => void;
}

function buildDraftFromOverview(overview: OwnerOverview | null): {
  nums: Record<NumericLimitKey, string>;
  feedback_enabled: boolean;
  feedback_github_auto_publish: boolean;
} {
  const eff: OwnerRuntimeLimits =
    overview?.system.runtime_limits ?? DEFAULT_OWNER_RUNTIME_LIMITS;
  return {
    nums: {
      signup_web_ip_max: String(eff.signup_web_ip_max),
      signup_web_global_max: String(eff.signup_web_global_max),
      signup_native_ip_max: String(eff.signup_native_ip_max),
      signup_native_global_max: String(eff.signup_native_global_max),
      feedback_user_hourly_max: String(eff.feedback_user_hourly_max),
      feedback_user_daily_max: String(eff.feedback_user_daily_max),
      feedback_global_hourly_max: String(eff.feedback_global_hourly_max),
      feedback_github_daily_max: String(eff.feedback_github_daily_max),
      feedback_max_images: String(eff.feedback_max_images),
      feedback_github_maturity_hours: String(eff.feedback_github_maturity_hours),
      fcm_hourly_soft_high_cap: String(eff.fcm_hourly_soft_high_cap),
      fcm_hourly_hard_cap: String(eff.fcm_hourly_hard_cap),
    },
    feedback_enabled: eff.feedback_enabled,
    feedback_github_auto_publish: eff.feedback_github_auto_publish,
  };
}

function HintFor({ hintKey }: { hintKey: string }) {
  const h = OWNER_SETTING_HINTS_AR[hintKey];
  if (!h) return null;
  return (
    <InfoHint
      title={h.title}
      description={h.description}
      testId={`owner-hint-${hintKey}`}
    />
  );
}

export function OwnerRuntimeLimitsCard({
  isOnline,
  overview,
  setOverview,
  onFeedback,
}: OwnerRuntimeLimitsCardProps) {
  const syncKey = JSON.stringify(overview?.system.runtime_limits ?? null);
  const [lastSyncKey, setLastSyncKey] = useState(syncKey);
  const [draft, setDraft] = useState(() => buildDraftFromOverview(overview));
  const [busy, setBusy] = useState(false);

  if (syncKey !== lastSyncKey) {
    setLastSyncKey(syncKey);
    setDraft(buildDraftFromOverview(overview));
  }

  const updateNum = (key: NumericLimitKey, value: string) => {
    setDraft((prev) => ({
      ...prev,
      nums: { ...prev.nums, [key]: value },
    }));
  };

  const persistPatch = async (
    patch: Record<string, number | boolean | null>,
    successMsg: string,
  ) => {
    if (!isOnline || busy) return;
    setBusy(true);
    try {
      const res = await apiFetchJson<{
        system?: {
          runtime_limits?: OwnerRuntimeLimits;
          runtime_limit_overrides?: OwnerRuntimeLimitOverrides;
        };
      }>('/api/owner/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حفظ حدود التشغيل الحية.',
          ),
          true,
        );
        return;
      }
      if (res.data.system) {
        setOverview((prev) =>
          prev
            ? {
                ...prev,
                system: { ...prev.system, ...res.data.system },
              }
            : prev,
        );
      }
      onFeedback(successMsg);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericPayload: Record<string, number> = {};
    for (const key of Object.keys(OWNER_RUNTIME_LIMIT_BOUNDS) as NumericLimitKey[]) {
      const b = OWNER_RUNTIME_LIMIT_BOUNDS[key];
      const raw = (draft.nums[key] ?? '').trim();
      const n = raw.length > 0 ? Number(raw) : NaN;
      if (!raw || !Number.isInteger(n) || n < b.min || n > b.max) {
        const hintTitle = OWNER_SETTING_HINTS_AR[key]?.title ?? key;
        onFeedback(
          `قيمة «${hintTitle}» يجب أن تكون رقماً صحيحاً بين ${b.min} و ${b.max}.`,
          true,
        );
        return;
      }
      numericPayload[key] = n;
    }

    const effective = resolveEffectiveRuntimeLimits({
      overrides: {
        ...numericPayload,
        feedback_enabled: draft.feedback_enabled,
        feedback_github_auto_publish: draft.feedback_github_auto_publish,
      } as Partial<OwnerRuntimeLimitOverrides>,
    });

    // Check raw un-clamped cross-field pairs before sending
    const crossError = validateCrossFieldRuntimeLimits({
      ...effective,
      ...(numericPayload as Partial<OwnerRuntimeLimits>),
    });
    if (crossError) {
      onFeedback(crossError, true);
      return;
    }

    await persistPatch(
      {
        ...numericPayload,
        feedback_enabled: draft.feedback_enabled,
        feedback_github_auto_publish: draft.feedback_github_auto_publish,
      },
      'تم تطبيق حدود التشغيل الحية فوراً بدون إعادة تشغيل السيرفر.',
    );
  };

  const handleResetGroup = (keys: readonly NumericLimitKey[], extraBooleans?: Record<string, boolean>) => {
    const patch: Record<string, number | boolean | null> = { ...(extraBooleans ?? {}) };
    for (const k of keys) patch[k] = null;
    void persistPatch(patch, 'تمت استعادة القيم الافتراضية لهذه المجموعة بنجاح.');
  };

  const renderNumberField = (key: NumericLimitKey) => {
    const hint = OWNER_SETTING_HINTS_AR[key];
    const b = OWNER_RUNTIME_LIMIT_BOUNDS[key];
    const isOverridden =
      overview?.system.runtime_limit_overrides?.[key] !== null &&
      overview?.system.runtime_limit_overrides?.[key] !== undefined;
    return (
      <label key={key} className="field-label">
        <span className="flex items-center flex-wrap gap-1">
          <span>{hint?.title ?? key}</span>
          <HintFor hintKey={key} />
          {isOverridden && (
            <span className="count-chip text-[10px]">مخصّص</span>
          )}
        </span>
        <input
          type="number"
          inputMode="numeric"
          dir="ltr"
          min={b.min}
          max={b.max}
          className="field-input nums min-h-[44px]"
          data-testid={`owner-limit-${key}`}
          disabled={!isOnline || busy}
          value={draft.nums[key]}
          onChange={(e) => updateNum(key, e.target.value)}
        />
      </label>
    );
  };

  return (
    <section
      className="settings-group"
      aria-labelledby="owner-runtime-limits-group"
      data-testid="owner-runtime-limits-card"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="owner-runtime-limits-group" className="settings-group-title">
            حدود التشغيل الحية والحماية (تُطبّق فوراً)
          </h3>
          <p className="settings-group-desc">
            تحكم فوري في سقوف التسجيل والبلاغات ومزامنة FCM دون الحاجة لإعادة
            تشغيل الخادم. اضغط على علامة ⓘ بجوار أي خيار لقراءة شرح مبسّط.
          </p>
        </div>
      </div>

      <form
        className="settings-group-body is-padded flex flex-col gap-5"
        onSubmit={(e) => {
          void handleSaveAll(e);
        }}
      >
        {/* Group 1: Signup Velocity */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold m-0">حماية التسجيل ومعدلات الإقبال</h4>
            <button
              type="button"
              className="btn btn-sm min-h-[36px]"
              disabled={!isOnline || busy}
              onClick={() =>
                handleResetGroup([
                  'signup_web_ip_max',
                  'signup_web_global_max',
                  'signup_native_ip_max',
                  'signup_native_global_max',
                ])
              }
            >
              <IconRefresh size="sm" />
              <span>استعادة الافتراضي</span>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {renderNumberField('signup_web_ip_max')}
            {renderNumberField('signup_web_global_max')}
            {renderNumberField('signup_native_ip_max')}
            {renderNumberField('signup_native_global_max')}
          </div>
        </div>

        {/* Group 2: Feedback & GitHub Controls */}
        <div className="flex flex-col gap-3 pt-3 border-t border-[var(--border-hairline)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold m-0">نظام البلاغات والصور و GitHub</h4>
            <button
              type="button"
              className="btn btn-sm min-h-[36px]"
              disabled={!isOnline || busy}
              onClick={() =>
                handleResetGroup(
                  [
                    'feedback_user_hourly_max',
                    'feedback_user_daily_max',
                    'feedback_global_hourly_max',
                    'feedback_github_daily_max',
                    'feedback_max_images',
                    'feedback_github_maturity_hours',
                  ],
                  {
                    feedback_enabled: true,
                    feedback_github_auto_publish: true,
                  },
                )
              }
            >
              <IconRefresh size="sm" />
              <span>استعادة الافتراضي</span>
            </button>
          </div>

          <div className="flex flex-col gap-2">
            <label className="flex items-center justify-between gap-3 p-2.5 rounded border border-[var(--border-hairline)] cursor-pointer min-h-[44px]">
              <span className="text-xs font-semibold flex items-center">
                <span>تفعيل استقبال البلاغات داخل التطبيق</span>
                <HintFor hintKey="feedback_enabled" />
              </span>
              <input
                type="checkbox"
                className="w-5 h-5"
                data-testid="owner-limit-feedback_enabled"
                disabled={!isOnline || busy}
                checked={draft.feedback_enabled}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    feedback_enabled: e.target.checked,
                  }))
                }
              />
            </label>

            <label className="flex items-center justify-between gap-3 p-2.5 rounded border border-[var(--border-hairline)] cursor-pointer min-h-[44px]">
              <span className="text-xs font-semibold flex items-center">
                <span>النشر التلقائي للنسخة المنقّحة على GitHub Issues</span>
                <HintFor hintKey="feedback_github_auto_publish" />
              </span>
              <input
                type="checkbox"
                className="w-5 h-5"
                data-testid="owner-limit-feedback_github_auto_publish"
                disabled={!isOnline || busy}
                checked={draft.feedback_github_auto_publish}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    feedback_github_auto_publish: e.target.checked,
                  }))
                }
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {renderNumberField('feedback_user_hourly_max')}
            {renderNumberField('feedback_user_daily_max')}
            {renderNumberField('feedback_global_hourly_max')}
            {renderNumberField('feedback_github_daily_max')}
            {renderNumberField('feedback_max_images')}
            {renderNumberField('feedback_github_maturity_hours')}
          </div>
        </div>

        {/* Group 3: Android FCM Hourly Caps */}
        <div className="flex flex-col gap-3 pt-3 border-t border-[var(--border-hairline)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold m-0">
              المزامنة الفورية لويدجت الأندرويد (FCM)
            </h4>
            <button
              type="button"
              className="btn btn-sm min-h-[36px]"
              disabled={!isOnline || busy}
              onClick={() =>
                handleResetGroup([
                  'fcm_hourly_soft_high_cap',
                  'fcm_hourly_hard_cap',
                ])
              }
            >
              <IconRefresh size="sm" />
              <span>استعادة الافتراضي</span>
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {renderNumberField('fcm_hourly_soft_high_cap')}
            {renderNumberField('fcm_hourly_hard_cap')}
          </div>
        </div>

        <div className="flex justify-end pt-2 border-t border-[var(--border-hairline)]">
          <button
            type="submit"
            className="btn btn-live min-h-[44px]"
            data-testid="owner-save-runtime-limits-btn"
            disabled={!isOnline || busy}
            aria-busy={busy}
          >
            <IconCheck size="sm" />
            <span>{busy ? 'جاري التطبيق...' : 'حفظ وتطبيق الحدود فوراً'}</span>
          </button>
        </div>
      </form>
    </section>
  );
}
