'use client';

import dynamic from 'next/dynamic';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AR_STRINGS,
  SHORTCUT_ACTION_IDS,
  SHORTCUT_DEFINITIONS,
  formatShortcutKeycaps,
  getShortcutDefinition,
  isSafeInternalHref,
  isShortcutCustomized,
  isValidCalendarIsoDate,
  MATRIX_GRID_SHORTCUTS,
  matchesShortcutEvent,
  resolveEffectiveShortcuts,
  shouldShowWhatsNewModal,
  type ExportSnapshot,
} from '@/domain';
import {
  useMohasba,
  type InitOnboardingPayload,
} from '../store/mohasba-provider';
import {
  installGlobalDebugErrorHandlers,
  recordDebugEvent,
} from '../observability/debug-log';
import { usePersistedNullableBoolean } from '../utils/disclosure-storage';
import { downloadJsonBlob } from '../utils/download';
import {
  applyFontScaleToDocument,
  useFontScalePrefs,
} from '../utils/font-scale-prefs';
import { AnnouncementBanner, AnnouncementModal } from './announcement-banner';
import { AppDialog } from './app-dialog';
import { BellInbox, type BellInboxTab } from './bell-inbox';
import { CelebrationLayer } from './celebration-layer';
import { ViewErrorBoundary } from './view-error-boundary';
import type { CellEditorTarget } from './cell-editor-dialog';
import { EpochMismatchDialog } from './epoch-mismatch-dialog';
import {
  IconAnalytics,
  IconCross,
  IconKeyboard,
  IconLogOut,
  IconMatrix,
  IconMoon,
  IconNow,
  IconQadaa,
  IconRefresh,
  IconSettings,
  IconSidebar,
  IconSun,
  IconX,
} from './icons';
import { Tooltip } from './tooltip';
import { NowView } from './views/now-view';

const ViewChunkLoading = () => (
  <section className="panel" aria-busy="true">
    <div className="empty-state">
      <span>جاري التحميل...</span>
    </div>
  </section>
);

const AuthGate = dynamic(
  () => import('./auth-gate').then((m) => m.AuthGate),
  { loading: ViewChunkLoading },
);
const OnboardingWizard = dynamic(
  () =>
    import('./onboarding/onboarding-wizard').then((m) => m.OnboardingWizard),
  { loading: ViewChunkLoading },
);
const OnboardingTutorial = dynamic(
  () => import('./onboarding-tutorial').then((m) => m.OnboardingTutorial),
  { ssr: false },
);
const CellEditorDialog = dynamic(
  () => import('./cell-editor-dialog').then((m) => m.CellEditorDialog),
  { ssr: false },
);
const WhatsNewModal = dynamic(
  () => import('./whats-new-modal').then((m) => m.WhatsNewModal),
  { ssr: false },
);
const WeekView = dynamic(
  () => import('./views/week-view').then((m) => m.WeekView),
  { loading: ViewChunkLoading },
);
const QadaaView = dynamic(
  () => import('./views/qadaa-view').then((m) => m.QadaaView),
  { loading: ViewChunkLoading },
);
const AnalyticsView = dynamic(
  () => import('./views/analytics-view').then((m) => m.AnalyticsView),
  { loading: ViewChunkLoading },
);
const SettingsView = dynamic(
  () => import('./views/settings-view').then((m) => m.SettingsView),
  { loading: ViewChunkLoading },
);

type AppView = 'now' | 'week' | 'qadaa' | 'analytics' | 'settings';
type ThemeMode = 'light' | 'dark';

interface UrlParamsState {
  view: AppView;
  period: string | null;
  date: string | null;
  tab: string | null;
  section: string | null;
}

const VALID_VIEWS = new Set<AppView>([
  'now',
  'week',
  'qadaa',
  'analytics',
  'settings',
]);

const NOW_IDLE_SNAP_MS = 20 * 60 * 1000;

function parseUrlParams(search: string): UrlParamsState {
  const params = new URLSearchParams(search);
  const rawView = params.get('view');
  const view: AppView =
    rawView && VALID_VIEWS.has(rawView as AppView)
      ? (rawView as AppView)
      : 'now';
  const rawDate = params.get('date');
  const date =
    rawDate && isValidCalendarIsoDate(rawDate) ? rawDate : null;
  return {
    view,
    period: params.get('period'),
    date,
    tab: params.get('tab'),
    section: params.get('section'),
  };
}

function buildSearchString(state: UrlParamsState): string {
  const params = new URLSearchParams();
  if (state.view !== 'now') {
    params.set('view', state.view);
  }
  if (state.view === 'now') {
    if (state.period) params.set('period', state.period);
    if (state.date) params.set('date', state.date);
  } else if (state.view === 'qadaa' && state.tab) {
    params.set('tab', state.tab);
  } else if (state.view === 'settings' && state.section) {
    params.set('section', state.section);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '/';
}

const NAV_ITEMS: ReadonlyArray<{
  id: AppView;
  shortcutId: 'nav_now' | 'nav_week' | 'nav_qadaa' | 'nav_analytics' | 'nav_settings';
  mobileLabel: string;
  desktopLabel: string;
}> = [
  {
    id: 'now',
    shortcutId: 'nav_now',
    mobileLabel: AR_STRINGS.nav.now,
    desktopLabel: AR_STRINGS.nav.now,
  },
  {
    id: 'week',
    shortcutId: 'nav_week',
    mobileLabel: 'الجدول',
    desktopLabel: AR_STRINGS.nav.week,
  },
  {
    id: 'qadaa',
    shortcutId: 'nav_qadaa',
    mobileLabel: AR_STRINGS.nav.qadaa,
    desktopLabel: AR_STRINGS.nav.qadaa,
  },
  {
    id: 'analytics',
    shortcutId: 'nav_analytics',
    mobileLabel: AR_STRINGS.nav.analytics,
    desktopLabel: AR_STRINGS.nav.analytics,
  },
  {
    id: 'settings',
    shortcutId: 'nav_settings',
    mobileLabel: AR_STRINGS.nav.settings,
    desktopLabel: AR_STRINGS.nav.settings,
  },
];

function renderNavIcon(id: AppView) {
  switch (id) {
    case 'now':
      return <IconNow />;
    case 'week':
      return <IconMatrix />;
    case 'qadaa':
      return <IconQadaa />;
    case 'analytics':
      return <IconAnalytics />;
    case 'settings':
      return <IconSettings />;
  }
}

function formatLastSynced(iso: string | null): string {
  if (!iso) return 'لم تتم المزامنة بعد';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'لم تتم المزامنة بعد';
  const timeText = date.toLocaleTimeString('ar-EG-u-nu-latn', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) {
    return `اليوم ${timeText}`;
  }
  const dateText = date.toLocaleDateString('ar-EG-u-nu-latn', {
    month: 'short',
    day: 'numeric',
  });
  return `${dateText} ${timeText}`;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

function subscribeThemeChange(callback: () => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return () => {};
  }
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.attributeName === 'data-theme') {
        callback();
        break;
      }
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
  return () => observer.disconnect();
}

