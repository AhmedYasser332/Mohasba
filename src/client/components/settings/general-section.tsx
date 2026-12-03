'use client';

import React, { useState } from 'react';
import type {
  DefaultHomeView,
  DefaultWeekMode,
  EnterKeyMode,
  KnownShortcutActionId,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import {
  DEFAULT_CROSSHAIR_PREFS,
  resetCrosshairPrefs,
  updateCrosshairPrefs,
  useCrosshairPrefs,
  type CrosshairDisplayMode,
  type CrosshairMotionMode,
} from '../../utils/crosshair-prefs';
import { CELEBRATIONS_STORAGE_KEY } from '../../utils/celebration';
import { usePersistedBoolean } from '../../utils/disclosure-storage';
import { Tooltip } from '../tooltip';

const HOME_VIEW_OPTIONS: ReadonlyArray<{
  value: DefaultHomeView;
  label: string;
  desc: string;
  shortcutId: KnownShortcutActionId;
}> = [
  {
    value: 'now',
    label: 'الآن',
    desc: 'يفتح على الفترة الحالية مباشرة للتسجيل السريع في أقل من 3 ثوانٍ.',
    shortcutId: 'nav_now',
  },
  {
    value: 'week',
    label: 'الجدول الأسبوعي',
    desc: 'يفتح مصفوفة الأسبوع كاملة لمتابعة جميع الفترات والأعمال.',
    shortcutId: 'nav_week',
  },
  {
    value: 'qadaa',
    label: 'القضاء',
    desc: 'يفتح مباشرة على قائمة الفوائت والاستدراك لتصفيتها.',
    shortcutId: 'nav_qadaa',
  },
  {
    value: 'analytics',
    label: 'التحليلات',
    desc: 'يفتح لوحة الالتزام ونقاط الضعف ومؤشرات القضاء.',
    shortcutId: 'nav_analytics',
  },
];

const WEEK_MODE_OPTIONS: ReadonlyArray<{
  value: DefaultWeekMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'standard',
    label: 'العرض المريح',
    desc: 'جدول واسع مع مجموعات قابلة للطي ومساحة أوضح للنصوص.',
  },
  {
    value: 'one_glance',
    label: 'نظرة واحدة',
    desc: 'يقسّم الفترات والمجموعات في عمودين لرؤية الأسبوع كاملاً دون تمرير.',
  },
];

const ENTER_KEY_MODE_OPTIONS: ReadonlyArray<{
  value: EnterKeyMode;
  label: string;
  desc: string;
  shortcut: readonly string[];
}> = [
  {
    value: 'editor',
    label: 'فتح محرر الخانة (الافتراضي)',
    desc: 'يفتح نافذة تعديل الحالة والنسبة المئوية والملاحظة للخانة المحددة.',
    shortcut: ['Enter'],
  },
  {
    value: 'move_down',
    label: 'الانتقال للصف التالي (مثل Excel)',
    desc: 'ينقل التركيز للعمل التالي عمودياً؛ ويمكنك الضغط على F2 لفتح المحرر.',
    shortcut: ['Enter', 'F2'],
  },
];

const CROSSHAIR_MODE_OPTIONS: ReadonlyArray<{
  value: CrosshairDisplayMode;
  label: string;
  desc: string;
}> = [
  { value: 'both', label: 'الصف والعمود', desc: 'يُبرز صف العمل وعمود اليوم معاً.' },
  { value: 'row', label: 'الصف فقط', desc: 'يُبرز صف العمل الأفقي لتتبع أيامه.' },
  { value: 'col', label: 'العمود فقط', desc: 'يُبرز عمود اليوم الرأسي فقط.' },
  { value: 'off', label: 'إيقاف', desc: 'يعطّل التظليل بالكامل عند تحريك المؤشر.' },
];

const CROSSHAIR_MOTION_OPTIONS: ReadonlyArray<{
  value: CrosshairMotionMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'instant',
    label: 'فوري (0ms)',
    desc: 'ينتقل التظليل فورياً مع المؤشر دون أي تأخير حركي.',
  },
  {
    value: 'smooth',
    label: 'انزلاق ناعم',
    desc: 'يتحرّك التظليل بانسيابية هادئة مع احترام تقليل الحركة في النظام.',
  },
];

