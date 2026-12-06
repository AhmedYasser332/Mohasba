'use client';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import type {
  AppBadgeMode,
  DefaultHomeView,
  DefaultWeekMode,
  EnterKeyMode,
  KnownShortcutActionId,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { formatDebugReportText, getDebugEvents } from '../../observability/debug-log';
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
import {
  APP_FONT_SCALE_MAX,
  APP_FONT_SCALE_MIN,
  DEFAULT_FONT_SCALE_PREFS,
  FONT_SCALE_STEP,
  WEEK_FONT_SCALE_MAX,
  WEEK_FONT_SCALE_MIN,
  resetFontScalePrefs,
  updateFontScalePrefs,
  useFontScalePrefs,
} from '../../utils/font-scale-prefs';
import { Tooltip } from '../tooltip';

const APP_FONT_PRESETS = [90, 100, 110, 120, 130] as const;
const WEEK_FONT_PRESETS = [110, 125, 140, 155] as const;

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

const APP_BADGE_MODE_OPTIONS: ReadonlyArray<{
  value: AppBadgeMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'off',
    label: 'مغلق',
    desc: 'لا يعرض أي عدّاد رقمي على أيقونة التطبيق المثبت.',
  },
  {
    value: 'current_period',
    label: 'المتبقي في الفترة الحالية',
    desc: 'يعرض عدد الأعمال المتبقية غير المسجلة في الفترة النشطة الآن.',
  },
  {
    value: 'today_remaining',
    label: 'متبقي اليوم كله',
    desc: 'يعرض إجمالي الأعمال غير المسجلة المتبقية في يومك المحاسبي.',
  },
  {
    value: 'open_qadaa',
    label: 'القضاء المفتوح',
    desc: 'يعرض عدد بنود القضاء المفتوحة التي تنتظر التسديد.',
  },
];

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function subscribeDisplayMode(listener: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia('(display-mode: standalone)');
  mq.addEventListener('change', listener);
  window.addEventListener('appinstalled', listener);
  return () => {
    mq.removeEventListener('change', listener);
    window.removeEventListener('appinstalled', listener);
  };
}

function getStandaloneSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone ===
        true,
  );
}

function getIosSafariSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) && !/CriOS|FxiOS|OPiOS|EdgiOS/.test(ua);
}

function subscribeNoop(): () => void {
  return () => {};
}

