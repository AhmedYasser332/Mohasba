'use client';

import '../../../app/ux-settings.css';
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  APP_VERSION,
  AR_STRINGS,
  DEFAULT_KEYBOARD_SHORTCUTS,
  normalizeShortcutChord,
  resolveEffectiveShortcuts,
  SHORTCUT_ACTION_IDS,
  type DefaultHomeView,
} from '@/domain';
import { lazyView } from '../../runtime/lazy-view';
import { isNativeRuntime } from '../../runtime/platform';
import { useMohasba } from '../../store/mohasba-provider';
import {
  IconBell,
  IconCalendar,
  IconCross,
  IconDownload,
  IconExpiredAlert,
  IconKeyboard,
  IconLock,
  IconNow,
  IconRefresh,
  IconSettings,
  IconTarget,
} from '../icons';
import { GeneralPreferencesSection } from '../settings/general-section';
import { Tooltip } from '../tooltip';

const SectionChunkLoading = () => (
  <div className="panel" aria-busy="true">
    <div className="empty-state">
      <span>جاري تحميل القسم...</span>
    </div>
  </div>
);

const AccountSecuritySection = lazyView(
  () =>
    import('../settings/account-security-section').then(
      (m) => m.AccountSecuritySection,
    ),
  SectionChunkLoading,
);
const AlarmsSection = lazyView(
  () =>
    import('../settings/alarms/alarms-section').then((m) => m.AlarmsSection),
  SectionChunkLoading,
);
const ActionsSection = lazyView(
  () => import('../settings/actions-section').then((m) => m.ActionsSection),
  SectionChunkLoading,
);
const BackupAuditSection = lazyView(
  () =>
    import('../settings/backup-audit-section').then((m) => m.BackupAuditSection),
  SectionChunkLoading,
);
const NtfySection = lazyView(
  () => import('../settings/ntfy-section').then((m) => m.NtfySection),
  SectionChunkLoading,
);
const OwnerPanelSection = lazyView(
  () =>
    import('../settings/owner-panel-section').then((m) => m.OwnerPanelSection),
  SectionChunkLoading,
);
const PeriodsSection = lazyView(
  () => import('../settings/periods-section').then((m) => m.PeriodsSection),
  SectionChunkLoading,
);
const RolloverLocationSection = lazyView(
  () =>
    import('../settings/rollover-location-section').then(
      (m) => m.RolloverLocationSection,
    ),
  SectionChunkLoading,
);
const ShortcutsSection = lazyView(
  () => import('../settings/shortcuts-section').then((m) => m.ShortcutsSection),
  SectionChunkLoading,
);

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

export type SettingsSectionKey =
  | 'general'
  | 'periods'
  | 'actions'
  | 'rollover'
  | 'alarms'
  | 'ntfy'
  | 'shortcuts'
  | 'backup'
  | 'account'
  | 'owner';

