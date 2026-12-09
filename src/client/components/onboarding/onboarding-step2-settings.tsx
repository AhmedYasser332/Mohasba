'use client';

import React from 'react';
import type { CalcMethod, RolloverMode } from '@/domain';
import {
  CALC_METHODS,
  CITY_PRESETS,
  generateSecureNtfyTopicUrl,
} from '../../utils/presets';
import {
  IconBell,
  IconCheck,
  IconChevronRight,
  IconCopy,
} from '../icons';
import { validateClientNtfyUrl } from './onboarding-helpers';

interface OnboardingStep2SettingsProps {
  busy: boolean;
  isBlankMode: boolean;
  cityPresetId: string;
  calcMethod: CalcMethod;
  rolloverMode: RolloverMode;
  ntfyGlobalEnabled: boolean;
  ntfyTopicUrl: string;
  ntfyToken: string;
  ntfyUrlError: string | null;
  copiedUrl: boolean;
  onCityPresetChange: (presetId: string) => void;
  onCalcMethodChange: (method: CalcMethod) => void;
  onRolloverModeChange: (mode: RolloverMode) => void;
  onNtfyGlobalEnabledChange: (enabled: boolean) => void;
  onNtfyTopicUrlChange: (url: string) => void;
  onNtfyTokenChange: (token: string) => void;
  onNtfyUrlErrorChange: (err: string | null) => void;
  onCopyNtfyUrl: () => void;
  onBack: () => void;
  onSkipSettings: () => void;
  onFinish: () => void;
}