export function GeneralPreferencesSection() {
  const { settings, isOnline, updateSettings } = useMohasba();
  const crosshairPrefs = useCrosshairPrefs();
  const fontScalePrefs = useFontScalePrefs();
  const [celebrationsEnabled, setCelebrationsEnabled] = usePersistedBoolean(
    CELEBRATIONS_STORAGE_KEY,
    true,
  );
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [installPromptEvent, setInstallPromptEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [installedManually, setInstalledManually] = useState(false);
  const isStandaloneDisplay = useSyncExternalStore(
    subscribeDisplayMode,
    getStandaloneSnapshot,
    () => false,
  );
  const isStandalonePwa = isStandaloneDisplay || installedManually;
  const isIosSafari = useSyncExternalStore(
    subscribeNoop,
    getIosSafariSnapshot,
    () => false,
  );
  const [supportUrl, setSupportUrl] = useState<string | null>(null);
  const [supportCopyFeedback, setSupportCopyFeedback] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPromptEvent(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstalledManually(true);
      setInstallPromptEvent(null);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/auth/config', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { support_url?: string | null } | null) => {
        if (active && typeof data?.support_url === 'string' && data.support_url.trim()) {
          setSupportUrl(data.support_url.trim());
        }
      })
      .catch(() => {
        // Optional support link; ignore offline/network errors
      });
    return () => {
      active = false;
    };
  }, []);

  const handleInstallPwa = async () => {
    if (!installPromptEvent) return;
    try {
      await installPromptEvent.prompt();
      const choice = await installPromptEvent.userChoice;
      if (choice.outcome === 'accepted') {
        setInstalledManually(true);
        setInstallPromptEvent(null);
        setFeedback({
          text: 'تم تثبيت جدول المحاسبة على جهازك.',
          isError: false,
        });
      }
    } catch {
      // User dismissed or browser blocked prompt
    }
  };

  const handleCopySupportReport = async () => {
    const report = formatDebugReportText(getDebugEvents());
    try {
      if (
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(report);
        setSupportCopyFeedback('تم نسخ تقرير التشخيص (بدون أي بيانات خاصة) للحافظة.');
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = report;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setSupportCopyFeedback('تم نسخ تقرير التشخيص (بدون أي بيانات خاصة) للحافظة.');
    } catch {
      setSupportCopyFeedback('تعذر النسخ التلقائي — افتح «النسخ الاحتياطي والسجلات» لنسخه يدوياً.');
    }
  };

  if (!settings) return null;

  const isDefaultFontScale =
    fontScalePrefs.appScale === DEFAULT_FONT_SCALE_PREFS.appScale &&
    fontScalePrefs.weekScale === DEFAULT_FONT_SCALE_PREFS.weekScale;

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
                      <button
                        key={opt.value}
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
                          <button
                            key={opt.value}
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
                        );
                      })}
                    </div>
                  </div>

                  <div className="crosshair-toggles-list">
                    {(crosshairPrefs.mode === 'both' ||
                      crosshairPrefs.mode === 'col') && (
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
                    )}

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

                    {(crosshairPrefs.mode === 'both' ||
                      crosshairPrefs.mode === 'row') && (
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

      {/* Group 3b: Per-Device Font Scaling (Global App + Optional Independent Week Table) */}
      <section
        className="settings-group"
        data-testid="pref-font-scale-section"
        aria-labelledby="group-font-scale"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="group-font-scale" className="settings-group-title">
              حجم الخط والقراءة (على هذا الجهاز)
            </h3>
            <p className="settings-group-desc">
              اضبط حجم الخط العام للتطبيق، أو كبّر خط الجدول الأسبوعي بشكل مستقل ليبقى مقروءاً عند تصغير الصفحة للسكرين شوت.
            </p>
          </div>
          {!isDefaultFontScale && (
            <button
              type="button"
              className="btn"
              data-testid="pref-font-scale-reset"
              onClick={() => {
                resetFontScalePrefs();
              }}
            >
              إرجاع الافتراضي
            </button>
          )}
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="app-font-scale-range"
                className="settings-row-title"
              >
                حجم الخط العام للتطبيق
              </label>
              <span className="settings-row-desc">
                يُطبَّق على جميع الشاشات والقوائم في هذا الجهاز ({fontScalePrefs.appScale}%).
              </span>
            </div>
            <div className="settings-row-control font-scale-control-col">
              <div className="font-scale-presets" role="group" aria-label="مقاسات الخط العام">
                {APP_FONT_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`pref-seg-btn nums ${fontScalePrefs.appScale === preset ? 'is-selected' : ''}`}
                    aria-pressed={fontScalePrefs.appScale === preset}
                    data-testid={`pref-app-font-preset-${preset}`}
                    onClick={() => updateFontScalePrefs({ appScale: preset })}
                  >
                    {preset}%
                  </button>
                ))}
              </div>
              <div className="font-scale-slider-wrap">
                <input
                  id="app-font-scale-range"
                  type="range"
                  min={APP_FONT_SCALE_MIN}
                  max={APP_FONT_SCALE_MAX}
                  step={FONT_SCALE_STEP}
                  value={fontScalePrefs.appScale}
                  data-testid="pref-app-font-range"
                  className="crosshair-range-input"
                  onChange={(e) =>
                    updateFontScalePrefs({ appScale: Number(e.target.value) })
                  }
                />
                <span className="panel-meta nums" data-testid="pref-app-font-value">
                  {fontScalePrefs.appScale}%
                </span>
              </div>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title" id="week-font-mode-label">
                حجم خط الجدول الأسبوعي
              </span>
              <span className="settings-row-desc">
                افتراضياً يتبع الخط العام؛ ويمكنك تخصيصه وتكبيره للجدول فقط وقت تصغير المتصفح.
              </span>
            </div>
            <div className="settings-row-control font-scale-control-col">
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="week-font-mode-label"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={fontScalePrefs.weekScale === null}
                  className="pref-seg-btn"
                  data-testid="pref-week-font-inherit"
                  onClick={() => updateFontScalePrefs({ weekScale: null })}
                >
                  يتبع الخط العام
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={fontScalePrefs.weekScale !== null}
                  className="pref-seg-btn"
                  data-testid="pref-week-font-custom"
                  onClick={() =>
                    updateFontScalePrefs({
                      weekScale:
                        fontScalePrefs.weekScale ??
                        Math.min(
                          WEEK_FONT_SCALE_MAX,
                          Math.max(125, fontScalePrefs.appScale + 15),
                        ),
                    })
                  }
                >
                  تخصيص للجدول فقط
                </button>
              </div>

              {fontScalePrefs.weekScale !== null && (
                <>
                  <div
                    className="font-scale-presets"
                    role="group"
                    aria-label="مقاسات خط الجدول الأسبوعي"
                  >
                    {WEEK_FONT_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={`pref-seg-btn nums ${fontScalePrefs.weekScale === preset ? 'is-selected' : ''}`}
                        aria-pressed={fontScalePrefs.weekScale === preset}
                        data-testid={`pref-week-font-preset-${preset}`}
                        onClick={() => updateFontScalePrefs({ weekScale: preset })}
                      >
                        {preset}%
                      </button>
                    ))}
                  </div>
                  <div className="font-scale-slider-wrap">
                    <input
                      id="week-font-scale-range"
                      type="range"
                      min={WEEK_FONT_SCALE_MIN}
                      max={WEEK_FONT_SCALE_MAX}
                      step={FONT_SCALE_STEP}
                      value={fontScalePrefs.weekScale}
                      data-testid="pref-week-font-range"
                      className="crosshair-range-input"
                      aria-label="نسبة حجم خط الجدول الأسبوعي"
                      onChange={(e) =>
                        updateFontScalePrefs({
                          weekScale: Number(e.target.value),
                        })
                      }
                    />
                    <span
                      className="panel-meta nums"
                      data-testid="pref-week-font-value"
                    >
                      {fontScalePrefs.weekScale}%
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Group 4: Help & Interactive Tutorial */}
      <section className="settings-group" aria-labelledby="group-help-tutorial">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="group-help-tutorial" className="settings-group-title">
              المساعدة والجولة التعريفية
            </h3>
            <p className="settings-group-desc">
              دليل تفاعلي سريع للتعرّف على شاشة «الآن» والجدول الأسبوعي والقضاء في أي وقت.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">
                إعادة عرض الجولة التعريفية التفاعلية
              </span>
              <span className="settings-row-desc">
                تفتح الجولة التوجيهية من البداية لاستعراض المزايا الأساسية وطريقة التسجيل السريع.
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn"
                data-testid="replay-tutorial-btn"
                onClick={() => {
                  window.dispatchEvent(
                    new CustomEvent('mohasba:start-tutorial'),
                  );
                }}
              >
                إعادة الجولة التعريفية
              </button>
            </div>
          </div>
          <div className="settings-row" data-testid="pwa-install-card">
            <div className="settings-row-info">
              <span className="settings-row-title">
                تثبيت التطبيق على الجهاز (<bdi dir="ltr">PWA</bdi>)
              </span>
              <span className="settings-row-desc">
                {isStandalonePwa
                  ? 'التطبيق مثبّت ويعمل في نافذة مستقلة مع دعم كامل دون إنترنت.'
                  : isIosSafari
                    ? 'على آيفون (Safari): 1. اضغط زر المشاركة (Share) أسفل الشاشة — 2. اختر «إضافة إلى الشاشة الرئيسية» (Add to Home Screen).'
                    : installPromptEvent
                      ? 'ثبّت «جدول المحاسبة» على شاشتك الرئيسية لتسجيل أسرع وإشعارات أدق.'
                      : 'لتثبيت التطبيق افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».'}
              </span>
            </div>
            <div className="settings-row-control">
              {isStandalonePwa ? (
                <span className="rate-pill good">مثبّت على هذا الجهاز</span>
              ) : installPromptEvent ? (
                <button
                  type="button"
                  className="btn btn-live"
                  data-testid="pwa-install-btn"
                  onClick={() => {
                    void handleInstallPwa();
                  }}
                >
                  تثبيت التطبيق
                </button>
              ) : null}
            </div>
          </div>

          <div className="settings-row" data-testid="support-report-card">
            <div className="settings-row-info">
              <span className="settings-row-title">إبلاغ عن مشكلة أو اقتراح</span>
              <span className="settings-row-desc">
                انسخ تقرير التشخيص التقني (خالٍ تماماً من بياناتك وملاحظاتك الخاصة) وأرسله عند مواجهة أي خطأ.
              </span>
              {supportCopyFeedback && (
                <span className="panel-meta" role="status">
                  {supportCopyFeedback}
                </span>
              )}
            </div>
            <div className="settings-row-control">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn"
                  data-testid="copy-support-report-btn"
                  onClick={() => {
                    void handleCopySupportReport();
                  }}
                >
                  نسخ تقرير التشخيص
                </button>
                {supportUrl && (
                  <a
                    href={supportUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-live"
                    data-testid="support-external-link"
                  >
                    فتح رابط الدعم
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
