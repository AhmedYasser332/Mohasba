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
  isSafeInternalHref,
  matchesShortcutEvent,
  resolveEffectiveShortcuts,
  shouldShowWhatsNewModal,
  type ExportSnapshot,
} from '@/domain';
import {
  useMohasba,
  type InitOnboardingPayload,
} from '../store/mohasba-provider';
import { runChunkedBackupImport } from '../sync/import-runner';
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
import type { BellInboxTab } from './bell-inbox';
import { CelebrationLayer } from './celebration-layer';
import type { CellEditorTarget } from './cell-editor-dialog';
import { EpochMismatchDialog } from './epoch-mismatch-dialog';
import { IconX } from './icons';
import { DesktopSidebarRail } from './shell/desktop-sidebar-rail';
import {
  NAV_ITEMS,
  NOW_IDLE_SNAP_MS,
  VALID_VIEWS,
  buildSearchString,
  formatLastSynced,
  getThemeServerSnapshot,
  getThemeSnapshot,
  parseUrlParams,
  renderNavIcon,
  subscribeThemeChange,
  type AppView,
  type ThemeMode,
  type UrlParamsState,
} from './shell/shell-nav-config';
import { ShortcutsHelpDialog } from './shell/shortcuts-help-dialog';
import { SignupRecoveryCodesDialog } from './shell/signup-recovery-codes-dialog';
import { TopBarHeader } from './shell/top-bar-header';
import { useGlobalShortcuts } from './shell/use-global-shortcuts';
import { WorkspaceBanners } from './shell/workspace-banners';
import { Tooltip } from './tooltip';
import { ViewErrorBoundary } from './view-error-boundary';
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
  const [oneGlanceOverride, setOneGlanceOverride] = useState<boolean | null>(
    null,
  );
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

  const handleOpenShortcutsHelp = useCallback(() => {
    setShortcutsHelpOpen(true);
  }, []);

  useGlobalShortcuts({
    showWorkspaceViews,
    effectiveShortcuts,
    isCtrlCommaBoundElsewhere,
    effectiveUrlState,
    sidebarCollapsed,
    oneGlanceMode,
    todayIslamicDate,
    hasActiveUndoToast: Boolean(activeUndoToast),
    setSidebarCollapsed,
    toggleTheme,
    triggerManualSync,
    handleSetOneGlance,
    handleNavigate,
    updateUrlState,
    handleUndoClick,
    undoLastAction,
    onOpenShortcutsHelp: handleOpenShortcutsHelp,
  });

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

      let anyChunkCommitted = false;
      try {
        const importOutcome = await runChunkedBackupImport({
          snapshot: parsed,
          importBackupChunk,
        });
        anyChunkCommitted = importOutcome.anyChunkCommitted;
        if (!importOutcome.ok) {
          setOnboardingError(
            importOutcome.errorMessage || AR_STRINGS.errors.genericError,
          );
          return;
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

  const handleExportAndDiscard = useCallback(
    async (mutationId: string) => {
      const res = await exportAndDiscardAttentionItem(mutationId);
      downloadJsonBlob(
        res.emergencySnapshot,
        `mohasba-attention-${mutationId.slice(0, 8)}.json`,
      );
    },
    [exportAndDiscardAttentionItem],
  );

  const handleRailSignOut = useCallback(() => {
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
  }, [signOut, signingOut]);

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
      {showWorkspaceViews && (
        <DesktopSidebarRail
          activeView={effectiveUrlState.view}
          qadaaCount={qadaaCount}
          currentUser={currentUser}
          signingOut={signingOut}
          onCollapseSidebar={() => setSidebarCollapsed(true)}
          onNavigate={(view) => handleNavigate(view)}
          onOpenShortcutsHelp={() => setShortcutsHelpOpen(true)}
          onSignOut={handleRailSignOut}
        />
      )}

      <div className="main-col">
        <TopBarHeader
          topBarRef={topBarRef}
          showWorkspaceViews={showWorkspaceViews}
          pageTitle={
            showWorkspaceViews ? activeNavMeta.desktopLabel : AR_STRINGS.app.name
          }
          authStatus={authStatus}
          currentUser={currentUser}
          isOnline={isOnline}
          isSyncing={isSyncing}
          manualSyncing={manualSyncing}
          outboxLength={outbox.length}
          syncBadge={syncBadge}
          syncLabel={syncLabel}
          lastSyncedLabel={lastSyncedLabel}
          syncPopoverOpen={syncPopoverOpen}
          setSyncPopoverOpen={setSyncPopoverOpen}
          bellOpen={bellOpen}
          bellTab={bellTab}
          setBellOpen={setBellOpen}
          setBellTab={setBellTab}
          theme={theme}
          themeTooltipLabel={themeTooltipLabel}
          attentionItems={attentionItems}
          actionsById={actionsById}
          onOpenSidebar={() => setSidebarCollapsed(false)}
          onToggleTheme={toggleTheme}
          onNavigateHref={navigateInternalHref}
          onTriggerManualSync={() => {
            void triggerManualSync(false);
          }}
          onRetryAttentionItem={(id) => {
            void retryAttentionItem(id);
          }}
          onExportAndDiscardItem={(id) => {
            void handleExportAndDiscard(id);
          }}
          onDiscardAttentionItem={(id) => {
            void discardAttentionItem(id);
          }}
        />

        <main
          className={`workspace ${isOverviewActive ? 'overview-wide' : ''}`}
        >
          <WorkspaceBanners
            swUpdateAvailable={swUpdateAvailable}
            onApplySwUpdate={applySwUpdate}
            showIosNotice={isIosA2hsPromptVisible && !iosNoticeDismissed}
            onDismissIosNotice={() => setIosNoticeDismissed(true)}
            schemaSyncNotice={schemaSyncNotice}
            onDismissSchemaSyncNotice={dismissSchemaSyncNotice}
            shellMessage={shellMessage}
            signedOutNotice={signedOutNotice}
            onDismissShellMessage={() => {
              setShellMessage(null);
              setShellMessageAutoClear(false);
              setSignedOutNotice(false);
            }}
            authStatus={authStatus}
            hydrated={hydrated}
            hasSettings={settings !== null}
            isOnline={isOnline}
            storageErrorMessage={storageErrorMessage}
            onRetryBoot={retryBoot}
            onRefreshBootstrap={() => {
              void refreshBootstrap({ full: true });
            }}
          />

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

          {showOnboarding && (
            <OnboardingWizard
              busy={onboardingBusy}
              error={onboardingError}
              onComplete={handleOnboardingInit}
              onImportFile={handleOnboardingImportFile}
            />
          )}

          {showWorkspaceViews && (
            <AnnouncementBanner onNavigateHref={navigateInternalHref} />
          )}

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
                      {
                        ...effectiveUrlState,
                        view: 'qadaa',
                        tab,
                        section: null,
                      },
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

      {showWorkspaceViews && (
        <nav
          className="mobile-nav"
          data-tour="mobile-nav"
          aria-label="التنقل السفلي"
        >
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

      <CelebrationLayer activeView={effectiveUrlState.view} />

      <SignupRecoveryCodesDialog
        pendingRecoveryCodes={pendingRecoveryCodes}
        username={currentUser?.username}
        onDismiss={dismissPendingRecoveryCodes}
      />

      {!isEpochModalActive && (
        <OnboardingTutorial
          activeView={effectiveUrlState.view}
          onNavigateView={handleTourNavigate}
        />
      )}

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

      {cellEditorTarget !== null && (
        <CellEditorDialog
          target={cellEditorTarget}
          onClose={() => setCellEditorTarget(null)}
          onSaved={(msg) => setUndoLabel(msg)}
        />
      )}

      <ShortcutsHelpDialog
        open={shortcutsHelpOpen}
        onClose={() => setShortcutsHelpOpen(false)}
        effectiveShortcuts={effectiveShortcuts}
        savedShortcuts={settings?.keyboard_shortcuts}
        isCtrlCommaBoundElsewhere={isCtrlCommaBoundElsewhere}
        onNavigateSettings={() => handleNavigate('settings')}
      />

      {authStatus === 'unlocked' && epochMismatch !== null && (
        <EpochMismatchDialog />
      )}

      <AnnouncementModal
        open={showAnnouncementModal}
        announcement={activeModalAnnouncement}
        onNavigateHref={navigateInternalHref}
        onDismiss={(id) => {
          void markBellRead({ dismiss_announcement_ids: [id] });
        }}
      />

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