function getThemeSnapshot(): ThemeMode {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function getThemeServerSnapshot(): ThemeMode {
  return 'light';
}

export function MohasbaAppShell() {
  const {
    hydrated,
    authStatus,
    storageErrorMessage,
    retryBoot,
    currentUser,
    activeWindowResolution,
    epochMismatch,
    bellAnnouncements,
    markBellRead,
    isOnline,
    isSyncing,
    isIosA2hsPromptVisible,
    swUpdateAvailable,
    settings,
    actions,
    outbox,
    lastSyncedAt,
    syncBadge,
    schemaSyncNotice,
    dismissSchemaSyncNotice,
    activeUndoToast,
    todayIslamicDate,
    openQadaaQueue,
    pendingRecoveryCodes,
    dismissPendingRecoveryCodes,
    undoMutation,
    undoBatch,
    undoLastAction,
    dismissUndoToast,
    flushOutbox,
    refreshBootstrap,
    retryAttentionItem,
    discardAttentionItem,
    exportAndDiscardAttentionItem,
    login,
    register,
    completeGoogleSignup,
    resetPasswordWithToken,
    clearLocalOfflineData,
    initOnboarding,
    importBackupChunk,
    signOut,
    applySwUpdate,
  } = useMohasba();

  const [urlState, setUrlState] = useState<UrlParamsState>({
    view: 'now',
    period: null,
    date: null,
    tab: null,
    section: null,
  });
  const theme = useSyncExternalStore(
    subscribeThemeChange,
    getThemeSnapshot,
    getThemeServerSnapshot,
  );
  const [persistedSidebarCollapsed, setPersistedSidebarCollapsed] =
    usePersistedNullableBoolean('mohasba.ui.sidebar-collapsed');
  const [sessionSidebarOverride, setSessionSidebarOverride] = useState<
    boolean | null
  >(null);
  const [oneGlanceOverride, setOneGlanceOverride] = useState<boolean | null>(null);
  const [userNavigated, setUserNavigated] = useState(false);
  const [hasExplicitInitialUrl, setHasExplicitInitialUrl] = useState(false);
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [bellTab, setBellTab] = useState<BellInboxTab>('notifications');
  const [whatsNewDismissedForUserId, setWhatsNewDismissedForUserId] = useState<
    string | null
  >(null);
  const [tutorialOverlayOpen, setTutorialOverlayOpen] = useState(false);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);
  const [recoveryCodesCopied, setRecoveryCodesCopied] = useState(false);
  const [iosNoticeDismissed, setIosNoticeDismissed] = useState(false);

  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);

  const [cellEditorTarget, setCellEditorTarget] =
    useState<CellEditorTarget | null>(null);
  const [undoLabel, setUndoLabel] = useState<string>(
    AR_STRINGS.street.undoToastMessage,
  );
  const [shellMessage, setShellMessage] = useState<string | null>(null);
  const [shellMessageSeq, setShellMessageSeq] = useState(0);
  const [shellMessageAutoClear, setShellMessageAutoClear] = useState(false);
  const [signedOutNotice, setSignedOutNotice] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [manualSyncing, setManualSyncing] = useState(false);

  useEffect(() => installGlobalDebugErrorHandlers(), []);

  const currentUserDismissKey = currentUser?.id ?? '__anon__';
  const whatsNewDismissedSession =
    whatsNewDismissedForUserId === currentUserDismissKey;

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleTutorialOpenChange = (event: Event) => {
      const detail = (event as CustomEvent<{ open?: boolean }>).detail;
      setTutorialOverlayOpen(Boolean(detail?.open));
    };
    window.addEventListener(
      'mohasba:tutorial-open-change',
      handleTutorialOpenChange,
    );
    return () => {
      window.removeEventListener(
        'mohasba:tutorial-open-change',
        handleTutorialOpenChange,
      );
    };
  }, []);

  const syncWrapRef = useRef<HTMLDivElement | null>(null);
  const syncBadgeBtnRef = useRef<HTMLButtonElement | null>(null);
  const topBarRef = useRef<HTMLElement | null>(null);
  const hiddenAtRef = useRef<number | null>(null);
  const fontScalePrefs = useFontScalePrefs();

  const showOnboarding =
    authStatus === 'unlocked' &&
    settings !== null &&
    !settings.onboarding_completed;

  const showWorkspaceViews =
    authStatus === 'unlocked' &&
    settings !== null &&
    settings.onboarding_completed;

  useEffect(() => {
    applyFontScaleToDocument(fontScalePrefs);
  }, [fontScalePrefs]);

  useLayoutEffect(() => {
    const el = topBarRef.current;
    if (!el || typeof document === 'undefined') return;
    const syncTopBarHeight = () => {
      const h = Math.floor(el.getBoundingClientRect().height);
      if (h > 0) {
        document.documentElement.style.setProperty('--top-bar-h', `${h}px`);
      }
    };
    syncTopBarHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(syncTopBarHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fontScalePrefs.appScale, showWorkspaceViews]);

  const effectiveShortcuts = useMemo(
    () => resolveEffectiveShortcuts(settings?.keyboard_shortcuts),
    [settings?.keyboard_shortcuts],
  );

  const isCtrlCommaBoundElsewhere = useMemo(
    () =>
      SHORTCUT_ACTION_IDS.some(
        (id) =>
          id !== 'nav_settings' &&
          matchesShortcutEvent(
            {
              code: 'Comma',
              ctrlKey: true,
              metaKey: false,
              altKey: false,
              shiftKey: false,
            },
            effectiveShortcuts[id],
          ),
      ),
    [effectiveShortcuts],
  );

  const oneGlanceMode =
    oneGlanceOverride ??
    (showWorkspaceViews && settings?.default_week_mode === 'one_glance');

  const sidebarCollapsed =
    sessionSidebarOverride ??
    persistedSidebarCollapsed ??
    (showWorkspaceViews &&
      oneGlanceOverride !== false &&
      settings?.default_week_mode === 'one_glance' &&
      typeof window !== 'undefined' &&
      window.innerWidth >= 1024);

  const setSidebarCollapsed = useCallback(
    (collapsed: boolean) => {
      setSessionSidebarOverride(collapsed);
      setPersistedSidebarCollapsed(collapsed);
    },
    [setPersistedSidebarCollapsed],
  );

  const configuredDefaultHomeView =
    showWorkspaceViews && settings?.default_home_view
      ? settings.default_home_view
      : null;

  const effectiveUrlState = useMemo<UrlParamsState>(() => {
    if (
      !userNavigated &&
      !hasExplicitInitialUrl &&
      configuredDefaultHomeView &&
      VALID_VIEWS.has(configuredDefaultHomeView)
    ) {
      return {
        ...urlState,
        view: configuredDefaultHomeView,
      };
    }
    return urlState;
  }, [
    configuredDefaultHomeView,
    hasExplicitInitialUrl,
    urlState,
    userNavigated,
  ]);

  // Sync URL from window.location.search on mount & popstate (zero useSearchParams!)
  useEffect(() => {
    const syncFromLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const hasParams =
        params.has('view') ||
        params.has('period') ||
        params.has('date') ||
        params.has('tab') ||
        params.has('section');
      setHasExplicitInitialUrl(hasParams);
      setUrlState(parseUrlParams(window.location.search));
    };
    const onPopState = () => {
      setUserNavigated(true);
      setShellMessage(null);
      setSignedOutNotice(false);
      syncFromLocation();
    };
    const onNotificationNavigate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ url?: string }>).detail;
      if (!detail?.url) return;
      try {
        const parsed = new URL(detail.url, window.location.origin);
        if (parsed.origin !== window.location.origin) return;
        const nextState = parseUrlParams(parsed.search);
        setUserNavigated(true);
        setUrlState(nextState);
        window.history.pushState(null, '', buildSearchString(nextState));
      } catch {
        // ignore invalid notification URL
      }
    };
    syncFromLocation();
    window.addEventListener('popstate', onPopState);
    window.addEventListener(
      'mohasba:notification-navigate',
      onNotificationNavigate,
    );
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener(
        'mohasba:notification-navigate',
        onNotificationNavigate,
      );
    };
  }, []);

  const updateUrlState = useCallback(
    (next: UrlParamsState, mode: 'push' | 'replace' = 'push') => {
      setUserNavigated(true);
      setUrlState(next);
      const target = buildSearchString(next);
      if (mode === 'push') {
        window.history.pushState(null, '', target);
      } else {
        window.history.replaceState(null, '', target);
      }
    },
    [],
  );

  // Sync browser URL quietly when default_home_view activates on bare root '/'
  useEffect(() => {
    if (
      !userNavigated &&
      !hasExplicitInitialUrl &&
      showWorkspaceViews &&
      settings?.default_home_view &&
      settings.default_home_view !== 'now' &&
      VALID_VIEWS.has(settings.default_home_view)
    ) {
      const target = buildSearchString({
        view: settings.default_home_view,
        period: null,
        date: null,
        tab: null,
        section: null,
      });
      window.history.replaceState(null, '', target);
    }
  }, [
    hasExplicitInitialUrl,
    settings?.default_home_view,
    showWorkspaceViews,
    userNavigated,
  ]);

  const handleNavigate = useCallback(
    (
      view: AppView,
      tab: string | null = null,
      section: string | null = null,
    ) => {
      setShellMessage(null);
      setSignedOutNotice(false);
      updateUrlState(
        {
          view,
          period: null,
          date: null,
          tab: view === 'qadaa' ? tab : null,
          section: view === 'settings' ? section : null,
        },
        'push',
      );
    },
    [updateUrlState],
  );

  const handleTourNavigate = useCallback(
    (view: AppView) => {
      setShellMessage(null);
      setSignedOutNotice(false);
      updateUrlState(
        {
          view,
          period: null,
          date: null,
          tab: null,
          section: null,
        },
        'replace',
      );
    },
    [updateUrlState],
  );

  const handleConsumeInitialSection = useCallback(() => {
    setUrlState((prev) =>
      prev.section === null ? prev : { ...prev, section: null },
    );
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.has('section')) {
        params.delete('section');
        const qs = params.toString();
        window.history.replaceState(null, '', qs ? `?${qs}` : '/');
      }
    }
  }, []);

  const navigateInternalHref = useCallback(
    (href: string) => {
      if (!isSafeInternalHref(href) || typeof window === 'undefined') return;
      const url = new URL(href, window.location.origin);
      const nextState = parseUrlParams(url.search);
      setShellMessage(null);
      setSignedOutNotice(false);
      setBellOpen(false);
      setSyncPopoverOpen(false);
      updateUrlState(nextState, 'push');
    },
    [updateUrlState],
  );

  const handleOpenChangelog = useCallback(() => {
    setSyncPopoverOpen(false);
    setBellTab('whats_new');
    setBellOpen(true);
  }, []);

  const handleCheckForUpdates = useCallback(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      setSignedOutNotice(false);
      setShellMessageAutoClear(true);
      setShellMessage('أنت تستخدم أحدث إصدار متاح من التطبيق.');
      setShellMessageSeq((seq) => seq + 1);
      return;
    }
    void navigator.serviceWorker
      .getRegistration()
      .then(async (reg) => {
        if (!reg) {
          setSignedOutNotice(false);
          setShellMessageAutoClear(true);
          setShellMessage('أنت تستخدم أحدث إصدار متاح من التطبيق.');
          setShellMessageSeq((seq) => seq + 1);
          return;
        }
        await reg.update();
        setSignedOutNotice(false);
        if (reg.waiting || swUpdateAvailable) {
          setShellMessageAutoClear(false);
          setShellMessage(
            'يتوفر تحديث جديد — اضغط «تحديث الآن» في أعلى الصفحة.',
          );
        } else {
          setShellMessageAutoClear(true);
          setShellMessage('تم التحقق — تطبيقك محدّث على آخر إصدار.');
        }
        setShellMessageSeq((seq) => seq + 1);
      })
      .catch(() => {
        setSignedOutNotice(false);
        setShellMessageAutoClear(true);
        setShellMessage('تعذر التحقق من التحديثات حالياً — حاول لاحقاً.');
        setShellMessageSeq((seq) => seq + 1);
      });
  }, [swUpdateAvailable]);

  useEffect(() => {
    if (!shellMessage || !shellMessageAutoClear) return;
    const timer = setTimeout(() => {
      setShellMessage(null);
      setShellMessageAutoClear(false);
    }, 5000);
    return () => clearTimeout(timer);
  }, [shellMessage, shellMessageSeq, shellMessageAutoClear]);

  const handleActionFeedback = useCallback(
    (msg: string, options?: { isError?: boolean }) => {
      setUndoLabel(msg);
      const isErr =
        options?.isError ||
        /تعذر|متاحة عند الاتصال|فشل|غير متوافق|غير صالح|خطأ/.test(msg);
      if (isErr) {
        recordDebugEvent({
          level: 'warn',
          kind: 'action',
          name: 'ui.error_feedback',
          detail: msg,
        });
      }
      setSignedOutNotice(false);
      setShellMessageAutoClear(true);
      setShellMessage(msg);
      setShellMessageSeq((seq) => seq + 1);
    },
    [],
  );

  const handleSetOneGlance = useCallback((enabled: boolean) => {
    setOneGlanceOverride(enabled);
    setSessionSidebarOverride(enabled ? true : null);
  }, []);

  const handleUndoClick = useCallback(async () => {
    if (!activeUndoToast) return;
    if (activeUndoToast.kind === 'batch' && activeUndoToast.batchId) {
      await undoBatch(activeUndoToast.batchId);
    } else if (activeUndoToast.mutationId) {
      await undoMutation(activeUndoToast.mutationId);
    }
    dismissUndoToast();
  }, [activeUndoToast, dismissUndoToast, undoBatch, undoMutation]);

  const toggleTheme = useCallback(() => {
    const next: ThemeMode = theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem('mohasba-theme', next);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const triggerManualSync = useCallback(
    async (announce = false) => {
      if (manualSyncing || isSyncing || authStatus !== 'unlocked') return;
      if (!isOnline) {
        if (announce) {
          handleActionFeedback(
            'أنت غير متصل بالإنترنت — ستتم المزامنة تلقائياً عند الاتصال',
            { isError: true },
          );
        }
        return;
      }
      setManualSyncing(true);
      try {
        await flushOutbox();
        await refreshBootstrap({ full: true });
        if (announce) {
          handleActionFeedback('تمت مزامنة البيانات بنجاح');
        }
      } finally {
        setManualSyncing(false);
      }
    },
    [
      authStatus,
      flushOutbox,
      handleActionFeedback,
      isOnline,
      isSyncing,
      manualSyncing,
      refreshBootstrap,
    ],
  );

  // Global physical keyboard shortcuts (ignores editable elements & open dialogs)
  useEffect(() => {
    if (!showWorkspaceViews) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.isComposing) return;
      if (isEditableElement(e.target)) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') !== null) return;

      if (matchesShortcutEvent(e, effectiveShortcuts.toggle_sidebar)) {
        e.preventDefault();
        setSidebarCollapsed(!sidebarCollapsed);
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.toggle_theme)) {
        e.preventDefault();
        toggleTheme();
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.sync_now)) {
        e.preventDefault();
        void triggerManualSync(true);
        return;
      }

      if (
        effectiveUrlState.view === 'now' &&
        matchesShortcutEvent(e, effectiveShortcuts.toggle_now_mode)
      ) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('mohasba:toggle-now-mode'));
        return;
      }

      if (
        effectiveUrlState.view === 'week' &&
        matchesShortcutEvent(e, effectiveShortcuts.toggle_one_glance)
      ) {
        e.preventDefault();
        handleSetOneGlance(!oneGlanceMode);
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.nav_now)) {
        e.preventDefault();
        handleNavigate('now');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_week)) {
        e.preventDefault();
        handleNavigate('week');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_qadaa)) {
        e.preventDefault();
        handleNavigate('qadaa');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_analytics)) {
        e.preventDefault();
        handleNavigate('analytics');
        return;
      }
      if (matchesShortcutEvent(e, effectiveShortcuts.nav_settings)) {
        e.preventDefault();
        handleNavigate('settings');
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.jump_today)) {
        if (effectiveUrlState.view === 'now' && todayIslamicDate) {
          e.preventDefault();
          updateUrlState(
            {
              ...effectiveUrlState,
              view: 'now',
              date: null,
              period: null,
              section: null,
            },
            'replace',
          );
        } else if (effectiveUrlState.view === 'week') {
          e.preventDefault();
          window.dispatchEvent(new CustomEvent('mohasba:jump-today'));
        }
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.undo)) {
        e.preventDefault();
        if (activeUndoToast) {
          void handleUndoClick();
        } else {
          void undoLastAction();
        }
        return;
      }

      if (matchesShortcutEvent(e, effectiveShortcuts.open_shortcuts_help)) {
        e.preventDefault();
        setShortcutsHelpOpen(true);
        return;
      }

      if (
        !isCtrlCommaBoundElsewhere &&
        e.code === 'Comma' &&
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey
      ) {
        e.preventDefault();
        handleNavigate('settings');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeUndoToast,
    effectiveShortcuts,
    effectiveUrlState,
    handleNavigate,
    handleSetOneGlance,
    handleUndoClick,
    isCtrlCommaBoundElsewhere,
    oneGlanceMode,
    setSidebarCollapsed,
    showWorkspaceViews,
    sidebarCollapsed,
    todayIslamicDate,
    toggleTheme,
    triggerManualSync,
    undoLastAction,
    updateUrlState,
  ]);

  // Auto-snap Now view back to today & live prayer window after >20 min backgrounded
  useEffect(() => {
    if (!showWorkspaceViews) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (
          hiddenAt !== null &&
          Date.now() - hiddenAt >= NOW_IDLE_SNAP_MS &&
          effectiveUrlState.view === 'now' &&
          (effectiveUrlState.date !== null ||
            effectiveUrlState.period !== null) &&
          document.querySelector('dialog[open]') === null
        ) {
          updateUrlState(
            {
              ...effectiveUrlState,
              view: 'now',
              date: null,
              period: null,
              section: null,
            },
            'replace',
          );
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [effectiveUrlState, showWorkspaceViews, updateUrlState]);

  // Close sync popover on outside pointerdown or Escape (restoring focus to trigger)
  useEffect(() => {
    if (!syncPopoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        syncWrapRef.current &&
        !syncWrapRef.current.contains(e.target as Node)
      ) {
        setSyncPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSyncPopoverOpen(false);
        syncBadgeBtnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [syncPopoverOpen]);

  // Sync popover outside click/Escape handled above

  const handleOnboardingInit = async (payload: InitOnboardingPayload) => {
    if (onboardingBusy) return;
    setOnboardingBusy(true);
    setOnboardingError(null);
    try {
      const res = await initOnboarding(payload);
      if (!res.ok) {
        setOnboardingError(res.errorMessage ?? AR_STRINGS.errors.genericError);
      } else {
        setUserNavigated(false);
        updateUrlState(
          {
            ...effectiveUrlState,
            view: settings?.default_home_view ?? 'now',
            date: null,
            period: null,
            section: null,
          },
          'replace',
        );
      }
    } finally {
      setOnboardingBusy(false);
    }
  };

  const handleOnboardingImportFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setOnboardingBusy(true);
    setOnboardingError(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText) as Partial<ExportSnapshot>;
      if (parsed.schema_version !== 1 || !parsed.settings) {
        setOnboardingError('ملف النسخة الاحتياطية غير صالح.');
        return;
      }

      const logs = Array.isArray(parsed.daily_logs) ? parsed.daily_logs : [];
      const totalChunks = Math.max(1, Math.ceil(logs.length / 200));
      const firstBatch = logs.slice(0, 200);
      let anyChunkCommitted = false;

      const sendChunkWithRetry = async (
        payload: Record<string, unknown>,
        isFinal: boolean,
      ) => {
        const res = await importBackupChunk(payload, {
          bumpWorkspaceEpoch: isFinal,
          skipRefresh: true,
        });
        if (res.ok || (res.errorCode && res.errorCode !== 'NETWORK_ERROR')) {
          return res;
        }
        return importBackupChunk(payload, {
          bumpWorkspaceEpoch: isFinal,
          skipRefresh: true,
        });
      };

      try {
        const firstRes = await sendChunkWithRetry(
          {
            schema_version: 1,
            settings: {
              ...parsed.settings,
              onboarding_completed: true,
            },
            periods: parsed.periods ?? [],
            actions: parsed.actions ?? [],
            target_versions: parsed.target_versions ?? [],
            daily_logs: firstBatch,
          },
          totalChunks === 1,
        );

        if (!firstRes.ok) {
          setOnboardingError(
            firstRes.errorMessage ?? AR_STRINGS.errors.genericError,
          );
          return;
        }
        anyChunkCommitted = true;

        const remapMode = firstRes.data?.remap_mode;
        const targetIdRemap = firstRes.data?.target_id_remap;

        for (let i = 200; i < logs.length; i += 200) {
          const chunk = logs.slice(i, i + 200);
          const isFinal = i + 200 >= logs.length;
          const chunkRes = await sendChunkWithRetry(
            {
              schema_version: 1,
              ...(remapMode ? { remap_mode: remapMode } : {}),
              ...(targetIdRemap && Object.keys(targetIdRemap).length > 0
                ? { target_id_remap: targetIdRemap }
                : {}),
              daily_logs: chunk,
            },
            isFinal,
          );
          if (!chunkRes.ok) {
            setOnboardingError(
              chunkRes.errorMessage ?? AR_STRINGS.errors.genericError,
            );
            return;
          }
        }
      } finally {
        if (anyChunkCommitted) {
          await refreshBootstrap({ full: true });
        }
      }
    } catch {
      setOnboardingError('تعذر قراءة ملف JSON.');
    } finally {
      setOnboardingBusy(false);
      e.target.value = '';
    }
  };

  const handleExportAndDiscard = async (mutationId: string) => {
    const res = await exportAndDiscardAttentionItem(mutationId);
    downloadJsonBlob(
      res.emergencySnapshot,
      `mohasba-attention-${mutationId.slice(0, 8)}.json`,
    );
  };

  const attentionItems = useMemo(
    () => outbox.filter((item) => item.state === 'attention_needed'),
    [outbox],
  );
  const actionsById = useMemo(
    () => new Map(actions.map((a) => [a.id, a])),
    [actions],
  );

  const syncLabel = useMemo(() => {
    switch (syncBadge.state) {
      case 'syncing':
        return AR_STRINGS.sync.syncing;
      case 'offline_pending':
        return `${AR_STRINGS.sync.offlineQueued} (${syncBadge.activeCount})`;
      case 'attention_needed':
        return `${AR_STRINGS.sync.attentionNeeded} (${syncBadge.attentionCount})`;
      case 'synced':
      default:
        return isOnline ? AR_STRINGS.sync.synced : 'محفوظ محلياً (أوفلاين)';
    }
  }, [isOnline, syncBadge]);

  const activeNavMeta =
    NAV_ITEMS.find((n) => n.id === effectiveUrlState.view) ?? NAV_ITEMS[0]!;
  const qadaaCount = openQadaaQueue.length;
  const isOverviewActive =
    showWorkspaceViews && effectiveUrlState.view === 'week' && oneGlanceMode;
  // Under MIDNIGHT rollover between 00:00 and Fajr, an active overnight window (e.g. Isha -> Fajr)
  // belongs to yesterday's date; keep overnightLiveDate independent of period selection so
  // navigating back to (today, null) never snaps unexpectedly to yesterday (REL-06).
  const overnightLiveDate =
    settings?.rollover_mode === 'MIDNIGHT' &&
    activeWindowResolution?.primaryWindow?.islamicDate
      ? activeWindowResolution.primaryWindow.islamicDate
      : (todayIslamicDate ?? '');
  const defaultLiveDate = !effectiveUrlState.period
    ? overnightLiveDate
    : (todayIslamicDate ?? '');
  const effectiveSelectedDate = effectiveUrlState.date ?? defaultLiveDate;

  const themeTooltipLabel =
    theme === 'light'
      ? AR_STRINGS.app.themeToggleToDark
      : AR_STRINGS.app.themeToggleToLight;

  const lastSyncedLabel = useMemo(
    () => formatLastSynced(lastSyncedAt),
    [lastSyncedAt],
  );

  // Modal Priority Queue: EpochMismatchDialog > Onboarding/Tutorial > AnnouncementModal > WhatsNewModal
  const tutorialDismissedLocal =
    typeof window !== 'undefined' &&
    (() => {
      try {
        return (
          window.localStorage.getItem('mohasba.ui.tutorial-dismissed') !== null
        );
      } catch {
        return false;
      }
    })();

  const isTutorialPending =
    showWorkspaceViews &&
    settings !== null &&
    settings.tutorial_completed_at === null &&
    !tutorialDismissedLocal;
  const isTutorialBlocking = tutorialOverlayOpen || isTutorialPending;
  const isEpochModalActive = authStatus === 'unlocked' && epochMismatch !== null;
  const isOtherDialogOpen = cellEditorTarget !== null || shortcutsHelpOpen;

  const activeModalAnnouncement = useMemo(() => {
    if (!showWorkspaceViews) return null;
    let accountCreatedMs: number | null =
      settings?.created_at && Number.isFinite(Date.parse(settings.created_at))
        ? Date.parse(settings.created_at)
        : null;
    if (accountCreatedMs === null) {
      for (const act of actions) {
        if (!act.created_at) continue;
        const parsed = Date.parse(act.created_at);
        if (
          Number.isFinite(parsed) &&
          (accountCreatedMs === null || parsed < accountCreatedMs)
        ) {
          accountCreatedMs = parsed;
        }
      }
    }
    const modals = bellAnnouncements.filter((item) => {
      if (item.display_mode !== 'modal' || item.dismissed_at) return false;
      // Suppress Day-1 modal announcements published before the user created their account (NEW-03)
      if (accountCreatedMs !== null) {
        const annCreatedMs = Date.parse(item.created_at);
        if (Number.isFinite(annCreatedMs) && annCreatedMs < accountCreatedMs) {
          return false;
        }
      }
      return true;
    });
    if (modals.length === 0) return null;
    return (
      [...modals].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      )[0] ?? null
    );
  }, [actions, bellAnnouncements, settings, showWorkspaceViews]);

  const showAnnouncementModal =
    !isEpochModalActive &&
    showWorkspaceViews &&
    !isTutorialBlocking &&
    !isOtherDialogOpen &&
    activeModalAnnouncement !== null;

  const showWhatsNewModal =
    !isEpochModalActive &&
    showWorkspaceViews &&
    !isTutorialBlocking &&
    !isOtherDialogOpen &&
    !showAnnouncementModal &&
    !whatsNewDismissedSession &&
    settings !== null &&
    shouldShowWhatsNewModal({
      lastSeenVersion: settings.last_seen_changelog_version ?? null,
      onboardingCompleted: settings.onboarding_completed,
      tutorialCompletedAt: settings.tutorial_completed_at ?? null,
    });

  return (
    <div
      className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${
        isOverviewActive ? 'overview-active' : ''
      } ${!showWorkspaceViews ? 'no-chrome' : ''}`}
    >
      {/* Desktop RTL Inline-Start Navigation Rail (Hidden while locked/onboarding) */}
      {showWorkspaceViews && (
        <aside className="desktop-rail" aria-label="التنقل الرئيسي">
          <div className="brand-block">
            <div>
              <span className="brand-title">{AR_STRINGS.app.name}</span>
              <p className="brand-note">محاسبة يومية وأسبوعية</p>
            </div>
            <Tooltip
              content="طي القائمة"
              description="إخفاء الشريط الجانبي لتوسيع مساحة العرض"
              shortcutId="toggle_sidebar"
            >
              <button
                type="button"
                className="btn btn-icon"
                aria-label="طي القائمة الجانبية"
                onClick={() => setSidebarCollapsed(true)}
              >
                <IconSidebar />
              </button>
            </Tooltip>
          </div>

          <nav className="rail-nav" data-tour="nav-main">
            {NAV_ITEMS.map((item) => {
              const isCurrent = effectiveUrlState.view === item.id;
              const shortcutDef = getShortcutDefinition(item.shortcutId);
              return (
                <Tooltip
                  key={item.id}
                  content={item.desktopLabel}
                  description={shortcutDef?.descriptionAr}
                  shortcutId={item.shortcutId}
                  placement="inline-end"
                >
                  <button
                    type="button"
                    className="nav-btn"
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={() => handleNavigate(item.id)}
                  >
                    <span className="nav-btn-label">
                      {renderNavIcon(item.id)}
                      <span>{item.desktopLabel}</span>
                    </span>
                    {item.id === 'qadaa' && qadaaCount > 0 && (
                      <span className="count-chip alert nums">{qadaaCount}</span>
                    )}
                  </button>
                </Tooltip>
              );
            })}
          </nav>

          <div className="rail-footer">
            {currentUser && (
              <div
                className="auth-user-pill"
                data-testid="sidebar-user-badge"
              >
                <span className="panel-meta">الحساب</span>
                <bdi dir="ltr" className="nums font-semibold">
                  @{currentUser.username}
                </bdi>
              </div>
            )}
            <Tooltip
              content="خريطة الاختصارات"
              description="عرض جميع اختصارات لوحة المفاتيح الحالية والمخصصة"
              shortcutId="open_shortcuts_help"
              placement="inline-end"
            >
              <button
                type="button"
                className="btn"
                onClick={() => setShortcutsHelpOpen(true)}
              >
                <IconKeyboard size="sm" />
                <span>خريطة الاختصارات</span>
              </button>
            </Tooltip>
            <button
              type="button"
              className="btn"
              disabled={signingOut}
              aria-busy={signingOut}
              onClick={() => {
                if (signingOut) return;
                setSigningOut(true);
                void signOut()
                  .then((res) => {
                    if (res.ok) {
                      setSignedOutNotice(true);
                      setShellMessage('تم تسجيل الخروج بنجاح.');
                    } else if (res.errorMessage) {
                      recordDebugEvent({
                        level: 'error',
                        kind: 'api',
                        name: 'signOut',
                        detail: res.errorMessage,
                      });
                      setShellMessage(res.errorMessage);
                    }
                  })
                  .finally(() => {
                    setSigningOut(false);
                  });
              }}
            >
              {signingOut ? (
                <span className="btn-spinner" aria-hidden="true" />
              ) : (
                <IconLogOut size="sm" />
              )}
              <span>
                {signingOut
                  ? 'جاري الخروج...'
                  : AR_STRINGS.settings.signOutButton}
              </span>
            </button>
          </div>
        </aside>
      )}

      {/* Main Column */}
      <div className="main-col">
        <header className="top-bar" ref={topBarRef}>
          <div className="top-bar-inner">
            <div className="top-bar-start">
              {showWorkspaceViews && (
                <Tooltip
                  content="فتح القائمة"
                  description="إظهار الشريط الجانبي للتنقل السريع"
                  shortcutId="toggle_sidebar"
                >
                  <button
                    type="button"
                    className="btn btn-icon desktop-sidebar-trigger"
                    aria-label="فتح القائمة الجانبية"
                    onClick={() => setSidebarCollapsed(false)}
                  >
                    <IconSidebar />
                  </button>
                </Tooltip>
              )}
              <h1 className="page-heading">
                {showWorkspaceViews
                  ? activeNavMeta.desktopLabel
                  : AR_STRINGS.app.name}
              </h1>
            </div>

            <div className="top-bar-end" ref={syncWrapRef}>
              {(authStatus === 'unlocked' || outbox.length > 0) && (
              <Tooltip
                content={syncLabel}
                description={`آخر مزامنة: ${lastSyncedLabel} — ${isOnline ? 'متصل — اضغط للتفاصيل أو المزامنة' : 'غير متصل بالإنترنت'}`}
                shortcutId="sync_now"
              >
                <button
                  ref={syncBadgeBtnRef}
                  type="button"
                  className="sync-btn sync-btn-compact"
                  data-testid="sync-badge-btn"
                  data-sync={syncBadge.state}
                  aria-label={syncLabel}
                  aria-expanded={syncPopoverOpen}
                  aria-controls="sync-popover-panel"
                  onClick={() => {
                    setBellOpen(false);
                    setSyncPopoverOpen((prev) => !prev);
                  }}
                >
                  {syncBadge.state === 'syncing' ? (
                    <span className="sync-spinner" aria-hidden="true" />
                  ) : (
                    <span className="sync-dot" aria-hidden="true" />
                  )}
                  {syncBadge.state === 'offline_pending' &&
                    syncBadge.activeCount > 0 && (
                      <span className="sync-count-badge nums" aria-hidden="true">
                        {syncBadge.activeCount}
                      </span>
                    )}
                  {syncBadge.state === 'attention_needed' && (
                    <span className="sync-count-badge nums" aria-hidden="true">
                      {syncBadge.attentionCount > 0
                        ? syncBadge.attentionCount
                        : '!'}
                    </span>
                  )}
                </button>
              </Tooltip>
              )}

              {showWorkspaceViews && (
                <BellInbox
                  open={bellOpen}
                  activeTab={bellTab}
                  onOpenChange={(next) => {
                    setBellOpen(next);
                    if (next) {
                      setSyncPopoverOpen(false);
                    }
                  }}
                  onTabChange={setBellTab}
                  onNavigateHref={navigateInternalHref}
                />
              )}

              <Tooltip
                content={themeTooltipLabel}
                description="التبديل بين الوضع النهاري الفاتح والوضع الليلي الداكن"
                shortcutId="toggle_theme"
              >
                <button
                  type="button"
                  className="btn btn-icon"
                  data-testid="theme-toggle-btn"
                  aria-label={themeTooltipLabel}
                  onClick={toggleTheme}
                >
                  {theme === 'light' ? <IconMoon /> : <IconSun />}
                </button>
              </Tooltip>

              {syncPopoverOpen && (
                <div
                  id="sync-popover-panel"
                  className="sync-popover"
                >
                  <div className="sync-popover-head">
                    <div className="flex flex-col gap-0.5">
                      <strong className="text-sm">حالة المزامنة المحلية</strong>
                      {currentUser && (
                        <span className="panel-meta">
                          <bdi dir="ltr" className="nums">
                            @{currentUser.username}
                          </bdi>
                        </span>
                      )}
                    </div>
                    <Tooltip
                      content="إغلاق"
                      description="إغلاق نافذة تفاصيل المزامنة"
                      shortcut="Esc"
                    >
                      <button
                        type="button"
                        className="btn btn-icon"
                        aria-label="إغلاق"
                        onClick={() => {
                          setSyncPopoverOpen(false);
                          syncBadgeBtnRef.current?.focus();
                        }}
                      >
                        <IconCross size="sm" />
                      </button>
                    </Tooltip>
                  </div>

                  <div className="sync-popover-body">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-col gap-0.5">
                        <span className="panel-meta nums">
                          الحالة: {syncLabel}
                        </span>
                        <span className="panel-meta nums">
                          آخر مزامنة: {lastSyncedLabel}
                        </span>
                      </div>
                      <Tooltip
                        content="مزامنة الآن"
                        description="إرسال التعديلات المحلية المعلّقة وجلب أحدث البيانات"
                        shortcutId="sync_now"
                      >
                        <button
                          type="button"
                          className="btn"
                          aria-busy={isSyncing || manualSyncing}
                          disabled={
                            !isOnline ||
                            isSyncing ||
                            manualSyncing ||
                            authStatus !== 'unlocked'
                          }
                          onClick={() => {
                            void triggerManualSync(false);
                          }}
                        >
                          {isSyncing || manualSyncing ? (
                            <span className="btn-spinner" aria-hidden="true" />
                          ) : (
                            <IconRefresh size="sm" />
                          )}
                          <span>
                            {isSyncing || manualSyncing
                              ? 'جاري المزامنة...'
                              : 'مزامنة الآن'}
                          </span>
                        </button>
                      </Tooltip>
                    </div>

                    {attentionItems.length === 0 ? (
                      <span className="panel-meta">
                        لا توجد عناصر متعثرة في طابور المزامنة.
                      </span>
                    ) : (
                      attentionItems.map((item) => {
                        const act = actionsById.get(item.action_id);
                        return (
                          <div
                            key={item.mutation_id}
                            className="attention-card"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <strong>{act?.title ?? item.action_id}</strong>
                              <span className="nums">{item.log_date}</span>
                            </div>
                            {item.last_error && (
                              <span className="text-xs">{item.last_error}</span>
                            )}
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                className="btn"
                                onClick={() => {
                                  void retryAttentionItem(item.mutation_id);
                                }}
                              >
                                {AR_STRINGS.sync.retryItem}
                              </button>
                              <button
                                type="button"
                                className="btn"
                                onClick={() => {
                                  void handleExportAndDiscard(item.mutation_id);
                                }}
                              >
                                {AR_STRINGS.sync.exportAndDiscardItem}
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger"
                                onClick={() => {
                                  void discardAttentionItem(item.mutation_id);
                                }}
                              >
                                {AR_STRINGS.sync.discardItem}
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        <main
          className={`workspace ${isOverviewActive ? 'overview-wide' : ''}`}
        >
          {swUpdateAvailable && (
            <div className="notice-bar" role="status">
              <span>{AR_STRINGS.app.updateAvailable}</span>
              <button
                type="button"
                className="btn btn-live"
                onClick={applySwUpdate}
              >
                تحديث الآن
              </button>
            </div>
          )}

          {isIosA2hsPromptVisible && !iosNoticeDismissed && (
            <div className="notice-bar" role="note">
              <div className="flex flex-col gap-1">
                <strong>{AR_STRINGS.sync.iosAddToHomeTitle}</strong>
                <span className="panel-meta">
                  {AR_STRINGS.sync.iosAddToHomeBody}
                </span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setIosNoticeDismissed(true)}
              >
                إخفاء
              </button>
            </div>
          )}

          {schemaSyncNotice && (
            <div
              className={`notice-bar ${schemaSyncNotice.isError ? 'notice-bar-error' : ''}`}
              data-testid="schema-sync-notice"
              role={schemaSyncNotice.isError ? 'alert' : 'status'}
            >
              <span>{schemaSyncNotice.text}</span>
              <Tooltip
                content="إغلاق التنبيه"
                description="إخفاء إشعار المزامنة"
              >
                <button
                  type="button"
                  className="btn btn-icon notice-dismiss-btn"
                  aria-label="إغلاق التنبيه"
                  onClick={dismissSchemaSyncNotice}
                >
                  <IconX size="sm" />
                </button>
              </Tooltip>
            </div>
          )}

          {shellMessage && (
            <div
              className="notice-bar"
              data-testid="status-message"
              role="status"
            >
              <span>
                {shellMessage}
                {signedOutNotice && (
                  <span className="sr-only"> signed_out</span>
                )}
              </span>
              <Tooltip
                content="إغلاق التنبيه"
                description="إخفاء رسالة الحالة الحالية"
                shortcut="Esc"
              >
                <button
                  type="button"
                  className="btn btn-icon notice-dismiss-btn"
                  aria-label="إغلاق التنبيه"
                  onClick={() => {
                    setShellMessage(null);
                    setShellMessageAutoClear(false);
                    setSignedOutNotice(false);
                  }}
                >
                  <IconX size="sm" />
                </button>
              </Tooltip>
            </div>
          )}

          {/* Storage Error Recovery (REL-04) */}
          {authStatus === 'storage_error' && (
            <section className="panel auth-gate-wrap" role="alert">
              <div className="panel-header">
                <h2 className="panel-title">تعذر فتح التخزين المحلي في المتصفح</h2>
              </div>
              <div className="p-4 flex flex-col gap-3 text-sm">
                <p className="m-0 text-[var(--ink-secondary)] leading-relaxed">
                  يحتاج جدول المحاسبة إلى IndexedDB للعمل بدون إنترنت. قد يحدث
                  هذا في وضع التصفح الخاص (Incognito) أو عند امتلاء مساحة
                  التخزين.
                </p>
                {storageErrorMessage && (
                  <p className="m-0 text-xs text-[var(--ink-muted)]" dir="ltr">
                    {storageErrorMessage}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={retryBoot}
                  >
                    إعادة المحاولة
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => window.location.reload()}
                  >
                    تحديث الصفحة
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Setup Incomplete */}
          {authStatus === 'setup_incomplete' && (
            <section className="panel auth-gate-wrap">
              <div className="panel-header">
                <h2 className="panel-title">إعداد الخادم غير مكتمل</h2>
              </div>
              <div className="p-4 flex flex-col gap-3 text-sm">
                <p className="m-0">{AR_STRINGS.errors.setupIncomplete}</p>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    void refreshBootstrap({ full: true });
                  }}
                >
                  إعادة الفحص
                </button>
              </div>
            </section>
          )}

          {/* Multi-User Login / Register Auth Gate */}
          {authStatus === 'locked' && (
            <AuthGate
              isOnline={isOnline}
              outboxCount={outbox.length}
              onLogin={login}
              onRegister={register}
              onCompleteGoogleSignup={completeGoogleSignup}
              onResetPasswordWithToken={resetPasswordWithToken}
              onClearLocalOfflineData={clearLocalOfflineData}
              onSuccess={() => {
                setShellMessage(null);
                setSignedOutNotice(false);
              }}
            />
          )}

          {/* First-Run Onboarding (2-Step 3-Level Wizard) */}
          {showOnboarding && (
            <OnboardingWizard
              busy={onboardingBusy}
              error={onboardingError}
              onComplete={handleOnboardingInit}
              onImportFile={handleOnboardingImportFile}
            />
          )}

          {/* Hydrating / Offline Empty State */}
          {authStatus === 'checking' && !hydrated && (
            <section className="panel">
              <div className="empty-state">
                <span>جاري تهيئة جدول المحاسبة...</span>
              </div>
            </section>
          )}

          {authStatus === 'unlocked' && settings === null && hydrated && (
            <section className="panel">
              <div className="empty-state">
                <span>
                  {isOnline
                    ? 'جاري تحميل بيانات الجدول...'
                    : 'أنت غير متصل بالإنترنت ولا توجد بيانات محفوظة محلياً بعد.'}
                </span>
              </div>
            </section>
          )}

          {showWorkspaceViews && (
            <AnnouncementBanner onNavigateHref={navigateInternalHref} />
          )}

          {/* 5 Core Views wrapped in Arabic RTL ViewErrorBoundary (REL-03, OPS-06) */}
          {showWorkspaceViews && (
            <ViewErrorBoundary viewName={effectiveUrlState.view}>
              {effectiveUrlState.view === 'now' && (
                <NowView
                  selectedDate={effectiveSelectedDate}
                  onSelectDate={(d) =>
                    updateUrlState(
                      {
                        ...effectiveUrlState,
                        view: 'now',
                        date:
                          d === overnightLiveDate && !effectiveUrlState.period
                            ? null
                            : d,
                        section: null,
                      },
                      'replace',
                    )
                  }
                  selectedPeriodId={effectiveUrlState.period}
                  onSelectPeriodId={(periodId) =>
                    updateUrlState(
                      {
                        ...effectiveUrlState,
                        view: 'now',
                        date:
                          effectiveUrlState.date ??
                          (overnightLiveDate !== todayIslamicDate
                            ? overnightLiveDate
                            : null),
                        period: periodId,
                        section: null,
                      },
                      'replace',
                    )
                  }
                  onSelectDateAndPeriod={(d, periodId) =>
                    updateUrlState(
                      {
                        ...effectiveUrlState,
                        view: 'now',
                        date: d === overnightLiveDate && !periodId ? null : d,
                        period: periodId,
                        section: null,
                      },
                      'replace',
                    )
                  }
                  onResetToToday={() =>
                    updateUrlState(
                      {
                        ...effectiveUrlState,
                        view: 'now',
                        date: null,
                        period: null,
                        section: null,
                      },
                      'replace',
                    )
                  }
                  onNavigateToCatchUp={() => handleNavigate('qadaa', 'catchup')}
                  onNavigateToSettings={(section) =>
                    handleNavigate('settings', null, section)
                  }
                  onOpenCellEditor={(target) => setCellEditorTarget(target)}
                  onActionFeedback={handleActionFeedback}
                />
              )}

              {effectiveUrlState.view === 'week' && (
                <WeekView
                  oneGlanceMode={oneGlanceMode}
                  onSetOneGlanceMode={handleSetOneGlance}
                  onNavigateToSettings={(section) =>
                    handleNavigate('settings', null, section)
                  }
                  onOpenCellEditor={(target) => setCellEditorTarget(target)}
                  onActionFeedback={handleActionFeedback}
                />
              )}

              {effectiveUrlState.view === 'qadaa' && (
                <QadaaView
                  activeTab={effectiveUrlState.tab}
                  onSelectTab={(tab) =>
                    updateUrlState(
                      { ...effectiveUrlState, view: 'qadaa', tab, section: null },
                      'replace',
                    )
                  }
                  onOpenCellEditor={(target) => setCellEditorTarget(target)}
                  onActionFeedback={handleActionFeedback}
                />
              )}

              {effectiveUrlState.view === 'analytics' && (
                <AnalyticsView onNavigate={handleNavigate} />
              )}

              {effectiveUrlState.view === 'settings' && (
                <SettingsView
                  initialSection={effectiveUrlState.section}
                  onConsumeInitialSection={handleConsumeInitialSection}
                  onOpenChangelog={handleOpenChangelog}
                  onCheckForUpdates={handleCheckForUpdates}
                  onStatusMessage={(msg) => {
                    setShellMessageAutoClear(false);
                    if (msg === 'signed_out') {
                      setSignedOutNotice(true);
                      setShellMessage('تم تسجيل الخروج بنجاح.');
                    } else {
                      setSignedOutNotice(false);
                      setShellMessage(msg);
                    }
                  }}
                />
              )}
            </ViewErrorBoundary>
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (< 1024px, hidden while locked/onboarding) */}
      {showWorkspaceViews && (
        <nav className="mobile-nav" data-tour="mobile-nav" aria-label="التنقل السفلي">
          {NAV_ITEMS.map((item) => {
            const isCurrent = effectiveUrlState.view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className="mobile-nav-btn"
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => handleNavigate(item.id)}
              >
                {renderNavIcon(item.id)}
                <span>{item.mobileLabel}</span>
                {item.id === 'qadaa' && qadaaCount > 0 && (
                  <span className="mobile-badge nums">{qadaaCount}</span>
                )}
              </button>
            );
          })}
        </nav>
      )}

      {/* Subtle Architectural Completion Milestones Layer */}
      <CelebrationLayer activeView={effectiveUrlState.view} />

      {/* One-Time Registration Recovery Codes Dialog (M-08 Q1) */}
      <AppDialog
        open={Boolean(pendingRecoveryCodes && pendingRecoveryCodes.length > 0)}
        onRequestClose={() => {}}
        canDismiss={false}
        className="app-dialog"
        aria-labelledby="signup-recovery-codes-title"
        data-testid="signup-recovery-codes-dialog"
      >
        <div className="dialog-head">
          <h2 className="dialog-title" id="signup-recovery-codes-title">
            احفظ أكواد استرداد حسابك الآن
          </h2>
        </div>
        <div className="dialog-body dialog-body-scroll">
          <p className="m-0">
            هذه الأكواد الثمانية تُعرض <strong>مرة واحدة فقط</strong> وتُستخدم
            لاسترداد حسابك إذا نسيت كلمة المرور (بدون الحاجة لبريد إلكتروني).
          </p>
          <div
            dir="ltr"
            className="grid grid-cols-2 gap-2 p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] font-mono text-sm text-center nums"
            data-testid="signup-recovery-codes-list"
          >
            {(pendingRecoveryCodes ?? []).map((code) => (
              <span key={code}>{code}</span>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn"
              data-testid="signup-recovery-codes-copy-btn"
              onClick={() => {
                if (!pendingRecoveryCodes) return;
                void navigator.clipboard
                  ?.writeText(pendingRecoveryCodes.join('\n'))
                  .then(() => {
                    setRecoveryCodesCopied(true);
                    setTimeout(() => setRecoveryCodesCopied(false), 2500);
                  })
                  .catch(() => {});
              }}
            >
              {recoveryCodesCopied ? 'تم النسخ ✓' : 'نسخ جميع الأكواد'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (!pendingRecoveryCodes) return;
                const blob = new Blob(
                  [
                    `Mohasba Tracker Recovery Codes (@${currentUser?.username ?? ''})\n` +
                      `Keep these single-use codes in a safe place:\n\n` +
                      pendingRecoveryCodes.join('\n') +
                      '\n',
                  ],
                  { type: 'text/plain;charset=utf-8' },
                );
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `mohasba-recovery-codes-${currentUser?.username ?? 'account'}.txt`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}
            >
              تنزيل ملف نصي (.txt)
            </button>
          </div>
        </div>
        <div className="dialog-foot">
          <button
            type="button"
            className="btn btn-live"
            data-testid="signup-recovery-codes-done-btn"
            onClick={() => {
              setRecoveryCodesCopied(false);
              dismissPendingRecoveryCodes();
            }}
          >
            حفظت الأكواد — المتابعة للتطبيق
          </button>
        </div>
      </AppDialog>

      {/* Live Spotlight Onboarding Tutorial (Suppressed while EpochMismatchDialog is active) */}
      {!isEpochModalActive && (
        <OnboardingTutorial
          activeView={effectiveUrlState.view}
          onNavigateView={handleTourNavigate}
        />
      )}

      {/* Live 5-Second Undo Toast */}
      {activeUndoToast && (
        <div
          key={activeUndoToast.id}
          className="undo-toast"
          data-testid="undo-toast"
          role="status"
          aria-live="polite"
        >
          <div className="undo-toast-body">
            <span>{undoLabel}</span>
            <div className="undo-toast-actions">
              <Tooltip
                content="تراجع عن آخر تعديل"
                description="إرجاع الحالة السابقة قبل هذا التعديل"
                shortcutId="undo"
              >
                <button
                  type="button"
                  className="undo-btn"
                  data-testid="undo-toast-btn"
                  onClick={() => {
                    void handleUndoClick();
                  }}
                >
                  {AR_STRINGS.street.undoAction}
                </button>
              </Tooltip>
              <Tooltip
                content="إغلاق إشعار التراجع"
                description="إخفاء الإشعار دون التراجع عن التعديل"
              >
                <button
                  type="button"
                  className="undo-dismiss-btn"
                  aria-label="إغلاق إشعار التراجع"
                  onClick={dismissUndoToast}
                >
                  <IconX size="sm" />
                </button>
              </Tooltip>
            </div>
          </div>
          <div className="undo-progress" />
        </div>
      )}

      {/* Native <dialog> Cell Editor (lazy chunk loads only on open) */}
      {cellEditorTarget !== null && (
        <CellEditorDialog
          target={cellEditorTarget}
          onClose={() => setCellEditorTarget(null)}
          onSaved={(msg) => setUndoLabel(msg)}
        />
      )}

      {/* Keyboard Shortcuts Quick Reference <dialog> */}
      <AppDialog
        open={shortcutsHelpOpen}
        onRequestClose={() => setShortcutsHelpOpen(false)}
        className="app-dialog dialog-wide"
        aria-labelledby="shortcuts-help-title"
      >
        <div className="dialog-head">
          <h2 className="dialog-title flex items-center gap-2" id="shortcuts-help-title">
            <IconKeyboard size="sm" />
            <span>خريطة اختصارات لوحة المفاتيح</span>
          </h2>
          <Tooltip
            content="إغلاق"
            description="إغلاق نافذة خريطة الاختصارات"
            shortcut="Esc"
            placement="top"
          >
            <button
              type="button"
              className="btn btn-icon"
              aria-label="إغلاق"
              onClick={() => setShortcutsHelpOpen(false)}
            >
              <IconCross size="sm" />
            </button>
          </Tooltip>
        </div>
        <div className="dialog-body dialog-body-scroll">
          <div className="shortcuts-help-list">
            {SHORTCUT_DEFINITIONS.map((def) => {
              const binding = effectiveShortcuts[def.id];
              const caps = formatShortcutKeycaps(binding);
              const customized = isShortcutCustomized(
                def.id,
                settings?.keyboard_shortcuts,
              );
              const showSettingsCtrlComma =
                def.id === 'nav_settings' && !isCtrlCommaBoundElsewhere;
              return (
                <div key={def.id} className="shortcut-help-row">
                  <div className="flex flex-col gap-0.5">
                    <span className="flex items-center gap-1.5">
                      <span>{def.labelAr}</span>
                      {customized && (
                        <span className="target-tag">مخصص</span>
                      )}
                    </span>
                    <span className="panel-meta">{def.descriptionAr}</span>
                  </div>
                  <span className="kbd-group" dir="ltr">
                    {caps.map((cap, idx) => (
                      <kbd key={`${def.id}-${idx}`} className="kbd-cap nums">
                        {cap}
                      </kbd>
                    ))}
                    {showSettingsCtrlComma && (
                      <>
                        <span className="panel-meta">/</span>
                        <kbd className="kbd-cap nums">Ctrl</kbd>
                        <kbd className="kbd-cap nums">, / و</kbd>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
            <div className="shortcut-help-row">
              <span>الانتقال بين الفترات (شاشة «الآن»)</span>
              <span className="kbd-group" dir="ltr">
                <kbd className="kbd-cap nums">←</kbd>
                <span className="panel-meta">/</span>
                <kbd className="kbd-cap nums">→</kbd>
              </span>
            </div>
            <div className="shortcut-help-row">
              <span>الانتقال بين أيام الأسبوع (شاشة «الآن»)</span>
              <span className="kbd-group" dir="ltr">
                <kbd className="kbd-cap nums">Ctrl</kbd>
                <kbd className="kbd-cap nums">←</kbd>
                <span className="panel-meta">/</span>
                <kbd className="kbd-cap nums">→</kbd>
              </span>
            </div>
            <div className="shortcut-help-row">
              <span>إلغاء التحديد وإغلاق القوائم (دون مسح أي خانة)</span>
              <span className="kbd-group" dir="ltr">
                <kbd className="kbd-cap nums">Esc</kbd>
              </span>
            </div>
            <div
              className="shortcut-help-section-heading"
              style={{
                marginTop: 12,
                fontWeight: 600,
                fontSize: '0.82rem',
                color: 'var(--ink-secondary)',
              }}
            >
              اختصارات خلايا الجدول الأسبوعي
            </div>
            {MATRIX_GRID_SHORTCUTS.map((item) => (
              <div key={item.id} className="shortcut-help-row">
                <div className="flex flex-col gap-0.5">
                  <span>{item.labelAr}</span>
                  <span className="panel-meta">{item.descriptionAr}</span>
                </div>
                <span className="kbd-group" dir="ltr">
                  {item.keycaps.map((cap, idx) => (
                    <kbd key={`${item.id}-${idx}`} className="kbd-cap nums">
                      {cap}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
            <div className="shortcut-help-row">
              <span>إعادة ترتيب صف العمل لأعلى أو لأسفل (الجدول الأسبوعي)</span>
              <span className="kbd-group" dir="ltr">
                <kbd className="kbd-cap nums">Alt</kbd>
                <kbd className="kbd-cap nums">↑</kbd>
                <span className="panel-meta">/</span>
                <kbd className="kbd-cap nums">↓</kbd>
              </span>
            </div>
            <div className="shortcut-help-row">
              <span>إعادة تسمية العمل أو الفترة (الجدول الأسبوعي)</span>
              <span className="panel-meta">نقرتان على الاسم</span>
            </div>
            <div className="shortcut-help-row">
              <span>التعديل السريع للخانة أو العمل أو الفترة</span>
              <span className="panel-meta">كليك يمين</span>
            </div>
          </div>
        </div>
        <div className="dialog-foot shortcuts-dialog-foot">
          <button
            type="button"
            className="btn"
            data-testid="shortcuts-replay-tutorial-btn"
            onClick={() => {
              setShortcutsHelpOpen(false);
              window.dispatchEvent(new CustomEvent('mohasba:start-tutorial'));
            }}
          >
            إعادة الجولة التعريفية
          </button>
          <div className="shortcuts-dialog-foot-end">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setShortcutsHelpOpen(false);
                try {
                  window.localStorage.setItem(
                    'mohasba.ui.settings-active-section',
                    'shortcuts',
                  );
                } catch {
                  // ignore storage errors
                }
                handleNavigate('settings');
                window.dispatchEvent(
                  new CustomEvent('mohasba:open-settings-section', {
                    detail: 'shortcuts',
                  }),
                );
              }}
            >
              تخصيص الاختصارات
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShortcutsHelpOpen(false)}
            >
              إغلاق
            </button>
          </div>
        </div>
      </AppDialog>

      {/* Priority 1: Non-Destructive Workspace Epoch Mismatch Dialog */}
      {authStatus === 'unlocked' && epochMismatch !== null && (
        <EpochMismatchDialog />
      )}

      {/* Priority 3: Owner Modal Announcement */}
      <AnnouncementModal
        open={showAnnouncementModal}
        announcement={activeModalAnnouncement}
        onNavigateHref={navigateInternalHref}
        onDismiss={(id) => {
          void markBellRead({ dismiss_announcement_ids: [id] });
        }}
      />

      {/* Priority 4: One-Time What's New Modal (lazy chunk loads only when shown) */}
      {showWhatsNewModal && (
        <WhatsNewModal
          open={showWhatsNewModal}
          onClose={() => setWhatsNewDismissedForUserId(currentUserDismissKey)}
          onOpenFullChangelog={() => {
            setWhatsNewDismissedForUserId(currentUserDismissKey);
            handleOpenChangelog();
          }}
        />
      )}
    </div>
  );
}
