'use client';

import React from 'react';
import type { CalcMethod, RolloverMode } from '@/domain';
import { CALC_METHODS, CITY_PRESETS } from '../../utils/presets';
import { IconBell, IconCheck, IconChevronRight } from '../icons';

interface OnboardingStep2SettingsProps {
  busy: boolean;
  isBlankMode: boolean;
  cityPresetId: string;
  calcMethod: CalcMethod;
  rolloverMode: RolloverMode;
  onCityPresetChange: (presetId: string) => void;
  onCalcMethodChange: (method: CalcMethod) => void;
  onRolloverModeChange: (mode: RolloverMode) => void;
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
  onCityPresetChange,
  onCalcMethodChange,
  onRolloverModeChange,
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
                  aria-checked={rolloverMode === 'MAGHRIB'}
                  className={`pref-seg-btn ${rolloverMode === 'MAGHRIB' ? 'is-active' : ''}`}
                  data-testid="onboarding-rollover-maghrib"
                  disabled={busy}
                  onClick={() => onRolloverModeChange('MAGHRIB')}
                >
                  المغرب (شرعي)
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
                {rolloverMode === 'MAGHRIB'
                  ? 'يبدأ اليوم الشرعي عند أذان المغرب (ليلة اليوم ثم نهاره حتى المغرب التالي)، متوافقاً مع التاريخ الهجري والأيام البيض.'
                  : rolloverMode === 'MIDNIGHT'
                    ? 'يبدأ اليوم المحاسبي عند منتصف الليل (00:00) بالتقويم المدني، ويمكنك تغييره لاحقاً من الإعدادات.'
                    : 'يبدأ اليوم المحاسبي عند أذان الفجر بحيث تُحسب أعمال الليل والعشاء ضمن نفس اليوم، ويمكنك تغييره لاحقاً من الإعدادات.'}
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
              <bdi dir="ltr">Web Push</bdi>) أو ضبط منبهات تطبيق سطح المكتب
              والأندرويد بضغطة واحدة من{' '}
              <strong>الإعدادات ← التنبيهات</strong> دون الحاجة لأي تطبيق خارجي.
            </p>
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
