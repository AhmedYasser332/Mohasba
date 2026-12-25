'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  APP_VERSION,
  computeAppBadgeCount,
  computeRemainingCountsForBadge,
  get48hCatchUpItems,
  getAdaptingActionIds,
  getOpenQadaaQueue,
  makeCellKey,
  resolveActiveWindow,
  type Action,
  type AlarmRule,
  type AppSettings,
  type AuthUser,
  type KeyboardShortcutsMap,
  type Period,
  type TargetVersion,
} from '@/domain';
import type { LocalDailyLog, OutboxItem } from '../db/idb';
import {
  emitServerVersionDetected,
  getLatestDetectedServerVersion,
  subscribeServerVersionDetected,
} from '../runtime/client-update-bus';
import { applyWebPwaUpdate } from '../runtime/update-checker';
import {
  OutboxEngine,
  computeSyncBadgeState,
  type FlushResult,
} from '../sync/outbox-engine';
import {
  clearBrowserAppBadge,
  isJsonEqual,
  type BadgeNavigator,
} from './mohasba-store-helpers';
import type {
  ActiveUndoToast,
  AuthStatus,
  LastUndoMemoryEntry,
  MohasbaClockContextValue,
  MohasbaContextValue,
  ProviderCoreRefs,
  RefreshBootstrapFn,
} from './mohasba-store-types';
import { useAccountActions } from './use-account-actions';
import { useAlarmRules } from './use-alarm-rules';
import { useAuthActions } from './use-auth-actions';
import { useBellNotifications } from './use-bell-notifications';
import { useBootstrapSync } from './use-bootstrap-sync';
import { useLogMutations } from './use-log-mutations';
import { useProviderLifecycle } from './use-provider-lifecycle';
import {
  REALTIME_FEEDBACK_UPDATE_EVENT,
  useRealtimeSync,
} from './use-realtime-sync';
import { apiFetchJson } from '../api/api-client';
import { useSchemaCrud } from './use-schema-crud';
import { useWorkspaceLifecycle } from './use-workspace-lifecycle';

export type {
  ActiveUndoToast,
  AuthStatus,
  CrudResponse,
  InitOnboardingPayload,
  MergeTemplatePayload,
  MohasbaClockContextValue,
  MohasbaContextValue,
} from './mohasba-store-types';

const MohasbaContext = createContext<MohasbaContextValue | null>(null);
const MohasbaClockContext = createContext<MohasbaClockContextValue | null>(null);
const KeyboardShortcutsContext = createContext<
  KeyboardShortcutsMap | undefined
>(undefined);

