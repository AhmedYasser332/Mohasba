'use client';

import '../../../app/ux-settings.css';
import '../../../app/ux-settings-redesign.css';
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
  compareSemver,
  DEFAULT_KEYBOARD_SHORTCUTS,
  normalizeShortcutChord,
  resolveEffectiveShortcuts,
  SHORTCUT_ACTION_IDS,
} from '@/domain';
import { lazyView } from '../../runtime/lazy-view';
import { isCapacitorAndroidRuntime } from '../../runtime/capacitor/capacitor-plugins';
import { detectClientRuntime, isNativeRuntime } from '../../runtime/platform';
import { useMohasba } from '../../store/mohasba-provider';
import { IconChevronRight, IconExpiredAlert } from '../icons';
import { GeneralPreferencesSection } from '../settings/general-section';
import {
  SettingsNavigationProvider,
  type PendingSettingJump,
  type SettingsNavigationContextValue,
  type UnsavedGuardState,
} from '../settings/settings-advanced-drawer';
import { SettingsDesktopRail } from '../settings/settings-desktop-rail';
import { SettingsMobileHome } from '../settings/settings-mobile-home';
import {
  NAV_SECTIONS,
  resolveAccessibleSection,
  SettingsVersionFooter,
  useActiveSettingsSection,
  useCompactViewport,
  VALID_SECTION_KEYS,
  type SettingsSectionKey,
} from '../settings/settings-nav-config';
import {
  searchSettingsIndex,
  type SettingSearchEntry,
} from '../settings/settings-search-index';
import {
  formatSettingsMobileSummary,
  renderSettingsNavMeta,
  renderSettingsPaneMeta,
  type SettingsSectionMetaInput,
} from '../settings/settings-section-meta';
import { useSettingsJumpHighlight } from '../settings/use-settings-jump';

