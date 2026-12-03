'use client';

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AR_STRINGS,
  DEFAULT_KEYBOARD_SHORTCUTS,
  normalizeShortcutChord,
  resolveEffectiveShortcuts,
  SHORTCUT_ACTION_IDS,
  type DefaultHomeView,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import {
  IconBell,
  IconCalendar,
  IconCross,
  IconExpiredAlert,
  IconKeyboard,
  IconLock,
  IconNow,
  IconSettings,
  IconTarget,
} from '../icons';
import { ActionsSection } from '../settings/actions-section';
import { BackupAuditSection } from '../settings/backup-audit-section';
import { GeneralPreferencesSection } from '../settings/general-section';
import { NtfySection } from '../settings/ntfy-section';
import { PeriodsSection } from '../settings/periods-section';
import { RolloverLocationSection } from '../settings/rollover-location-section';
import { ShortcutsSection } from '../settings/shortcuts-section';
import { Tooltip } from '../tooltip';

export type SettingsSectionKey =
  | 'general'
  | 'periods'
  | 'actions'
  | 'rollover'
  | 'ntfy'
  | 'shortcuts'
  | 'backup';

const VALID_SECTION_KEYS = new Set<string>([
  'general',
  'periods',
  'actions',
  'rollover',
  'ntfy',
  'shortcuts',
  'backup',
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
    keywords: 'عام التفضيلات العرض الشاشة الافتراضية جدول enter استدراك مؤثرات احتفال تظليل crosshair الماوس',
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
    key: 'ntfy',
    groupId: 'timing',
    navLabel: 'التنبيهات و ntfy',
    paneTitle: AR_STRINGS.settings.ntfySectionTitle,
    subtitle: 'ربط قناة الإشعارات الخاصة وساعات الهدوء والملخص الليلي وتنبيهات كل فترة موقوتة.',
    tooltipDesc: 'إعداد قناة ntfy، اختبار التنبيه، ساعات الهدوء، الملخص الليلي، وتوقيت تنبيه كل فترة.',
    keywords: 'تنبيهات إشعارات ntfy قناة رابط توكن هدوء ملخص ليلي نسخ احتياطي تذكير',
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
    navLabel: 'النسخ الاحتياطي والحساب',
    paneTitle: 'النسخ الاحتياطي والحساب',
    subtitle: 'تصدير واستيراد JSON، ترقية القوالب بأمان، سجل الأحداث والتشخيص، وإدارة الجلسة.',
    tooltipDesc: 'نسخة كاملة أو طوارئ، استيراد، دمج القوالب، تصفير آمن، سجل الأحداث، كلمة المرور، والخروج.',
    keywords: 'نسخ احتياطي تصدير استيراد json قوالب تصفير سجل أحداث تشخيص أداء حساب كلمة مرور خروج',
    icon: <IconLock size="sm" />,
  },
];

interface SettingsViewProps {
  onStatusMessage?: (msg: string) => void;
  requestedSection?: { key: SettingsSectionKey; nonce: number } | null;
}

export function SettingsView({
  onStatusMessage,
  requestedSection,
}: SettingsViewProps) {
  const {
    isOnline,
    settings,
    periods,
    actions,
    ntfyConfigured,
    outbox,
  } = useMohasba();

  const [activeSection, setActiveSection] = useActiveSettingsSection();
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (requestedSection && VALID_SECTION_KEYS.has(requestedSection.key)) {
      setActiveSection(requestedSection.key);
    }
  }, [requestedSection, setActiveSection]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenSection = (e: Event) => {
      const detail = (e as CustomEvent<unknown>).detail;
      if (typeof detail === 'string' && VALID_SECTION_KEYS.has(detail)) {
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
  }, [setActiveSection]);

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

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredSections = useMemo(() => {
    if (!normalizedQuery) return NAV_SECTIONS;
    return NAV_SECTIONS.filter(
      (sec) =>
        sec.navLabel.toLowerCase().includes(normalizedQuery) ||
        sec.paneTitle.toLowerCase().includes(normalizedQuery) ||
        sec.subtitle.toLowerCase().includes(normalizedQuery) ||
        sec.keywords.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery]);

  const activeDef = useMemo(
    () =>
      NAV_SECTIONS.find((sec) => sec.key === activeSection) ?? NAV_SECTIONS[0]!,
    [activeSection],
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
      case 'ntfy':
        return (
          <span
            className={`settings-status-dot ${ntfyConfigured ? 'is-on' : 'is-off'}`}
            aria-label={ntfyConfigured ? 'مُعدّ' : 'غير مُهيّأ'}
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
      case 'ntfy':
        return (
          <span className={`rate-pill ${ntfyConfigured ? 'good' : 'warn'}`}>
            {ntfyConfigured ? 'مُعدّ' : 'غير مُهيّأ'}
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
    }
  };

  const renderActiveSectionContent = () => {
    switch (activeSection) {
      case 'general':
        return <GeneralPreferencesSection />;
      case 'periods':
        return <PeriodsSection />;
      case 'actions':
        return <ActionsSection />;
      case 'rollover':
        return <RolloverLocationSection />;
      case 'ntfy':
        return <NtfySection />;
      case 'shortcuts':
        return <ShortcutsSection />;
      case 'backup':
        return <BackupAuditSection onStatusMessage={onStatusMessage} />;
    }
  };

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
              onChange={(e) => setSearchQuery(e.target.value)}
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
    </div>
  );
}
