'use client';

import React, { useCallback, useSyncExternalStore } from 'react';
import { AR_STRINGS, type DefaultHomeView } from '@/domain';
import {
  IconBell,
  IconCalendar,
  IconDownload,
  IconKeyboard,
  IconLock,
  IconNow,
  IconRefresh,
  IconSettings,
  IconTarget,
} from '../icons';
import { LegalDocumentLinks } from '../legal/legal-modal';

function IconServerShield() {
  return (
    <svg
      className="icon icon-sm"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3l7 3v6c0 4.5-3 7.8-7 9-4-1.2-7-4.5-7-9V6l7-3z" />
      <path d="M9.5 12l1.8 1.8 3.2-3.6" />
    </svg>
  );
}

function IconDesktopMonitor() {
  return (
    <svg
      className="icon icon-sm"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8" />
      <path d="M12 16v4" />
    </svg>
  );
}

function IconAndroidPhone() {
  return (
    <svg
      className="icon icon-sm"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="6" y="2" width="12" height="20" rx="2.5" />
      <path d="M10.5 18h3" />
    </svg>
  );
}

export type SettingsSectionKey =
  | 'general'
  | 'periods'
  | 'actions'
  | 'rollover'
  | 'alarms'
  | 'desktop'
  | 'android'
  | 'notifications'
  | 'shortcuts'
  | 'backup'
  | 'account'
  | 'owner';

export type SettingsNavGroupId = 'core' | 'system';

export const VALID_SECTION_KEYS = new Set<string>([
  'general',
  'periods',
  'actions',
  'rollover',
  'alarms',
  'desktop',
  'android',
  'notifications',
  'shortcuts',
  'backup',
  'account',
  'owner',
]);

export interface SettingsAccessCapabilities {
  isOwner: boolean;
  isDesktopSurface: boolean;
  isAndroidSurface?: boolean;
  isNative: boolean;
  hideDesktopOnlyControls: boolean;
}

/**
 * Single source of truth ensuring activeSection and rendered content never desync
 * across deep-links, localStorage snapshots, role changes, or viewport/runtime modes.
 */
export function resolveAccessibleSection(
  rawKey: string | null | undefined,
  caps: SettingsAccessCapabilities,
): SettingsSectionKey {
  const normalizedKey = rawKey === 'ntfy' ? 'notifications' : rawKey;
  if (!normalizedKey || !VALID_SECTION_KEYS.has(normalizedKey)) return 'general';
  const key = normalizedKey as SettingsSectionKey;
  if (key === 'owner' && !caps.isOwner) return 'general';
  if (key === 'desktop' && !caps.isDesktopSurface) return 'general';
  if (key === 'android' && !caps.isAndroidSurface) return 'general';
  if (key === 'notifications' && caps.isNative) return 'alarms';
  if (key === 'shortcuts' && caps.hideDesktopOnlyControls) return 'general';
  return key;
}

const ACTIVE_SECTION_STORAGE_KEY = 'mohasba.ui.settings-active-section';
const ACTIVE_SECTION_EVENT = 'mohasba:settings-active-section-change';
let memoryActiveSection: SettingsSectionKey = 'general';
let useMemoryActiveSectionFallback = false;

function subscribeActiveSection(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === ACTIVE_SECTION_STORAGE_KEY) {
      useMemoryActiveSectionFallback = false;
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(ACTIVE_SECTION_EVENT, listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(ACTIVE_SECTION_EVENT, listener);
  };
}

function getActiveSectionSnapshot(): SettingsSectionKey {
  if (typeof window === 'undefined') return 'general';
  if (useMemoryActiveSectionFallback) return memoryActiveSection;
  try {
    const raw = window.localStorage.getItem(ACTIVE_SECTION_STORAGE_KEY);
    if (raw && VALID_SECTION_KEYS.has(raw)) {
      return raw as SettingsSectionKey;
    }
  } catch {
    return memoryActiveSection;
  }
  return 'general';
}

function getActiveSectionServerSnapshot(): SettingsSectionKey {
  return 'general';
}