export function GeneralPreferencesSection() {
  const { settings, isOnline, updateSettings } = useMohasba();
  const crosshairPrefs = useCrosshairPrefs();
  const [celebrationsEnabled, setCelebrationsEnabled] = usePersistedBoolean(
    CELEBRATIONS_STORAGE_KEY,
    true,
  );
  const [busy, setBusy] = useState(false);
  const [pendingCatchup, setPendingCatchup] = useState<boolean | null>(null);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  if (!settings) return null;

  const isDefaultCrosshair =
    crosshairPrefs.mode === DEFAULT_CROSSHAIR_PREFS.mode &&
    crosshairPrefs.opacity === DEFAULT_CROSSHAIR_PREFS.opacity &&
    crosshairPrefs.motion === DEFAULT_CROSSHAIR_PREFS.motion &&
    crosshairPrefs.showHeaderIndicator ===
      DEFAULT_CROSSHAIR_PREFS.showHeaderIndicator &&
    crosshairPrefs.showFocusFallback ===
      DEFAULT_CROSSHAIR_PREFS.showFocusFallback &&
    crosshairPrefs.coverPeriodColumn ===
      DEFAULT_CROSSHAIR_PREFS.coverPeriodColumn;

  const commitPatch = async (
    patch: Partial<{
      default_home_view: DefaultHomeView;
      default_week_mode: DefaultWeekMode;
      enter_key_mode: EnterKeyMode;
      show_catchup_banner: boolean;
    }>,
    successText: string,
  ) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateSettings(patch);
      if (res.ok) {
        setFeedback({ text: successText, isError: false });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر حفظ التفضيلات.',
          isError: true,
        });
      }
    } finally {
      setPendingCatchup(null);
      setBusy(false);
    }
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
                        disabled={!isOnline || busy}
                        onClick={() => {
                          if (!checked) {
                            void commitPatch(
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
                        disabled={!isOnline || busy}
                        onClick={() => {
                          if (!checked) {
                            void commitPatch(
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
                        disabled={!isOnline || busy}
                        onClick={() => {
                          if (!checked) {
                            void commitPatch(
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
              <Tooltip
                content="تبديل شريط استدراك 48 ساعة"
                description="يُظهر تنبيهاً مختصراً في أعلى شاشة الآن عند وجود أعمال منتهية غير مسجّلة خلال آخر يومين."
              >
                <label className="settings-switch-wrap">
                  <input
                    id="pref-show-catchup-input"
                    type="checkbox"
                    className="settings-switch"
                    data-testid="pref-show-catchup-banner"
                    checked={pendingCatchup ?? settings.show_catchup_banner}
                    disabled={!isOnline || busy}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setPendingCatchup(next);
                      void commitPatch(
                        { show_catchup_banner: next },
                        next
                          ? 'تم تفعيل شريط استدراك الخانات غير المسجلة في شاشة الآن.'
                          : 'تم إخفاء شريط الاستدراك من شاشة الآن مع بقاء تبويب الاستدراك في القضاء.',
                      );
                    }}
                  />
                </label>
              </Tooltip>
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
              <Tooltip
                content="تبديل المؤثرات البصرية الهادئة"
                description="تأثيرات صامتة وخفيفة عند إكمال فترة أو يوم كامل؛ تُحفظ محلياً في هذا المتصفح فقط."
              >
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
              </Tooltip>
            </div>
          </div>
        </div>
      </section>

      {/* Group 3: Desktop Crosshair Preferences + Live Mini Preview */}
      <section
        className="settings-group"
        data-testid="pref-crosshair-section"
        aria-labelledby="group-crosshair"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="group-crosshair" className="settings-group-title">
              تظليل الصف والعمود في الجدول (الحاسوب)
            </h3>
            <p className="settings-group-desc">
              تحكم كامل في وضع التظليل، شدة الشفافية، ونعومة الانزلاق — يُحفظ فورياً على هذا الجهاز دون الحاجة للاتصال.
            </p>
          </div>
          <div className="settings-group-actions">
            <Tooltip
              content="استعادة إعدادات التظليل الافتراضية"
              description="يُعيد وضع التظليل وشدة الشفافية وخيارات الانزلاق للقيم القياسية."
            >
              <button
                type="button"
                className="btn btn-sm"
                data-testid="pref-crosshair-reset"
                disabled={isDefaultCrosshair}
                onClick={() => {
                  resetCrosshairPrefs();
                }}
              >
                استعادة الافتراضي
              </button>
            </Tooltip>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <div className="crosshair-prefs-grid">
            <div className="crosshair-prefs-controls">
              <div className="pref-block">
                <span className="pref-heading" id="crosshair-mode-label">
                  وضع التظليل
                </span>
                <div
                  className="pref-seg-group"
                  role="radiogroup"
                  aria-labelledby="crosshair-mode-label"
                >
                  {CROSSHAIR_MODE_OPTIONS.map((opt) => {
                    const checked = crosshairPrefs.mode === opt.value;
                    return (
                      <Tooltip
                        key={opt.value}
                        content={`تظليل: ${opt.label}`}
                        description={opt.desc}
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          className="pref-seg-btn"
                          data-testid={`pref-crosshair-mode-${opt.value}`}
                          onClick={() =>
                            updateCrosshairPrefs({ mode: opt.value })
                          }
                        >
                          {opt.label}
                        </button>
                      </Tooltip>
                    );
                  })}
                </div>
              </div>

              {crosshairPrefs.mode !== 'off' && (
                <>
                  <div className="pref-block">
                    <div className="crosshair-slider-row">
                      <label
                        htmlFor="crosshair-opacity-range"
                        className="pref-heading"
                      >
                        شدة الشفافية
                      </label>
                      <span
                        className="count-chip nums"
                        data-testid="pref-crosshair-opacity-value"
                      >
                        {crosshairPrefs.opacity}%
                      </span>
                    </div>
                    <Tooltip
                      content="ضبط شدة شفافية التظليل"
                      description="تحكم في وضوح خط التظليل من 20% (خفيف) حتى 220% (واضح)."
                    >
                      <input
                        id="crosshair-opacity-range"
                        type="range"
                        min={20}
                        max={220}
                        step={10}
                        value={crosshairPrefs.opacity}
                        data-testid="pref-crosshair-opacity"
                        className="crosshair-range-input"
                        aria-label="شدة شفافية تظليل الصف والعمود"
                        onChange={(e) =>
                          updateCrosshairPrefs({
                            opacity: Number(e.target.value),
                          })
                        }
                      />
                    </Tooltip>
                    <div className="crosshair-range-labels nums">
                      <span>خفيف جداً (20%)</span>
                      <span>متوازن (100%)</span>
                      <span>واضح (220%)</span>
                    </div>
                  </div>

                  <div className="pref-block">
                    <span className="pref-heading" id="crosshair-motion-label">
                      نعومة الحركة
                    </span>
                    <div
                      className="pref-seg-group"
                      role="radiogroup"
                      aria-labelledby="crosshair-motion-label"
                    >
                      {CROSSHAIR_MOTION_OPTIONS.map((opt) => {
                        const checked = crosshairPrefs.motion === opt.value;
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
                              data-testid={`pref-crosshair-motion-${opt.value}`}
                              onClick={() =>
                                updateCrosshairPrefs({ motion: opt.value })
                              }
                            >
                              {opt.label}
                            </button>
                          </Tooltip>
                        );
                      })}
                    </div>
                  </div>

                  <div className="crosshair-toggles-list">
                    {(crosshairPrefs.mode === 'both' ||
                      crosshairPrefs.mode === 'col') && (
                      <Tooltip
                        content="تظليل رأس عمود اليوم"
                        description="يضيف خطاً وشريطاً خفيفاً أعلى عنوان اليوم المطابق لموضع المؤشر."
                      >
                        <label className="crosshair-mini-toggle">
                          <input
                            type="checkbox"
                            data-testid="pref-crosshair-header-indicator"
                            checked={crosshairPrefs.showHeaderIndicator}
                            onChange={(e) =>
                              updateCrosshairPrefs({
                                showHeaderIndicator: e.target.checked,
                              })
                            }
                          />
                          <span>
                            إظهار شريط وخط التظليل على عنوان اليوم بالأعلى
                          </span>
                        </label>
                      </Tooltip>
                    )}

                    <Tooltip
                      content="إبقاء التظليل على الخانة المحددة"
                      description="عند خروج المؤشر من الجدول، يستمر التظليل على آخر خانة نشطة بلوحة المفاتيح."
                    >
                      <label className="crosshair-mini-toggle">
                        <input
                          type="checkbox"
                          data-testid="pref-crosshair-focus-fallback"
                          checked={crosshairPrefs.showFocusFallback}
                          onChange={(e) =>
                            updateCrosshairPrefs({
                              showFocusFallback: e.target.checked,
                            })
                          }
                        />
                        <span>
                          إبقاء التظليل على الخانة المحددة بعد إبعاد الماوس
                        </span>
                      </label>
                    </Tooltip>

                    {(crosshairPrefs.mode === 'both' ||
                      crosshairPrefs.mode === 'row') && (
                      <Tooltip
                        content="تمديد التظليل فوق عمود الفترة"
                        description="يمتد تظليل الصف ليشمل اسم الفترة في وضع «نظرة واحدة»."
                      >
                        <label className="crosshair-mini-toggle">
                          <input
                            type="checkbox"
                            data-testid="pref-crosshair-cover-period"
                            checked={crosshairPrefs.coverPeriodColumn}
                            onChange={(e) =>
                              updateCrosshairPrefs({
                                coverPeriodColumn: e.target.checked,
                              })
                            }
                          />
                          <span>
                            تمديد تظليل الصف فوق عمود «الفترة» في وضع نظرة واحدة
                          </span>
                        </label>
                      </Tooltip>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Live Mini Preview */}
            <div
              className="crosshair-preview-box"
              aria-label="معاينة حية للتظليل"
              style={
                {
                  '--crosshair-strength': String(crosshairPrefs.opacity / 100),
                } as React.CSSProperties
              }
            >
              <span className="crosshair-preview-caption">معاينة حية</span>
              <div className="crosshair-preview-table" aria-hidden="true">
                <div className="crosshair-preview-row is-head">
                  <span className="cp-cell cp-period">الفترة</span>
                  <span className="cp-cell cp-title">العمل</span>
                  <span className="cp-cell">سبت</span>
                  <span
                    className={`cp-cell ${
                      (crosshairPrefs.mode === 'both' ||
                        crosshairPrefs.mode === 'col') &&
                      crosshairPrefs.showHeaderIndicator
                        ? 'is-head-lit'
                        : ''
                    }`}
                  >
                    أحد
                  </span>
                  <span className="cp-cell">اثنين</span>
                </div>
                {[0, 1, 2].map((rIdx) => {
                  const rowLit =
                    rIdx === 1 &&
                    (crosshairPrefs.mode === 'both' ||
                      crosshairPrefs.mode === 'row');
                  const colLit =
                    crosshairPrefs.mode === 'both' ||
                    crosshairPrefs.mode === 'col';
                  return (
                    <div key={rIdx} className="crosshair-preview-row">
                      <span
                        className={`cp-cell cp-period ${
                          rowLit && crosshairPrefs.coverPeriodColumn
                            ? 'is-row-lit'
                            : ''
                        }`}
                      >
                        {rIdx === 1 ? 'الفجر' : ''}
                      </span>
                      <span
                        className={`cp-cell cp-title ${rowLit ? 'is-row-lit' : ''}`}
                      >
                        {rIdx === 0
                          ? 'السنة'
                          : rIdx === 1
                            ? 'الجماعة'
                            : 'الأذكار'}
                      </span>
                      <span className={`cp-cell ${rowLit ? 'is-row-lit' : ''}`}>
                        <span className="cp-box" />
                      </span>
                      <span
                        className={`cp-cell ${rowLit ? 'is-row-lit' : ''} ${
                          colLit ? 'is-col-lit' : ''
                        }`}
                      >
                        <span className="cp-box is-done">✓</span>
                      </span>
                      <span className={`cp-cell ${rowLit ? 'is-row-lit' : ''}`}>
                        <span className="cp-box" />
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
