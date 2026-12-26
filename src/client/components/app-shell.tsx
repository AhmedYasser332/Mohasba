'use client';

import { lazyView } from '../runtime/lazy-view';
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
  APP_VERSION,
  AR_STRINGS,
  SHORTCUT_ACTION_IDS,
  compareSemver,
  matchesShortcutEvent,
  resolveEffectiveShortcuts,
  shouldShowWhatsNewModal,
} from '@/domain';
import { emitAndroidUpdateResult } from '../runtime/client-update-bus';
import { isNativeRuntime } from '../runtime/platform';
import { checkDesktopUpdatesNow } from '../runtime/tauri/tauri-updater';
import { reportDesktopViewContext } from '../runtime/tauri/tauri-window-controls';
import { isCapacitorAndroidRuntime } from '../runtime/capacitor/capacitor-plugins';
import {
  checkAndroidApkUpdate,
  getAndroidUpdaterCapabilities,
} from '../runtime/capacitor/capacitor-updater';
import {
  applyWebPwaUpdate,
  checkAppForUpdates,
} from '../runtime/update-checker';
import { useMohasba } from '../store/mohasba-provider';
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
import { ClientUpdateModal } from './shell/client-update-modal';
import type { BellInboxTab } from './bell-inbox';
import { CelebrationLayer } from './celebration-layer';
import type { CellEditorTarget } from './cell-editor-dialog';
import { EpochMismatchDialog } from './epoch-mismatch-dialog';
import { FeedbackModal } from './feedback/feedback-modal';
import { ProfileOnboardingModal } from './onboarding/profile-onboarding-modal';
import { ShellHeaderBar } from './shell/shell-header-bar';
import { CapacitorRuntimeBridge } from './shell/capacitor-runtime-bridge';
import { DesktopRuntimeBridge } from './shell/desktop-runtime-bridge';
import { DesktopSidebarRail } from './shell/desktop-sidebar-rail';
import { MobileBottomNav } from './shell/mobile-bottom-nav';
import {
  NAV_ITEMS,
  formatLastSynced,
  getThemeServerSnapshot,
  getThemeSnapshot,
  selectActiveModalAnnouncement,
  subscribeThemeChange,
  type ThemeMode,
} from './shell/shell-nav-config';
import { ShortcutsHelpDialog } from './shell/shortcuts-help-dialog';
import { SignupRecoveryCodesDialog } from './shell/signup-recovery-codes-dialog';
import { FloatingStatusToast, UndoToast } from './shell/undo-toast';
import { useDesktopWindowControls } from './shell/use-desktop-window-controls';
import { usePullToRefresh } from '../hooks/use-pull-to-refresh';
import { useGlobalShortcuts } from './shell/use-global-shortcuts';
import { isTauriDesktopRuntime } from '../runtime/tauri/tauri-invoke';
import { hideMainToTray } from '../runtime/tauri/tauri-desktop-prefs';
import { useShellNavigation } from './shell/use-shell-navigation';
import { WorkspaceBanners } from './shell/workspace-banners';
import { WorkspaceViewRouter } from './shell/workspace-view-router';

const ViewChunkLoading = () => (
  <section className="panel" aria-busy="true">
    <div className="empty-state">
      <span>جاري التحميل...</span>
    </div>
  </section>
);

const AuthGate = lazyView(
  () => import('./auth-gate').then((m) => m.AuthGate),
  ViewChunkLoading,
);
const OnboardingWizard = lazyView(
  () =>
    import('./onboarding/onboarding-wizard').then((m) => m.OnboardingWizard),
  ViewChunkLoading,
);
const OnboardingTutorial = lazyView(() =>
  import('./onboarding-tutorial').then((m) => m.OnboardingTutorial),
);
const CellEditorDialog = lazyView(() =>
  import('./cell-editor-dialog').then((m) => m.CellEditorDialog),
);
const WhatsNewModal = lazyView(() =>
  import('./whats-new-modal').then((m) => m.WhatsNewModal),
);