export function useActiveSettingsSection(): readonly [
  SettingsSectionKey,
  (next: SettingsSectionKey) => void,
] {
  const activeSection = useSyncExternalStore(
    subscribeActiveSection,
    getActiveSectionSnapshot,
    getActiveSectionServerSnapshot,
  );

  const setActiveSection = useCallback((next: SettingsSectionKey) => {
    memoryActiveSection = next;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(ACTIVE_SECTION_STORAGE_KEY, next);
        useMemoryActiveSectionFallback = false;
      } catch {
        useMemoryActiveSectionFallback = true;
      }
      window.dispatchEvent(new Event(ACTIVE_SECTION_EVENT));
    }
  }, []);

  return [activeSection, setActiveSection] as const;
}

const COMPACT_MEDIA_QUERY = '(max-width: 899px)';

function subscribeCompactViewport(listener: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia(COMPACT_MEDIA_QUERY);
  mq.addEventListener('change', listener);
  return () => mq.removeEventListener('change', listener);
}

function getCompactViewportSnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(COMPACT_MEDIA_QUERY).matches;
}

/**
 * SSR-safe responsive viewport detector (`< 900px`). Returns `false` during SSR
 * and initial hydration snapshot so Next.js never throws hydration mismatches.
 */
export function useCompactViewport(): boolean {
  return useSyncExternalStore(
    subscribeCompactViewport,
    getCompactViewportSnapshot,
    () => false,
  );
}

export const HOME_VIEW_LABELS: Record<DefaultHomeView, string> = {
  now: 'الآن',
  week: 'الجدول الأسبوعي',
  qadaa: 'القضاء',
  analytics: 'التحليلات',
};

export interface NavSectionDefinition {
  key: SettingsSectionKey;
  groupId: SettingsNavGroupId;
  navLabel: string;
  paneTitle: string;
  subtitle: string;
  tooltipDesc: string;
  keywords: string;
  icon: React.ReactNode;
}

export const NAV_GROUPS: ReadonlyArray<{
  id: SettingsNavGroupId;
  label: string;
}> = [
  { id: 'core', label: 'الأساسية' },
  { id: 'system', label: 'النظام والمتقدم' },
];

