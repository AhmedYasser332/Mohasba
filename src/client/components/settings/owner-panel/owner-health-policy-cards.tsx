'use client';

import React, { useState } from 'react';
import type {
  AllowedAuthMethods,
  OwnerOverview,
  RegistrationMode,
} from '@/domain';
import { OWNER_SETTING_HINTS_AR } from '@/domain';
import { apiFetchJson } from '../../../api/http-client';
import { IconCheck, IconRefresh } from '../../icons';
import { InfoHint } from '../../shared/info-hint';
import {
  ALLOWED_AUTH_OPTIONS,
  REGISTRATION_MODE_OPTIONS,
  formatArabicDateTime,
  mapOwnerErrorMessage,
} from './owner-shared';

interface OwnerHealthPolicyCardsProps {
  isOnline: boolean;
  loading: boolean;
  overview: OwnerOverview | null;
  setOverview: React.Dispatch<React.SetStateAction<OwnerOverview | null>>;
  regModeDraft: RegistrationMode;
  setRegModeDraft: React.Dispatch<React.SetStateAction<RegistrationMode>>;
  authMethodsDraft: AllowedAuthMethods;
  setAuthMethodsDraft: React.Dispatch<React.SetStateAction<AllowedAuthMethods>>;
  maxUsersDraft: string;
  setMaxUsersDraft: React.Dispatch<React.SetStateAction<string>>;
  onRefresh: () => void;
  onFeedback: (text: string, isError?: boolean) => void;
}