export function OnboardingStep2Settings({
  busy,
  isBlankMode,
  cityPresetId,
  calcMethod,
  rolloverMode,
  ntfyGlobalEnabled,
  ntfyTopicUrl,
  ntfyToken,
  ntfyUrlError,
  copiedUrl,
  onCityPresetChange,
  onCalcMethodChange,
  onRolloverModeChange,
  onNtfyGlobalEnabledChange,
  onNtfyTopicUrlChange,
  onNtfyTokenChange,
  onNtfyUrlErrorChange,
  onCopyNtfyUrl,
  onBack,
  onSkipSettings,
  onFinish,
}: OnboardingStep2SettingsProps) {
  return (
    <div className="onboarding-step2" data-testid="onboarding-step-2">
      <div className="onboarding-settings-grid">
        <div className="settings-subpanel">
          <div className="settings-subpanel-head">
            <strong>الموقع ومواقيت الصلاة وبداية اليوم</strong>
            <span className="panel-meta">لحساب أوقات الفترات بدقة</span>
          </div>

          <div className="onboarding-subpanel-body">
            <div className="field-grid">
              <label className="field-label">
                <span>المدينة</span>
                <select
                  id="onb-city"
                  className="field-select"
                  data-testid="onboarding-city-select"
                  value={cityPresetId}
                  disabled={busy}
                  onChange={(e) => onCityPresetChange(e.target.value)}
                >
                  {CITY_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.city_name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field-label">
                <span>طريقة الحساب</span>
                <select
                  id="onb-calc"
                  className="field-select"
                  data-testid="onboarding-calc-select"
                  value={calcMethod}
                  disabled={busy}
                  onChange={(e) =>
                    onCalcMethodChange(e.target.value as CalcMethod)
                  }
                >
                  {CALC_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="field-label">
              <span>بداية اليوم المحاسبي</span>
              <div
                className="pref-seg-group onboarding-rollover-seg"
                role="radiogroup"
                aria-label="بداية اليوم المحاسبي"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={rolloverMode === 'FAJR'}
                  className={`pref-seg-btn ${rolloverMode === 'FAJR' ? 'is-active' : ''}`}
                  data-testid="onboarding-rollover-fajr"
                  disabled={busy}
                  onClick={() => onRolloverModeChange('FAJR')}
                >
                  الفجر (موصى به)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={rolloverMode === 'MIDNIGHT'}
                  className={`pref-seg-btn ${rolloverMode === 'MIDNIGHT' ? 'is-active' : ''}`}
                  data-testid="onboarding-rollover-midnight"
                  disabled={busy}
                  onClick={() => onRolloverModeChange('MIDNIGHT')}
                >
                  منتصف الليل
                </button>
              </div>
              <span className="panel-meta">
                يبدأ اليوم المحاسبي عند أذان الفجر بحيث تُحسب أعمال الليل
                والعشاء ضمن نفس اليوم، ويمكنك تغييره لاحقاً من الإعدادات.
              </span>
            </div>
          </div>
        </div>

        <div className="settings-subpanel">
          <div className="settings-subpanel-head">
            <span className="flex items-center gap-1.5">
              <IconBell size="sm" />
              <strong>التنبيهات المباشرة</strong>
            </span>
            <span className="panel-meta">
              جاهزة للتفعيل بضغطة واحدة بعد الدخول
            </span>
          </div>

          <div className="onboarding-subpanel-body">
            <p className="panel-meta m-0 leading-relaxed">
              تم تفعيل تذكيرات الفترات تلقائياً في جدولك — وبعد الدخول يمكنك
              تفعيل <strong>إشعارات الجهاز المباشرة</strong> (
              <bdi dir="ltr">Web Push</bdi>) بضغطة واحدة من{' '}
              <strong>الإعدادات ← التنبيهات</strong> دون الحاجة لأي تطبيق خارجي.
            </p>

            <details className="pt-1">
              <summary className="panel-meta cursor-pointer select-none">
                خيار متقدم: إعداد قناة <bdi dir="ltr">ntfy</bdi> خارجية الآن
                (اختياري)
              </summary>
              <div className="flex flex-col gap-3 pt-2">
                <label className="onboarding-global-switch">
                  <input
                    type="checkbox"
                    checked={ntfyGlobalEnabled}
                    data-testid="onboarding-ntfy-global"
                    disabled={busy}
                    onChange={(e) => {
                      onNtfyGlobalEnabledChange(e.target.checked);
                      if (!e.target.checked) onNtfyUrlErrorChange(null);
                    }}
                  />
                  <span className="flex flex-col gap-0.5">
                    <strong>
                      تفعيل قناة <bdi dir="ltr">ntfy</bdi> الإضافية
                    </strong>
                    <span className="panel-meta">
                      للمستخدمين المتقدمين الذين يفضلون تطبيق ntfy بجانب إشعارات المتصفح.
                    </span>
                  </span>
                </label>

                {ntfyGlobalEnabled && (
                  <div className="flex flex-col gap-3">
                    <div className="field-label">
                      <label htmlFor="onb-ntfy-url">
                        رابط قناة <bdi>ntfy</bdi> الخاصة (اختياري الآن)
                      </label>
                      <div className="onboarding-url-row">
                        <input
                          id="onb-ntfy-url"
                          type="url"
                          dir="ltr"
                          className="field-input onboarding-ltr-input"
                          placeholder="https://ntfy.sh/mohasba-..."
                          value={ntfyTopicUrl}
                          aria-invalid={Boolean(ntfyUrlError)}
                          aria-describedby={
                            ntfyUrlError ? 'onb-ntfy-url-error' : undefined
                          }
                          data-testid="onboarding-ntfy-url"
                          disabled={busy}
                          onChange={(e) => {
                            onNtfyTopicUrlChange(e.target.value);
                            if (ntfyUrlError) {
                              onNtfyUrlErrorChange(
                                validateClientNtfyUrl(e.target.value),
                              );
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn"
                          data-testid="onboarding-ntfy-generate"
                          disabled={busy}
                          onClick={() => {
                            onNtfyTopicUrlChange(generateSecureNtfyTopicUrl());
                            onNtfyUrlErrorChange(null);
                          }}
                        >
                          توليد رابط خاص
                        </button>
                        {ntfyTopicUrl.trim() && (
                          <button
                            type="button"
                            className="btn"
                            onClick={onCopyNtfyUrl}
                          >
                            {copiedUrl ? (
                              <IconCheck size="sm" />
                            ) : (
                              <IconCopy size="sm" />
                            )}
                            <span>{copiedUrl ? 'نُسخ' : 'نسخ'}</span>
                          </button>
                        )}
                      </div>
                      {ntfyUrlError && (
                        <span
                          id="onb-ntfy-url-error"
                          className="onboarding-field-error"
                          role="alert"
                        >
                          {ntfyUrlError}
                        </span>
                      )}
                      {!ntfyTopicUrl.trim() && !ntfyUrlError && (
                        <span className="panel-meta">
                          ملاحظة: لن تصلك الإشعارات فعلياً حتى تضيف رابط القناة هنا أو لاحقاً من الإعدادات.
                        </span>
                      )}
                    </div>

                    <label className="field-label">
                      <span>
                        رمز الوصول (<bdi>Access Token</bdi> — اختياري للخوادم المحمية)
                      </span>
                      <input
                        id="onb-ntfy-token"
                        type="password"
                        dir="ltr"
                        className="field-input onboarding-ltr-input"
                        placeholder="tk_..."
                        value={ntfyToken}
                        data-testid="onboarding-ntfy-token"
                        disabled={busy}
                        onChange={(e) => onNtfyTokenChange(e.target.value)}
                      />
                    </label>
                  </div>
                )}
              </div>
            </details>
          </div>
        </div>
      </div>

      <div className="onboarding-footer onboarding-footer-sticky">
        <button
          type="button"
          className="btn"
          data-testid="onboarding-back-step"
          disabled={busy}
          onClick={onBack}
        >
          <IconChevronRight size="sm" />
          <span>رجوع لاختيار المستوى</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn"
            data-testid="onboarding-skip-settings"
            disabled={busy}
            onClick={onSkipSettings}
          >
            تخطي الإعدادات والبدء
          </button>
          <button
            type="button"
            className="btn btn-live"
            data-testid="onboarding-finish"
            disabled={busy}
            onClick={onFinish}
          >
            <IconCheck size="sm" />
            <span>
              {busy
                ? 'جاري إعداد الجدول...'
                : isBlankMode
                  ? 'بدء بجدول فارغ'
                  : 'ابدأ جدول المحاسبة'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