export const NAV_SECTIONS: readonly NavSectionDefinition[] = [
  {
    key: 'general',
    groupId: 'core',
    navLabel: 'التفضيلات والعرض',
    paneTitle: 'التفضيلات والعرض العام',
    subtitle:
      'الشاشة الافتراضية، التاريخ الهجري، حجم الخط، وخيارات متقدمة للعرض وإتمام الفترات.',
    tooltipDesc:
      'الشاشة الرئيسية، التاريخ الهجري، حجم الخط، شريط الاستدراك، وخيارات الجدول المتقدمة.',
    keywords:
      'عام التفضيلات العرض الشاشة الافتراضية جدول enter استدراك مؤثرات احتفال تظليل crosshair حجم الخط هجري تاريخ تثبيت pwa نسبة',
    icon: <IconSettings size="sm" />,
  },
  {
    key: 'actions',
    groupId: 'core',
    navLabel: 'الأعمال والأهداف',
    paneTitle: AR_STRINGS.settings.schemaSectionTitle,
    subtitle:
      'إدارة الأعمال اليومية، تطوير الأهداف مع حماية السجل التاريخي، وربط القضاء والمسجد.',
    tooltipDesc:
      'إضافة وتعديل الأعمال، تطوير نسخ الأهداف، خصائص القضاء والنسبة المئوية، والترتيب بالسحب.',
    keywords:
      'أعمال أهداف تطوير هدف قضاء نسبة مئوية مسجد أرشفة حذف سحب ترتيب',
    icon: <IconTarget size="sm" />,
  },
  {
    key: 'periods',
    groupId: 'core',
    navLabel: 'الفترات والمجموعات',
    paneTitle: 'الفترات والمجموعات',
    subtitle:
      'ترتيب فترات الصلاة الموقوتة والمجموعات اليومية المرنة وضبط أوقات بدايتها ونهايتها.',
    tooltipDesc:
      'إدارة الفترات الموقوتة والمجموعات اليومية، إعادة الترتيب، الأرشفة، وتوقيت كل فترة.',
    keywords:
      'فترات مجموعات صلاة فجر ظهر عصر مغرب عشاء ضحى قيام موقوتة يومية ترتيب أرشفة',
    icon: <IconNow size="sm" />,
  },
  {
    key: 'rollover',
    groupId: 'core',
    navLabel: 'المواقيت واليوم المحاسبي',
    paneTitle: AR_STRINGS.settings.rolloverSectionTitle,
    subtitle:
      'تحديد بداية اليوم المحاسبي والمدينة وبداية الأسبوع، مع ضبط دقيق للمواقيت والإزاحة.',
    tooltipDesc:
      'اختيار ترحيل الفجر أو منتصف الليل، المدينة، الإحداثيات، المذهب، وضبط دقائق الأذان.',
    keywords:
      'مواقيت صلاة أذان فجر منتصف ليل موقع مدينة منطقة زمنية مذهب إزاحة دقائق حساب',
    icon: <IconCalendar size="sm" />,
  },
  {
    key: 'alarms',
    groupId: 'core',
    navLabel: 'المنبهات وأوقات الهدوء',
    paneTitle: 'المنبهات وأوقات الهدوء',
    subtitle:
      'منبهات مخصصة بأصوات طبيعية هادئة، وأوقات هدوء الصلوات، وأوقات هدوء المحاضرات والنوم.',
    tooltipDesc:
      'إدارة المنبهات المتزامنة، أوقات هدوء الصلوات، أوقات الهدوء المخصصة، ومعاينة الجدول المحلي.',
    keywords:
      'منبه منبهات صوت أصوات طبيعية هدوء صلاة محاضرات نوم غفوة snooze فجر تذكير offline',
    icon: <IconNow size="sm" />,
  },
  {
    key: 'account',
    groupId: 'core',
    navLabel: 'الحساب والأمان',
    paneTitle: 'الحساب والأمان',
    subtitle:
      'الهوية والاسم الظاهر، ربط حساب Google، تعيين أو تغيير كلمة المرور، وإدارة الجلسات.',
    tooltipDesc:
      'الاسم الظاهر، ربط أو فك ربط Google، كلمة المرور، تسجيل الخروج من كل الأجهزة أو هذا الجهاز.',
    keywords:
      'حساب أمان هوية اسم ظاهر google جوجل ربط فك كلمة مرور جلسات خروج حذف',
    icon: <IconLock size="sm" />,
  },
  {
    key: 'desktop',
    groupId: 'system',
    navLabel: 'تطبيق سطح المكتب',
    paneTitle: 'إعدادات تطبيق سطح المكتب',
    subtitle:
      'صينية النظام، التشغيل التلقائي، كشف النشاط على الجهاز، مستوى الصوت، والاختصارات العالمية.',
    tooltipDesc:
      'التحكم في النافذة وصينية النظام، كشف التواجد، الصوت المحلي، الاختصارات العالمية، والتحديث التلقائي.',
    keywords:
      'سطح المكتب desktop tauri صينية النظام tray تشغيل تلقائي autostart اختصارات عالمية hotkeys صوت محلي تحديثات خمول idle',
    icon: <IconDesktopMonitor />,
  },
  {
    key: 'android',
    groupId: 'system',
    navLabel: 'تطبيق أندرويد',
    paneTitle: 'إعدادات تطبيق أندرويد',
    subtitle:
      'موثوقية المنبهات والبطارية، ويدجت الشاشة الرئيسية، أولوية سطح المكتب، وتحديثات التطبيق.',
    tooltipDesc:
      'فحص أذونات المنبهات الدقيقة، استثناء البطارية، خصوصية الويدجت وشاشة القفل، وتحديثات APK.',
    keywords:
      'أندرويد android ويدجت widget بطارية battery منبهات دقيقة exact alarm اهتزاز haptics تحديث apk sha256 شاشة القفل رياء',
    icon: <IconAndroidPhone />,
  },
  {
    key: 'shortcuts',
    groupId: 'system',
    navLabel: 'اختصارات لوحة المفاتيح',
    paneTitle: 'اختصارات لوحة المفاتيح',
    subtitle:
      'تخصيص اختصارات التنقل والأوامر العامة بما يناسب لوحتك مع كشف التعارضات تلقائياً.',
    tooltipDesc:
      'تعديل اختصارات لوحة المفاتيح القابلة للتخصيص واستعراض اختصارات خلايا الجدول.',
    keywords:
      'اختصارات لوحة مفاتيح كيبورد shortcut ctrl alt تراجع إعادة مظهر مزامنة',
    icon: <IconKeyboard size="sm" />,
  },
  {
    key: 'backup',
    groupId: 'system',
    navLabel: 'النسخ الاحتياطي والسجلات',
    paneTitle: 'النسخ الاحتياطي والسجلات',
    subtitle:
      'تصدير واستيراد JSON، مع القوالب وسجل الأحداث والتشخيص وتصفير الجدول.',
    tooltipDesc:
      'نسخة كاملة أو طوارئ، استيراد، دمج القوالب، تصفير آمن، سجل الأحداث والتشخيص.',
    keywords:
      'نسخ احتياطي تصدير استيراد json قوالب تصفير سجل أحداث تشخيص أداء',
    icon: <IconDownload size="sm" />,
  },
  {
    key: 'notifications',
    groupId: 'system',
    navLabel: 'التنبيهات',
    paneTitle: AR_STRINGS.settings.notificationsSectionTitle,
    subtitle:
      'تفعيل إشعارات الجهاز المباشرة (Web Push) وساعات الهدوء والملخص الليلي وتوقيت كل فترة.',
    tooltipDesc:
      'إشعارات Web Push المباشرة، ساعات الهدوء، الملخص الليلي، وتوقيت تنبيهات كل فترة.',
    keywords:
      'تنبيهات إشعارات web push إشعار جهاز هدوء ملخص ليلي نسخ احتياطي تذكير',
    icon: <IconBell size="sm" />,
  },
  {
    key: 'owner',
    groupId: 'system',
    navLabel: 'إدارة السيرفر',
    paneTitle: 'إدارة السيرفر',
    subtitle:
      'لوحة تحكم مدير السيرفر: صحة الخدمة، سياسة التسجيل، أكواد الدعوة، حسابات الأصدقاء، والإعلانات.',
    tooltipDesc:
      'إدارة الخادم، الدعوات، حسابات الأعضاء بخصوصية تامة، وإعلانات الجرس.',
    keywords: 'إدارة سيرفر مالك owner دعوات تسجيل حسابات إعلانات صحة',
    icon: <IconServerShield />,
  },
];