const VALID_SECTION_KEYS = new Set<string>([
  'general',
  'periods',
  'actions',
  'rollover',
  'alarms',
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

function useActiveSettingsSection(): readonly [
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

const HOME_VIEW_LABELS: Record<DefaultHomeView, string> = {
  now: 'الآن',
  week: 'الجدول الأسبوعي',
  qadaa: 'القضاء',
  analytics: 'التحليلات',
};

interface NavSectionDefinition {
  key: SettingsSectionKey;
  groupId: 'app' | 'timing' | 'system';
  navLabel: string;
  paneTitle: string;
  subtitle: string;
  tooltipDesc: string;
  keywords: string;
  icon: React.ReactNode;
}

const NAV_GROUPS: ReadonlyArray<{
  id: 'app' | 'timing' | 'system';
  label: string;
}> = [
  { id: 'app', label: 'التطبيق والجدول' },
  { id: 'timing', label: 'المواقيت والتنبيهات' },
  { id: 'system', label: 'الإنتاجية والنظام' },
];

const NAV_SECTIONS: readonly NavSectionDefinition[] = [
  {
    key: 'general',
    groupId: 'app',
    navLabel: 'التفضيلات والعرض',
    paneTitle: 'التفضيلات والعرض العام',
    subtitle: 'تخصيص الشاشة الافتراضية وسلوك الإدخال وتظليل الجدول الأسبوعي على هذا الجهاز.',
    tooltipDesc: 'الشاشة الرئيسية، وضع الجدول، سلوك مفتاح Enter، شريط الاستدراك، والمؤثرات وتظليل الصف والعمود.',
    keywords: 'عام التفضيلات العرض الشاشة الافتراضية جدول enter استدراك مؤثرات احتفال تظليل crosshair الماوس حجم الخط الخط تكبير تصغير سكرين شوت هجري تاريخ تثبيت pwa دعم مشكلة',
    icon: <IconSettings size="sm" />,
  },
  {
    key: 'periods',
    groupId: 'app',
    navLabel: 'الفترات والمجموعات',
    paneTitle: 'الفترات والمجموعات',
    subtitle: 'ترتيب فترات الصلاة الموقوتة والمجموعات اليومية المرنة وضبط أوقات بدايتها ونهايتها.',
    tooltipDesc: 'إدارة الفترات الموقوتة والمجموعات اليومية، إعادة الترتيب، الأرشفة، وتوقيت كل فترة.',
    keywords: 'فترات مجموعات صلاة فجر ظهر عصر مغرب عشاء ضحى قيام موقوتة يومية ترتيب أرشفة',
    icon: <IconNow size="sm" />,
  },
  {
    key: 'actions',
    groupId: 'app',
    navLabel: 'الأعمال والأهداف',
    paneTitle: AR_STRINGS.settings.schemaSectionTitle,
    subtitle: 'إدارة الأعمال اليومية، تطوير الأهداف مع حماية السجل التاريخي، وربط القضاء والمسجد.',
    tooltipDesc: 'إضافة وتعديل الأعمال، تطوير نسخ الأهداف، خصائص القضاء والنسبة المئوية، والترتيب بالسحب.',
    keywords: 'أعمال أهداف تطوير هدف قضاء نسبة مئوية مسجد أرشفة حذف سحب ترتيب',
    icon: <IconTarget size="sm" />,
  },
  {
    key: 'rollover',
    groupId: 'timing',
    navLabel: 'المواقيت واليوم المحاسبي',
    paneTitle: AR_STRINGS.settings.rolloverSectionTitle,
    subtitle: 'تحديد بداية اليوم المحاسبي والموقع الجغرافي وطريقة حساب المواقيت والإزاحة الدقيقة.',
    tooltipDesc: 'اختيار ترحيل الفجر أو منتصف الليل، المدينة، الإحداثيات، المذهب، وضبط دقائق الأذان.',
    keywords: 'مواقيت صلاة أذان فجر منتصف ليل موقع مدينة منطقة زمنية مذهب إزاحة دقائق حساب',
    icon: <IconCalendar size="sm" />,
  },
  {
    key: 'alarms',
    groupId: 'timing',
    navLabel: 'المنبهات وأوقات الهدوء',
    paneTitle: 'المنبهات وأوقات الهدوء',
    subtitle: 'منبهات مخصصة بأصوات طبيعية هادئة، وأوقات هدوء الصلوات، وأوقات هدوء المحاضرات والنوم.',
    tooltipDesc: 'إدارة المنبهات المتزامنة، أوقات هدوء الصلوات، أوقات الهدوء المخصصة، ومعاينة الجدول المحلي.',
    keywords: 'منبه منبهات صوت أصوات طبيعية هدوء صلاة محاضرات نوم غفوة snooze فجر تذكير offline',
    icon: <IconNow size="sm" />,
  },
  {
    key: 'ntfy',
    groupId: 'timing',
    navLabel: 'التنبيهات',
    paneTitle: AR_STRINGS.settings.ntfySectionTitle,
    subtitle: 'تفعيل إشعارات الجهاز المباشرة (Web Push) وساعات الهدوء والملخص الليلي وقناة ntfy البديلة.',
    tooltipDesc: 'إشعارات Web Push المباشرة، ساعات الهدوء، الملخص الليلي، توقيت كل فترة، وإعدادات ntfy البديلة.',
    keywords: 'تنبيهات إشعارات web push إشعار جهاز ntfy قناة رابط توكن هدوء ملخص ليلي نسخ احتياطي تذكير',
    icon: <IconBell size="sm" />,
  },
  {
    key: 'shortcuts',
    groupId: 'system',
    navLabel: 'اختصارات لوحة المفاتيح',
    paneTitle: 'اختصارات لوحة المفاتيح',
    subtitle: 'تخصيص اختصارات التنقل والأوامر العامة بما يناسب لوحتك مع كشف التعارضات تلقائياً.',
    tooltipDesc: 'تعديل اختصارات لوحة المفاتيح القابلة للتخصيص واستعراض اختصارات خلايا الجدول.',
    keywords: 'اختصارات لوحة مفاتيح كيبورد shortcut ctrl alt تراجع إعادة مظهر مزامنة',
    icon: <IconKeyboard size="sm" />,
  },
  {
    key: 'backup',
    groupId: 'system',
    navLabel: 'النسخ الاحتياطي والسجلات',
    paneTitle: 'النسخ الاحتياطي والسجلات',
    subtitle: 'تصدير واستيراد JSON، ترقية القوالب بأمان، تصفير الجدول، وسجل الأحداث والتشخيص.',
    tooltipDesc: 'نسخة كاملة أو طوارئ، استيراد، دمج القوالب، تصفير آمن، سجل الأحداث والتشخيص.',
    keywords: 'نسخ احتياطي تصدير استيراد json قوالب تصفير سجل أحداث تشخيص أداء',
    icon: <IconDownload size="sm" />,
  },
  {
    key: 'account',
    groupId: 'system',
    navLabel: 'الحساب والأمان',
    paneTitle: 'الحساب والأمان',
    subtitle: 'الهوية والاسم الظاهر، ربط حساب Google، تعيين أو تغيير كلمة المرور، وإدارة الجلسات.',
    tooltipDesc: 'الاسم الظاهر، ربط أو فك ربط Google، كلمة المرور، تسجيل الخروج من كل الأجهزة أو هذا الجهاز.',
    keywords: 'حساب أمان هوية اسم ظاهر google جوجل ربط فك كلمة مرور جلسات خروج',
    icon: <IconLock size="sm" />,
  },
  {
    key: 'owner',
    groupId: 'system',
    navLabel: 'إدارة السيرفر',
    paneTitle: 'إدارة السيرفر',
    subtitle: 'لوحة تحكم مدير السيرفر: صحة الخدمة، سياسة التسجيل، أكواد الدعوة، حسابات الأصدقاء، والإعلانات.',
    tooltipDesc: 'إدارة الخادم، الدعوات، حسابات الأعضاء بخصوصية تامة، وإعلانات الجرس.',
    keywords: 'إدارة سيرفر مالك owner دعوات تسجيل حسابات إعلانات صحة',
    icon: <IconServerShield />,
  },
];

interface SettingsViewProps {
  onStatusMessage?: (msg: string) => void;
  initialSection?: string | null;
  onConsumeInitialSection?: () => void;
  onOpenChangelog?: () => void;
  onCheckForUpdates?: () => void;
  requestedSection?: { key: SettingsSectionKey; nonce: number } | null;
}

export function SettingsView({
  onStatusMessage,
  initialSection,
  onConsumeInitialSection,
  onOpenChangelog,
  onCheckForUpdates,
  requestedSection,
}: SettingsViewProps) {
  const {
    currentUser,
    appVersion,
    isOnline,
    settings,
    periods,
    actions,
    alarmRules,
    ntfyConfigured,
    outbox,
  } = useMohasba();

  const isOwner = Boolean(currentUser?.is_owner);
  const isNative = isNativeRuntime();
  const [rawActiveSection, setActiveSection] = useActiveSettingsSection();
  const activeSection: SettingsSectionKey =
    rawActiveSection === 'owner' && !isOwner
      ? 'general'
      : rawActiveSection === 'ntfy' && isNative
        ? 'alarms'
        : rawActiveSection;
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (!initialSection) return;
    if (
      VALID_SECTION_KEYS.has(initialSection) &&
      (initialSection !== 'owner' || isOwner)
    ) {
      setActiveSection(initialSection as SettingsSectionKey);
    }
    onConsumeInitialSection?.();
  }, [initialSection, isOwner, onConsumeInitialSection, setActiveSection]);

  useEffect(() => {
    if (
      requestedSection &&
      VALID_SECTION_KEYS.has(requestedSection.key) &&
      (requestedSection.key !== 'owner' || isOwner)
    ) {
      setActiveSection(requestedSection.key);
    }
  }, [requestedSection, isOwner, setActiveSection]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenSection = (e: Event) => {
      const detail = (e as CustomEvent<unknown>).detail;
      if (
        typeof detail === 'string' &&
        VALID_SECTION_KEYS.has(detail) &&
        (detail !== 'owner' || isOwner)
      ) {
        setActiveSection(detail as SettingsSectionKey);
      }
    };
    window.addEventListener('mohasba:open-settings-section', handleOpenSection);
    return () => {
      window.removeEventListener(
        'mohasba:open-settings-section',
        handleOpenSection,
      );
    };
  }, [isOwner, setActiveSection]);

  const navGroupsRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const scrollActiveIntoView = (behavior: ScrollBehavior) => {
      if (window.innerWidth >= 900) return;
      const container = navGroupsRef.current;
      if (!container) return;
      const activeBtn = container.querySelector<HTMLElement>(
        '.settings-nav-item[aria-current="page"]',
      );
      activeBtn?.scrollIntoView({
        inline: 'center',
        block: 'nearest',
        behavior,
      });
    };
    scrollActiveIntoView('smooth');
    const mq = window.matchMedia('(max-width: 899px)');
    const onChange = (ev: MediaQueryListEvent) => {
      if (ev.matches) scrollActiveIntoView('instant');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [activeSection]);

  const activePeriodsCount = useMemo(
    () => periods.filter((p) => p.archived_at === null).length,
    [periods],
  );
  const activeActionsCount = useMemo(
    () => actions.filter((a) => a.archived_at === null).length,
    [actions],
  );
  const customShortcutsCount = useMemo(() => {
    const effective = resolveEffectiveShortcuts(settings?.keyboard_shortcuts);
    let count = 0;
    for (const id of SHORTCUT_ACTION_IDS) {
      if (
        normalizeShortcutChord(effective[id]) !==
        normalizeShortcutChord(DEFAULT_KEYBOARD_SHORTCUTS[id])
      ) {
        count += 1;
      }
    }
    return count;
  }, [settings?.keyboard_shortcuts]);

  const attentionCount = useMemo(
    () => outbox.filter((item) => item.state === 'attention_needed').length,
    [outbox],
  );

  const visibleNavSections = useMemo(
    () =>
      NAV_SECTIONS.filter(
        (sec) =>
          (sec.key !== 'owner' || isOwner) &&
          !(isNative && sec.key === 'ntfy'),
      ),
    [isNative, isOwner],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredSections = useMemo(() => {
    if (!normalizedQuery) return visibleNavSections;
    return visibleNavSections.filter(
      (sec) =>
        sec.navLabel.toLowerCase().includes(normalizedQuery) ||
        sec.paneTitle.toLowerCase().includes(normalizedQuery) ||
        sec.subtitle.toLowerCase().includes(normalizedQuery) ||
        sec.keywords.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery, visibleNavSections]);

  const activeDef = useMemo(
    () =>
      visibleNavSections.find((sec) => sec.key === activeSection) ??
      visibleNavSections[0]!,
    [activeSection, visibleNavSections],
  );

  const notificationsConfigured = Boolean(
    ntfyConfigured || settings?.web_push_enabled,
  );

  const renderNavMeta = (key: SettingsSectionKey): React.ReactNode => {
    switch (key) {
      case 'periods':
        return (
          <span className="settings-nav-badge nums">{activePeriodsCount}</span>
        );
      case 'actions':
        return (
          <span className="settings-nav-badge nums">{activeActionsCount}</span>
        );
      case 'rollover':
        return settings?.city_name ? (
          <span className="settings-nav-badge">{settings.city_name}</span>
        ) : (
          <span className="settings-nav-badge">
            {settings?.rollover_mode === 'MIDNIGHT' ? '00:00' : 'الفجر'}
          </span>
        );
      case 'alarms':
        return alarmRules.length > 0 ? (
          <span className="settings-nav-badge nums">{alarmRules.length}</span>
        ) : (
          <span
            className={`settings-status-dot ${settings?.prayer_quiet_enabled !== false ? 'is-on' : 'is-off'}`}
            aria-label={
              settings?.prayer_quiet_enabled !== false
                ? 'هدوء الصلوات مُفعّل'
                : 'هدوء الصلوات مُعطّل'
            }
          />
        );
      case 'ntfy':
        return (
          <span
            className={`settings-status-dot ${notificationsConfigured ? 'is-on' : 'is-off'}`}
            aria-label={notificationsConfigured ? 'مُفعّل' : 'غير مُهيّأ'}
          />
        );
      case 'shortcuts':
        return customShortcutsCount > 0 ? (
          <span className="settings-nav-badge nums">{customShortcutsCount}</span>
        ) : null;
      case 'backup':
        return attentionCount > 0 ? (
          <span className="settings-nav-badge is-alert nums">
            {attentionCount}
          </span>
        ) : null;
      case 'account':
        return currentUser?.google_linked ? (
          <span className="settings-status-dot is-on" aria-label="Google مرتبط" />
        ) : null;
      case 'owner':
        return <span className="settings-nav-badge">مالك</span>;
      default:
        return null;
    }
  };

  const renderPaneMeta = (key: SettingsSectionKey): React.ReactNode => {
    switch (key) {
      case 'general':
        return (
          <span className="count-chip">
            الافتراضية: {HOME_VIEW_LABELS[settings?.default_home_view ?? 'now']}
          </span>
        );
      case 'periods':
        return (
          <span className="count-chip nums">{activePeriodsCount} نشطة</span>
        );
      case 'actions':
        return (
          <span className="count-chip nums">{activeActionsCount} عمل</span>
        );
      case 'rollover':
        return (
          <>
            <span className="count-chip">
              {settings?.rollover_mode === 'MIDNIGHT'
                ? 'منتصف الليل'
                : 'من الفجر'}
            </span>
            {settings?.city_name && (
              <span className="count-chip">{settings.city_name}</span>
            )}
          </>
        );
      case 'alarms':
        return (
          <>
            <span className="count-chip nums">{alarmRules.length} منبه</span>
            <span
              className={`rate-pill ${settings?.prayer_quiet_enabled !== false ? 'good' : 'warn'}`}
            >
              {settings?.prayer_quiet_enabled !== false
                ? 'هدوء الصلوات مُفعّل'
                : 'هدوء الصلوات مُعطّل'}
            </span>
          </>
        );
      case 'ntfy':
        return (
          <span className={`rate-pill ${notificationsConfigured ? 'good' : 'warn'}`}>
            {notificationsConfigured ? 'مُفعّل' : 'غير مُهيّأ'}
          </span>
        );
      case 'shortcuts':
        return (
          <span className="count-chip nums">
            {customShortcutsCount > 0
              ? `${customShortcutsCount} مخصص`
              : 'الافتراضية'}
          </span>
        );
      case 'backup':
        return (
          <>
            {attentionCount > 0 && (
              <span className="count-chip alert nums">
                {attentionCount} تنبيه مزامنة
              </span>
            )}
            <span className="count-chip">JSON</span>
          </>
        );
      case 'account':
        return (
          <>
            {currentUser?.username && (
              <span className="count-chip">
                <bdi dir="ltr">@{currentUser.username}</bdi>
              </span>
            )}
            <span
              className={`rate-pill ${currentUser?.google_linked ? 'good' : 'warn'}`}
            >
              {currentUser?.google_linked ? 'Google مرتبط' : 'بدون Google'}
            </span>
          </>
        );
      case 'owner':
        return <span className="rate-pill good">مدير السيرفر</span>;
    }
  };

  const renderActiveSectionContent = () => {
    switch (activeSection) {
      case 'general':
        return <GeneralPreferencesSection />;
      case 'periods':
        return <PeriodsSection />;
      case 'actions':
        return (
          <ActionsSection
            onNavigateToPeriods={() => setActiveSection('periods')}
          />
        );
      case 'rollover':
        return <RolloverLocationSection />;
      case 'alarms':
        return <AlarmsSection onStatusMessage={onStatusMessage} />;
      case 'ntfy':
        return isNative ? (
          <AlarmsSection onStatusMessage={onStatusMessage} />
        ) : (
          <NtfySection />
        );
      case 'shortcuts':
        return <ShortcutsSection />;
      case 'backup':
        return <BackupAuditSection onStatusMessage={onStatusMessage} />;
      case 'account':
        return <AccountSecuritySection onStatusMessage={onStatusMessage} />;
      case 'owner':
        return isOwner ? (
          <OwnerPanelSection onStatusMessage={onStatusMessage} />
        ) : (
          <GeneralPreferencesSection />
        );
    }
  };

  const displayVersion = appVersion || APP_VERSION;

  const renderVersionFooterCard = (variant: 'desktop' | 'mobile') => (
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
    </div>
  );

  return (
    <div className="settings-page" aria-label={AR_STRINGS.settings.title}>
      {!isOnline && (
        <div
          className="offline-banner"
          data-testid="settings-offline-banner"
          role="status"
        >
          <IconExpiredAlert size="sm" />
          <span>{AR_STRINGS.settings.onlineOnlyBanner}</span>
        </div>
      )}

      <div className="settings-shell">
        <aside className="settings-rail" aria-label="أقسام الإعدادات">
          <div className="settings-search-wrap">
            <span className="settings-search-icon" aria-hidden="true">
              <svg
                className="icon icon-sm"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="20" y1="20" x2="16.2" y2="16.2" />
              </svg>
            </span>
            <input
              type="search"
              className="settings-search-input"
              data-testid="settings-search-input"
              aria-label="بحث في الإعدادات"
              placeholder="بحث في الإعدادات..."
              value={searchQuery}
              onChange={(e) => {
                const nextQuery = e.target.value;
                setSearchQuery(nextQuery);
                const q = nextQuery.trim().toLowerCase();
                if (q) {
                  const matches = visibleNavSections.filter(
                    (sec) =>
                      sec.navLabel.toLowerCase().includes(q) ||
                      sec.paneTitle.toLowerCase().includes(q) ||
                      sec.subtitle.toLowerCase().includes(q) ||
                      sec.keywords.toLowerCase().includes(q),
                  );
                  if (matches.length === 1 && matches[0]!.key !== activeSection) {
                    setActiveSection(matches[0]!.key);
                  }
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && searchQuery) {
                  e.stopPropagation();
                  setSearchQuery('');
                }
              }}
            />
            {searchQuery.length > 0 && (
              <Tooltip content="مسح البحث" description="إظهار جميع أقسام الإعدادات">
                <button
                  type="button"
                  className="settings-search-clear"
                  aria-label="مسح البحث"
                  onClick={() => setSearchQuery('')}
                >
                  <IconCross size="sm" />
                </button>
              </Tooltip>
            )}
          </div>

          <nav
            ref={navGroupsRef}
            className="settings-nav-groups"
            aria-label="قائمة الإعدادات"
          >
            {filteredSections.length === 0 ? (
              <div className="settings-rail-empty">
                <span>لا توجد أقسام مطابقة للبحث.</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setSearchQuery('')}
                >
                  عرض كل الأقسام
                </button>
              </div>
            ) : (
              NAV_GROUPS.map((group) => {
                const items = filteredSections.filter(
                  (sec) => sec.groupId === group.id,
                );
                if (items.length === 0) return null;
                return (
                  <div
                    key={group.id}
                    className="settings-nav-group"
                    data-testid={`settings-nav-group-${group.id}`}
                    role="group"
                    aria-labelledby={`settings-nav-group-label-${group.id}`}
                  >
                    <span
                      id={`settings-nav-group-label-${group.id}`}
                      className="settings-nav-group-label"
                    >
                      {group.label}
                    </span>
                    <div className="settings-nav-group-card">
                      {items.map((sec) => {
                        const isActive = activeSection === sec.key;
                        return (
                          <button
                            key={sec.key}
                            type="button"
                            className="settings-nav-item"
                            data-testid={`settings-nav-${sec.key}`}
                            aria-current={isActive ? 'page' : undefined}
                            onClick={() => setActiveSection(sec.key)}
                          >
                            <span className="settings-nav-item-lead">
                              <span className="settings-nav-item-icon">
                                {sec.icon}
                              </span>
                              <span className="settings-nav-item-label">
                                {sec.navLabel}
                              </span>
                            </span>
                            <span className="settings-nav-meta">
                              {renderNavMeta(sec.key)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
          </nav>

          {renderVersionFooterCard('desktop')}
        </aside>

        <section
          className="settings-pane"
          data-testid={`settings-${activeDef.key}-section`}
          aria-labelledby="settings-active-pane-title"
        >
          <header className="settings-pane-header">
            <div className="settings-pane-heading">
              <h2 id="settings-active-pane-title" className="settings-pane-title">
                {activeDef.paneTitle}
              </h2>
              <p className="settings-pane-subtitle">{activeDef.subtitle}</p>
            </div>
            <div className="settings-pane-meta">
              {renderPaneMeta(activeDef.key)}
            </div>
          </header>

          <div className="settings-pane-body">
            {renderActiveSectionContent()}
          </div>
        </section>
      </div>

      {renderVersionFooterCard('mobile')}
    </div>
  );
}