export function OwnerHealthPolicyCards({
  isOnline,
  loading,
  overview,
  setOverview,
  regModeDraft,
  setRegModeDraft,
  authMethodsDraft,
  setAuthMethodsDraft,
  maxUsersDraft,
  setMaxUsersDraft,
  onRefresh,
  onFeedback,
}: OwnerHealthPolicyCardsProps) {
  const [policyBusy, setPolicyBusy] = useState(false);

  const handleSaveSystemPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || policyBusy) return;

    let parsedMaxUsers: number | null = null;
    const trimmedMax = maxUsersDraft.trim();
    if (trimmedMax.length > 0) {
      const n = Number(trimmedMax);
      if (!Number.isInteger(n) || n < 1 || n > 10000) {
        onFeedback(
          'الحد الأقصى للمستخدمين يجب أن يكون رقماً صحيحاً من 1 إلى 10000 أو فارغاً.',
          true,
        );
        return;
      }
      parsedMaxUsers = n;
    }

    if (
      authMethodsDraft === 'google_only' &&
      overview &&
      !overview.system.google_oauth_configured
    ) {
      onFeedback(
        'لا يمكن تفعيل "Google فقط" قبل إعداد بيانات Google OAuth في ملف البيئة على السيرفر.',
        true,
      );
      return;
    }

    setPolicyBusy(true);
    try {
      const res = await apiFetchJson<{
        system?: {
          registration_mode: RegistrationMode;
          allowed_auth_methods: AllowedAuthMethods;
          max_users: number | null;
        };
      }>('/api/owner/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          registration_mode: regModeDraft,
          allowed_auth_methods: authMethodsDraft,
          max_users: parsedMaxUsers,
        }),
      });
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حفظ سياسة التسجيل.',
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
      onFeedback('تم تحديث سياسة التسجيل والدخول بنجاح.');
    } finally {
      setPolicyBusy(false);
    }
  };

  return (
    <>
      {/* 1) Server Health KPIs */}
      <section className="settings-group" aria-labelledby="owner-health-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-health-group" className="settings-group-title">
              صحة السيرفر والخدمات
            </h3>
            <p className="settings-group-desc">
              مؤشرات تشغيل عامة بدون الاطلاع على أي سجلات عبادات أو ملاحظات شخصية.
            </p>
          </div>
          <div className="settings-group-actions">
            <button
              type="button"
              className="btn btn-sm"
              data-testid="owner-refresh-btn"
              disabled={!isOnline || loading}
              onClick={onRefresh}
            >
              <IconRefresh size="sm" />
              <span>{loading ? 'جاري التحديث...' : 'تحديث'}</span>
            </button>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <div className="owner-kpi-grid nums" data-testid="owner-kpi-grid">
            <div className="owner-kpi-cell">
              <span className="panel-meta">إجمالي الحسابات</span>
              <strong>{overview ? overview.health.total_users : '—'}</strong>
            </div>
            <div className="owner-kpi-cell">
              <span className="panel-meta">النشطون آخر 7 أيام</span>
              <strong>{overview ? overview.health.active_7d_users : '—'}</strong>
            </div>
            <div className="owner-kpi-cell">
              <span className="panel-meta">أجهزة Web Push</span>
              <strong>{overview ? overview.health.web_push_devices : '—'}</strong>
            </div>
            <div className="owner-kpi-cell">
              <span className="panel-meta inline-flex items-center">
                <span>آخر تشغيل Cron</span>
                {OWNER_SETTING_HINTS_AR.health_cron && (
                  <InfoHint
                    title={OWNER_SETTING_HINTS_AR.health_cron.title}
                    description={OWNER_SETTING_HINTS_AR.health_cron.description}
                  />
                )}
              </span>
              <strong className="owner-kpi-time">
                {overview?.health.last_cron_tick_at
                  ? formatArabicDateTime(overview.health.last_cron_tick_at)
                  : 'لم يعمل بعد'}
              </strong>
            </div>
            {typeof overview?.health.open_feedback_count === 'number' && (
              <div className="owner-kpi-cell">
                <span className="panel-meta">بلاغات مفتوحة</span>
                <strong>
                  {overview.health.open_feedback_count}
                  {(overview.health.unread_feedback_count ?? 0) > 0
                    ? ` (${overview.health.unread_feedback_count} جديد)`
                    : ''}
                </strong>
              </div>
            )}
            {typeof overview?.health.active_rate_lockouts === 'number' && (
              <div className="owner-kpi-cell">
                <span className="panel-meta inline-flex items-center">
                  <span>حظر مؤقت</span>
                  {OWNER_SETTING_HINTS_AR.health_lockouts && (
                    <InfoHint
                      title={OWNER_SETTING_HINTS_AR.health_lockouts.title}
                      description={
                        OWNER_SETTING_HINTS_AR.health_lockouts.description
                      }
                    />
                  )}
                </span>
                <strong>{overview.health.active_rate_lockouts}</strong>
              </div>
            )}
          </div>

          {overview && (
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rate-pill ${overview.system.google_oauth_configured ? 'good' : 'warn'}`}
              >
                <bdi dir="ltr">Google OAuth</bdi>:{' '}
                {overview.system.google_oauth_configured ? 'مُعدّ' : 'غير مُعدّ'}
              </span>
              <span
                className={`rate-pill ${overview.system.web_push_configured ? 'good' : 'warn'}`}
              >
                <bdi dir="ltr">Web Push (VAPID)</bdi>:{' '}
                {overview.system.web_push_configured ? 'مُعدّ' : 'غير مُعدّ'}
              </span>
              <span
                className={`rate-pill inline-flex items-center ${overview.system.turnstile_configured ? 'good' : 'warn'}`}
              >
                <span>
                  <bdi dir="ltr">Turnstile</bdi>:{' '}
                  {overview.system.turnstile_configured ? 'مفعّل' : 'غير مُعدّ'}
                </span>
                {OWNER_SETTING_HINTS_AR.health_turnstile && (
                  <InfoHint
                    title={OWNER_SETTING_HINTS_AR.health_turnstile.title}
                    description={
                      OWNER_SETTING_HINTS_AR.health_turnstile.description
                    }
                  />
                )}
              </span>
              <span
                className={`rate-pill inline-flex items-center ${overview.system.fcm_configured ? 'good' : 'warn'}`}
              >
                <span>
                  <bdi dir="ltr">FCM</bdi>:{' '}
                  {overview.system.fcm_configured ? 'مفعّل' : 'غير مُعدّ'}
                </span>
                {OWNER_SETTING_HINTS_AR.health_fcm && (
                  <InfoHint
                    title={OWNER_SETTING_HINTS_AR.health_fcm.title}
                    description={OWNER_SETTING_HINTS_AR.health_fcm.description}
                  />
                )}
              </span>
              <span
                className={`rate-pill inline-flex items-center ${overview.system.telegram_feedback_configured ? 'good' : 'warn'}`}
              >
                <span>
                  تيليجرام البلاغات:{' '}
                  {overview.system.telegram_feedback_configured
                    ? 'مفعّل'
                    : 'غير مُعدّ'}
                </span>
                {OWNER_SETTING_HINTS_AR.health_telegram && (
                  <InfoHint
                    title={OWNER_SETTING_HINTS_AR.health_telegram.title}
                    description={
                      OWNER_SETTING_HINTS_AR.health_telegram.description
                    }
                  />
                )}
              </span>
              <span
                className={`rate-pill inline-flex items-center ${overview.system.github_feedback_configured ? 'good' : 'warn'}`}
              >
                <span>
                  <bdi dir="ltr">GitHub PAT</bdi>:{' '}
                  {overview.system.github_feedback_configured
                    ? 'مفعّل'
                    : 'غير مُعدّ'}
                </span>
                {OWNER_SETTING_HINTS_AR.health_github_pat && (
                  <InfoHint
                    title={OWNER_SETTING_HINTS_AR.health_github_pat.title}
                    description={
                      OWNER_SETTING_HINTS_AR.health_github_pat.description
                    }
                  />
                )}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* 2) Registration & Auth Policy */}
      <section className="settings-group" aria-labelledby="owner-policy-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-policy-group" className="settings-group-title">
              سياسة التسجيل والدخول
            </h3>
            <p className="settings-group-desc">
              التحكم في استقبال الأعضاء الجدد وطرق التسجيل المسموحة على هذا الخادم.
            </p>
          </div>
        </div>

        <form
          className="settings-group-body"
          onSubmit={(e) => {
            void handleSaveSystemPolicy(e);
          }}
        >
          <div className="settings-row">
            <div className="settings-row-info">
              <span
                className="settings-row-title inline-flex items-center"
                id="owner-reg-mode-label"
              >
                <span>وضع التسجيل الجديد</span>
                {OWNER_SETTING_HINTS_AR.registration_mode && (
                  <InfoHint
                    title={OWNER_SETTING_HINTS_AR.registration_mode.title}
                    description={
                      OWNER_SETTING_HINTS_AR.registration_mode.description
                    }
                  />
                )}
              </span>
              <span className="settings-row-desc">
                يحدد ما إذا كان التسجيل متاحاً للجميع أو بكود دعوة أو مغلقاً بالكامل.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="owner-reg-mode-label"
              >
                {REGISTRATION_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={regModeDraft === opt.value}
                    className="pref-seg-btn"
                    data-testid={`owner-reg-mode-${opt.value}`}
                    onClick={() => setRegModeDraft(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span
                className="settings-row-title inline-flex items-center"
                id="owner-auth-methods-label"
              >
                <span>طرق المصادقة (لطرق التسجيل الجديد)</span>
                {OWNER_SETTING_HINTS_AR.allowed_auth_methods && (
                  <InfoHint
                    title={OWNER_SETTING_HINTS_AR.allowed_auth_methods.title}
                    description={
                      OWNER_SETTING_HINTS_AR.allowed_auth_methods.description
                    }
                  />
                )}
              </span>
              <span className="settings-row-desc">
                يُطبّق لطرق التسجيل الجديد فقط؛ الحسابات الحالية تحتفظ بقدرتها على الدخول.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="owner-auth-methods-label"
              >
                {ALLOWED_AUTH_OPTIONS.map((opt) => {
                  const disabledGoogleOnly =
                    opt.value === 'google_only' &&
                    overview !== null &&
                    !overview.system.google_oauth_configured &&
                    authMethodsDraft !== 'google_only';
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={authMethodsDraft === opt.value}
                      disabled={disabledGoogleOnly}
                      title={
                        disabledGoogleOnly
                          ? 'يجب إعداد Google OAuth في ملف البيئة أولاً'
                          : undefined
                      }
                      className="pref-seg-btn"
                      data-testid={`owner-auth-methods-${opt.value}`}
                      onClick={() => setAuthMethodsDraft(opt.value)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              {authMethodsDraft === 'google_only' &&
                overview &&
                !overview.system.google_oauth_configured && (
                  <p className="status-note is-error m-0 mt-1" role="alert">
                    تنبيه: <bdi dir="ltr">Google OAuth</bdi> غير مُعدّ على الخادم — اختر طريقة أخرى لتجنب إغلاق التسجيل.
                  </p>
                )}
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="owner-max-users-input"
                className="settings-row-title"
              >
                الحد الأقصى لعدد الحسابات (اختياري)
              </label>
              <span className="settings-row-desc">
                اتركه فارغاً للسماح بعدد غير محدود، أو ضع رقماً يوقف التسجيل الجديد عند بلوغه.
              </span>
            </div>
            <div className="settings-row-control">
              <input
                id="owner-max-users-input"
                type="number"
                min={1}
                max={10000}
                className="field-input nums owner-cap-input"
                dir="ltr"
                placeholder="بلا حد"
                value={maxUsersDraft}
                onChange={(e) => setMaxUsersDraft(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-live"
                data-testid="owner-save-policy-btn"
                disabled={!isOnline || policyBusy}
                aria-busy={policyBusy}
              >
                <IconCheck size="sm" />
                <span>{policyBusy ? 'جاري الحفظ...' : 'حفظ السياسة'}</span>
              </button>
            </div>
          </div>
        </form>
      </section>
    </>
  );
}