export function MohasbaProvider({
  children,
  dbName,
}: {
  children: React.ReactNode;
  dbName?: string;
}) {
  const [engine] = useState(() => new OutboxEngine({ dbName }));

  const [hydrated, setHydrated] = useState(false);
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking');
  const [storageErrorMessage, setStorageErrorMessage] = useState<string | null>(
    null,
  );
  const [bootNonce, setBootNonce] = useState(0);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const appVersion = APP_VERSION;
  const [serverVersion, setServerVersion] = useState<string | null>(() =>
    getLatestDetectedServerVersion(),
  );
  const [webPushConfigured, setWebPushConfigured] = useState(false);
  const [feedbackEnabled, setFeedbackEnabled] = useState(false);
  const [feedbackChannels, setFeedbackChannels] = useState<{
    telegram: boolean;
    github: boolean;
    max_images: number;
  }>({ telegram: false, github: false, max_images: 3 });
  const [feedbackUnreadCount, setFeedbackUnreadCount] = useState(0);
  const [epochMismatch, setEpochMismatch] = useState<{
    serverWorkspaceEpoch: number;
  } | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isIosA2hsPromptVisible, setIsIosA2hsPromptVisible] = useState(false);
  const [swRegistration, setSwRegistration] =
    useState<ServiceWorkerRegistration | null>(null);
  const [swUpdateAvailable, setSwUpdateAvailable] = useState(false);

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [targetVersions, setTargetVersions] = useState<TargetVersion[]>([]);
  const [alarmRules, setAlarmRules] = useState<AlarmRule[]>([]);
  const [logs, setLogs] = useState<LocalDailyLog[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);
  const [hasAuthError, setHasAuthError] = useState(false);
  const [activeUndoToast, setActiveUndoToast] =
    useState<ActiveUndoToast | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [boundaryClock, setBoundaryClock] = useState<{
    key: string;
    settings: AppSettings | null;
    periods: Period[];
    nowMs: number;
  }>(() => ({
    key: '',
    settings: null,
    periods: [],
    nowMs: Date.now(),
  }));
  const [schemaPendingCount, setSchemaPendingCount] = useState(0);
  const [schemaSyncNotice, setSchemaSyncNotice] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [pendingRecoveryCodes, setPendingRecoveryCodes] = useState<
    string[] | null
  >(null);

  const dismissPendingRecoveryCodes = useCallback(() => {
    setPendingRecoveryCodes(null);
  }, []);

  const mountedRef = useRef(true);
  const sessionEpochRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bootstrapRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const schemaNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const schemaQueueRef = useRef<Promise<void>>(Promise.resolve());
  const schemaPendingCountRef = useRef(0);
  const schemaNeedsBootstrapSyncRef = useRef(false);
  const schemaRollbackNeededRef = useRef(false);
  const schemaPostSyncInFlightRef = useRef(false);
  const bootstrapAbortRef = useRef<AbortController | null>(null);
  const inFlightBootstrapRef = useRef<Promise<boolean> | null>(null);
  const inFlightBootstrapIsFullRef = useRef<boolean>(false);
  const authStatusRef = useRef<AuthStatus>(authStatus);
  const flushInFlightRef = useRef(false);
  const reflushRequestedRef = useRef(false);
  const flushPausedRef = useRef(0);
  const deferredFlushWhilePausedRef = useRef(false);
  const lastBootstrapPullAtRef = useRef<number>(0);
  const lastUndoTargetRef = useRef<LastUndoMemoryEntry | null>(null);
  const flushOutboxRef = useRef<() => Promise<FlushResult>>(async () => ({
    ok: false,
    flushedCount: 0,
    appliedCount: 0,
    attentionCount: 0,
    remainingActiveCount: 0,
  }));
  const refreshBellRef = useRef<() => Promise<void>>(async () => {});
  const refreshBootstrapRef = useRef<RefreshBootstrapFn>(async () => false);

  const refs: ProviderCoreRefs = useMemo(
    () => ({
      mountedRef,
      sessionEpochRef,
      retryTimerRef,
      bootstrapRetryTimerRef,
      schemaNoticeTimerRef,
      schemaQueueRef,
      schemaPendingCountRef,
      schemaNeedsBootstrapSyncRef,
      schemaRollbackNeededRef,
      schemaPostSyncInFlightRef,
      bootstrapAbortRef,
      inFlightBootstrapRef,
      inFlightBootstrapIsFullRef,
      authStatusRef,
      flushInFlightRef,
      reflushRequestedRef,
      flushPausedRef,
      deferredFlushWhilePausedRef,
      lastBootstrapPullAtRef,
      lastUndoTargetRef,
      flushOutboxRef,
      refreshBellRef,
      refreshBootstrapRef,
    }),
    [],
  );

  useEffect(() => {
    authStatusRef.current = authStatus;
  }, [authStatus]);

  const resetOptimisticSchemaQueueState = useCallback(() => {
    schemaPendingCountRef.current = 0;
    schemaNeedsBootstrapSyncRef.current = false;
    schemaRollbackNeededRef.current = false;
    schemaPostSyncInFlightRef.current = false;
    setSchemaPendingCount(0);
    setSchemaSyncNotice(null);
  }, []);

  const {
    bellNotifications,
    bellAnnouncements,
    bellUnreadCount,
    bellLoading,
    resetBellState,
    refreshBell,
    markBellRead,
  } = useBellNotifications({
    engine,
    refs,
    setEpochMismatch,
    setAuthStatus,
  });

  const syncStateFromIdb = useCallback(
    async (options?: { allowDuringPostSync?: boolean }) => {
      const state = await engine.readHydrationState();
      if (!mountedRef.current) return state;

      setCurrentUser((prev) =>
        isJsonEqual(prev, state.currentUser) ? prev : state.currentUser,
      );
      const canHydrateSchema =
        schemaPendingCountRef.current === 0 &&
        (!schemaPostSyncInFlightRef.current ||
          Boolean(options?.allowDuringPostSync));
      if (canHydrateSchema) {
        setSettings((prev) =>
          isJsonEqual(prev, state.settings) ? prev : state.settings,
        );
        setPeriods((prev) =>
          isJsonEqual(prev, state.periods) ? prev : state.periods,
        );
        setActions((prev) =>
          isJsonEqual(prev, state.actions) ? prev : state.actions,
        );
        setTargetVersions((prev) =>
          isJsonEqual(prev, state.targetVersions) ? prev : state.targetVersions,
        );
        setAlarmRules((prev) =>
          isJsonEqual(prev, state.alarmRules) ? prev : state.alarmRules,
        );
      }
      setLogs(state.logs);
      setOutbox(state.outbox);
      setLastSyncedAt(state.lastSyncedAt);
      setConsecutiveFailures(state.consecutiveFailures);
      setHasAuthError(state.hasAuthError);
      const localEpoch = state.workspaceEpoch;
      if (state.outbox.length === 0 && localEpoch !== null) {
        setEpochMismatch((prev) =>
          prev && localEpoch >= prev.serverWorkspaceEpoch ? null : prev,
        );
      }
      setHydrated(true);
      return state;
    },
    [engine],
  );

  const resetClientSessionState = useCallback(() => {
    if (!mountedRef.current) return;
    setCurrentUser(null);
    setWebPushConfigured(false);
    setFeedbackEnabled(false);
    setFeedbackChannels({ telegram: false, github: false, max_images: 3 });
    setFeedbackUnreadCount(0);
    setEpochMismatch(null);
    resetBellState();
    setSettings(null);
    setPeriods([]);
    setActions([]);
    setTargetVersions([]);
    setAlarmRules([]);
    setLogs([]);
    setOutbox([]);
    setLastSyncedAt(null);
    setConsecutiveFailures(0);
    resetOptimisticSchemaQueueState();
    setHasAuthError(false);
    lastUndoTargetRef.current = null;
    setActiveUndoToast(null);
  }, [resetBellState, resetOptimisticSchemaQueueState]);

  const { flushOutbox, refreshBootstrap } = useBootstrapSync({
    engine,
    refs,
    hydrated,
    authStatus,
    outbox,
    activeUndoToast,
    setAuthStatus,
    setCurrentUser,
    onServerVersionDetected: emitServerVersionDetected,
    setWebPushConfigured,
    setFeedbackEnabled,
    setFeedbackChannels,
    setFeedbackUnreadCount,
    setEpochMismatch,
    setIsSyncing,
    setActiveUndoToast,
    setNowMs,
    syncStateFromIdb,
    resetClientSessionState,
  });

  const { retryBoot } = useProviderLifecycle({
    engine,
    refs,
    bootNonce,
    setBootNonce,
    setHydrated,
    setAuthStatus,
    setStorageErrorMessage,
    setEpochMismatch,
    setIsOnline,
    setIsIosA2hsPromptVisible,
    setSwRegistration,
    setSwUpdateAvailable,
    setNowMs,
    syncStateFromIdb,
    resetClientSessionState,
    resetOptimisticSchemaQueueState,
    flushOutbox,
    refreshBootstrap,
  });

  useRealtimeSync({
    authStatus,
    isOnline,
    refreshBootstrap,
    refreshBell,
  });

  // Live SSE unread count refresh when owner replies or updates feedback status
  useEffect(() => {
    if (authStatus !== 'unlocked' || typeof window === 'undefined') return;
    const onFeedbackRealtime = () => {
      void apiFetchJson<{ unread_total?: number }>('/api/feedback?limit=1', {
        method: 'GET',
      }).then((res) => {
        if (
          res.ok &&
          mountedRef.current &&
          typeof res.data.unread_total === 'number'
        ) {
          setFeedbackUnreadCount(res.data.unread_total);
        }
      });
    };
    window.addEventListener(REALTIME_FEEDBACK_UPDATE_EVENT, onFeedbackRealtime);
    return () => {
      window.removeEventListener(
        REALTIME_FEEDBACK_UPDATE_EVENT,
        onFeedbackRealtime,
      );
    };
  }, [authStatus]);

  const logsByKey = useMemo(() => {
    const map = new Map<string, LocalDailyLog>();
    for (const log of logs) {
      map.set(makeCellKey(log.action_id, log.log_date), log);
    }
    return map;
  }, [logs]);

  const logMutations = useLogMutations({
    engine,
    refs,
    settings,
    periods,
    actions,
    targetVersions,
    logsByKey,
    setActiveUndoToast,
    setEpochMismatch,
    setAuthStatus,
    syncStateFromIdb,
    flushOutbox,
    refreshBootstrap,
  });

  const lifecycle = useWorkspaceLifecycle({
    engine,
    refs,
    isOnline,
    drainBeforeCrud: logMutations.drainBeforeCrud,
    refreshBootstrap,
    syncStateFromIdb,
    resetOptimisticSchemaQueueState,
    setEpochMismatch,
    setAuthStatus,
    setHasAuthError,
    setPeriods,
    setActions,
    setTargetVersions,
    setAlarmRules,
    setLogs,
    setOutbox,
    setActiveUndoToast,
  });

  const alarmRulesActions = useAlarmRules({
    engine,
    refs,
    setAlarmRules,
    setAuthStatus,
    setEpochMismatch,
  });

  const schemaCrud = useSchemaCrud({
    engine,
    refs,
    settings,
    periods,
    setSettings,
    setPeriods,
    setActions,
    setTargetVersions,
    setSchemaPendingCount,
    setSchemaSyncNotice,
    setEpochMismatch,
    setAuthStatus,
    executeOnlineCrud: lifecycle.executeOnlineCrud,
    refreshBootstrap,
    syncStateFromIdb,
    onPeriodDeleted: alarmRulesActions.pruneAlarmRulesForPeriod,
  });

  const authActions = useAuthActions({
    engine,
    refs,
    setCurrentUser,
    setEpochMismatch,
    setAuthStatus,
    setPendingRecoveryCodes,
    resetClientSessionState,
    resetOptimisticSchemaQueueState,
    refreshBootstrap,
    flushOutbox,
  });

  const accountActions = useAccountActions({
    engine,
    refs,
    setCurrentUser,
    setEpochMismatch,
    setAuthStatus,
    setPendingRecoveryCodes,
    resetClientSessionState,
    resetOptimisticSchemaQueueState,
  });

  const { updateSettings } = schemaCrud;

  const markChangelogSeen = useCallback(
    async (version?: string): Promise<void> => {
      const targetVersion = version?.trim() || appVersion || APP_VERSION;
      await updateSettings(
        { last_seen_changelog_version: targetVersion },
        { optimistic: true },
      );
    },
    [appVersion, updateSettings],
  );

  useEffect(() => {
    return subscribeServerVersionDetected((nextVersion) => {
      if (mountedRef.current) {
        setServerVersion(nextVersion);
      }
    });
  }, []);

  const applySwUpdate = useCallback(() => {
    void applyWebPwaUpdate(swRegistration);
  }, [swRegistration]);

  const syncBadge = useMemo(
    () =>
      computeSyncBadgeState({
        isOnline,
        outboxItems: outbox,
        isSyncing: isSyncing || schemaPendingCount > 0,
        consecutiveFailures,
        hasAuthError,
      }),
    [
      consecutiveFailures,
      hasAuthError,
      isOnline,
      isSyncing,
      outbox,
      schemaPendingCount,
    ],
  );

  const activeWindowResolution = useMemo(() => {
    if (!settings) return null;
    return resolveActiveWindow(nowMs, periods, settings);
  }, [nowMs, periods, settings]);

  useEffect(() => {
    if (!activeWindowResolution) return;
    const now = Date.now();
    let earliestBoundary = Infinity;
    for (const win of activeWindowResolution.windows3Day) {
      if (win.startInstant > now && win.startInstant < earliestBoundary) {
        earliestBoundary = win.startInstant;
      }
      if (win.endInstant > now && win.endInstant < earliestBoundary) {
        earliestBoundary = win.endInstant;
      }
    }
    if (!Number.isFinite(earliestBoundary)) return;
    const delay = Math.min(
      2_147_000_000,
      Math.max(50, earliestBoundary - now + 50),
    );
    const timer = setTimeout(() => {
      if (mountedRef.current) {
        setNowMs(Date.now());
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [activeWindowResolution]);

  const todayIslamicDate = activeWindowResolution?.islamicDate ?? null;
  const primaryWindowIslamicDate =
    activeWindowResolution?.primaryWindow?.islamicDate ?? null;

  const windowBoundaryKey = useMemo(() => {
    if (!activeWindowResolution) return '';
    const activeIds = activeWindowResolution.activeWindows
      .map((w) => w.periodId)
      .join(',');
    const expiredCount = activeWindowResolution.windows3Day.reduce(
      (acc, w) => (w.endInstant <= nowMs ? acc + 1 : acc),
      0,
    );
    return `${activeWindowResolution.islamicDate}|${activeWindowResolution.primaryWindow?.periodId ?? ''}|${activeIds}|${expiredCount}`;
  }, [activeWindowResolution, nowMs]);

  if (
    boundaryClock.key !== windowBoundaryKey ||
    boundaryClock.settings !== settings ||
    boundaryClock.periods !== periods
  ) {
    setBoundaryClock({
      key: windowBoundaryKey,
      settings,
      periods,
      nowMs,
    });
  }
  const windowBoundaryNowMs =
    boundaryClock.key === windowBoundaryKey &&
    boundaryClock.settings === settings &&
    boundaryClock.periods === periods
      ? boundaryClock.nowMs
      : nowMs;

  const openQadaaQueue = useMemo(() => {
    if (!todayIslamicDate) return [];
    return getOpenQadaaQueue({
      actions,
      periods,
      targetVersions,
      logs,
      todayIslamicDate,
    });
  }, [actions, logs, periods, targetVersions, todayIslamicDate]);

  const catchUp48hItems = useMemo(() => {
    if (!settings) return [];
    return get48hCatchUpItems({
      actions,
      periods,
      targetVersions,
      logs,
      settings,
      now: nowMs,
    });
  }, [actions, logs, nowMs, periods, settings, targetVersions]);

  const adaptingActionIds = useMemo<ReadonlySet<string>>(
    () =>
      getAdaptingActionIds({
        actions,
        periods,
        targetVersions,
        logsByKey,
        todayIso: todayIslamicDate,
      }),
    [actions, logsByKey, periods, targetVersions, todayIslamicDate],
  );

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as BadgeNavigator;
    if (
      typeof nav.setAppBadge !== 'function' &&
      typeof nav.clearAppBadge !== 'function'
    ) {
      return;
    }
    if (authStatus !== 'unlocked' || !settings || !todayIslamicDate) {
      clearBrowserAppBadge();
      return;
    }

    const mode = settings.app_badge_mode ?? 'current_period';
    if (mode === 'off') {
      clearBrowserAppBadge();
      return;
    }

    const { activePeriodRemaining, todayTotalRemaining } =
      mode === 'current_period' || mode === 'today_remaining'
        ? computeRemainingCountsForBadge({
            nowMs,
            todayIslamicDate,
            settings,
            periods,
            actions,
            logsByKey,
          })
        : { activePeriodRemaining: 0, todayTotalRemaining: 0 };

    const badgeCount = computeAppBadgeCount({
      mode,
      activePeriodRemaining,
      todayTotalRemaining,
      openQadaaCount: openQadaaQueue.length,
    });

    if (badgeCount <= 0) {
      clearBrowserAppBadge();
    } else if (typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(badgeCount).catch(() => {});
    }
  }, [
    actions,
    authStatus,
    logsByKey,
    nowMs,
    openQadaaQueue.length,
    periods,
    settings,
    todayIslamicDate,
  ]);

  const clockValue = useMemo<MohasbaClockContextValue>(
    () => ({
      nowMs,
      activeWindowResolution,
      todayIslamicDate,
      catchUp48hItems,
    }),
    [activeWindowResolution, catchUp48hItems, nowMs, todayIslamicDate],
  );

  const value = useMemo<MohasbaContextValue>(
    () => ({
      hydrated,
      authStatus,
      storageErrorMessage,
      retryBoot,
      currentUser,
      appVersion,
      serverVersion,
      webPushConfigured,
      feedbackEnabled,
      feedbackChannels,
      feedbackUnreadCount,
      setFeedbackUnreadCount,
      epochMismatch,
      resolveEpochMismatch: lifecycle.resolveEpochMismatch,
      bellNotifications,
      bellAnnouncements,
      bellUnreadCount,
      bellLoading,
      refreshBell,
      markBellRead,
      markChangelogSeen,
      isOnline,
      isSyncing,
      isIosA2hsPromptVisible,
      swUpdateAvailable,
      settings,
      periods,
      actions,
      targetVersions,
      alarmRules,
      logs,
      logsByKey,
      outbox,
      lastSyncedAt,
      syncBadge,
      activeUndoToast,
      todayIslamicDate,
      primaryWindowIslamicDate,
      windowBoundaryNowMs,
      openQadaaQueue,
      adaptingActionIds,
      logCellTap: logMutations.logCellTap,
      logCellBatch: logMutations.logCellBatch,
      logBulkMosqueDone: logMutations.logBulkMosqueDone,
      logBulkPeriodDone: logMutations.logBulkPeriodDone,
      logBulkNormalDay: logMutations.logBulkNormalDay,
      logBulkDeferToQadaa: logMutations.logBulkDeferToQadaa,
      logBulkExcuseDay: logMutations.logBulkExcuseDay,
      undoMutation: logMutations.undoMutation,
      undoBatch: logMutations.undoBatch,
      undoLastAction: logMutations.undoLastAction,
      getLastUndoCreatedAt: logMutations.getLastUndoCreatedAt,
      dismissUndoToast: logMutations.dismissUndoToast,
      flushOutbox,
      refreshBootstrap,
      fetchLogsRange: logMutations.fetchLogsRange,
      retryAttentionItem: logMutations.retryAttentionItem,
      discardAttentionItem: logMutations.discardAttentionItem,
      exportAndDiscardAttentionItem: logMutations.exportAndDiscardAttentionItem,
      buildOfflineExport: logMutations.buildOfflineExport,
      drainBeforeCrud: logMutations.drainBeforeCrud,
      login: authActions.login,
      register: authActions.register,
      completeGoogleSignup: authActions.completeGoogleSignup,
      finalizeNativeOAuthLogin: authActions.finalizeNativeOAuthLogin,
      resetPasswordWithToken: authActions.resetPasswordWithToken,
      pendingRecoveryCodes,
      dismissPendingRecoveryCodes,
      deleteOwnAccount: accountActions.deleteOwnAccount,
      updateProfile: accountActions.updateProfile,
      signOutAllDevices: accountActions.signOutAllDevices,
      startGoogleLink: accountActions.startGoogleLink,
      unlinkGoogle: accountActions.unlinkGoogle,
      clearLocalOfflineData: authActions.clearLocalOfflineData,
      changePassword: accountActions.changePassword,
      initOnboarding: lifecycle.initOnboarding,
      mergeTemplate: lifecycle.mergeTemplate,
      resetWorkspace: lifecycle.resetWorkspace,
      schemaPendingCount,
      schemaSyncNotice,
      dismissSchemaSyncNotice: schemaCrud.dismissSchemaSyncNotice,
      updateSettings: schemaCrud.updateSettings,
      createPeriod: schemaCrud.createPeriod,
      updatePeriod: schemaCrud.updatePeriod,
      deletePeriod: schemaCrud.deletePeriod,
      createAction: schemaCrud.createAction,
      updateAction: schemaCrud.updateAction,
      batchUpdateActions: schemaCrud.batchUpdateActions,
      deleteAction: schemaCrud.deleteAction,
      createTargetVersion: schemaCrud.createTargetVersion,
      updateTargetVersion: schemaCrud.updateTargetVersion,
      deleteTargetVersion: schemaCrud.deleteTargetVersion,
      createAlarmRule: alarmRulesActions.createAlarmRule,
      updateAlarmRule: alarmRulesActions.updateAlarmRule,
      deleteAlarmRule: alarmRulesActions.deleteAlarmRule,
      reorderSchema: schemaCrud.reorderSchema,
      importBackupChunk: lifecycle.importBackupChunk,
      signOut: authActions.signOut,
      applySwUpdate,
    }),
    [
      accountActions,
      actions,
      activeUndoToast,
      adaptingActionIds,
      alarmRules,
      alarmRulesActions,
      appVersion,
      applySwUpdate,
      authActions,
      authStatus,
      bellAnnouncements,
      bellLoading,
      bellNotifications,
      bellUnreadCount,
      currentUser,
      dismissPendingRecoveryCodes,
      epochMismatch,
      flushOutbox,
      hydrated,
      isIosA2hsPromptVisible,
      isOnline,
      isSyncing,
      lastSyncedAt,
      lifecycle,
      logMutations,
      logs,
      logsByKey,
      markBellRead,
      markChangelogSeen,
      openQadaaQueue,
      outbox,
      pendingRecoveryCodes,
      periods,
      primaryWindowIslamicDate,
      refreshBell,
      refreshBootstrap,
      retryBoot,
      schemaCrud,
      schemaPendingCount,
      schemaSyncNotice,
      serverVersion,
      settings,
      storageErrorMessage,
      swUpdateAvailable,
      syncBadge,
      targetVersions,
      todayIslamicDate,
      webPushConfigured,
      feedbackEnabled,
      feedbackChannels,
      feedbackUnreadCount,
      windowBoundaryNowMs,
    ],
  );

  return (
    <KeyboardShortcutsContext.Provider value={settings?.keyboard_shortcuts}>
      <MohasbaContext.Provider value={value}>
        <MohasbaClockContext.Provider value={clockValue}>
          {children}
        </MohasbaClockContext.Provider>
      </MohasbaContext.Provider>
    </KeyboardShortcutsContext.Provider>
  );
}

export function useKeyboardShortcuts(): KeyboardShortcutsMap | undefined {
  return useContext(KeyboardShortcutsContext);
}

export function useOptionalMohasba(): MohasbaContextValue | null {
  return useContext(MohasbaContext);
}

export function useMohasba(): MohasbaContextValue {
  const ctx = useContext(MohasbaContext);
  if (!ctx) {
    throw new Error('useMohasba must be used inside a MohasbaProvider.');
  }
  return ctx;
}

export function useMohasbaClock(): MohasbaClockContextValue {
  const ctx = useContext(MohasbaClockContext);
  if (!ctx) {
    throw new Error('useMohasbaClock must be used inside a MohasbaProvider.');
  }
  return ctx;
}
