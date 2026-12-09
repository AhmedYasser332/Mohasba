'use client';

import React, { useState } from 'react';
import type {
  AppBadgeMode,
  DefaultHomeView,
  DefaultWeekMode,
  EnterKeyMode,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { CELEBRATIONS_STORAGE_KEY } from '../../utils/celebration';
import { usePersistedBoolean } from '../../utils/disclosure-storage';
import { Tooltip } from '../tooltip';
import { CrosshairPrefsCard } from './general/crosshair-prefs-card';
import { FontScalePrefsCard } from './general/font-scale-prefs-card';
import {
  APP_BADGE_MODE_OPTIONS,
  ENTER_KEY_MODE_OPTIONS,
  HOME_VIEW_OPTIONS,
  WEEK_MODE_OPTIONS,
} from './general/general-options';
import { HelpInstallSupportCard } from './general/help-install-support-card';

export function GeneralPreferencesSection() {
  const { settings, isOnline, updateSettings } = useMohasba();
  const [celebrationsEnabled, setCelebrationsEnabled] = usePersistedBoolean(
    CELEBRATIONS_STORAGE_KEY,
    true,
  );
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  if (!settings) return null;

  const commitPatch = (
    patch: Partial<{
      default_home_view: DefaultHomeView;
      default_week_mode: DefaultWeekMode;
      enter_key_mode: EnterKeyMode;
      show_catchup_banner: boolean;
      show_hijri_date: boolean;
      show_normal_day_badge: boolean;
      exclude_multi_bound_from_bulk_done: boolean;
      ntfy_multi_bound_last_only: boolean;
      app_badge_mode: AppBadgeMode;
    }>,
    successText: string,
  ) => {
    if (!isOnline) return;
    setFeedback({ text: successText, isError: false });
    void updateSettings(patch).then((res) => {
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? 'تعذر حفظ التفضيلات.',
          isError: true,
        });
      }
    });
  };

  return (
    <div className="settings-sections-stack">
      {feedback && (
        <div
          className={`status-note ${feedback.isError ? 'is-error' : ''}`}
          data-testid="general-prefs-feedback"
          role="status"
        >
          {feedback.text}
        </div>
      )}

      {/* Group 1: Navigation & Default View */}
      <section className="settings-group" aria-labelledby="group-nav-defaults">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="group-nav-defaults" className="settings-group-title">
              التصفح والعرض الافتراضي
            </h3>
            <p className="settings-group-desc">
              إعدادات الشاشة الأولى وطريقة عرض الجدول وسلوك لوحة المفاتيح عبر جميع أجهزتك.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title" id="default-home-view-label">
                الشاشة الافتراضية عند فتح التطبيق
              </span>
              <span className="settings-row-desc">
                تفتح الروابط المباشرة أو تنبيهات ntfy على وجهتها المحددة دائماً، بينما يطبق هذا الخيار عند فتح الصفحة الرئيسية.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="default-home-view-label"
              >
                {HOME_VIEW_OPTIONS.map((opt) => {
                  const checked = settings.default_home_view === opt.value;
                  return (
                    <Tooltip
                      key={opt.value}
                      content={`فتح «${opt.label}» افتراضياً`}
                      description={opt.desc}
                      shortcutId={opt.shortcutId}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        className="pref-seg-btn"
                        data-testid={`pref-home-view-${opt.value}`}
                        disabled={!isOnline}
                        onClick={() => {
                          if (!checked) {
                            commitPatch(
                              { default_home_view: opt.value },
                              `تم تعيين «${opt.label}» شاشة افتراضية عند الفتح.`,
                            );
                          }
                        }}
                      >
                        {opt.label}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title" id="default-week-mode-label">
                وضع عرض الجدول الأسبوعي (الحاسوب)
              </span>
              <span className="settings-row-desc">
                يحدد وضع فتح الجدول الأسبوعي على الشاشات الكبيرة، مع إمكانية التبديل السريع من شريط الجدول.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="default-week-mode-label"
              >
                {WEEK_MODE_OPTIONS.map((opt) => {
                  const checked = settings.default_week_mode === opt.value;
                  return (
                    <Tooltip
                      key={opt.value}
                      content={opt.label}
                      description={opt.desc}
                      shortcutId={
                        opt.value === 'one_glance'
                          ? 'toggle_one_glance'
                          : undefined
                      }
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        className="pref-seg-btn"
                        data-testid={`pref-week-mode-${opt.value}`}
                        disabled={!isOnline}
                        onClick={() => {
                          if (!checked) {
                            commitPatch(
                              { default_week_mode: opt.value },
                              `تم تعيين «${opt.label}» وضعاً افتراضياً للجدول الأسبوعي.`,
                            );
                          }
                        }}
                      >
                        {opt.label}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title" id="enter-key-mode-label">
                سلوك مفتاح Enter في الجدول الأسبوعي
              </span>
              <span className="settings-row-desc">
                اختر بين فتح محرر الخانة فوراً أو الانتقال عمودياً للصف التالي مثل جداول البيانات.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="enter-key-mode-label"
                data-testid="pref-enter-key-mode"
              >
                {ENTER_KEY_MODE_OPTIONS.map((opt) => {
                  const checked =
                    (settings.enter_key_mode ?? 'editor') === opt.value;
                  return (
                    <Tooltip
                      key={opt.value}
                      content={opt.label}
                      description={opt.desc}
                      shortcut={opt.shortcut}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        className="pref-seg-btn"
                        data-testid={`pref-enter-key-mode-${opt.value}`}
                        disabled={!isOnline}
                        onClick={() => {
                          if (!checked) {
                            commitPatch(
                              { enter_key_mode: opt.value },
                              `تم تعيين سلوك مفتاح Enter إلى «${opt.label}».`,
                            );
                          }
                        }}
                      >
                        {opt.label}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="pref-show-hijri-date-input"
                className="settings-row-title"
              >
                عرض التاريخ الهجري
              </label>
              <span className="settings-row-desc">
                يعرض التاريخ الهجري (تقويم أم القرى) بهدوء بجانب التاريخ الميلادي في شاشة «الآن» والجدول الأسبوعي.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="pref-show-hijri-date-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="pref-show-hijri-date"
                  checked={settings.show_hijri_date ?? true}
                  disabled={!isOnline}
                  onChange={(e) => {
                    const next = e.target.checked;
                    commitPatch(
                      { show_hijri_date: next },
                      next
                        ? 'تم تفعيل عرض التاريخ الهجري في شاشة الآن والجدول الأسبوعي.'
                        : 'تم إخفاء التاريخ الهجري.',
                    );
                  }}
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      {/* Group 2: Now Screen & Milestones */}
      <section className="settings-group" aria-labelledby="group-now-celebrations">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="group-now-celebrations" className="settings-group-title">
              شاشة الآن والإنجاز
            </h3>
            <p className="settings-group-desc">
              خيارات تنبيه الاستدراك السريع والمؤثرات البصرية الهادئة عند إتمام الأعمال.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="pref-show-catchup-input"
                className="settings-row-title"
              >
                شريط استدراك الخانات غير المسجلة (48 ساعة) في شاشة الآن
              </label>
              <span className="settings-row-desc">
                عند إيقافه تبقى شاشة «الآن» أخف أثناء التسجيل السريع، وتستمر متابعة العناصر المنتهية في شاشة «القضاء» دون تغيير.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="pref-show-catchup-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="pref-show-catchup-banner"
                  checked={settings.show_catchup_banner}
                  disabled={!isOnline}
                  onChange={(e) => {
                    const next = e.target.checked;
                    commitPatch(
                      { show_catchup_banner: next },
                      next
                        ? 'تم تفعيل شريط استدراك الخانات غير المسجلة في شاشة الآن.'
                        : 'تم إخفاء شريط الاستدراك من شاشة الآن مع بقاء تبويب الاستدراك في القضاء.',
                    );
                  }}
                />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="pref-celebrations-input"
                className="settings-row-title"
              >
                المؤثرات البصرية الهادئة عند الإنجاز
              </label>
              <span className="settings-row-desc">
                تأثير لطيف عند تسجيل «تم»، وإشعار هادئ عند إتمام فترة أو يوم أو أسبوع بالكامل (بدون أي أصوات — يُحفظ على هذا الجهاز).
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="pref-celebrations-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="pref-celebrations-enabled"
                  checked={celebrationsEnabled}
                  onChange={(e) => setCelebrationsEnabled(e.target.checked)}
                />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title" id="app-badge-mode-label">
                عدّاد أيقونة التطبيق (<bdi dir="ltr">App Badge</bdi>)
              </span>
              <span className="settings-row-desc">
                يحدّث الرقم الظاهر على أيقونة التطبيق المثبت (PWA) في أنظمة الهواتف والحاسوب الداعمة.
              </span>
            </div>
            <div className="settings-row-control">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="app-badge-mode-label"
                data-testid="pref-app-badge-mode"
              >
                {APP_BADGE_MODE_OPTIONS.map((opt) => {
                  const checked =
                    (settings.app_badge_mode ?? 'current_period') === opt.value;
                  return (
                    <Tooltip
                      key={opt.value}
                      content={opt.label}
                      description={opt.desc}
                    >
                      <button
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        className="pref-seg-btn"
                        data-testid={`pref-app-badge-${opt.value}`}
                        disabled={!isOnline}
                        onClick={() => {
                          if (!checked) {
                            commitPatch(
                              { app_badge_mode: opt.value },
                              `تم ضبط عدّاد أيقونة التطبيق إلى «${opt.label}».`,
                            );
                          }
                        }}
                      >
                        {opt.label}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Group 2b: Weekly Grid Badges & Multi-Bound Behavior */}
      <section
        className="settings-group"
        aria-labelledby="group-week-multi-bound"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="group-week-multi-bound" className="settings-group-title">
              الجدول الأسبوعي والأعمال متعددة الفترات
            </h3>
            <p className="settings-group-desc">
              التحكم في نقطة مؤشر «يوم اعتيادي» وسلوك «تم الكل» والتنبيهات للأعمال المرتبطة بأكثر من فترة صلاة.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="pref-show-normal-day-badge-input"
                className="settings-row-title"
              >
                إظهار نقطة مؤشر «يوم اعتيادي» في الجدول الأسبوعي
              </label>
              <span className="settings-row-desc">
                يعرض نقطة صغيرة بلون التمييز بجانب الأعمال المضمّنة في زر يوم اعتيادي داخل الجدول الأسبوعي
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="pref-show-normal-day-badge-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="pref-show-normal-day-badge"
                  checked={settings.show_normal_day_badge ?? true}
                  disabled={!isOnline}
                  onChange={(e) => {
                    const next = e.target.checked;
                    commitPatch(
                      { show_normal_day_badge: next },
                      next
                        ? 'تم تفعيل إظهار شارة «يوم اعتيادي» في الجدول الأسبوعي.'
                        : 'تم إخفاء شارة «يوم اعتيادي» من الجدول الأسبوعي.',
                    );
                  }}
                />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="pref-exclude-multi-bound-bulk-done-input"
                className="settings-row-title"
              >
                استثناء الأعمال متعددة الفترات من «تم الكل» قبل آخر فترة
              </label>
              <span className="settings-row-desc">
                عند التفعيل، لا يعلّم زر تم الكل العمل المرتبط بأكثر من فترة صلاة إلا في آخر فترة مرتبطة به
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="pref-exclude-multi-bound-bulk-done-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="pref-exclude-multi-bound-bulk-done"
                  checked={settings.exclude_multi_bound_from_bulk_done ?? false}
                  disabled={!isOnline}
                  onChange={(e) => {
                    const next = e.target.checked;
                    commitPatch(
                      { exclude_multi_bound_from_bulk_done: next },
                      next
                        ? 'تم تفعيل استثناء الأعمال متعددة الفترات من «تم الكل» قبل آخر فترة.'
                        : 'تم تعطيل الاستثناء؛ يشمل زر «تم الكل» الأعمال متعددة الفترات في كل فترة.',
                    );
                  }}
                />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="pref-ntfy-multi-bound-last-only-input"
                className="settings-row-title"
              >
                قصر تنبيه ntfy للأعمال متعددة الفترات على آخر فترة فقط
              </label>
              <span className="settings-row-desc">
                عند التفعيل، لا يُرسل تنبيه للعمل المرتبط بعدة فترات إلا قبل انتهاء آخر فترة مرتبطة به؛ الافتراضي التنبيه في كل فترة
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('mohasba:open-settings-section', {
                      detail: 'ntfy',
                    }),
                  );
                }}
              >
                إعدادات ntfy
              </button>
              <label className="settings-switch-wrap">
                <input
                  id="pref-ntfy-multi-bound-last-only-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="pref-ntfy-multi-bound-last-only"
                  checked={settings.ntfy_multi_bound_last_only ?? false}
                  disabled={!isOnline}
                  onChange={(e) => {
                    const next = e.target.checked;
                    commitPatch(
                      { ntfy_multi_bound_last_only: next },
                      next
                        ? 'تم قصر تنبيه ntfy للأعمال متعددة الفترات على آخر فترة فقط.'
                        : 'تم تفعيل تنبيه ntfy للأعمال متعددة الفترات في كل فترة مرتبطة.',
                    );
                  }}
                />
              </label>
            </div>
          </div>
        </div>
      </section>

      <CrosshairPrefsCard />
      <FontScalePrefsCard />
      <HelpInstallSupportCard
        onInstallFeedback={(text) => setFeedback({ text, isError: false })}
      />
    </div>
  );
}
