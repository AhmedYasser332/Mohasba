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
import { useCrosshairPrefs } from '../../utils/crosshair-prefs';
import { usePersistedBoolean } from '../../utils/disclosure-storage';
import { useFontScalePrefs } from '../../utils/font-scale-prefs';
import { Tooltip } from '../tooltip';
import {
  CrosshairPrefsCard,
  isCrosshairCustomized,
} from './general/crosshair-prefs-card';
import { FontScalePrefsCard } from './general/font-scale-prefs-card';
import {
  APP_BADGE_MODE_OPTIONS,
  ENTER_KEY_MODE_OPTIONS,
  HOME_VIEW_OPTIONS,
  WEEK_MODE_OPTIONS,
} from './general/general-options';
import { HelpInstallSupportCard } from './general/help-install-support-card';
import {
  SettingsAdvancedDrawer,
  useSettingsNavigation,
} from './settings-advanced-drawer';

export function GeneralPreferencesSection() {
  const { settings, isOnline, updateSettings } = useMohasba();
  const { hideDesktopOnlyControls } = useSettingsNavigation();
  const fontScalePrefs = useFontScalePrefs();
  const crosshairPrefs = useCrosshairPrefs();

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
      exclude_percentage_from_bulk_done: boolean;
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

  let advancedModifiedCount = 0;
  if (settings.exclude_percentage_from_bulk_done === true) {
    advancedModifiedCount += 1;
  }
  if (settings.exclude_multi_bound_from_bulk_done === true) {
    advancedModifiedCount += 1;
  }
  if ((settings.show_normal_day_badge ?? true) === false) {
    advancedModifiedCount += 1;
  }
  if ((settings.app_badge_mode ?? 'current_period') !== 'current_period') {
    advancedModifiedCount += 1;
  }
  if (!hideDesktopOnlyControls) {
    if ((settings.enter_key_mode ?? 'editor') !== 'editor') {
      advancedModifiedCount += 1;
    }
    if (fontScalePrefs.weekScale !== null) {
      advancedModifiedCount += 1;
    }
    if (isCrosshairCustomized(crosshairPrefs)) {
      advancedModifiedCount += 1;
    }
  }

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

      {/* Essentials: Navigation, Hijri, Catch-Up & Celebrations */}
      <section className="settings-group" aria-labelledby="group-nav-defaults">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="group-nav-defaults" className="settings-group-title">
              العرض والتصفح الأساسي
            </h3>
            <p className="settings-group-desc">
              أكثر الإعدادات اليومية استخداماً لتجربة قراءة وتسجيل مريحة عبر جميع أجهزتك.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div
            className="settings-row"
            data-setting-id="pref-default-home-view"
          >
            <div className="settings-row-info">
              <span className="settings-row-title" id="default-home-view-label">
                الشاشة الافتراضية عند فتح التطبيق
              </span>
              <span className="settings-row-desc">
                يُطبق هذا الخيار عند فتح التطبيق مباشرة، بينما تفتح التنبيهات على وجهتها المحددة.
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

          {!hideDesktopOnlyControls && (
            <div
              className="settings-row"
              data-setting-id="pref-default-week-mode"
            >
              <div className="settings-row-info">
                <span
                  className="settings-row-title"
                  id="default-week-mode-label"
                >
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
          )}

          <div className="settings-row" data-setting-id="pref-show-hijri-date">
            <div className="settings-row-info">
              <label
                htmlFor="pref-show-hijri-date-input"
                className="settings-row-title"
              >
                عرض التاريخ الهجري
              </label>
              <span className="settings-row-desc">
                يعرض التاريخ الهجري (تقويم أم القرى) بجانب الميلادي في شاشة «الآن» والجدول الأسبوعي.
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
                        ? 'تم تفعيل عرض التاريخ الهجري.'
                        : 'تم إخفاء التاريخ الهجري.',
                    );
                  }}
                />
              </label>
            </div>
          </div>

          <div
            className="settings-row"
            data-setting-id="pref-show-catchup-banner"
          >
            <div className="settings-row-info">
              <label
                htmlFor="pref-show-catchup-input"
                className="settings-row-title"
              >
                شريط استدراك آخر 48 ساعة في شاشة الآن
              </label>
              <span className="settings-row-desc">
                عند إيقافه تبقى شاشة «الآن» أخف، وتستمر متابعة العناصر المنتهية في شاشة «القضاء».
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

          <div
            className="settings-row"
            data-setting-id="pref-celebration-sound"
          >
            <div className="settings-row-info">
              <label
                htmlFor="pref-celebrations-input"
                className="settings-row-title"
              >
                المؤثرات البصرية الهادئة عند الإنجاز
              </label>
              <span className="settings-row-desc">
                تأثير لطيف عند تسجيل «تم» أو إتمام فترة بالكامل (بدون أي أصوات موسيقية — يُحفظ على هذا الجهاز).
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
        </div>
      </section>

      <FontScalePrefsCard mode="app" />

      {/* Contextual Advanced Drawer */}
      <SettingsAdvancedDrawer
        id="general-advanced"
        title="إعدادات متقدمة للعرض وإتمام الفترات"
        subtitle="استبعاد النسب والأعمال متعددة الفترات من «تم الفترة بالكامل»، الشارات، وخيارات الجدول للحاسوب."
        modifiedCount={advancedModifiedCount}
      >
        <section
          className="settings-group"
          aria-label="إعدادات متقدمة للعرض وإتمام الفترات"
        >
          <div className="settings-group-body">
            <div
              className="settings-row"
              data-setting-id="pref-exclude-percentage-from-bulk-done"
            >
              <div className="settings-row-info">
                <label
                  htmlFor="pref-exclude-percentage-from-bulk-done-input"
                  className="settings-row-title"
                >
                  استبعاد الأعمال ذات النسبة (%) من زر «تم الفترة بالكامل»
                </label>
                <span className="settings-row-desc">
                  افتراضياً يشمل زر «تم الفترة بالكامل» الأعمال ذات النسبة (ويسجلها 100% / تم دون مساس بما سُجل مسبقاً). فعّل هذا الخيار إذا أردت تسجيلها يدوياً دائماً.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="pref-exclude-percentage-from-bulk-done-input"
                    type="checkbox"
                    className="settings-switch"
                    data-testid="pref-exclude-percentage-from-bulk-done"
                    checked={
                      settings.exclude_percentage_from_bulk_done ?? false
                    }
                    disabled={!isOnline}
                    onChange={(e) => {
                      const next = e.target.checked;
                      commitPatch(
                        { exclude_percentage_from_bulk_done: next },
                        next
                          ? 'تم استبعاد الأعمال ذات النسبة (%) من زر «تم الفترة بالكامل».'
                          : 'يشمل زر «تم الفترة بالكامل» الآن جميع الأعمال المتبقية بما فيها ذات النسبة.',
                      );
                    }}
                  />
                </label>
              </div>
            </div>

            <div
              className="settings-row"
              data-setting-id="pref-exclude-multi-bound-from-bulk-done"
            >
              <div className="settings-row-info">
                <label
                  htmlFor="pref-exclude-multi-bound-bulk-done-input"
                  className="settings-row-title"
                >
                  استثناء الأعمال متعددة الفترات من «تم الكل» قبل آخر فترة
                </label>
                <span className="settings-row-desc">
                  عند التفعيل، لا يعلّم زر تم الكل العمل المرتبط بأكثر من فترة صلاة إلا في آخر فترة مرتبطة به.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="pref-exclude-multi-bound-bulk-done-input"
                    type="checkbox"
                    className="settings-switch"
                    data-testid="pref-exclude-multi-bound-bulk-done"
                    checked={
                      settings.exclude_multi_bound_from_bulk_done ?? false
                    }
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

            <div
              className="settings-row"
              data-setting-id="pref-show-normal-day-badge"
            >
              <div className="settings-row-info">
                <label
                  htmlFor="pref-show-normal-day-badge-input"
                  className="settings-row-title"
                >
                  إظهار نقطة مؤشر «يوم اعتيادي» في الجدول الأسبوعي
                </label>
                <span className="settings-row-desc">
                  يعرض نقطة صغيرة بجانب الأعمال المضمّنة في زر يوم اعتيادي داخل الجدول الأسبوعي.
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

            <div className="settings-row" data-setting-id="pref-app-badge-mode">
              <div className="settings-row-info">
                <span className="settings-row-title" id="app-badge-mode-label">
                  عدّاد أيقونة التطبيق (<bdi dir="ltr">App Badge</bdi>)
                </span>
                <span className="settings-row-desc">
                  يحدّث الرقم الظاهر على أيقونة التطبيق المثبت (PWA) في الأنظمة الداعمة.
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
                      (settings.app_badge_mode ?? 'current_period') ===
                      opt.value;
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

            {!hideDesktopOnlyControls && (
              <div
                className="settings-row"
                data-setting-id="pref-enter-key-mode"
              >
                <div className="settings-row-info">
                  <span
                    className="settings-row-title"
                    id="enter-key-mode-label"
                  >
                    سلوك مفتاح Enter في الجدول الأسبوعي
                  </span>
                  <span className="settings-row-desc">
                    اختر بين فتح محرر الخانة فوراً أو الانتقال عمودياً للصف التالي.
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
            )}
          </div>
        </section>

        {!hideDesktopOnlyControls && <FontScalePrefsCard mode="week" />}
        {!hideDesktopOnlyControls && <CrosshairPrefsCard />}
      </SettingsAdvancedDrawer>

      <HelpInstallSupportCard
        onInstallFeedback={(text) => setFeedback({ text, isError: false })}
      />
    </div>
  );
}
