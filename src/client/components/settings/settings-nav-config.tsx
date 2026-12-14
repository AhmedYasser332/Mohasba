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
  IconSettings,
  IconTarget,
} from '../icons';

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

export type SettingsSectionKey =
  | 'general'
  | 'periods'
  | 'actions'
  | 'rollover'
  | 'alarms'
  | 'desktop'
  | 'ntfy'
  | 'shortcuts'
  | 'backup'
  | 'account'
  | 'owner';

export const VALID_SECTION_KEYS = new Set<string>([
  'general',
  'periods',
  'actions',
  'rollover',
  'alarms',
  'desktop',
  'ntfy',
  'shortcuts',
  'backup',
  'account',
  'owner',
]);

const ACTIVE_SECTION_STORAGE_KEY = 'mohasba.ui.settings-active-section';
const ACTIVE_SECTION_EVENT = 'mohasba:settings-active-section-change';
let memoryActiveSection: SettingsSectionKey = 'general';

function subscribeActiveSection(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === ACTIVE_SECTION_STORAGE_KEY) {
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
      } catch {
        // Fallback already stored in memoryActiveSection
      }
      window.dispatchEvent(new Event(ACTIVE_SECTION_EVENT));
    }
  }, []);

  return [activeSection, setActiveSection] as const;
}

export const HOME_VIEW_LABELS: Record<DefaultHomeView, string> = {
  now: 'الآن',
  week: 'الجدول الأسبوعي',
  qadaa: 'القضاء',
  analytics: 'التحليلات',
};

export interface NavSectionDefinition {
  key: SettingsSectionKey;
  groupId: 'app' | 'timing' | 'system';
  navLabel: string;
  paneTitle: string;
  subtitle: string;
  tooltipDesc: string;
  keywords: string;
  icon: React.ReactNode;
}

export const NAV_GROUPS: ReadonlyArray<{
  id: 'app' | 'timing' | 'system';
  label: string;
}> = [
  { id: 'app', label: 'التطبيق والجدول' },
  { id: 'timing', label: 'المواقيت والتنبيهات' },
  { id: 'system', label: 'الإنتاجية والنظام' },
];

export const NAV_SECTIONS: readonly NavSectionDefinition[] = [
  {
    key: 'general',
    groupId: 'app',
    navLabel: 'التفضيلات والعرض',
    paneTitle: 'التفضيلات والعرض العام',
    subtitle:
      'تخصيص الشاشة الافتراضية وسلوك الإدخال وتظليل الجدول الأسبوعي على هذا الجهاز.',
    tooltipDesc:
      'الشاشة الرئيسية، وضع الجدول، سلوك مفتاح Enter، شريط الاستدراك، والمؤثرات وتظليل الصف والعمود.',
    keywords:
      'عام التفضيلات العرض الشاشة الافتراضية جدول enter استدراك مؤثرات احتفال تظليل crosshair الماوس حجم الخط الخط تكبير تصغير سكرين شوت هجري تاريخ تثبيت pwa دعم مشكلة',
    icon: <IconSettings size="sm" />,
  },
  {
    key: 'periods',
    groupId: 'app',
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
    key: 'actions',
    groupId: 'app',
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
    key: 'rollover',
    groupId: 'timing',
    navLabel: 'المواقيت واليوم المحاسبي',
    paneTitle: AR_STRINGS.settings.rolloverSectionTitle,
    subtitle:
      'تحديد بداية اليوم المحاسبي والموقع الجغرافي وطريقة حساب المواقيت والإزاحة الدقيقة.',
    tooltipDesc:
      'اختيار ترحيل الفجر أو منتصف الليل، المدينة، الإحداثيات، المذهب، وضبط دقائق الأذان.',
    keywords:
      'مواقيت صلاة أذان فجر منتصف ليل موقع مدينة منطقة زمنية مذهب إزاحة دقائق حساب',
    icon: <IconCalendar size="sm" />,
  },
  {
    key: 'alarms',
    groupId: 'timing',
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
    key: 'desktop',
    groupId: 'system',
    navLabel: 'تطبيق سطح المكتب',
    paneTitle: 'إعدادات تطبيق سطح المكتب',
    subtitle:
      'صينية النظام، التشغيل التلقائي، كشف النشاط على الجهاز، مستوى الصوت، الاختصارات العالمية، والتحديثات.',
    tooltipDesc:
      'التحكم في النافذة وصينية النظام، كشف التواجد، الصوت المحلي، الاختصارات العالمية، المنبّه السريع، والتحديث التلقائي.',
    keywords:
      'سطح المكتب desktop tauri صينية النظام tray تشغيل تلقائي autostart اختصارات عالمية hotkeys صوت محلي تحديثات خمول idle',
    icon: <IconDesktopMonitor />,
  },
  {
    key: 'ntfy',
    groupId: 'timing',
    navLabel: 'التنبيهات',
    paneTitle: AR_STRINGS.settings.ntfySectionTitle,
    subtitle:
      'تفعيل إشعارات الجهاز المباشرة (Web Push) وساعات الهدوء والملخص الليلي وقناة ntfy البديلة.',
    tooltipDesc:
      'إشعارات Web Push المباشرة، ساعات الهدوء، الملخص الليلي، توقيت كل فترة، وإعدادات ntfy البديلة.',
    keywords:
      'تنبيهات إشعارات web push إشعار جهاز ntfy قناة رابط توكن هدوء ملخص ليلي نسخ احتياطي تذكير',
    icon: <IconBell size="sm" />,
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
      'تصدير واستيراد JSON، ترقية القوالب بأمان، تصفير الجدول، وسجل الأحداث والتشخيص.',
    tooltipDesc:
      'نسخة كاملة أو طوارئ، استيراد، دمج القوالب، تصفير آمن، سجل الأحداث والتشخيص.',
    keywords:
      'نسخ احتياطي تصدير استيراد json قوالب تصفير سجل أحداث تشخيص أداء',
    icon: <IconDownload size="sm" />,
  },
  {
    key: 'account',
    groupId: 'system',
    navLabel: 'الحساب والأمان',
    paneTitle: 'الحساب والأمان',
    subtitle:
      'الهوية والاسم الظاهر، ربط حساب Google، تعيين أو تغيير كلمة المرور، وإدارة الجلسات.',
    tooltipDesc:
      'الاسم الظاهر، ربط أو فك ربط Google، كلمة المرور، تسجيل الخروج من كل الأجهزة أو هذا الجهاز.',
    keywords:
      'حساب أمان هوية اسم ظاهر google جوجل ربط فك كلمة مرور جلسات خروج',
    icon: <IconLock size="sm" />,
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