export function SettingsVersionFooter({
  variant,
  displayVersion,
  serverAheadVersion,
  isOnline,
  onOpenChangelog,
  onCheckForUpdates,
}: {
  variant: 'desktop' | 'mobile';
  displayVersion: string;
  serverAheadVersion?: string | null;
  isOnline: boolean;
  onOpenChangelog?: () => void;
  onCheckForUpdates?: () => void;
}) {
  return (
    <div
      className={`settings-version-footer is-${variant}`}
      data-testid={
        variant === 'desktop'
          ? 'settings-version-footer'
          : 'settings-version-footer-mobile'
      }
    >
      <div className="settings-version-meta">
        <span className="settings-version-title">
          جدول المحاسبة · <bdi dir="ltr">v{displayVersion}</bdi>
        </span>
        {serverAheadVersion && (
          <span
            className="panel-meta nums"
            data-testid={`settings-server-ahead-${variant}`}
          >
            يتوفر على الخادم <bdi dir="ltr">v{serverAheadVersion}</bdi>
          </span>
        )}
      </div>
      <div className="settings-version-actions">
        <button
          type="button"
          className="btn btn-sm"
          data-testid={`settings-open-changelog-${variant}`}
          onClick={() => onOpenChangelog?.()}
        >
          <span>سجل التحديثات</span>
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-testid={`settings-check-updates-${variant}`}
          disabled={!isOnline}
          onClick={() => onCheckForUpdates?.()}
        >
          <IconRefresh size="sm" />
          <span>فحص التحديثات</span>
        </button>
      </div>
      <div className="settings-version-legal">
        <LegalDocumentLinks variant="inline" />
      </div>
    </div>
  );
}