export type { SettingsSectionKey };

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
const DesktopSection = lazyView(
  () => import('../settings/desktop-section').then((m) => m.DesktopSection),
  SectionChunkLoading,
);
const AndroidSection = lazyView(
  () =>
    import('../settings/android/android-section').then((m) => m.AndroidSection),
  SectionChunkLoading,
);
const NotificationsSection = lazyView(
  () =>
    import('../settings/notifications-section').then(
      (m) => m.NotificationsSection,
    ),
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

const noopSubscribe = () => () => {};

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
    serverVersion,
    isOnline,
    settings,
    periods,
    actions,
    alarmRules,
    outbox,
    feedbackEnabled,
    feedbackUnreadCount,
  } = useMohasba();

  const isHydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
  const isCompactViewport = useCompactViewport();
  const isOwner = Boolean(currentUser?.is_owner);
  const isNative = isNativeRuntime();
  const runtime = detectClientRuntime();
  const isDesktopSurface = runtime === 'tauri' || runtime === 'vite_native_dev';
  const isAndroidSurface = isCapacitorAndroidRuntime();
  const hideDesktopOnlyControls = isCompactViewport && !isDesktopSurface;

  const accessCaps = useMemo(
    () => ({
      isOwner,
      isDesktopSurface,
      isAndroidSurface,
      isNative,
      hideDesktopOnlyControls,
    }),
    [
      hideDesktopOnlyControls,
      isAndroidSurface,
      isDesktopSurface,
      isNative,
      isOwner,
    ],
  );

  const [rawActiveSection, setRawActiveSection] = useActiveSettingsSection();
  const activeSection = resolveAccessibleSection(rawActiveSection, accessCaps);

  // Preserve deep-links and keep active pane mounted when desktop resizes < 900px
  const [mobileView, setMobileView] = useState<'home' | 'detail'>(() =>
    initialSection || requestedSection ? 'detail' : 'home',
  );
  const [prevHydratedCompact, setPrevHydratedCompact] = useState<
    boolean | null
  >(null);
  const [handledInitialSection, setHandledInitialSection] = useState<
    string | null
  >(() => initialSection ?? null);
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingJump, setPendingJump] = useState<PendingSettingJump | null>(
    null,
  );

  if (isHydrated && prevHydratedCompact !== isCompactViewport) {
    setPrevHydratedCompact(isCompactViewport);
    if (prevHydratedCompact === false && isCompactViewport) {
      setMobileView('detail');
    }
  }

  const normalizedInitialSection = initialSection ?? null;
  if (normalizedInitialSection !== handledInitialSection) {
    setHandledInitialSection(normalizedInitialSection);
    if (
      normalizedInitialSection &&
      VALID_SECTION_KEYS.has(normalizedInitialSection)
    ) {
      setMobileView('detail');
      setPendingJump(null);
    }
  }

  const jumpNonceRef = useRef(0);
  const lastHandledRequestNonceRef = useRef<number | null>(null);
  const unsavedGuardRef = useRef<UnsavedGuardState | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);

  const setUnsavedGuard = useCallback((guard: UnsavedGuardState | null) => {
    unsavedGuardRef.current = guard;
  }, []);

  const confirmLeaveIfDirty = useCallback((): boolean => {
    const guard = unsavedGuardRef.current;
    if (!guard?.isDirty) return true;
    if (typeof window === 'undefined') return true;
    return window.confirm(guard.message);
  }, []);

  const clearPendingJump = useCallback((nonce?: number) => {
    setPendingJump((curr) => {
      if (!curr) return null;
      if (nonce !== undefined && curr.nonce !== nonce) return curr;
      return null;
    });
  }, []);

  const navigateToSection = useCallback(
    (
      nextKey: SettingsSectionKey,
      options?: { jump?: Omit<PendingSettingJump, 'nonce'> },
    ): boolean => {
      const resolved = resolveAccessibleSection(nextKey, accessCaps);
      const isChangingSection = resolved !== activeSection;
      if (isChangingSection && !confirmLeaveIfDirty()) {
        return false;
      }
      if (isChangingSection) {
        unsavedGuardRef.current = null;
      }
      setRawActiveSection(resolved);
      setMobileView('detail');
      if (options?.jump) {
        jumpNonceRef.current += 1;
        setPendingJump({
          ...options.jump,
          nonce: jumpNonceRef.current,
        });
      } else {
        setPendingJump(null);
      }
      return true;
    },
    [accessCaps, activeSection, confirmLeaveIfDirty, setRawActiveSection],
  );

  const handleMobileBack = useCallback(() => {
    if (!confirmLeaveIfDirty()) return;
    unsavedGuardRef.current = null;
    setPendingJump(null);
    setMobileView('home');
  }, [confirmLeaveIfDirty]);

  useEffect(() => {
    if (!initialSection) return;
    // Wait for auth hydration before resolving an owner deep-link so ?section=owner is never clobbered
    if (initialSection === 'owner' && currentUser === null) return;
    if (VALID_SECTION_KEYS.has(initialSection)) {
      const resolved = resolveAccessibleSection(initialSection, accessCaps);
      if (resolved === activeSection || confirmLeaveIfDirty()) {
        if (resolved !== activeSection) {
          unsavedGuardRef.current = null;
        }
        setRawActiveSection(resolved);
      }
    }
    onConsumeInitialSection?.();
  }, [
    accessCaps,
    activeSection,
    confirmLeaveIfDirty,
    currentUser,
    initialSection,
    onConsumeInitialSection,
    setRawActiveSection,
  ]);

  useEffect(() => {
    if (!requestedSection || !VALID_SECTION_KEYS.has(requestedSection.key)) {
      return;
    }
    if (requestedSection.key === 'owner' && currentUser === null) return;
    if (requestedSection.nonce === lastHandledRequestNonceRef.current) return;
    if (typeof window === 'undefined') return;
    const { key: targetKey, nonce: targetNonce } = requestedSection;
    const rafId = window.requestAnimationFrame(() => {
      lastHandledRequestNonceRef.current = targetNonce;
      navigateToSection(targetKey);
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [currentUser, navigateToSection, requestedSection]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenSection = (e: Event) => {
      const detail = (e as CustomEvent<unknown>).detail;
      if (typeof detail === 'string' && VALID_SECTION_KEYS.has(detail)) {
        navigateToSection(detail as SettingsSectionKey);
      }
    };
    window.addEventListener('mohasba:open-settings-section', handleOpenSection);
    return () => {
      window.removeEventListener(
        'mohasba:open-settings-section',
        handleOpenSection,
      );
    };
  }, [navigateToSection]);

  useSettingsJumpHighlight({
    paneRef,
    pendingJump,
    activeSection,
    isCompactViewport,
    mobileView,
    clearPendingJump,
  });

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
          (sec.key !== 'desktop' || isDesktopSurface) &&
          (sec.key !== 'android' || isAndroidSurface) &&
          !(isNative && sec.key === 'notifications') &&
          !(hideDesktopOnlyControls && sec.key === 'shortcuts'),
      ),
    [hideDesktopOnlyControls, isAndroidSurface, isDesktopSurface, isNative, isOwner],
  );

  const searchResults = useMemo(
    () =>
      searchSettingsIndex(searchQuery, {
        isOwner,
        isDesktopSurface,
        isAndroidSurface,
        isNative,
        hideDesktopOnlyControls,
      }),
    [
      hideDesktopOnlyControls,
      isAndroidSurface,
      isDesktopSurface,
      isNative,
      isOwner,
      searchQuery,
    ],
  );

  const handleSelectSearchResult = useCallback(
    (entry: SettingSearchEntry) => {
      const moved = navigateToSection(entry.sectionKey, {
        jump: {
          settingId: entry.id,
          targetSelector: entry.targetSelector,
          drawerId: entry.drawerId,
        },
      });
      if (moved) {
        setSearchQuery('');
      }
    },
    [navigateToSection],
  );

  const activeDef = useMemo(
    () =>
      visibleNavSections.find((sec) => sec.key === activeSection) ??
      visibleNavSections[0]!,
    [activeSection, visibleNavSections],
  );

  const metaInput: SettingsSectionMetaInput = useMemo(
    () => ({
      settings,
      currentUser,
      activePeriodsCount,
      activeActionsCount,
      alarmRules,
      customShortcutsCount,
      attentionCount,
      notificationsConfigured: Boolean(settings?.web_push_enabled),
    }),
    [
      activeActionsCount,
      activePeriodsCount,
      alarmRules,
      attentionCount,
      currentUser,
      customShortcutsCount,
      settings,
    ],
  );

  const navContextValue = useMemo<SettingsNavigationContextValue>(
    () => ({
      activeSection,
      isCompactViewport,
      hideDesktopOnlyControls,
      pendingJump,
      clearPendingJump,
      navigateToSection,
      setUnsavedGuard,
    }),
    [
      activeSection,
      clearPendingJump,
      hideDesktopOnlyControls,
      isCompactViewport,
      navigateToSection,
      pendingJump,
      setUnsavedGuard,
    ],
  );

  const renderActiveSectionContent = () => {
    if (!isHydrated && activeSection !== 'general') {
      return <SectionChunkLoading />;
    }
    switch (activeSection) {
      case 'general':
        return <GeneralPreferencesSection />;
      case 'periods':
        return <PeriodsSection />;
      case 'actions':
        return (
          <ActionsSection
            onNavigateToPeriods={() => navigateToSection('periods')}
          />
        );
      case 'rollover':
        return <RolloverLocationSection />;
      case 'alarms':
        return <AlarmsSection onStatusMessage={onStatusMessage} />;
      case 'desktop':
        return isDesktopSurface ? (
          <DesktopSection onStatusMessage={onStatusMessage} />
        ) : (
          <GeneralPreferencesSection />
        );
      case 'android':
        return isAndroidSurface ? (
          <AndroidSection onStatusMessage={onStatusMessage} />
        ) : (
          <GeneralPreferencesSection />
        );
      case 'notifications':
        return isNative ? (
          <AlarmsSection onStatusMessage={onStatusMessage} />
        ) : (
          <NotificationsSection />
        );
      case 'shortcuts':
        return hideDesktopOnlyControls ? (
          <GeneralPreferencesSection />
        ) : (
          <ShortcutsSection />
        );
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
  const serverAheadVersion =
    serverVersion && compareSemver(serverVersion, displayVersion) > 0
      ? serverVersion
      : null;
  const showMobileHome = isCompactViewport && mobileView === 'home';

  return (
    <SettingsNavigationProvider value={navContextValue}>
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

        {showMobileHome ? (
          <SettingsMobileHome
            visibleSections={visibleNavSections}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            searchResults={searchResults}
            onSelectSearchResult={handleSelectSearchResult}
            onOpenSection={(key) => navigateToSection(key)}
            feedbackEnabled={feedbackEnabled}
            feedbackUnreadCount={feedbackUnreadCount}
            onOpenFeedback={() => {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('mohasba:open-feedback'));
              }
            }}
            renderSummary={(key) =>
              formatSettingsMobileSummary(key, metaInput)
            }
            renderNavMeta={(key) => renderSettingsNavMeta(key, metaInput)}
            versionFooter={
              <SettingsVersionFooter
                variant="mobile"
                displayVersion={displayVersion}
                serverAheadVersion={serverAheadVersion}
                isOnline={isOnline}
                onOpenChangelog={onOpenChangelog}
                onCheckForUpdates={onCheckForUpdates}
              />
            }
          />
        ) : (
          <div
            className={
              isCompactViewport ? 'settings-mobile-detail' : 'settings-shell'
            }
            data-testid={
              isCompactViewport ? 'settings-mobile-detail' : undefined
            }
          >
            {isCompactViewport ? (
              <div className="settings-mobile-back-bar">
                <button
                  type="button"
                  className="settings-mobile-back-btn"
                  data-testid="settings-mobile-back"
                  onClick={handleMobileBack}
                >
                  <IconChevronRight size="sm" />
                  <span>الإعدادات</span>
                </button>
                <span className="settings-mobile-back-crumb">
                  {activeDef.navLabel}
                </span>
              </div>
            ) : (
              <SettingsDesktopRail
                visibleSections={visibleNavSections}
                activeSection={activeSection}
                searchQuery={searchQuery}
                onSearchQueryChange={setSearchQuery}
                searchResults={searchResults}
                onSelectSearchResult={handleSelectSearchResult}
                onSelectSection={(key) => navigateToSection(key)}
                renderNavMeta={(key) => renderSettingsNavMeta(key, metaInput)}
                versionFooter={
                  <SettingsVersionFooter
                    variant="desktop"
                    displayVersion={displayVersion}
                    serverAheadVersion={serverAheadVersion}
                    isOnline={isOnline}
                    onOpenChangelog={onOpenChangelog}
                    onCheckForUpdates={onCheckForUpdates}
                  />
                }
              />
            )}

            <section
              ref={paneRef}
              className="settings-pane"
              data-testid={`settings-${activeDef.key}-section`}
              aria-labelledby="settings-active-pane-title"
            >
              <header className="settings-pane-header">
                <div className="settings-pane-heading">
                  <h2
                    id="settings-active-pane-title"
                    className="settings-pane-title"
                  >
                    {activeDef.paneTitle}
                  </h2>
                  <p className="settings-pane-subtitle">{activeDef.subtitle}</p>
                </div>
                <div className="settings-pane-meta">
                  {renderSettingsPaneMeta(activeDef.key, metaInput)}
                </div>
              </header>

              <div className="settings-pane-body">
                {renderActiveSectionContent()}
              </div>
            </section>
          </div>
        )}
      </div>
    </SettingsNavigationProvider>
  );
}