export function MohasbaAppShell() {
  const {
    hydrated,
    authStatus,
    storageErrorMessage,
    retryBoot,
    currentUser,
    primaryWindowIslamicDate,
    epochMismatch,
    bellAnnouncements,
    markBellRead,
    serverVersion,
    feedbackEnabled,
    feedbackChannels,
    feedbackUnreadCount,
    setFeedbackUnreadCount,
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
    updateProfile,
    undoMutation,
    undoBatch,
    undoLastAction,
    dismissUndoToast,
    flushOutbox,
    refreshBootstrap,
    retryAttentionItem,
    discardAttentionItem,
    exportAndDiscardAttentionItem,
    buildOfflineExport,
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
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [bellTab, setBellTab] = useState<BellInboxTab>('notifications');
  const [whatsNewDismissedForUserId, setWhatsNewDismissedForUserId] = useState<
    string | null
  >(null);
  const [tutorialOverlayOpen, setTutorialOverlayOpen] = useState(false);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [profileDismissedForUserId, setProfileDismissedForUserId] = useState<
    string | null
  >(null);
  const profileOnboardingSessionDismissed =
    currentUser !== null && profileDismissedForUserId === currentUser.id;
  const [prevAuthStatusForFeedback, setPrevAuthStatusForFeedback] =
    useState(authStatus);
  if (prevAuthStatusForFeedback !== authStatus) {
    setPrevAuthStatusForFeedback(authStatus);
    if (authStatus !== 'unlocked' && feedbackOpen) {
      setFeedbackOpen(false);
    }
  }
  const handleCloseFeedback = useCallback(() => {
    setFeedbackOpen(false);
  }, []);
  const [iosNoticeDismissed, setIosNoticeDismissed] = useState(false);
  const [cellEditorTarget, setCellEditorTarget] =
    useState<CellEditorTarget | null>(null);
  const [undoLabel, setUndoLabel] = useState<string>(
    AR_STRINGS.street.undoToastMessage,
  );
  const [shellMessage, setShellMessage] = useState<string | null>(null);
  const [shellMessageSeq, setShellMessageSeq] = useState(0);
  const [shellMessageAutoClear, setShellMessageAutoClear] = useState(false);
  const [shellMessageIsError, setShellMessageIsError] = useState(false);
  const [undoOwnedShellSeq, setUndoOwnedShellSeq] = useState<number | null>(
    null,
  );
  const [signedOutNotice, setSignedOutNotice] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [manualSyncing, setManualSyncing] = useState(false);

  const topBarRef = useRef<HTMLElement | null>(null);
  const fontScalePrefs = useFontScalePrefs();

  useEffect(() => installGlobalDebugErrorHandlers(), []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleTutorialOpenChange = (event: Event) => {
      const detail = (event as CustomEvent<{ open?: boolean }>).detail;
      setTutorialOverlayOpen(Boolean(detail?.open));
    };
    const handleOpenFeedback = () => {
      setFeedbackOpen(true);
    };
    window.addEventListener(
      'mohasba:tutorial-open-change',
      handleTutorialOpenChange,
    );
    window.addEventListener('mohasba:open-feedback', handleOpenFeedback);
    return () => {
      window.removeEventListener(
        'mohasba:tutorial-open-change',
        handleTutorialOpenChange,
      );
      window.removeEventListener('mohasba:open-feedback', handleOpenFeedback);
    };
  }, []);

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

  const clearShellNotices = useCallback(() => {
    setShellMessage(null);
    setShellMessageAutoClear(false);
    setShellMessageIsError(false);
    setUndoOwnedShellSeq(null);
    setSignedOutNotice(false);
  }, []);

  const closePopovers = useCallback(() => {
    setBellOpen(false);
    setSyncPopoverOpen(false);
  }, []);

  const nav = useShellNavigation({
    showWorkspaceViews,
    defaultHomeView: settings?.default_home_view,
    onClearShellNotices: clearShellNotices,
    onClosePopovers: closePopovers,
    initOnboarding,
    importBackupChunk,
    refreshBootstrap,
  });

  const desktopWin = useDesktopWindowControls({
    hydrated,
    authStatus,
    settingsLoaded: settings !== null,
    showWorkspaceViews,
    onNavigate: nav.handleNavigate,
    onNavigateInternalHref: nav.navigateInternalHref,
    onTourNavigate: nav.handleTourNavigate,
  });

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
  }, [desktopWin.isCompactNow, fontScalePrefs.appScale, showWorkspaceViews]);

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

  const handleOpenChangelog = useCallback(() => {
    if (desktopWin.isCompactNow) {
      desktopWin.exitCompactNow(false);
    }
    setSyncPopoverOpen(false);
    setBellTab('whats_new');
    setBellOpen(true);
  }, [desktopWin]);

  const handleCheckForUpdates = useCallback(() => {
    void checkAppForUpdates({
      swUpdateAvailable,
      serverVersion,
    }).then((outcome) => {
      setSignedOutNotice(false);
      setShellMessageIsError(outcome.isError);
      setShellMessageAutoClear(outcome.autoClear);
      setShellMessage(outcome.message);
      setShellMessageSeq((seq) => seq + 1);
    });
  }, [serverVersion, swUpdateAvailable]);

  // Sync live workspace view & One-Glance state to Rust for toggle-hotkey accuracy (T4).
  useEffect(() => {
    if (!isTauriDesktopRuntime()) return;
    void reportDesktopViewContext(
      showWorkspaceViews,
      nav.effectiveUrlState.view,
      oneGlanceMode,
    ).catch(() => {});
  }, [nav.effectiveUrlState.view, oneGlanceMode, showWorkspaceViews]);

  // Reactive real-time update detection when any API response reports a newer serverVersion (T5).
  // Uses per-version 10-min cooldown + resolvedUpdateVersions Set so long-running sessions catch
  // finished CI builds automatically without spamming GitHub Releases API or flapping during deploys.
  const autoCheckCooldownRef = useRef<Map<string, number>>(new Map());
  const resolvedUpdateVersionsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isOnline || !serverVersion) return;
    if (compareSemver(serverVersion, APP_VERSION) <= 0) return;
    if (resolvedUpdateVersionsRef.current.has(serverVersion)) return;

    const now = Date.now();
    const lastChecked = autoCheckCooldownRef.current.get(serverVersion) ?? 0;
    const COOLDOWN_MS = 10 * 60_000;
    if (now - lastChecked < COOLDOWN_MS) return;
    autoCheckCooldownRef.current.set(serverVersion, now);

    const detectedVersion = serverVersion;

    if (isTauriDesktopRuntime()) {
      void checkDesktopUpdatesNow(false)
        .then((st) => {
          if (
            st.state === 'available' ||
            st.state === 'downloading' ||
            st.state === 'ready'
          ) {
            resolvedUpdateVersionsRef.current.add(detectedVersion);
          }
        })
        .catch(() => {});
      return;
    }

    if (isCapacitorAndroidRuntime()) {
      void getAndroidUpdaterCapabilities()
        .then(async (caps) => {
          if (!caps?.enabled) return;
          const res = await checkAndroidApkUpdate();
          emitAndroidUpdateResult(res);
          if (res?.updateAvailable) {
            resolvedUpdateVersionsRef.current.add(detectedVersion);
          }
        })
        .catch(() => {});
      return;
    }

    if (
      !isNativeRuntime() &&
      typeof navigator !== 'undefined' &&
      'serviceWorker' in navigator
    ) {
      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => reg?.update())
        .catch(() => {});
    }
  }, [isOnline, serverVersion]);

  const hasWebServerAheadUpdate =
    !isNativeRuntime() &&
    Boolean(serverVersion && compareSemver(serverVersion, APP_VERSION) > 0);

  const handleApplyWebUpdate = useCallback(() => {
    if (swUpdateAvailable) {
      applySwUpdate();
      return;
    }
    void applyWebPwaUpdate().then((res) => {
      if (res === 'downloading') {
        setSignedOutNotice(false);
        setShellMessageIsError(false);
        setShellMessageAutoClear(true);
        setShellMessage('جارٍ تحميل ملفات التحديث الجديد في الخلفية...');
        setShellMessageSeq((seq) => seq + 1);
      } else if (res === 'up_to_date') {
        setSignedOutNotice(false);
        setShellMessageIsError(false);
        setShellMessageAutoClear(true);
        setShellMessage('جارٍ تجهيز نسخة المتصفح — أعد المحاولة بعد لحظات.');
        setShellMessageSeq((seq) => seq + 1);
      }
    });
  }, [applySwUpdate, swUpdateAvailable]);

  useEffect(() => {
    if (!shellMessage || !shellMessageAutoClear) return;
    const timer = setTimeout(() => {
      setShellMessage(null);
      setShellMessageAutoClear(false);
      setShellMessageIsError(false);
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
      setShellMessageIsError(isErr);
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

  const isShellSuppressedByUndo = Boolean(
    activeUndoToast &&
      shellMessage &&
      shellMessageAutoClear &&
      !shellMessageIsError &&
      shellMessage === undoLabel,
  );
  if (isShellSuppressedByUndo && undoOwnedShellSeq !== shellMessageSeq) {
    setUndoOwnedShellSeq(shellMessageSeq);
  }
  const showFloatingStatusToast = Boolean(
    shellMessage &&
      !isShellSuppressedByUndo &&
      undoOwnedShellSeq !== shellMessageSeq,
  );

  const handleDismissUndoToast = useCallback(() => {
    dismissUndoToast();
  }, [dismissUndoToast]);

  const handleUndoClick = useCallback(async () => {
    if (!activeUndoToast) return;
    if (activeUndoToast.kind === 'batch' && activeUndoToast.batchId) {
      await undoBatch(activeUndoToast.batchId);
    } else if (activeUndoToast.mutationId) {
      await undoMutation(activeUndoToast.mutationId);
    }
    handleDismissUndoToast();
  }, [activeUndoToast, handleDismissUndoToast, undoBatch, undoMutation]);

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

  const ptr = usePullToRefresh({
    enabled: authStatus === 'unlocked' && isOnline,
    onRefresh: () => triggerManualSync(true),
  });

  // Intercept Ctrl+R / Cmd+R / F5 (non-Shift) for clean in-app sync without jarring WebView reload
  useEffect(() => {
    if (authStatus !== 'unlocked') return;
    const onRefreshShortcut = (e: KeyboardEvent) => {
      if (e.shiftKey || e.altKey) return;
      const isF5 = e.key === 'F5';
      const isModR =
        (e.ctrlKey || e.metaKey) &&
        (e.code === 'KeyR' || e.key.toLowerCase() === 'r');
      if (!isF5 && !isModR) return;
      e.preventDefault();
      void triggerManualSync(true);
    };
    window.addEventListener('keydown', onRefreshShortcut);
    return () => window.removeEventListener('keydown', onRefreshShortcut);
  }, [authStatus, triggerManualSync]);

  useGlobalShortcuts({
    showWorkspaceViews,
    effectiveShortcuts,
    isCtrlCommaBoundElsewhere,
    effectiveUrlState: nav.effectiveUrlState,
    sidebarCollapsed,
    oneGlanceMode,
    todayIslamicDate,
    hasActiveUndoToast: Boolean(activeUndoToast),
    setSidebarCollapsed,
    toggleTheme,
    triggerManualSync,
    handleSetOneGlance,
    handleNavigate: desktopWin.handleShellNavigate,
    updateUrlState: nav.updateUrlState,
    handleUndoClick,
    undoLastAction,
    onOpenShortcutsHelp: handleOpenShortcutsHelp,
  });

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
          setShellMessageIsError(false);
          setShellMessageAutoClear(false);
          setShellMessage('تم تسجيل الخروج بنجاح.');
          setShellMessageSeq((seq) => seq + 1);
        } else if (res.errorMessage) {
          recordDebugEvent({
            level: 'error',
            kind: 'api',
            name: 'signOut',
            detail: res.errorMessage,
          });
          setSignedOutNotice(false);
          setShellMessageIsError(true);
          setShellMessageAutoClear(false);
          setShellMessage(res.errorMessage);
          setShellMessageSeq((seq) => seq + 1);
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
    NAV_ITEMS.find((n) => n.id === nav.effectiveUrlState.view) ?? NAV_ITEMS[0]!;
  const qadaaCount = openQadaaQueue.length;
  const isOverviewActive =
    showWorkspaceViews && nav.effectiveUrlState.view === 'week' && oneGlanceMode;

  const overnightLiveDate =
    settings?.rollover_mode === 'MIDNIGHT' && primaryWindowIslamicDate
      ? primaryWindowIslamicDate
      : (todayIslamicDate ?? '');
  const defaultLiveDate = !nav.effectiveUrlState.period
    ? overnightLiveDate
    : (todayIslamicDate ?? '');
  const effectiveSelectedDate = nav.effectiveUrlState.date ?? defaultLiveDate;

  const themeTooltipLabel =
    theme === 'light'
      ? AR_STRINGS.app.themeToggleToDark
      : AR_STRINGS.app.themeToggleToLight;
  const lastSyncedLabel = useMemo(
    () => formatLastSynced(lastSyncedAt),
    [lastSyncedAt],
  );

  const currentUserDismissKey = currentUser?.id ?? '__anon__';
  const whatsNewDismissedSession =
    whatsNewDismissedForUserId === currentUserDismissKey;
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

  const isTutorialBlocking =
    tutorialOverlayOpen ||
    (showWorkspaceViews &&
      settings !== null &&
      settings.tutorial_completed_at === null &&
      !tutorialDismissedLocal);
  const isEpochModalActive = authStatus === 'unlocked' && epochMismatch !== null;
  const isOtherDialogOpen = cellEditorTarget !== null || shortcutsHelpOpen;

  const activeModalAnnouncement = useMemo(
    () =>
      selectActiveModalAnnouncement({
        showWorkspaceViews,
        settingsCreatedAt: settings?.created_at,
        actions,
        bellAnnouncements,
      }),
    [actions, bellAnnouncements, settings?.created_at, showWorkspaceViews],
  );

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

  const canEnterCompactNow =
    isTauriDesktopRuntime() &&
    showWorkspaceViews &&
    !desktopWin.isCompactNow &&
    nav.effectiveUrlState.view === 'now';

  const handleOpenAccountSettings = useCallback(() => {
    try {
      sessionStorage.setItem('mohasba.ui.settings-active-section', 'account');
    } catch {
      // ignore restricted storage
    }
    desktopWin.handleShellNavigate('settings', null, 'account');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('mohasba:open-settings-section', { detail: 'account' }),
      );
    }
  }, [desktopWin]);

  return (
    <div
      className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${
        isOverviewActive ? 'overview-active' : ''
      } ${!showWorkspaceViews ? 'no-chrome' : ''} ${
        desktopWin.isCompactNow ? 'desktop-compact-now' : ''
      }`}
    >
      {showWorkspaceViews && !desktopWin.isCompactNow && (
        <DesktopSidebarRail
          activeView={nav.effectiveUrlState.view}
          qadaaCount={qadaaCount}
          currentUser={currentUser}
          signingOut={signingOut}
          feedbackEnabled={feedbackEnabled}
          feedbackUnreadCount={feedbackUnreadCount}
          onCollapseSidebar={() => setSidebarCollapsed(true)}
          onNavigate={desktopWin.handleShellNavigate}
          onOpenAccountSettings={handleOpenAccountSettings}
          onOpenShortcutsHelp={() => setShortcutsHelpOpen(true)}
          onOpenFeedback={() => setFeedbackOpen(true)}
          onSignOut={handleRailSignOut}
        />
      )}

      <div className="main-col">
        <ShellHeaderBar
          isCompactNow={desktopWin.isCompactNow}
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
          feedbackEnabled={feedbackEnabled}
          feedbackUnreadCount={feedbackUnreadCount}
          onOpenSidebar={() => setSidebarCollapsed(false)}
          onEnterCompactNow={
            canEnterCompactNow
              ? () => {
                  setBellOpen(false);
                  desktopWin.enterCompactNow(true);
                }
              : undefined
          }
          onOpenAccountSettings={handleOpenAccountSettings}
          onOpenFeedback={() => setFeedbackOpen(true)}
          onExpandToFull={() => desktopWin.exitCompactNow(true)}
          onHideToTray={() => {
            void hideMainToTray();
          }}
          onToggleTheme={toggleTheme}
          onNavigateHref={desktopWin.handleShellNavigateHref}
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
          {(ptr.isPulling || ptr.isRefreshing) && (
            <div
              className="ptr-indicator"
              data-testid="pull-to-refresh-indicator"
              role="status"
              aria-live="polite"
              style={{
                height: `${Math.max(36, ptr.pullDistance)}px`,
              }}
            >
              <span
                className={
                  ptr.isRefreshing ? 'btn-spinner' : 'ptr-arrow'
                }
                aria-hidden="true"
              >
                {ptr.isRefreshing ? null : ptr.thresholdReached ? '↑' : '↓'}
              </span>
              <span>
                {ptr.isRefreshing
                  ? 'جاري التحديث والمزامنة...'
                  : ptr.thresholdReached
                    ? 'اترك للتحديث الآن'
                    : 'اسحب للأسفل للتحديث'}
              </span>
            </div>
          )}

          <WorkspaceBanners
            swUpdateAvailable={swUpdateAvailable || hasWebServerAheadUpdate}
            onApplySwUpdate={handleApplyWebUpdate}
            showIosNotice={isIosA2hsPromptVisible && !iosNoticeDismissed}
            onDismissIosNotice={() => setIosNoticeDismissed(true)}
            schemaSyncNotice={schemaSyncNotice}
            onDismissSchemaSyncNotice={dismissSchemaSyncNotice}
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
              onDownloadEmergencyExport={async () => {
                try {
                  const data = await buildOfflineExport();
                  downloadJsonBlob(
                    data,
                    `mohasba-emergency-${new Date().toISOString().slice(0, 10)}.json`,
                  );
                  setShellMessage(
                    `تم تنزيل نسخة الطوارئ المحلية (${data.daily_logs.length} سجل / ${data.pending_outbox.length} معلق).`,
                  );
                  setShellMessageIsError(false);
                  setShellMessageAutoClear(true);
                  setShellMessageSeq((prev) => prev + 1);
                } catch {
                  setShellMessage(
                    'تعذر إنشاء نسخة الطوارئ من التخزين المحلي على هذا الجهاز.',
                  );
                  setShellMessageIsError(true);
                  setShellMessageAutoClear(false);
                  setShellMessageSeq((prev) => prev + 1);
                }
              }}
              onClearLocalOfflineData={clearLocalOfflineData}
              onSuccess={clearShellNotices}
            />
          )}

          {showOnboarding && (
            <OnboardingWizard
              busy={nav.onboardingBusy}
              error={nav.onboardingError}
              user={currentUser}
              isOnline={isOnline}
              onComplete={nav.handleOnboardingInit}
              onImportFile={nav.handleOnboardingImportFile}
              onSaveProfile={updateProfile}
              onProfileSessionDismissed={() => {
                if (currentUser) setProfileDismissedForUserId(currentUser.id);
              }}
              onProfileWarning={(msg) => {
                setShellMessageAutoClear(false);
                setShellMessageIsError(false);
                setShellMessage(msg);
                setShellMessageSeq((seq) => seq + 1);
              }}
            />
          )}

          {showWorkspaceViews && (
            <AnnouncementBanner onNavigateHref={desktopWin.handleShellNavigateHref} />
          )}

          {showWorkspaceViews && (
            <WorkspaceViewRouter
              effectiveUrlState={nav.effectiveUrlState}
              isCompactNow={desktopWin.isCompactNow}
              effectiveSelectedDate={effectiveSelectedDate}
              overnightLiveDate={overnightLiveDate}
              todayIslamicDate={todayIslamicDate}
              oneGlanceMode={oneGlanceMode}
              onUpdateUrlState={nav.updateUrlState}
              onNavigate={desktopWin.handleShellNavigate}
              onSetOneGlanceMode={handleSetOneGlance}
              onConsumeInitialSection={nav.handleConsumeInitialSection}
              onOpenChangelog={handleOpenChangelog}
              onCheckForUpdates={handleCheckForUpdates}
              onOpenCellEditor={(target) => setCellEditorTarget(target)}
              onActionFeedback={handleActionFeedback}
              onSettingsStatusMessage={(msg) => {
                setShellMessageAutoClear(false);
                if (msg === 'signed_out') {
                  setSignedOutNotice(true);
                  setShellMessageIsError(false);
                  setShellMessage('تم تسجيل الخروج بنجاح.');
                } else {
                  setSignedOutNotice(false);
                  setShellMessageIsError(/تعذر|فشل|خطأ/.test(msg));
                  setShellMessage(msg);
                }
                setShellMessageSeq((seq) => seq + 1);
              }}
            />
          )}
        </main>
      </div>

      {showWorkspaceViews && !desktopWin.isCompactNow && (
        <MobileBottomNav
          activeView={nav.effectiveUrlState.view}
          qadaaCount={qadaaCount}
          feedbackUnreadCount={feedbackUnreadCount}
          onNavigate={desktopWin.handleShellNavigate}
        />
      )}

      <CelebrationLayer
        activeView={nav.effectiveUrlState.view}
        isCompactNow={desktopWin.isCompactNow}
      />

      <SignupRecoveryCodesDialog
        pendingRecoveryCodes={pendingRecoveryCodes}
        username={currentUser?.username}
        onDismiss={dismissPendingRecoveryCodes}
      />

      {authStatus === 'unlocked' &&
        showWorkspaceViews &&
        !showOnboarding &&
        !isEpochModalActive &&
        isOnline &&
        currentUser &&
        !currentUser.profile_onboarding_completed &&
        !profileOnboardingSessionDismissed &&
        !pendingRecoveryCodes && (
          <ProfileOnboardingModal
            open
            user={currentUser}
            isOnline={isOnline}
            onSaveProfile={updateProfile}
            onSessionDismiss={() => {
              setProfileDismissedForUserId(currentUser.id);
            }}
          />
        )}

      {!isEpochModalActive && (
        <OnboardingTutorial
          activeView={nav.effectiveUrlState.view}
          onNavigateView={desktopWin.handleShellTourNavigate}
          isCompactNow={desktopWin.isCompactNow}
        />
      )}

      {(activeUndoToast || showFloatingStatusToast) && (
        <div className="floating-toast-stack">
          {showFloatingStatusToast && shellMessage && (
            <FloatingStatusToast
              message={shellMessage}
              isError={shellMessageIsError}
              signedOutNotice={signedOutNotice}
              onDismiss={clearShellNotices}
            />
          )}

          {activeUndoToast && (
            <UndoToast
              toastId={activeUndoToast.id}
              label={undoLabel}
              onUndo={() => {
                void handleUndoClick();
              }}
              onDismiss={handleDismissUndoToast}
            />
          )}
        </div>
      )}

      {cellEditorTarget !== null && (
        <CellEditorDialog
          target={cellEditorTarget}
          onClose={() => {
            setCellEditorTarget(null);
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new Event('mohasba:cell-editor-closed'));
            }
          }}
          onSaved={(msg) => setUndoLabel(msg)}
        />
      )}

      <ShortcutsHelpDialog
        open={shortcutsHelpOpen}
        onClose={() => setShortcutsHelpOpen(false)}
        effectiveShortcuts={effectiveShortcuts}
        savedShortcuts={settings?.keyboard_shortcuts}
        isCtrlCommaBoundElsewhere={isCtrlCommaBoundElsewhere}
        onNavigateSettings={() => desktopWin.handleShellNavigate('settings')}
      />

      {authStatus === 'unlocked' && epochMismatch !== null && (
        <EpochMismatchDialog />
      )}

      <AnnouncementModal
        open={showAnnouncementModal}
        announcement={activeModalAnnouncement}
        onNavigateHref={desktopWin.handleShellNavigateHref}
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

      <ClientUpdateModal />
      {feedbackOpen && authStatus === 'unlocked' && (
        <FeedbackModal
          open
          isOnline={isOnline}
          feedbackChannels={feedbackChannels}
          unreadCount={feedbackUnreadCount}
          onUnreadTotalChange={setFeedbackUnreadCount}
          onClose={handleCloseFeedback}
        />
      )}
      <DesktopRuntimeBridge
        onNavigate={desktopWin.handleShellNavigate}
        onSetOneGlanceMode={handleSetOneGlance}
        onNavigateInternalHref={desktopWin.handleShellNavigateHref}
      />
      <CapacitorRuntimeBridge
        activeView={nav.effectiveUrlState.view}
        onNavigate={desktopWin.handleShellNavigate}
        onNavigateInternalHref={desktopWin.handleShellNavigateHref}
      />
    </div>
  );
}
