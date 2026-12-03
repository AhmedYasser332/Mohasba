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
  SHORTCUT_ACTION_IDS,
  SHORTCUT_DEFINITIONS,
  formatShortcutKeycaps,
  getShortcutDefinition,
  isShortcutCustomized,
  matchesShortcutEvent,
  resolveEffectiveShortcuts,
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
import { AppDialog } from './app-dialog';
import { AuthGate } from './auth-gate';
import { CelebrationLayer } from './celebration-layer';
import {
  CellEditorDialog,
  type CellEditorTarget,
} from './cell-editor-dialog';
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
import { OnboardingWizard } from './onboarding/onboarding-wizard';
import { Tooltip } from './tooltip';
import { AnalyticsView } from './views/analytics-view';
import { NowView } from './views/now-view';
import { QadaaView } from './views/qadaa-view';
import { SettingsView } from './views/settings-view';
import { WeekView } from './views/week-view';

type AppView = 'now' | 'week' | 'qadaa' | 'analytics' | 'settings';
type ThemeMode = 'light' | 'dark';

interface UrlParamsState {
  view: AppView;
  period: string | null;
  date: string | null;
  tab: string | null;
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
    rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  return {
    view,
    period: params.get('period'),
    date,
    tab: params.get('tab'),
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
  const timeText = date.toLocaleTimeString('en-US', {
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
  const dateText = date.toLocaleDateString('ar-EG', {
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
    currentUser,
    isOnline,
    isSyncing,
    isIosA2hsPromptVisible,
    swUpdateAvailable,
    settings,
    actions,
    outbox,
    lastSyncedAt,
    syncBadge,
    activeUndoToast,
    todayIslamicDate,
    openQadaaQueue,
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

  const syncWrapRef = useRef<HTMLDivElement | null>(null);
  const syncBadgeBtnRef = useRef<HTMLButtonElement | null>(null);
  const hiddenAtRef = useRef<number | null>(null);

  const showOnboarding =
    authStatus === 'unlocked' &&
    settings !== null &&
    !settings.onboarding_completed;

  const showWorkspaceViews =
    authStatus === 'unlocked' &&
    settings !== null &&
    settings.onboarding_completed;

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
        params.has('tab');
      setHasExplicitInitialUrl(hasParams);
      setUrlState(parseUrlParams(window.location.search));
    };
    const onPopState = () => {
      setUserNavigated(true);
      setShellMessage(null);
      setSignedOutNotice(false);
      syncFromLocation();
    };
    syncFromLocation();
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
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
    (view: AppView, tab: string | null = null) => {
      setShellMessage(null);
      setSignedOutNotice(false);
      updateUrlState(
        {
          view,
          period: null,
          date: null,
          tab: view === 'qadaa' ? tab : null,
        },
        'push',
      );
    },
    [updateUrlState],
  );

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
        /تعذر|متاحة عند الاتصال|فشل|تجاوز|تخطي|غير متوافق|غير صالح|خطأ/.test(
          msg,
        );
      if (isErr) {
        recordDebugEvent({
          level: 'warn',
          kind: 'action',
          name: 'ui.error_feedback',
          detail: msg,
        });
        setSignedOutNotice(false);
        setShellMessageAutoClear(true);
        setShellMessage(msg);
        setShellMessageSeq((seq) => seq + 1);
      }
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
      if (e.isComposing) return;
      if (isEditableElement(e.target)) return;
      if (document.querySelector('dialog[open]') !== null) return;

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
      const firstBatch = logs.slice(0, 200);
      const firstRes = await importBackupChunk({
        schema_version: 1,
        settings: {
          ...parsed.settings,
          onboarding_completed: true,
        },
        periods: parsed.periods ?? [],
        actions: parsed.actions ?? [],
        target_versions: parsed.target_versions ?? [],
        daily_logs: firstBatch,
      });

      if (!firstRes.ok) {
        setOnboardingError(
          firstRes.errorMessage ?? AR_STRINGS.errors.genericError,
        );
        return;
      }

      const remapMode = (firstRes.data as { remap_mode?: string } | undefined)
        ?.remap_mode;

      for (let i = 200; i < logs.length; i += 200) {
        const chunk = logs.slice(i, i + 200);
        const chunkRes = await importBackupChunk({
          schema_version: 1,
          ...(remapMode ? { remap_mode: remapMode } : {}),
          daily_logs: chunk,
        });
        if (!chunkRes.ok) {
          setOnboardingError(
            chunkRes.errorMessage ?? AR_STRINGS.errors.genericError,
          );
          return;
        }
      }
      await refreshBootstrap({ full: true });
    } catch {
      setOnboardingError('تعذر قراءة ملف JSON.');
    } finally {
      setOnboardingBusy(false);
      e.target.value = '';
    }
  };

  const handleDownloadEmergencyExport = async () => {
    const data = await buildOfflineExport();
    const blob = new Blob([JSON.stringify(data, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mohasba-emergency-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportAndDiscard = async (mutationId: string) => {
    const res = await exportAndDiscardAttentionItem(mutationId);
    const blob = new Blob([JSON.stringify(res.emergencySnapshot, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mohasba-attention-${mutationId.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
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
        return AR_STRINGS.sync.synced;
    }
  }, [syncBadge]);

  const activeNavMeta =
    NAV_ITEMS.find((n) => n.id === effectiveUrlState.view) ?? NAV_ITEMS[0]!;
  const qadaaCount = openQadaaQueue.length;
  const isOverviewActive =
    showWorkspaceViews && effectiveUrlState.view === 'week' && oneGlanceMode;
  const effectiveSelectedDate = effectiveUrlState.date ?? todayIslamicDate ?? '';

  const themeTooltipLabel =
    theme === 'light'
      ? AR_STRINGS.app.themeToggleToDark
      : AR_STRINGS.app.themeToggleToLight;

  const lastSyncedLabel = useMemo(
    () => formatLastSynced(lastSyncedAt),
    [lastSyncedAt],
  );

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

          <nav className="rail-nav">
            {NAV_ITEMS.map((item) => {
              const isCurrent = effectiveUrlState.view === item.id;
              const shortcutDef = getShortcutDefinition(item.shortcutId);
              return (
                <Tooltip
                  key={item.id}
                  content={item.desktopLabel}
                  description={shortcutDef?.descriptionAr}
                  shortcutId={item.shortcutId}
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
              <Tooltip
                content={`الحساب الحالي: @${currentUser.username}`}
                description="بياناتك وسجلاتك معزولة ومحفوظة لهذا الحساب فقط"
              >
                <div
                  className="auth-user-pill"
                  data-testid="sidebar-user-badge"
                  tabIndex={0}
                >
                  <span className="panel-meta">الحساب</span>
                  <bdi dir="ltr" className="nums font-semibold">
                    @{currentUser.username}
                  </bdi>
                </div>
              </Tooltip>
            )}
            <Tooltip
              content="خريطة الاختصارات"
              description="عرض جميع اختصارات لوحة المفاتيح الحالية والمخصصة"
              shortcutId="open_shortcuts_help"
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
            <Tooltip
              content={AR_STRINGS.settings.signOutButton}
              description="إنهاء الجلسة الحالية ومسح النسخة المحلية من هذا المتصفح"
            >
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
            </Tooltip>
          </div>
        </aside>
      )}

      {/* Main Column */}
      <div className="main-col">
        <header className="top-bar">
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
              <Tooltip
                content={syncLabel}
                description={`آخر مزامنة: ${lastSyncedLabel} · ${isOnline ? 'متصل — اضغط للتفاصيل أو المزامنة' : 'غير متصل بالإنترنت'}`}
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
                  onClick={() => setSyncPopoverOpen((prev) => !prev)}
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
                              <Tooltip
                                content={AR_STRINGS.sync.retryItem}
                                description="إعادة محاولة إرسال هذا التعديل إلى الخادم"
                              >
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => {
                                    void retryAttentionItem(item.mutation_id);
                                  }}
                                >
                                  {AR_STRINGS.sync.retryItem}
                                </button>
                              </Tooltip>
                              <Tooltip
                                content={AR_STRINGS.sync.exportAndDiscardItem}
                                description="تنزيل نسخة احتياطية JSON قبل إزالة العنصر المتعثر"
                              >
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => {
                                    void handleExportAndDiscard(item.mutation_id);
                                  }}
                                >
                                  {AR_STRINGS.sync.exportAndDiscardItem}
                                </button>
                              </Tooltip>
                              <Tooltip
                                content={AR_STRINGS.sync.discardItem}
                                description="حذف هذا التعديل المتعثر نهائياً من الطابور المحلي"
                              >
                                <button
                                  type="button"
                                  className="btn btn-danger"
                                  onClick={() => {
                                    void discardAttentionItem(item.mutation_id);
                                  }}
                                >
                                  {AR_STRINGS.sync.discardItem}
                                </button>
                              </Tooltip>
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
              <Tooltip
                content="تحديث الآن"
                description="تفعيل النسخة الجديدة من التطبيق وإعادة التحميل"
              >
                <button
                  type="button"
                  className="btn btn-live"
                  onClick={applySwUpdate}
                >
                  تحديث الآن
                </button>
              </Tooltip>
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
              <Tooltip
                content="إخفاء التنبيه"
                description="إخفاء تذكير التثبيت مؤقتاً"
              >
                <button
                  type="button"
                  className="btn"
                  onClick={() => setIosNoticeDismissed(true)}
                >
                  إخفاء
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

          {/* Setup Incomplete */}
          {authStatus === 'setup_incomplete' && (
            <section className="panel auth-gate-wrap">
              <div className="panel-header">
                <h2 className="panel-title">إعداد الخادم غير مكتمل</h2>
              </div>
              <div className="p-4 flex flex-col gap-3 text-sm">
                <p className="m-0">{AR_STRINGS.errors.setupIncomplete}</p>
                <Tooltip
                  content="إعادة الفحص"
                  description="إعادة التحقق من جاهزية إعدادات الخادم"
                >
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      void refreshBootstrap({ full: true });
                    }}
                  >
                    إعادة الفحص
                  </button>
                </Tooltip>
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
              onDownloadEmergencyExport={handleDownloadEmergencyExport}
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

          {/* 5 Core Views (Eagerly Bundled for Offline Tab Switching) */}
          {showWorkspaceViews && effectiveUrlState.view === 'now' && (
            <NowView
              selectedDate={effectiveSelectedDate}
              onSelectDate={(d) =>
                updateUrlState(
                  {
                    ...effectiveUrlState,
                    view: 'now',
                    date: d === todayIslamicDate ? null : d,
                  },
                  'replace',
                )
              }
              selectedPeriodId={effectiveUrlState.period}
              onSelectPeriodId={(periodId) =>
                updateUrlState(
                  { ...effectiveUrlState, view: 'now', period: periodId },
                  'replace',
                )
              }
              onSelectDateAndPeriod={(d, periodId) =>
                updateUrlState(
                  {
                    ...effectiveUrlState,
                    view: 'now',
                    date: d === todayIslamicDate ? null : d,
                    period: periodId,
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
                  },
                  'replace',
                )
              }
              onNavigateToCatchUp={() => handleNavigate('qadaa', 'catchup')}
              onOpenCellEditor={(target) => setCellEditorTarget(target)}
              onActionFeedback={handleActionFeedback}
            />
          )}

          {showWorkspaceViews && effectiveUrlState.view === 'week' && (
            <WeekView
              oneGlanceMode={oneGlanceMode}
              onSetOneGlanceMode={handleSetOneGlance}
              onOpenCellEditor={(target) => setCellEditorTarget(target)}
              onActionFeedback={handleActionFeedback}
            />
          )}

          {showWorkspaceViews && effectiveUrlState.view === 'qadaa' && (
            <QadaaView
              activeTab={effectiveUrlState.tab}
              onSelectTab={(tab) =>
                updateUrlState(
                  { ...effectiveUrlState, view: 'qadaa', tab },
                  'replace',
                )
              }
              onOpenCellEditor={(target) => setCellEditorTarget(target)}
              onActionFeedback={handleActionFeedback}
            />
          )}

          {showWorkspaceViews && effectiveUrlState.view === 'analytics' && (
            <AnalyticsView />
          )}

          {showWorkspaceViews && effectiveUrlState.view === 'settings' && (
            <SettingsView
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
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (< 1024px, hidden while locked/onboarding) */}
      {showWorkspaceViews && (
        <nav className="mobile-nav" aria-label="التنقل السفلي">
          {NAV_ITEMS.map((item) => {
            const isCurrent = effectiveUrlState.view === item.id;
            const shortcutDef = getShortcutDefinition(item.shortcutId);
            return (
              <Tooltip
                key={item.id}
                content={item.desktopLabel}
                description={shortcutDef?.descriptionAr}
                shortcutId={item.shortcutId}
              >
                <button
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
              </Tooltip>
            );
          })}
        </nav>
      )}

      {/* Subtle Architectural Completion Milestones Layer */}
      <CelebrationLayer />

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

      {/* Native <dialog> Cell Editor */}
      <CellEditorDialog
        target={cellEditorTarget}
        onClose={() => setCellEditorTarget(null)}
        onSaved={(msg) => setUndoLabel(msg)}
      />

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
              <span>مسح حالة الخانة المحددة (وضغطة ثانية لإلغاء التحديد)</span>
              <span className="kbd-group" dir="ltr">
                <kbd className="kbd-cap nums">Esc</kbd>
              </span>
            </div>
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
        <div className="dialog-foot">
          <Tooltip
            content="تخصيص الاختصارات"
            description="الانتقال إلى الإعدادات لتعديل أزرار اختصارات لوحة المفاتيح"
            shortcutId="nav_settings"
          >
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
          </Tooltip>
          <Tooltip
            content="إغلاق"
            description="إغلاق نافذة خريطة الاختصارات"
            shortcut="Esc"
          >
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShortcutsHelpOpen(false)}
            >
              إغلاق
            </button>
          </Tooltip>
        </div>
      </AppDialog>
    </div>
  );
}
