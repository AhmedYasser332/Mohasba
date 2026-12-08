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
  addDaysIso,
  applyDisabledDaysScheduleUpdate,
  computeAppBadgeCount,
  computeRemainingCountsForBadge,
  detectNewlyCompletedMilestone,
  diffDaysIso,
  get48hCatchUpItems,
  getActionBoundPeriodIds,
  getOpenQadaaQueue,
  getWeekDates,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  normalizeDisabledDaysList,
  planDeferToQadaa,
  planExcuseDay,
  planMosqueDone,
  planNormalDay,
  planPeriodDone,
  resolveActiveWindow,
  resolveCellAvailability,
  resolveIslamicDate,
  scoreLoggedCell,
  type Action,
  type ActiveWindowResolution,
  type AnnouncementItem,
  type AppSettings,
  type AuthUser,
  type BellNotificationItem,
  type CatchUpItem,
  type DailyLog,
  type KeyboardShortcutsMap,
  type NtfySource,
  type Period,
  type QadaaQueueItem,
  type ResolvedPeriodWindow,
  type TargetVersion,
  type TemplateLevelId,
  makeCellKey,
} from '@/domain';
import { resetClientDbHandle, type LocalDailyLog, type OutboxItem } from '../db/idb';
import {
  applyWaitingServiceWorker,
  isIosNonStandalone,
  registerServiceWorker,
} from '../pwa/register-sw';
import {
  computeBackoffMs,
  computeSyncBadgeState,
  DEFAULT_UNDO_HOLD_MS,
  OutboxEngine,
  setLocalWorkspaceEpoch,
  SYNC_BROADCAST_CHANNEL,
  type BootstrapPayload,
  type CellMutationInput,
  type DrainBeforeCrudResult,
  type EnqueueResult,
  type FlushResult,
  type OfflineEmergencyExport,
  type SyncBadgeSummary,
  type SyncBroadcastMessage,
  type UndoResult,
} from '../sync/outbox-engine';
import {
  clearDebugEvents,
  parseServerTimingHeader,
  recordDebugEvent,
} from '../observability/debug-log';
import {
  emitCompletionCelebration,
  resetCelebrationSessionHistory,
} from '../utils/celebration';
import { clearDisclosureStoragePrefix } from '../utils/disclosure-storage';
import { detectFriendlyDeviceLabel } from '../utils/device-label';
import { downloadJsonBlob } from '../utils/download';
import { fetchWithTimeout } from '../utils/fetch-with-timeout';
import { formatArabicDateFull } from '../components/cell-display';

const DEFAULT_PROVIDER_HOLD_MS = 0;
const UNDO_MEMORY_WINDOW_MS = 30_000;
const MAX_DELTA_BOOTSTRAP_AGE_MS = 6 * 60 * 60 * 1000;
const VISIBILITY_PULL_THROTTLE_MS = 30_000;
const WAKE_BOOTSTRAP_RETRY_MS = 1_500;
const SCHEMA_OPTIMISTIC_TIMEOUT_MS = 15_000;

interface UndoMemorySnapshot {
  action: Action;
  logDate: string;
  priorLog: LocalDailyLog | null;
}

type LastUndoMemoryEntry = ActiveUndoToast & {
  createdAt: number;
  priorSnapshots: UndoMemorySnapshot[];
};

export type AuthStatus =
  | 'checking'
  | 'unlocked'
  | 'locked'
  | 'setup_incomplete'
  | 'storage_error';

export interface ActiveUndoToast {
  id: string;
  kind: 'single' | 'batch';
  mutationId: string | null;
  batchId: string | null;
  cellCount: number;
  expiresAt: number;
}

export interface CrudResponse<T = unknown> {
  ok: boolean;
  data?: T;
  errorCode?: string;
  errorMessage?: string;
  errorDetails?: Record<string, unknown>;
  retryAfterSec?: number;
  drainResult?: DrainBeforeCrudResult;
}

export interface InitOnboardingPayload {
  mode: 'starter_pack' | 'blank' | 'template';
  level?: TemplateLevelId;
  active_from?: string;
  excluded_period_ids?: string[];
  excluded_action_ids?: string[];
  custom_actions?: Array<{ id?: string; period_id: string; title: string }>;
  ntfy_all_periods_enabled?: boolean;
  settings_patch?: Record<string, unknown>;
}

export interface MergeTemplatePayload {
  level: TemplateLevelId;
  active_from?: string;
  excluded_period_ids?: string[];
  excluded_action_ids?: string[];
}

export interface MohasbaContextValue {
  hydrated: boolean;
  authStatus: AuthStatus;
  storageErrorMessage: string | null;
  retryBoot: () => void;
  currentUser: AuthUser | null;
  appVersion: string;
  webPushConfigured: boolean;
  epochMismatch: { serverWorkspaceEpoch: number } | null;
  resolveEpochMismatch: (
    exportFirst: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  bellNotifications: BellNotificationItem[];
  bellAnnouncements: AnnouncementItem[];
  bellUnreadCount: number;
  bellLoading: boolean;
  refreshBell: () => Promise<void>;
  markBellRead: (payload: {
    notification_ids?: string[];
    announcement_ids?: string[];
    dismiss_announcement_ids?: string[];
    mark_all_read?: boolean;
  }) => Promise<void>;
  markChangelogSeen: (version?: string) => Promise<void>;
  isOnline: boolean;
  isSyncing: boolean;
  ntfyConfigured: boolean;
  ntfySource: NtfySource;
  ntfyTopicHint: string | null;
  ntfyHasToken: boolean;
  isIosA2hsPromptVisible: boolean;
  swUpdateAvailable: boolean;
  settings: AppSettings | null;
  periods: Period[];
  actions: Action[];
  targetVersions: TargetVersion[];
  logs: LocalDailyLog[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  outbox: OutboxItem[];
  lastSyncedAt: string | null;
  syncBadge: SyncBadgeSummary;
  activeUndoToast: ActiveUndoToast | null;
  nowMs: number;
  activeWindowResolution: ActiveWindowResolution | null;
  todayIslamicDate: string | null;
  openQadaaQueue: QadaaQueueItem[];
  catchUp48hItems: CatchUpItem[];
  adaptingActionIds: ReadonlySet<string>;
  logCellTap: (
    input: CellMutationInput,
    holdMs?: number,
    showUndoToast?: boolean,
  ) => Promise<EnqueueResult>;
  logCellBatch: (
    inputs: readonly CellMutationInput[],
    holdMs?: number,
    showUndoToast?: boolean,
    options?: { recordProviderUndo?: boolean },
  ) => Promise<EnqueueResult>;
  logBulkMosqueDone: (periodId: string, logDate: string) => Promise<EnqueueResult>;
  logBulkPeriodDone: (
    periodId: string,
    logDate: string,
    options?: {
      includeBoundActions?: boolean;
      effectiveBoundPeriodByActionId?: ReadonlyMap<string, string | null>;
      windowLookup?: ReadonlyMap<string, ResolvedPeriodWindow>;
    },
  ) => Promise<EnqueueResult>;
  logBulkNormalDay: (logDate: string) => Promise<EnqueueResult>;
  logBulkDeferToQadaa: (
    logDate: string | readonly string[],
    options?: { nowMs?: number },
  ) => Promise<EnqueueResult>;
  logBulkExcuseDay: (
    logDate: string | readonly string[],
    options?: { onlyUnlogged?: boolean; includeMissed?: boolean },
  ) => Promise<EnqueueResult>;
  undoMutation: (mutationId: string) => Promise<UndoResult>;
  undoBatch: (batchId: string) => Promise<UndoResult>;
  undoLastAction: () => Promise<UndoResult>;
  getLastUndoCreatedAt: () => number | null;
  dismissUndoToast: () => void;
  flushOutbox: () => Promise<FlushResult>;
  refreshBootstrap: (options?: { full?: boolean }) => Promise<boolean>;
  fetchLogsRange: (from: string, to: string) => Promise<DailyLog[]>;
  retryAttentionItem: (mutationId: string) => Promise<boolean>;
  discardAttentionItem: (mutationId: string) => Promise<boolean>;
  exportAndDiscardAttentionItem: (mutationId: string) => Promise<{
    exportedItem: Omit<OutboxItem, 'undo_prior_snapshot'> | null;
    emergencySnapshot: OfflineEmergencyExport;
    discarded: boolean;
  }>;
  buildOfflineExport: () => Promise<OfflineEmergencyExport>;
  drainBeforeCrud: () => Promise<DrainBeforeCrudResult>;
  login: (
    username: string,
    password: string,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  register: (
    username: string,
    password: string,
    inviteCode: string,
    displayName?: string | null,
  ) => Promise<
    CrudResponse<{ ok: true; user: AuthUser; recovery_codes?: string[] }>
  >;
  completeGoogleSignup: (payload: {
    username: string;
    display_name?: string | null;
    invite_code?: string;
  }) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  resetPasswordWithToken: (payload: {
    username: string;
    token?: string;
    recovery_code?: string;
    new_password: string;
  }) => Promise<
    CrudResponse<{ ok: true; user: AuthUser; remaining_codes?: number }>
  >;
  pendingRecoveryCodes: string[] | null;
  dismissPendingRecoveryCodes: () => void;
  deleteOwnAccount: (payload: {
    current_password?: string;
    confirm_username?: string;
  }) => Promise<CrudResponse<{ ok: true }>>;
  updateProfile: (
    displayName: string | null,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  signOutAllDevices: () => Promise<CrudResponse<{ ok: true }>>;
  startGoogleLink: (
    currentPassword: string,
  ) => Promise<CrudResponse<{ authorize_url: string }>>;
  unlinkGoogle: (
    currentPassword: string,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  clearLocalOfflineData: () => Promise<void>;
  changePassword: (
    currentPassword: string | null | undefined,
    newPassword: string,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  initOnboarding: (
    modeOrPayload: 'starter_pack' | 'blank' | InitOnboardingPayload,
    activeFrom?: string,
  ) => Promise<CrudResponse>;
  mergeTemplate: (payload: MergeTemplatePayload) => Promise<CrudResponse>;
  resetWorkspace: () => Promise<CrudResponse>;
  schemaPendingCount: number;
  schemaSyncNotice: { text: string; isError: boolean } | null;
  dismissSchemaSyncNotice: () => void;
  updateSettings: (
    patch: Record<string, unknown>,
    options?: { optimistic?: boolean },
  ) => Promise<CrudResponse>;
  testNtfy: () => Promise<CrudResponse>;
  revealNtfyTopicUrl: () => Promise<
    CrudResponse<{ url: string; source: 'db' }>
  >;
  createPeriod: (input: Record<string, unknown>) => Promise<CrudResponse>;
  updatePeriod: (
    id: string,
    patch: Record<string, unknown>,
    options?: { skipRefresh?: boolean; optimistic?: boolean },
  ) => Promise<CrudResponse>;
  deletePeriod: (
    id: string,
    options?: { force?: boolean },
  ) => Promise<CrudResponse>;
  createAction: (input: Record<string, unknown>) => Promise<CrudResponse>;
  updateAction: (
    id: string,
    patch: Record<string, unknown>,
    options?: { optimistic?: boolean },
  ) => Promise<CrudResponse>;
  batchUpdateActions: (
    updates: ReadonlyArray<{ id: string; patch: Record<string, unknown> }>,
  ) => Promise<CrudResponse>;
  deleteAction: (
    id: string,
    options?: { force?: boolean },
  ) => Promise<CrudResponse>;
  createTargetVersion: (
    input: Record<string, unknown>,
    options?: { optimistic?: boolean },
  ) => Promise<CrudResponse>;
  updateTargetVersion: (
    id: string,
    patch: Record<string, unknown>,
    options?: { optimistic?: boolean },
  ) => Promise<CrudResponse>;
  deleteTargetVersion: (
    id: string,
    options?: { optimistic?: boolean },
  ) => Promise<CrudResponse>;
  reorderSchema: (
    input: Record<string, unknown>,
    options?: { optimistic?: boolean },
  ) => Promise<CrudResponse>;
  importBackupChunk: (
    payload: Record<string, unknown>,
    options?: { bumpWorkspaceEpoch?: boolean; skipRefresh?: boolean },
  ) => Promise<
    CrudResponse<{
      ok: true;
      remap_mode?: string;
      target_id_remap?: Record<string, string>;
      workspace_epoch?: number;
    }>
  >;
  signOut: () => Promise<{ ok: boolean; errorMessage?: string }>;
  applySwUpdate: () => void;
}

const MohasbaContext = createContext<MohasbaContextValue | null>(null);
const KeyboardShortcutsContext = createContext<KeyboardShortcutsMap | undefined>(
  undefined,
);

function isJsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

async function parseApiError(res: Response): Promise<{
  code: string;
  message: string;
  details?: Record<string, unknown>;
}> {
  try {
    const json = (await res.json()) as ApiErrorPayload;
    return {
      code: json.error?.code ?? `HTTP_${res.status}`,
      message: json.error?.message ?? `Request failed (${res.status})`,
      details:
        json.error?.details && typeof json.error.details === 'object'
          ? json.error.details
          : undefined,
    };
  } catch {
    return {
      code: `HTTP_${res.status}`,
      message: `Request failed (${res.status})`,
    };
  }
}

function clearUiLocalStorageKeys(): void {
  clearDisclosureStoragePrefix('mohasba.ui.');
  try {
    window.localStorage.removeItem('mohasba.push-sync-fp');
  } catch {
    // ignore storage errors
  }
  resetCelebrationSessionHistory();
}

function parseRetryAfterHeader(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const sec = Number(raw);
  return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec) : undefined;
}

type BadgeNavigator = Navigator & {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

function clearBrowserAppBadge(): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as BadgeNavigator;
  if (typeof nav.clearAppBadge === 'function') {
    void nav.clearAppBadge().catch(() => {});
  }
}

async function getCurrentBrowserPushSubscription(): Promise<PushSubscription | null> {
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator)
  ) {
    return null;
  }
  try {
    const reg =
      (await navigator.serviceWorker.getRegistration('/')) ??
      (await navigator.serviceWorker.getRegistration());
    if (!reg || !('pushManager' in reg) || !reg.pushManager) {
      return null;
    }
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

async function getCurrentBrowserPushEndpoint(): Promise<string | null> {
  const sub = await getCurrentBrowserPushSubscription();
  const endpoint = sub?.endpoint?.trim();
  return endpoint && endpoint.length > 0 ? endpoint : null;
}

const PUSH_SYNC_FINGERPRINT_KEY = 'mohasba.push-sync-fp';
const PUSH_SYNC_THROTTLE_MS = 24 * 60 * 60 * 1000;

async function syncBrowserPushSubscriptionHygiene(params: {
  userId: string;
  webPushConfigured: boolean;
  webPushEnabled: boolean;
}): Promise<void> {
  // Never auto-delete/unsubscribe when webPushEnabled === false (pausing is non-destructive;
  // server cron respects web_push_enabled before sending).
  if (!params.webPushEnabled || !params.webPushConfigured) {
    return;
  }

  const sub = await getCurrentBrowserPushSubscription();
  if (!sub) return;

  const json = typeof sub.toJSON === 'function' ? sub.toJSON() : {};
  const endpoint = sub.endpoint || json.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    return;
  }

  // Fingerprint-throttle POST /api/push/subscribe to changes or once per 24h (PERF-P2-05)
  const fingerprint = `${params.userId}|${endpoint}|${p256dh}|${auth}`;
  const nowMs = Date.now();
  try {
    const cachedRaw = window.localStorage.getItem(PUSH_SYNC_FINGERPRINT_KEY);
    if (cachedRaw) {
      const cached = JSON.parse(cachedRaw) as { fp?: string; at?: number };
      if (
        cached?.fp === fingerprint &&
        typeof cached.at === 'number' &&
        nowMs - cached.at < PUSH_SYNC_THROTTLE_MS
      ) {
        return;
      }
    }
  } catch {
    // ignore storage errors
  }

  const res = await fetchWithTimeout('/api/push/subscribe', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({
      endpoint,
      keys: { p256dh, auth },
      device_label: detectFriendlyDeviceLabel(),
    }),
  }).catch(() => null);

  if (res?.ok) {
    try {
      window.localStorage.setItem(
        PUSH_SYNC_FINGERPRINT_KEY,
        JSON.stringify({ fp: fingerprint, at: nowMs }),
      );
    } catch {
      // ignore storage errors
    }
  }
}

function triggerJsonDownloadFromProvider(filename: string, data: unknown): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }
  downloadJsonBlob(data, filename);
}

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
  const [appVersion, setAppVersion] = useState<string>(APP_VERSION);
  const [webPushConfigured, setWebPushConfigured] = useState(false);
  const [epochMismatch, setEpochMismatch] = useState<{
    serverWorkspaceEpoch: number;
  } | null>(null);
  const [bellNotifications, setBellNotifications] = useState<
    BellNotificationItem[]
  >([]);
  const [bellAnnouncements, setBellAnnouncements] = useState<
    AnnouncementItem[]
  >([]);
  const [bellUnreadCount, setBellUnreadCount] = useState(0);
  const [bellLoading, setBellLoading] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [ntfyConfigured, setNtfyConfigured] = useState(false);
  const [ntfySource, setNtfySource] = useState<NtfySource>('none');
  const [ntfyTopicHint, setNtfyTopicHint] = useState<string | null>(null);
  const [ntfyHasToken, setNtfyHasToken] = useState(false);
  const [isIosA2hsPromptVisible, setIsIosA2hsPromptVisible] = useState(false);
  const [swRegistration, setSwRegistration] =
    useState<ServiceWorkerRegistration | null>(null);
  const [swUpdateAvailable, setSwUpdateAvailable] = useState(false);

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [targetVersions, setTargetVersions] = useState<TargetVersion[]>([]);
  const [logs, setLogs] = useState<LocalDailyLog[]>([]);
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);
  const [hasAuthError, setHasAuthError] = useState(false);
  const [activeUndoToast, setActiveUndoToast] = useState<ActiveUndoToast | null>(
    null,
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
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

  const resetOptimisticSchemaQueueState = useCallback(() => {
    schemaPendingCountRef.current = 0;
    schemaNeedsBootstrapSyncRef.current = false;
    schemaRollbackNeededRef.current = false;
    schemaPostSyncInFlightRef.current = false;
    setSchemaPendingCount(0);
    setSchemaSyncNotice(null);
  }, []);
  const mountedRef = useRef(true);
  const sessionEpochRef = useRef(0);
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
  const refreshBootstrapRef = useRef<
    (options?: {
      full?: boolean;
      flushAfter?: boolean;
      forceReplaceEpoch?: boolean;
      _isWakeRetry?: boolean;
    }) => Promise<boolean>
  >(async () => false);

  useEffect(() => {
    authStatusRef.current = authStatus;
  }, [authStatus]);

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
    setAppVersion(APP_VERSION);
    setWebPushConfigured(false);
    setEpochMismatch(null);
    setBellNotifications([]);
    setBellAnnouncements([]);
    setBellUnreadCount(0);
    setBellLoading(false);
    setSettings(null);
    setPeriods([]);
    setActions([]);
    setTargetVersions([]);
    setLogs([]);
    setOutbox([]);
    setLastSyncedAt(null);
    setConsecutiveFailures(0);
    resetOptimisticSchemaQueueState();
    setHasAuthError(false);
    lastUndoTargetRef.current = null;
    setActiveUndoToast(null);
    setNtfyConfigured(false);
    setNtfySource('none');
    setNtfyTopicHint(null);
    setNtfyHasToken(false);
  }, [resetOptimisticSchemaQueueState]);

  const flushOutbox = useCallback(async (): Promise<FlushResult> => {
    if (flushPausedRef.current > 0) {
      deferredFlushWhilePausedRef.current = true;
      return {
        ok: true,
        reason: 'locked',
        flushedCount: 0,
        appliedCount: 0,
        attentionCount: 0,
        remainingActiveCount: 0,
      };
    }

    if (flushInFlightRef.current) {
      reflushRequestedRef.current = true;
      return {
        ok: true,
        reason: 'locked',
        flushedCount: 0,
        appliedCount: 0,
        attentionCount: 0,
        remainingActiveCount: 0,
      };
    }

    flushInFlightRef.current = true;
    setIsSyncing(true);
    let lastResult: FlushResult = {
      ok: true,
      flushedCount: 0,
      appliedCount: 0,
      attentionCount: 0,
      remainingActiveCount: 0,
    };

    try {
      if (schemaPendingCountRef.current > 0) {
        await schemaQueueRef.current;
      }
      do {
        if (flushPausedRef.current > 0) {
          deferredFlushWhilePausedRef.current = true;
          break;
        }
        reflushRequestedRef.current = false;
        const flushEpoch = sessionEpochRef.current;
        const res = await engine.flushOutbox({
          releaseAllHolds: false,
          ifAvailableLock: true,
        });
        lastResult = res;
        if (flushEpoch !== sessionEpochRef.current) {
          break;
        }
        await syncStateFromIdb();
        if (flushEpoch !== sessionEpochRef.current) {
          break;
        }

        if (res.reason === 'auth_required') {
          setEpochMismatch(null);
          setAuthStatus('locked');
          break;
        }
        if (res.reason === 'user_mismatch') {
          break;
        }
        if (res.reason === 'workspace_epoch_mismatch') {
          if (mountedRef.current) {
            setEpochMismatch({
              serverWorkspaceEpoch: res.serverWorkspaceEpoch ?? 1,
            });
          }
          break;
        }
        if (res.reason === 'offline') {
          break;
        }
        if (res.reason === 'locked' && res.remainingActiveCount > 0) {
          // Cross-tab lock held by another tab; schedule a short single retry.
          if (mountedRef.current && navigator.onLine !== false) {
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
            retryTimerRef.current = setTimeout(() => {
              if (mountedRef.current && navigator.onLine !== false) {
                void flushOutbox();
              }
            }, 250);
          }
          break;
        }
        if (res.reason === 'network_error') {
          const state = await engine.readHydrationState();
          const delayMs = computeBackoffMs(state.consecutiveFailures);
          if (delayMs > 0 && mountedRef.current) {
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
            retryTimerRef.current = setTimeout(() => {
              if (mountedRef.current && navigator.onLine !== false) {
                void flushOutbox();
              }
            }, delayMs);
          }
          break;
        }
      } while (reflushRequestedRef.current && mountedRef.current);

      return lastResult;
    } finally {
      flushInFlightRef.current = false;
      if (mountedRef.current) {
        setIsSyncing(false);
      }
    }
  }, [engine, syncStateFromIdb]);

  useEffect(() => {
    if (!hydrated || authStatus !== 'unlocked') return;
    const heldItems = outbox.filter((i) => i.state === 'held');
    if (heldItems.length === 0) return;

    const earliest = Math.min(
      ...heldItems.map((i) => i.hold_until ?? Date.now()),
    );
    const delayMs = Math.max(0, earliest - Date.now()) + 30;
    const timer = setTimeout(() => {
      if (!mountedRef.current) return;
      void flushOutbox();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [authStatus, flushOutbox, hydrated, outbox]);

  useEffect(() => {
    if (!activeUndoToast) return;
    const remainingMs = Math.max(0, activeUndoToast.expiresAt - Date.now()) + 30;
    const timer = setTimeout(() => {
      setActiveUndoToast((prev) =>
        prev && prev.id === activeUndoToast.id ? null : prev,
      );
    }, remainingMs);
    return () => clearTimeout(timer);
  }, [activeUndoToast]);

  const refreshBootstrap = useCallback(
    async (
      options: {
        full?: boolean;
        flushAfter?: boolean;
        forceReplaceEpoch?: boolean;
        _isWakeRetry?: boolean;
      } = {},
    ): Promise<boolean> => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return false;
      }
      if (
        !options.full &&
        inFlightBootstrapRef.current &&
        inFlightBootstrapIsFullRef.current
      ) {
        return inFlightBootstrapRef.current;
      }
      if (bootstrapRetryTimerRef.current) {
        clearTimeout(bootstrapRetryTimerRef.current);
        bootstrapRetryTimerRef.current = null;
      }
      const epoch = sessionEpochRef.current;
      bootstrapAbortRef.current?.abort();
      const controller = new AbortController();
      bootstrapAbortRef.current = controller;
      inFlightBootstrapIsFullRef.current = Boolean(options.full);

      const task = (async (): Promise<boolean> => {
        try {
          const state = await engine.readHydrationState();
          if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
            return false;
          }
          const lastBootstrapMs = state.lastBootstrapAt
            ? Date.parse(state.lastBootstrapAt)
            : NaN;
          const isBootstrapWatermarkFresh =
            Number.isFinite(lastBootstrapMs) &&
            Date.now() - lastBootstrapMs <= MAX_DELTA_BOOTSTRAP_AGE_MS;
          const useDelta =
            !options.full &&
            state.settings !== null &&
            state.lastBootstrapAt !== null &&
            isBootstrapWatermarkFresh;
          inFlightBootstrapIsFullRef.current = !useDelta;
          const url = useDelta
            ? `/api/bootstrap?since=${encodeURIComponent(state.lastBootstrapAt!)}`
            : '/api/bootstrap';

          const netStart = performance.now();
          const response = await fetchWithTimeout(
            url,
            {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            },
            15_000,
          );
          const netMs = performance.now() - netStart;
          const timing = parseServerTimingHeader(
            response.headers.get('server-timing'),
          );
          const reqId = response.headers.get('x-request-id') ?? undefined;

          if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
            return false;
          }

          if (response.status === 401) {
            const errInfo = await parseApiError(response);
            const authCode = errInfo.code || 'AUTH_REQUIRED';
            recordDebugEvent({
              level: 'warn',
              kind: 'api',
              name: useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              status: 401,
              netMs,
              ...timing,
              reqId,
              detail: authCode,
            });
            setEpochMismatch(null);
            // Shared-device privacy (SEC-P2-01 / OPS-P2-05): if no unsynced offline
            // mutations exist, immediately purge local IndexedDB & UI caches on 401.
            const currentLocal = await engine.readHydrationState();
            if (currentLocal.outbox.length === 0) {
              clearBrowserAppBadge();
              await engine.wipeForAccountSwitch({
                nextUser: null,
                pendingLogout: false,
                reason: 'logout',
              });
              clearDebugEvents();
              clearUiLocalStorageKeys();
              resetClientSessionState();
            } else {
              await engine.markAuthRequired(authCode);
              await syncStateFromIdb();
            }
            setAuthStatus('locked');
            return false;
          }
          if (response.status === 503) {
            const errInfo = await parseApiError(response);
            const isSetupIncomplete = errInfo.code === 'SETUP_INCOMPLETE';
            recordDebugEvent({
              level: 'warn',
              kind: 'api',
              name: useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              status: 503,
              netMs,
              ...timing,
              reqId,
              detail: isSetupIncomplete
                ? 'Setup incomplete'
                : `Transient 503 (${errInfo.code})`,
            });
            if (isSetupIncomplete) {
              setAuthStatus('setup_incomplete');
            }
            return false;
          }
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            recordDebugEvent({
              level: 'error',
              kind: 'api',
              name: useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              status: response.status,
              netMs,
              ...timing,
              reqId,
              detail: `HTTP ${response.status}`,
            });
            return false;
          }

          let effectivePayload = (await response.json()) as BootstrapPayload;
          let effectiveIsDelta = useDelta;
          if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
            return false;
          }

          // Hard User-Switch Gate: if local IDB holds another account (or legacy unattributed data),
          // wipe atomically before merging and re-fetch full non-delta payload inside this same task.
          const hasLegacyUnattributedCache =
            state.currentUser === null &&
            (state.settings !== null ||
              state.logs.length > 0 ||
              state.outbox.length > 0);
          const isDifferentUser =
            state.currentUser !== null &&
            state.currentUser.id !== effectivePayload.user.id;

          if (isDifferentUser || hasLegacyUnattributedCache) {
            lastUndoTargetRef.current = null;
            if (mountedRef.current) {
              setActiveUndoToast(null);
            }
            clearDebugEvents();
            clearUiLocalStorageKeys();
            await engine.wipeForAccountSwitch({
              nextUser: effectivePayload.user,
              reason: isDifferentUser ? 'user_switched' : 'login',
            });
            if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
              return false;
            }
            if (effectiveIsDelta) {
              const fullRes = await fetchWithTimeout('/api/bootstrap', {
                method: 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                signal: controller.signal,
              });
              if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
                return false;
              }
              if (fullRes.status === 401) {
                await fullRes.body?.cancel().catch(() => {});
                await engine.markAuthRequired('AUTH_REQUIRED');
                setEpochMismatch(null);
                setAuthStatus('locked');
                return false;
              }
              if (!fullRes.ok) {
                await fullRes.body?.cancel().catch(() => {});
                return false;
              }
              effectivePayload = (await fullRes.json()) as BootstrapPayload;
              effectiveIsDelta = false;
              if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
                return false;
              }
            }
          }

          if (
            !isDifferentUser &&
            !hasLegacyUnattributedCache &&
            effectiveIsDelta &&
            state.workspaceEpoch !== null &&
            effectivePayload.settings.workspace_epoch !== state.workspaceEpoch &&
            state.outbox.length === 0
          ) {
            const fullRes = await fetchWithTimeout('/api/bootstrap', {
              method: 'GET',
              credentials: 'same-origin',
              cache: 'no-store',
              signal: controller.signal,
            });
            if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
              return false;
            }
            if (fullRes.status === 401) {
              await fullRes.body?.cancel().catch(() => {});
              await engine.markAuthRequired('AUTH_REQUIRED');
              setEpochMismatch(null);
              setAuthStatus('locked');
              return false;
            }
            if (!fullRes.ok) {
              await fullRes.body?.cancel().catch(() => {});
              return false;
            }
            effectivePayload = (await fullRes.json()) as BootstrapPayload;
            effectiveIsDelta = false;
            if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
              return false;
            }
          }

          const idbStart = performance.now();
          const mergeRes = await engine.mergeBootstrapIntoIdb(effectivePayload, {
            isDelta: effectiveIsDelta,
            forceReplaceEpoch: options.forceReplaceEpoch,
          });
          const idbMs = performance.now() - idbStart;
          if (!mergeRes.applied) {
            if (mergeRes.reason === 'workspace_epoch_mismatch') {
              if (mountedRef.current) {
                setCurrentUser(effectivePayload.user);
                setAppVersion(effectivePayload.app_version ?? APP_VERSION);
                setWebPushConfigured(
                  Boolean(effectivePayload.web_push_configured),
                );
                setAuthStatus('unlocked');
                setEpochMismatch({
                  serverWorkspaceEpoch:
                    mergeRes.serverWorkspaceEpoch ??
                    effectivePayload.settings.workspace_epoch ??
                    1,
                });
              }
              await syncStateFromIdb({ allowDuringPostSync: true });
            }
            return false;
          }
          recordDebugEvent({
            level: netMs > 1800 ? 'warn' : 'info',
            kind: 'api',
            name: effectiveIsDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
            status: response.status,
            netMs,
            idbMs,
            ...timing,
            reqId,
            detail: `logs=${effectivePayload.daily_logs.length} actions=${effectivePayload.actions.length}`,
          });
          if (epoch !== sessionEpochRef.current) {
            return false;
          }
          if (mountedRef.current) {
            setCurrentUser(effectivePayload.user);
            setAppVersion(effectivePayload.app_version ?? APP_VERSION);
            setWebPushConfigured(Boolean(effectivePayload.web_push_configured));
            setEpochMismatch(null);
            setNtfyConfigured(Boolean(effectivePayload.ntfy_configured));
            setNtfySource(
              effectivePayload.ntfy_source ??
                (effectivePayload.ntfy_configured ? 'db' : 'none'),
            );
            setNtfyTopicHint(effectivePayload.ntfy_topic_hint ?? null);
            setNtfyHasToken(Boolean(effectivePayload.ntfy_has_token));
            setAuthStatus('unlocked');
            setNowMs(Date.now());
          }
          lastBootstrapPullAtRef.current = Date.now();
          await syncStateFromIdb({ allowDuringPostSync: true });
          void syncBrowserPushSubscriptionHygiene({
            userId: effectivePayload.user.id,
            webPushConfigured: Boolean(effectivePayload.web_push_configured),
            webPushEnabled: effectivePayload.settings.web_push_enabled ?? true,
          });
          void refreshBellRef.current();
          if (options.flushAfter) {
            void flushOutboxRef.current();
          }
          return true;
        } catch (err) {
          if (!(err instanceof DOMException && err.name === 'AbortError')) {
            recordDebugEvent({
              level: 'error',
              kind: 'api',
              name: 'GET /api/bootstrap',
              detail: err instanceof Error ? err.message : 'Network error',
            });
            if (
              !options._isWakeRetry &&
              mountedRef.current &&
              epoch === sessionEpochRef.current &&
              (typeof navigator === 'undefined' || navigator.onLine !== false)
            ) {
              if (bootstrapRetryTimerRef.current) {
                clearTimeout(bootstrapRetryTimerRef.current);
              }
              bootstrapRetryTimerRef.current = setTimeout(() => {
                bootstrapRetryTimerRef.current = null;
                if (
                  mountedRef.current &&
                  epoch === sessionEpochRef.current &&
                  (typeof navigator === 'undefined' || navigator.onLine !== false)
                ) {
                  void refreshBootstrapRef.current({
                    full: options.full,
                    flushAfter: true,
                    _isWakeRetry: true,
                  });
                }
              }, WAKE_BOOTSTRAP_RETRY_MS);
            }
          }
          return false;
        }
      })();

      inFlightBootstrapRef.current = task;
      try {
        return await task;
      } finally {
        if (inFlightBootstrapRef.current === task) {
          inFlightBootstrapRef.current = null;
          inFlightBootstrapIsFullRef.current = false;
        }
      }
    },
    [engine, resetClientSessionState, syncStateFromIdb],
  );

  useEffect(() => {
    refreshBootstrapRef.current = refreshBootstrap;
  }, [refreshBootstrap]);

  useEffect(() => {
    flushOutboxRef.current = flushOutbox;
  }, [flushOutbox]);

  useEffect(() => {
    mountedRef.current = true;

    let swHandle: { dispose: () => void } | null = null;
    let swDeferCancel: (() => void) | null = null;

    const startSwRegistration = () => {
      void registerServiceWorker({
        onUpdateAvailable: (reg) => {
          if (!mountedRef.current) return;
          setSwRegistration(reg);
          setSwUpdateAvailable(true);
        },
        onControllerChange: () => {
          if (typeof window !== 'undefined') {
            window.location.reload();
          }
        },
        onNotificationNavigate: (url) => {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mohasba:notification-navigate', {
                detail: { url },
              }),
            );
          }
        },
      }).then((handle) => {
        if (!mountedRef.current) {
          handle.dispose();
          return;
        }
        swHandle = handle;
        if (handle.registration) {
          setSwRegistration(handle.registration);
        }
      });
    };

    // Defer SW registration until after load + idle so initial paint/hydration is never contended (PERF-P2-05)
    if (typeof window !== 'undefined') {
      const scheduleIdle = () => {
        if (typeof window.requestIdleCallback === 'function') {
          const idleId = window.requestIdleCallback(() => startSwRegistration(), {
            timeout: 2_500,
          });
          swDeferCancel = () => window.cancelIdleCallback?.(idleId);
        } else {
          const tId = window.setTimeout(startSwRegistration, 1_500);
          swDeferCancel = () => window.clearTimeout(tId);
        }
      };
      if (document.readyState === 'complete') {
        scheduleIdle();
      } else {
        const onLoad = () => scheduleIdle();
        window.addEventListener('load', onLoad, { once: true });
        swDeferCancel = () => window.removeEventListener('load', onLoad);
      }
    }

    const boot = async () => {
      try {
        const initialState = await syncStateFromIdb();
        const onlineNow =
          typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
        if (mountedRef.current) {
          setStorageErrorMessage(null);
          setIsOnline(onlineNow);
          setIsIosA2hsPromptVisible(isIosNonStandalone());
        }

        // Offline-logout resurrection guard: finish clearing server cookie before ever touching /api/bootstrap
        if (initialState.pendingLogout) {
          if (onlineNow) {
            try {
              const logoutRes = await fetchWithTimeout('/api/logout', {
                method: 'POST',
                credentials: 'same-origin',
              });
              if (logoutRes.ok || logoutRes.status === 401) {
                await engine.setPendingLogout(false);
              }
            } catch {
              // Keep pending_logout=true until next online boot
            }
          }
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
          return;
        }

        const promotedCount = await engine.promoteExpiredHolds();
        if (promotedCount > 0) {
          await syncStateFromIdb();
        }

        // True offline-first boot (REL-01, PERF-02): unlock immediately from local IDB
        // when a valid cached user+settings snapshot exists, then revalidate in background.
        const canUnlockOffline =
          !initialState.hasAuthError &&
          !initialState.pendingLogout &&
          initialState.currentUser !== null &&
          initialState.settings !== null;

        if (canUnlockOffline && mountedRef.current) {
          setAuthStatus('unlocked');
          if (onlineNow) {
            void (async () => {
              const ok = await refreshBootstrap({ full: false });
              if (ok) {
                const flushRes = await flushOutbox();
                if (flushRes.reason === 'user_mismatch') {
                  await refreshBootstrap({ full: true });
                }
              }
            })();
          }
          return;
        }

        const ok = await refreshBootstrap({ full: true });
        if (ok) {
          const flushRes = await flushOutbox();
          if (flushRes.reason === 'user_mismatch') {
            await refreshBootstrap({ full: true });
          }
        } else if (mountedRef.current) {
          setAuthStatus((prev) =>
            prev === 'checking' ? 'locked' : prev,
          );
        }
      } catch (err) {
        resetClientDbHandle(engine.dbName);
        if (mountedRef.current) {
          const detail =
            err instanceof Error && err.message
              ? err.message
              : 'تعذر فتح التخزين المحلي (IndexedDB).';
          setStorageErrorMessage(detail);
          setAuthStatus('storage_error');
          setHydrated(true);
        }
      }
    };
    void boot();

    const handleOnline = () => {
      setIsOnline(true);
      void (async () => {
        const state = await engine.readHydrationState();
        if (state.pendingLogout) {
          try {
            const res = await fetchWithTimeout('/api/logout', {
              method: 'POST',
              credentials: 'same-origin',
            });
            if (res.ok || res.status === 401) {
              await engine.setPendingLogout(false);
            }
          } catch {
            // keep pendingLogout
          }
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
          return;
        }
        await engine.promoteExpiredHolds();
        const ok = await refreshBootstrap();
        if (ok) {
          const flushRes = await flushOutbox();
          if (flushRes.reason === 'user_mismatch') {
            await refreshBootstrap({ full: true });
          }
        }
      })();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
        void (async () => {
          if (authStatusRef.current !== 'unlocked') return;
          await engine.promoteExpiredHolds();
          const flushRes = await flushOutbox();
          if (flushRes.reason === 'user_mismatch') {
            await refreshBootstrap({ full: true });
            return;
          }
          if (
            authStatusRef.current === 'unlocked' &&
            !inFlightBootstrapRef.current &&
            flushRes.reason !== 'auth_required' &&
            Date.now() - lastBootstrapPullAtRef.current >=
              VISIBILITY_PULL_THROTTLE_MS
          ) {
            const needsFullPull =
              lastBootstrapPullAtRef.current === 0 ||
              Date.now() - lastBootstrapPullAtRef.current >=
                MAX_DELTA_BOOTSTRAP_AGE_MS;
            await refreshBootstrap(needsFullPull ? { full: true } : {});
          }
        })();
      }
    };
    const handlePageHide = () => {
      // Durable IDB-first invariant: promote expired holds only, ZERO keepalive network requests!
      void engine.promoteExpiredHolds();
    };

    const bc =
      typeof BroadcastChannel !== 'undefined'
        ? new BroadcastChannel(SYNC_BROADCAST_CHANNEL)
        : null;
    const handleBroadcast = (ev: MessageEvent<SyncBroadcastMessage>) => {
      if (!ev.data || ev.data.senderId === engine.senderId) {
        return;
      }
      if (ev.data.type === 'idb_updated') {
        void syncStateFromIdb();
      } else if (ev.data.type === 'auth_changed') {
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        if (ev.data.reason === 'logout') {
          resetClientSessionState();
          if (mountedRef.current) {
            setAuthStatus('locked');
          }
        } else {
          if (ev.data.reason === 'user_switched') {
            resetClientSessionState();
          }
          void refreshBootstrap({ full: true });
        }
      } else if (ev.data.type === 'workspace_reset') {
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        resetClientSessionState();
        void refreshBootstrap({ full: true });
      }
    };
    bc?.addEventListener('message', handleBroadcast);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);

    const clockInterval = setInterval(() => {
      if (mountedRef.current) {
        setNowMs(Date.now());
      }
    }, 60_000);

    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (bootstrapRetryTimerRef.current) {
        clearTimeout(bootstrapRetryTimerRef.current);
      }
      clearInterval(clockInterval);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      bc?.removeEventListener('message', handleBroadcast);
      bc?.close();
      swDeferCancel?.();
      swHandle?.dispose();
    };
  }, [
    bootNonce,
    engine,
    flushOutbox,
    refreshBootstrap,
    resetClientSessionState,
    resetOptimisticSchemaQueueState,
    syncStateFromIdb,
  ]);

  const retryBoot = useCallback(() => {
    resetClientDbHandle(engine.dbName);
    setStorageErrorMessage(null);
    setAuthStatus('checking');
    setBootNonce((n) => n + 1);
  }, [engine.dbName]);

  useEffect(() => {
    const engineToDispose = engine;
    return () => {
      engineToDispose.dispose();
    };
  }, [engine]);

  const enqueueAndSchedule = useCallback(
    async (
      inputs: readonly CellMutationInput[],
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
      options: { recordProviderUndo?: boolean } = {},
    ): Promise<EnqueueResult> => {
      const recordProviderUndo = options.recordProviderUndo !== false;
      const res = await engine.enqueueCellMutations(inputs, {
        targetVersions,
        holdMs,
      });
      const freshState = await syncStateFromIdb();

      if (res.items.length > 0) {
        if (!recordProviderUndo) {
          lastUndoTargetRef.current = null;
          if (mountedRef.current) {
            setActiveUndoToast(null);
          }
        } else {
          const nextLogsMap = new Map<string, LocalDailyLog>();
          for (const freshLog of freshState.logs) {
            nextLogsMap.set(
              makeCellKey(freshLog.action_id, freshLog.log_date),
              freshLog,
            );
          }
          const prevLogsMap = new Map(nextLogsMap);
          for (const item of res.items) {
            if (item.undo_prior_snapshot) {
              prevLogsMap.set(item.cell_key, item.undo_prior_snapshot);
            } else {
              prevLogsMap.delete(item.cell_key);
            }
          }
          const anchorDate = inputs[0]?.logDate;
          const effectiveSettings = freshState.settings ?? settings;
          const weekDates =
            effectiveSettings && anchorDate
              ? getWeekDates(anchorDate, effectiveSettings.week_start_day)
              : [];
          const milestone = detectNewlyCompletedMilestone({
            mutatedCells: inputs.map((inp) => ({
              actionId: inp.action.id,
              logDate: inp.logDate,
            })),
            weekDates,
            actions: freshState.actions.length > 0 ? freshState.actions : actions,
            periods: freshState.periods.length > 0 ? freshState.periods : periods,
            prevLogsByKey: prevLogsMap,
            nextLogsByKey: nextLogsMap,
          });
          if (milestone) {
            emitCompletionCelebration(
              milestone,
              milestone.logDate ? formatArabicDateFull(milestone.logDate) : undefined,
            );
          }

          const first = res.items[0]!;
          const now = Date.now();
          const inputByCellKey = new Map(
            inputs.map((inp) => [makeCellKey(inp.action.id, inp.logDate), inp]),
          );
          const priorSnapshots: UndoMemorySnapshot[] = [];
          for (const item of res.items) {
            const matchedInput = inputByCellKey.get(item.cell_key);
            if (!matchedInput) continue;
            priorSnapshots.push({
              action: matchedInput.action,
              logDate: item.log_date,
              priorLog: item.undo_prior_snapshot,
            });
          }
          const effectiveUndoMs = holdMs > 0 ? holdMs : UNDO_MEMORY_WINDOW_MS;
          const target: ActiveUndoToast = {
            id: res.batchId ?? first.mutation_id,
            kind: res.batchId ? 'batch' : 'single',
            mutationId: res.batchId ? null : first.mutation_id,
            batchId: res.batchId,
            cellCount: res.items.length,
            expiresAt: now + effectiveUndoMs,
          };
          lastUndoTargetRef.current = {
            ...target,
            createdAt: now,
            priorSnapshots,
          };
          if (showUndoToast && holdMs > 0) {
            setActiveUndoToast(target);
          }
        }
        if (holdMs <= 0) {
          void flushOutbox().then((flushRes) => {
            if (flushRes.reason === 'user_mismatch') {
              void refreshBootstrap({ full: true });
            }
          });
        }
      }

      return res;
    },
    [actions, engine, flushOutbox, periods, refreshBootstrap, settings, syncStateFromIdb, targetVersions],
  );

  const logCellTap = useCallback(
    async (
      input: CellMutationInput,
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
    ): Promise<EnqueueResult> => enqueueAndSchedule([input], holdMs, showUndoToast),
    [enqueueAndSchedule],
  );

  const logCellBatch = useCallback(
    async (
      inputs: readonly CellMutationInput[],
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
      options?: { recordProviderUndo?: boolean },
    ): Promise<EnqueueResult> =>
      enqueueAndSchedule(inputs, holdMs, showUndoToast, options),
    [enqueueAndSchedule],
  );

  const logsByKey = useMemo(() => {
    const map = new Map<string, LocalDailyLog>();
    for (const log of logs) {
      map.set(makeCellKey(log.action_id, log.log_date), log);
    }
    return map;
  }, [logs]);

  const enqueuePlannedMutations = useCallback(
    (
      planned: readonly {
        action_id: string;
        log_date: string;
        availability_override: CellMutationInput['availability_override'];
        status: CellMutationInput['status'];
        percent_value: CellMutationInput['percent_value'];
        qadaa_resolved_at: CellMutationInput['qadaa_resolved_at'];
      }[],
      holdMs: number = DEFAULT_PROVIDER_HOLD_MS,
      showUndoToast: boolean = false,
    ): Promise<EnqueueResult> => {
      const actionsById = new Map(actions.map((a) => [a.id, a]));
      const inputs: CellMutationInput[] = [];
      for (const p of planned) {
        const action = actionsById.get(p.action_id);
        if (!action) continue;
        inputs.push({
          action,
          logDate: p.log_date,
          availability_override: p.availability_override,
          status: p.status,
          percent_value: p.percent_value,
          qadaa_resolved_at: p.qadaa_resolved_at,
        });
      }
      return enqueueAndSchedule(inputs, holdMs, showUndoToast);
    },
    [actions, enqueueAndSchedule],
  );

  const logBulkMosqueDone = useCallback(
    async (periodId: string, logDate: string): Promise<EnqueueResult> => {
      const planned = planMosqueDone({
        periodId,
        logDate,
        actions,
        periods,
        logsByKey,
      });
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const logBulkPeriodDone = useCallback(
    async (
      periodId: string,
      logDate: string,
      options?: {
        includeBoundActions?: boolean;
        effectiveBoundPeriodByActionId?: ReadonlyMap<string, string | null>;
        windowLookup?: ReadonlyMap<string, ResolvedPeriodWindow>;
      },
    ): Promise<EnqueueResult> => {
      const planned = planPeriodDone({
        periodId,
        logDate,
        actions,
        periods,
        logsByKey,
        includeBoundActions: options?.includeBoundActions ?? false,
        effectiveBoundPeriodByActionId: options?.effectiveBoundPeriodByActionId,
        excludeMultiBoundFromBulkDone:
          settings?.exclude_multi_bound_from_bulk_done ?? false,
        windowLookup: options?.windowLookup,
      });
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [
      actions,
      enqueuePlannedMutations,
      logsByKey,
      periods,
      settings?.exclude_multi_bound_from_bulk_done,
    ],
  );

  const logBulkNormalDay = useCallback(
    async (logDate: string): Promise<EnqueueResult> => {
      const planned = planNormalDay({
        logDate,
        actions,
        periods,
        logsByKey,
      });
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const logBulkDeferToQadaa = useCallback(
    async (
      logDate: string | readonly string[],
      options?: { nowMs?: number },
    ): Promise<EnqueueResult> => {
      if (!settings) {
        return { batchId: null, items: [], logs: [], durationMs: 0 };
      }
      const dates = Array.isArray(logDate) ? logDate : [logDate];
      const now = options?.nowMs ?? Date.now();
      const planned = dates.flatMap((d) =>
        planDeferToQadaa({
          logDate: d,
          actions,
          periods,
          settings,
          logsByKey,
          now,
        }),
      );
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods, settings],
  );

  const logBulkExcuseDay = useCallback(
    async (
      logDate: string | readonly string[],
      options?: { onlyUnlogged?: boolean; includeMissed?: boolean },
    ): Promise<EnqueueResult> => {
      const dates = Array.isArray(logDate) ? logDate : [logDate];
      const planned = dates.flatMap((d) =>
        planExcuseDay({
          logDate: d,
          actions,
          periods,
          logsByKey,
          onlyUnlogged: options?.onlyUnlogged ?? true,
          includeMissed: options?.includeMissed ?? false,
        }),
      );
      return enqueuePlannedMutations(planned, DEFAULT_UNDO_HOLD_MS, true);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const undoMutation = useCallback(
    async (mutationId: string): Promise<UndoResult> => {
      const res = await engine.undoMutation(mutationId);
      if (lastUndoTargetRef.current?.mutationId === mutationId) {
        lastUndoTargetRef.current = null;
      }
      setActiveUndoToast((prev) =>
        prev?.mutationId === mutationId ? null : prev,
      );
      await syncStateFromIdb();
      return res;
    },
    [engine, syncStateFromIdb],
  );

  const undoBatch = useCallback(
    async (batchId: string): Promise<UndoResult> => {
      const res = await engine.undoBatch(batchId);
      if (lastUndoTargetRef.current?.batchId === batchId) {
        lastUndoTargetRef.current = null;
      }
      setActiveUndoToast((prev) => (prev?.batchId === batchId ? null : prev));
      await syncStateFromIdb();
      return res;
    },
    [engine, syncStateFromIdb],
  );

  const undoLastAction = useCallback(async (): Promise<UndoResult> => {
    const target = lastUndoTargetRef.current;
    if (!target || Date.now() > target.expiresAt) {
      lastUndoTargetRef.current = null;
      return { undoneCount: 0, cellKeys: [] };
    }
    lastUndoTargetRef.current = null;

    let res: UndoResult = { undoneCount: 0, cellKeys: [] };
    if (target.kind === 'batch' && target.batchId) {
      res = await undoBatch(target.batchId);
    } else if (target.mutationId) {
      res = await undoMutation(target.mutationId);
    }

    const undoneKeySet = new Set(res.cellKeys);
    const remainingSnapshots = target.priorSnapshots.filter(
      ({ action, logDate }) => !undoneKeySet.has(makeCellKey(action.id, logDate)),
    );

    if (remainingSnapshots.length === 0) {
      return res;
    }

    // Outbox item(s) already started/finished syncing (holdMs = 0); restore exact prior cell states immediately.
    const restoreInputs: CellMutationInput[] = remainingSnapshots.map(
      ({ action, logDate, priorLog }) => ({
        action,
        logDate,
        availability_override: priorLog?.availability_override ?? null,
        status: priorLog?.status ?? null,
        percent_value: priorLog?.percent_value ?? null,
        qadaa_resolved_at: priorLog?.qadaa_resolved_at ?? null,
        qadaa_dismissed_at: priorLog?.qadaa_dismissed_at ?? null,
        clientTargetVersionId: priorLog?.target_version_id ?? null,
        note: priorLog?.note ?? null,
        note_updated_at: priorLog?.note_updated_at ?? null,
      }),
    );

    const restoreRes = await engine.enqueueCellMutations(restoreInputs, {
      targetVersions,
      holdMs: 0,
    });
    await syncStateFromIdb();
    if (restoreRes.items.length > 0) {
      void flushOutbox();
    }
    const combinedKeys = [
      ...res.cellKeys,
      ...restoreRes.items.map((item) => item.cell_key),
    ];
    return {
      undoneCount: res.undoneCount + restoreRes.items.length,
      cellKeys: combinedKeys,
    };
  }, [engine, flushOutbox, syncStateFromIdb, targetVersions, undoBatch, undoMutation]);

  const getLastUndoCreatedAt = useCallback((): number | null => {
    const target = lastUndoTargetRef.current;
    if (!target || Date.now() > target.expiresAt) {
      return null;
    }
    return target.createdAt;
  }, []);

  const dismissUndoToast = useCallback(() => {
    setActiveUndoToast(null);
  }, []);

  const fetchLogsRange = useCallback(
    async (from: string, to: string): Promise<DailyLog[]> => {
      const epoch = sessionEpochRef.current;
      const rows = await engine.fetchAndCacheLogsRange(from, to);
      if (epoch !== sessionEpochRef.current) {
        return [];
      }
      await syncStateFromIdb();
      return rows;
    },
    [engine, syncStateFromIdb],
  );

  const retryAttentionItem = useCallback(
    async (mutationId: string): Promise<boolean> => {
      const ok = await engine.retryAttentionItem(mutationId);
      await syncStateFromIdb();
      if (ok && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        void flushOutbox();
      }
      return ok;
    },
    [engine, flushOutbox, syncStateFromIdb],
  );

  const discardAttentionItem = useCallback(
    async (mutationId: string): Promise<boolean> => {
      const ok = await engine.discardAttentionItem(mutationId);
      await syncStateFromIdb();
      return ok;
    },
    [engine, syncStateFromIdb],
  );

  const exportAndDiscardAttentionItem = useCallback(
    async (mutationId: string) => {
      const res = await engine.exportAndDiscardAttentionItem(mutationId);
      await syncStateFromIdb();
      return res;
    },
    [engine, syncStateFromIdb],
  );

  const buildOfflineExport = useCallback(
    () => engine.buildOfflineEmergencyExport(),
    [engine],
  );

  const drainBeforeCrud = useCallback(async () => {
    const res = await engine.drainBeforeCrud();
    await syncStateFromIdb();
    lastUndoTargetRef.current = null;
    setActiveUndoToast(null);
    if (res.reason === 'auth_required') {
      setEpochMismatch(null);
      setAuthStatus('locked');
    } else if (res.reason === 'user_mismatch') {
      void refreshBootstrap({ full: true });
    } else if (res.reason === 'workspace_epoch_mismatch' && mountedRef.current) {
      setEpochMismatch({
        serverWorkspaceEpoch: res.serverWorkspaceEpoch ?? 1,
      });
    }
    return res;
  }, [engine, refreshBootstrap, syncStateFromIdb]);

  const executeOnlineCrud = useCallback(
    async <T = unknown>(
      url: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body?: Record<string, unknown>,
      options: {
        skipDrain?: boolean;
        skipRefresh?: boolean;
        onSuccessBeforeRefresh?: (data: T) => Promise<void>;
      } = {},
    ): Promise<CrudResponse<T>> => {
      if (schemaPendingCountRef.current > 0) {
        await schemaQueueRef.current;
      }
      if (!options.skipDrain) {
        const drainResult = await drainBeforeCrud();
        if (!drainResult.ok) {
          return {
            ok: false,
            errorCode:
              drainResult.reason === 'auth_required'
                ? 'AUTH_REQUIRED'
                : drainResult.reason === 'user_mismatch'
                  ? 'USER_MISMATCH'
                  : drainResult.reason === 'workspace_epoch_mismatch'
                    ? 'WORKSPACE_EPOCH_MISMATCH'
                    : 'DRAIN_BLOCKED',
            errorMessage:
              drainResult.reason === 'offline'
                ? 'Offline: connect to internet before editing settings or targets.'
                : drainResult.reason === 'auth_required'
                  ? 'Sign in required to sync pending edits.'
                  : drainResult.reason === 'user_mismatch'
                    ? 'Active session switched to another account. Reloading...'
                    : drainResult.reason === 'workspace_epoch_mismatch'
                      ? 'تم تحديث الجدول أو تصفيره من جهاز آخر — يرجى حل تعارض المزامنة أولاً.'
                      : 'Pending edits could not finish syncing yet.',
            drainResult,
          };
        }
      }

      const netStart = performance.now();
      try {
        const headers: Record<string, string> = {
          'X-Requested-With': 'fetch',
        };
        if (body !== undefined) {
          headers['Content-Type'] = 'application/json';
        }
        const res = await fetchWithTimeout(url, {
          method,
          headers,
          credentials: 'same-origin',
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const netMs = performance.now() - netStart;
        const timing = parseServerTimingHeader(res.headers.get('server-timing'));
        const reqId = res.headers.get('x-request-id') ?? undefined;

        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          setEpochMismatch(null);
          setAuthStatus('locked');
          const err = await parseApiError(res);
          recordDebugEvent({
            level: 'warn',
            kind: 'api',
            name: `${method} ${url}`,
            status: 401,
            netMs,
            ...timing,
            reqId,
            detail: `${err.code}: ${err.message}`,
          });
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }

        if (!res.ok) {
          const err = await parseApiError(res);
          recordDebugEvent({
            level: res.status >= 500 ? 'error' : 'warn',
            kind: 'api',
            name: `${method} ${url}`,
            status: res.status,
            netMs,
            ...timing,
            reqId,
            detail: `${err.code}: ${err.message}`,
          });
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }

        const data = (await res.json()) as T;
        recordDebugEvent({
          level: netMs > 1800 ? 'warn' : 'info',
          kind: 'api',
          name: `${method} ${url}`,
          status: res.status,
          netMs,
          ...timing,
          reqId,
        });
        if (options.onSuccessBeforeRefresh) {
          await options.onSuccessBeforeRefresh(data);
        }
        if (!options.skipRefresh) {
          await refreshBootstrap({ full: true });
        }
        return { ok: true, data };
      } catch (err) {
        const netMs = performance.now() - netStart;
        recordDebugEvent({
          level: 'error',
          kind: 'api',
          name: `${method} ${url}`,
          netMs,
          detail: err instanceof Error ? err.message : 'Network request failed.',
        });
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [drainBeforeCrud, engine, refreshBootstrap],
  );

  const login = useCallback(
    async (
      username: string,
      password: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const res = await fetchWithTimeout('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ username, password }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        if (inFlightBootstrapRef.current) {
          await inFlightBootstrapRef.current.catch(() => {});
        }
        const existingState = await engine.readHydrationState();
        const switchingAccount =
          existingState.currentUser !== null &&
          existingState.currentUser.id !== data.user.id;
        const hasStaleUnattributed =
          existingState.currentUser === null &&
          (existingState.settings !== null ||
            existingState.logs.length > 0 ||
            existingState.outbox.length > 0);

        if (switchingAccount || hasStaleUnattributed) {
          clearDebugEvents();
          clearUiLocalStorageKeys();
          resetClientSessionState();
          await engine.wipeForAccountSwitch({
            nextUser: data.user,
            reason: switchingAccount ? 'user_switched' : 'login',
          });
        } else {
          await engine.setCurrentUser(data.user, { broadcast: true });
        }

        if (mountedRef.current) {
          setCurrentUser(data.user);
          setEpochMismatch(null);
          setAuthStatus('unlocked');
        }
        await refreshBootstrap({ full: true });
        await flushOutbox();
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      engine,
      flushOutbox,
      refreshBootstrap,
      resetClientSessionState,
      resetOptimisticSchemaQueueState,
    ],
  );

  const register = useCallback(
    async (
      username: string,
      password: string,
      inviteCode: string,
      displayName?: string | null,
    ): Promise<
      CrudResponse<{ ok: true; user: AuthUser; recovery_codes?: string[] }>
    > => {
      try {
        const trimmedDisplayName =
          typeof displayName === 'string' && displayName.trim().length > 0
            ? displayName.trim()
            : null;
        const res = await fetchWithTimeout('/api/auth/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            username,
            password,
            invite_code: inviteCode,
            ...(trimmedDisplayName ? { display_name: trimmedDisplayName } : {}),
          }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as {
          ok: true;
          user: AuthUser;
          recovery_codes?: string[];
        };
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        if (inFlightBootstrapRef.current) {
          await inFlightBootstrapRef.current.catch(() => {});
        }
        clearDebugEvents();
        clearUiLocalStorageKeys();
        resetClientSessionState();
        await engine.wipeForAccountSwitch({
          nextUser: data.user,
          reason: 'login',
        });

        if (mountedRef.current) {
          setCurrentUser(data.user);
          setEpochMismatch(null);
          setAuthStatus('unlocked');
          if (
            Array.isArray(data.recovery_codes) &&
            data.recovery_codes.length > 0
          ) {
            setPendingRecoveryCodes(data.recovery_codes);
          }
        }
        await refreshBootstrap({ full: true });
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      engine,
      refreshBootstrap,
      resetClientSessionState,
      resetOptimisticSchemaQueueState,
    ],
  );

  const completeGoogleSignup = useCallback(
    async (payload: {
      username: string;
      display_name?: string | null;
      invite_code?: string;
    }): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const trimmedDisplay =
          typeof payload.display_name === 'string' &&
          payload.display_name.trim().length > 0
            ? payload.display_name.trim()
            : null;
        const res = await fetchWithTimeout('/api/auth/google/complete', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({
            username: payload.username,
            display_name: trimmedDisplay,
            invite_code: payload.invite_code ?? '',
          }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        if (inFlightBootstrapRef.current) {
          await inFlightBootstrapRef.current.catch(() => {});
        }
        clearDebugEvents();
        clearUiLocalStorageKeys();
        resetClientSessionState();
        await engine.wipeForAccountSwitch({
          nextUser: data.user,
          reason: 'login',
        });

        if (mountedRef.current) {
          setCurrentUser(data.user);
          setEpochMismatch(null);
          setAuthStatus('unlocked');
        }
        await refreshBootstrap({ full: true });
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      engine,
      refreshBootstrap,
      resetClientSessionState,
      resetOptimisticSchemaQueueState,
    ],
  );

  const resetPasswordWithToken = useCallback(
    async (payload: {
      username: string;
      token?: string;
      recovery_code?: string;
      new_password: string;
    }): Promise<
      CrudResponse<{ ok: true; user: AuthUser; remaining_codes?: number }>
    > => {
      try {
        const res = await fetchWithTimeout('/api/auth/reset-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as {
          ok: true;
          user: AuthUser;
          remaining_codes?: number;
        };
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        bootstrapAbortRef.current?.abort();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        if (inFlightBootstrapRef.current) {
          await inFlightBootstrapRef.current.catch(() => {});
        }
        const existingState = await engine.readHydrationState();
        const switchingAccount =
          existingState.currentUser !== null &&
          existingState.currentUser.id !== data.user.id;
        const hasStaleUnattributed =
          existingState.currentUser === null &&
          (existingState.settings !== null ||
            existingState.logs.length > 0 ||
            existingState.outbox.length > 0);

        if (switchingAccount || hasStaleUnattributed) {
          clearDebugEvents();
          clearUiLocalStorageKeys();
          resetClientSessionState();
          await engine.wipeForAccountSwitch({
            nextUser: data.user,
            reason: switchingAccount ? 'user_switched' : 'login',
          });
        } else {
          await engine.setCurrentUser(data.user, { broadcast: true });
        }

        if (mountedRef.current) {
          setCurrentUser(data.user);
          setEpochMismatch(null);
          setAuthStatus('unlocked');
        }
        await refreshBootstrap({ full: true });
        await flushOutbox();
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [
      engine,
      flushOutbox,
      refreshBootstrap,
      resetClientSessionState,
      resetOptimisticSchemaQueueState,
    ],
  );

  const updateProfile = useCallback(
    async (
      displayName: string | null,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const res = await fetchWithTimeout('/api/auth/profile', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({ display_name: displayName }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
            await engine.markAuthRequired('AUTH_REQUIRED');
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine],
  );

  const signOutAllDevices = useCallback(async (): Promise<
    CrudResponse<{ ok: true }>
  > => {
    try {
      const currentPushEndpoint = await getCurrentBrowserPushEndpoint();
      const res = await fetchWithTimeout('/api/auth/signout-all', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'fetch',
          ...(currentPushEndpoint ? { 'Content-Type': 'application/json' } : {}),
        },
        credentials: 'same-origin',
        ...(currentPushEndpoint
          ? {
              body: JSON.stringify({
                current_push_endpoint: currentPushEndpoint,
              }),
            }
          : {}),
      });
      if (!res.ok) {
        const err = await parseApiError(res);
        if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
          await engine.markAuthRequired('AUTH_REQUIRED');
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
        }
        return {
          ok: false,
          errorCode: err.code,
          errorMessage: err.message,
          errorDetails: err.details,
        };
      }
      const data = (await res.json()) as { ok: true; user?: AuthUser };
      if (data.user) {
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
      }
      return { ok: true, data: { ok: true } };
    } catch {
      return {
        ok: false,
        errorCode: 'NETWORK_ERROR',
        errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
      };
    }
  }, [engine]);

  const startGoogleLink = useCallback(
    async (
      currentPassword: string,
    ): Promise<CrudResponse<{ authorize_url: string }>> => {
      try {
        const res = await fetchWithTimeout('/api/auth/google/link-start', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({ current_password: currentPassword }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
            await engine.markAuthRequired('AUTH_REQUIRED');
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { authorize_url: string };
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine],
  );

  const unlinkGoogle = useCallback(
    async (
      currentPassword: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const res = await fetchWithTimeout('/api/auth/google/unlink', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify({ current_password: currentPassword }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (
            res.status === 401 &&
            (err.code === 'AUTH_REQUIRED' ||
              err.code === 'SESSION_REVOKED' ||
              err.code === 'ACCOUNT_SUSPENDED')
          ) {
            await engine.markAuthRequired(err.code);
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine],
  );

  const clearLocalOfflineData = useCallback(async (): Promise<void> => {
    clearBrowserAppBadge();
    setPendingRecoveryCodes(null);
    await engine.wipeForAccountSwitch({
      nextUser: null,
      pendingLogout: false,
      reason: 'logout',
    });
    clearDebugEvents();
    clearUiLocalStorageKeys();
    resetClientSessionState();
  }, [engine, resetClientSessionState]);

  const deleteOwnAccount = useCallback(
    async (payload: {
      current_password?: string;
      confirm_username?: string;
    }): Promise<CrudResponse<{ ok: true }>> => {
      try {
        const res = await fetchWithTimeout('/api/auth/account', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          if (
            res.status === 401 &&
            (err.code === 'AUTH_REQUIRED' ||
              err.code === 'SESSION_REVOKED' ||
              err.code === 'ACCOUNT_SUSPENDED')
          ) {
            await engine.markAuthRequired(err.code);
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        sessionEpochRef.current += 1;
        resetOptimisticSchemaQueueState();
        if (retryTimerRef.current) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        bootstrapAbortRef.current?.abort();
        if (inFlightBootstrapRef.current) {
          await inFlightBootstrapRef.current.catch(() => {});
        }
        clearBrowserAppBadge();
        await engine.wipeForAccountSwitch({
          nextUser: null,
          pendingLogout: false,
          reason: 'logout',
        });
        clearDebugEvents();
        clearUiLocalStorageKeys();
        resetClientSessionState();
        if (mountedRef.current) {
          setPendingRecoveryCodes(null);
          setCurrentUser(null);
          setEpochMismatch(null);
          setAuthStatus('locked');
        }
        return { ok: true, data: { ok: true } };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine, resetClientSessionState, resetOptimisticSchemaQueueState],
  );

  const changePassword = useCallback(
    async (
      currentPassword: string | null | undefined,
      newPassword: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const currentPushEndpoint = await getCurrentBrowserPushEndpoint();
        const body: Record<string, unknown> = {
          new_password: newPassword,
        };
        if (typeof currentPassword === 'string' && currentPassword.length > 0) {
          body.current_password = currentPassword;
        }
        if (currentPushEndpoint) {
          body.current_push_endpoint = currentPushEndpoint;
        }
        const res = await fetchWithTimeout('/api/auth/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          // Only lock session when the session itself is revoked/invalid, NOT on wrong current_password
          if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
            await engine.markAuthRequired('AUTH_REQUIRED');
            if (mountedRef.current) {
              setEpochMismatch(null);
              setAuthStatus('locked');
            }
          }
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            retryAfterSec: parseRetryAfterHeader(res),
          };
        }
        const data = (await res.json()) as { ok: true; user: AuthUser };
        await engine.setCurrentUser(data.user);
        if (mountedRef.current) {
          setCurrentUser(data.user);
        }
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine],
  );

  const initOnboarding = useCallback(
    (
      modeOrPayload: 'starter_pack' | 'blank' | InitOnboardingPayload,
      activeFrom?: string,
    ) => {
      const payload =
        typeof modeOrPayload === 'string'
          ? {
              mode: modeOrPayload,
              ...(activeFrom ? { active_from: activeFrom } : {}),
            }
          : modeOrPayload;
      return executeOnlineCrud(
        '/api/bootstrap/init',
        'POST',
        payload as unknown as Record<string, unknown>,
      );
    },
    [executeOnlineCrud],
  );

  const mergeTemplate = useCallback(
    (payload: MergeTemplatePayload) =>
      executeOnlineCrud(
        '/api/bootstrap/merge-template',
        'POST',
        payload as unknown as Record<string, unknown>,
      ),
    [executeOnlineCrud],
  );

  const resetWorkspace = useCallback(async (): Promise<CrudResponse> => {
    flushPausedRef.current += 1;
    try {
      const res = await fetchWithTimeout('/api/bootstrap/reset', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        credentials: 'same-origin',
        body: JSON.stringify({ confirm: 'RESET_WORKSPACE' }),
      });

      if (res.status === 401) {
        const err = await parseApiError(res);
        await engine.markAuthRequired('AUTH_REQUIRED');
        setEpochMismatch(null);
        setAuthStatus('locked');
        setHasAuthError(true);
        return {
          ok: false,
          errorCode: err.code,
          errorMessage: err.message,
          errorDetails: err.details,
        };
      }

      if (!res.ok) {
        const err = await parseApiError(res);
        return {
          ok: false,
          errorCode: err.code,
          errorMessage: err.message,
          errorDetails: err.details,
        };
      }

      const data = (await res.json()) as {
        ok: boolean;
        settings?: AppSettings;
      };

      sessionEpochRef.current += 1;
      resetOptimisticSchemaQueueState();
      bootstrapAbortRef.current?.abort();
      if (inFlightBootstrapRef.current) {
        await inFlightBootstrapRef.current.catch(() => false);
      }

      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      const prevState = await engine.readHydrationState();
      await engine.wipeForAccountSwitch({
        nextUser: prevState.currentUser,
      });
      if (typeof data?.settings?.workspace_epoch === 'number') {
        await setLocalWorkspaceEpoch(
          data.settings.workspace_epoch,
          engine.dbName,
        );
      }
      engine.emitWorkspaceResetBroadcast(data?.settings?.workspace_epoch ?? null);
      clearUiLocalStorageKeys();

      if (mountedRef.current) {
        setEpochMismatch(null);
        setPeriods([]);
        setActions([]);
        setTargetVersions([]);
        setLogs([]);
        setOutbox([]);
        lastUndoTargetRef.current = null;
        setActiveUndoToast(null);
      }

      await refreshBootstrap({ full: true });
      return { ok: true, data };
    } catch {
      return {
        ok: false,
        errorCode: 'NETWORK_ERROR',
        errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
      };
    } finally {
      flushPausedRef.current = Math.max(0, flushPausedRef.current - 1);
      if (
        flushPausedRef.current === 0 &&
        deferredFlushWhilePausedRef.current &&
        mountedRef.current
      ) {
        deferredFlushWhilePausedRef.current = false;
        void flushOutboxRef.current();
      }
    }
  }, [engine, refreshBootstrap, resetOptimisticSchemaQueueState]);

  const dismissSchemaSyncNotice = useCallback(() => {
    if (schemaNoticeTimerRef.current) {
      clearTimeout(schemaNoticeTimerRef.current);
      schemaNoticeTimerRef.current = null;
    }
    setSchemaSyncNotice(null);
  }, []);

  const showSchemaSyncError = useCallback((message: string) => {
    if (!mountedRef.current) return;
    if (schemaNoticeTimerRef.current) {
      clearTimeout(schemaNoticeTimerRef.current);
    }
    setSchemaSyncNotice({ text: message, isError: true });
    schemaNoticeTimerRef.current = setTimeout(() => {
      if (mountedRef.current) {
        setSchemaSyncNotice(null);
      }
      schemaNoticeTimerRef.current = null;
    }, 6500);
  }, []);

  const applyActionPatchLocally = useCallback(
    (
      action: Action,
      patch: Record<string, unknown>,
      currentPeriods: readonly Period[],
      effectiveToday: string,
    ): Action => {
      const nextPeriodId =
        typeof patch.period_id === 'string' ? patch.period_id : action.period_id;
      const targetPeriod = currentPeriods.find((p) => p.id === nextPeriodId);
      const isTargetTimeBound = targetPeriod?.side === 'TIME_BOUND';

      const hasBoundPatch =
        patch.bound_time_period_ids !== undefined ||
        patch.bound_time_period_id !== undefined;
      let nextBoundIds = getActionBoundPeriodIds(action);
      if (hasBoundPatch) {
        if (Array.isArray(patch.bound_time_period_ids)) {
          nextBoundIds = Array.from(
            new Set(
              patch.bound_time_period_ids.filter(
                (id): id is string => typeof id === 'string' && id.length > 0,
              ),
            ),
          );
        } else if (typeof patch.bound_time_period_id === 'string') {
          nextBoundIds = [patch.bound_time_period_id];
        } else {
          nextBoundIds = [];
        }
      }
      if (isTargetTimeBound) {
        nextBoundIds = [];
      }

      let nextDisabledDays = action.default_disabled_days;
      let nextSchedule = action.disabled_days_schedule ?? [];
      if (Array.isArray(patch.disabled_days_schedule)) {
        nextSchedule = patch.disabled_days_schedule as NonNullable<
          Action['disabled_days_schedule']
        >;
        const latest = nextSchedule[nextSchedule.length - 1];
        if (Array.isArray(patch.default_disabled_days)) {
          nextDisabledDays = normalizeDisabledDaysList(
            patch.default_disabled_days as number[],
          );
        } else if (latest) {
          nextDisabledDays = normalizeDisabledDaysList(latest.disabled_days);
        }
      } else if (Array.isArray(patch.default_disabled_days)) {
        const effFrom =
          typeof patch.disabled_days_effective_from === 'string'
            ? patch.disabled_days_effective_from
            : undefined;
        const fromStart =
          typeof patch.apply_disabled_days_from_start === 'boolean'
            ? patch.apply_disabled_days_from_start
            : undefined;
        const hasExistingSchedule =
          Array.isArray(action.disabled_days_schedule) &&
          action.disabled_days_schedule.length > 0;
        if (
          effFrom !== undefined ||
          fromStart !== undefined ||
          hasExistingSchedule
        ) {
          const computed = applyDisabledDaysScheduleUpdate({
            currentDefaultDisabledDays: action.default_disabled_days,
            currentSchedule: action.disabled_days_schedule,
            nextDisabledDays: patch.default_disabled_days as number[],
            effectiveFrom: effFrom ?? effectiveToday,
            applyFromStart: Boolean(fromStart),
          });
          nextDisabledDays = computed.default_disabled_days;
          nextSchedule = computed.disabled_days_schedule;
        } else {
          nextDisabledDays = normalizeDisabledDaysList(
            patch.default_disabled_days as number[],
          );
        }
      }

      return {
        ...action,
        ...(typeof patch.title === 'string' ? { title: patch.title.trim() } : {}),
        ...(typeof patch.sort_order === 'number'
          ? { sort_order: patch.sort_order }
          : {}),
        ...(typeof patch.is_mosque_action === 'boolean'
          ? { is_mosque_action: patch.is_mosque_action }
          : {}),
        ...(typeof patch.is_qadaa_eligible === 'boolean'
          ? { is_qadaa_eligible: patch.is_qadaa_eligible }
          : {}),
        ...(typeof patch.supports_percentage === 'boolean'
          ? { supports_percentage: patch.supports_percentage }
          : {}),
        ...(typeof patch.include_in_normal_day_preset === 'boolean'
          ? { include_in_normal_day_preset: patch.include_in_normal_day_preset }
          : {}),
        ...(typeof patch.analytics_role === 'string'
          ? { analytics_role: patch.analytics_role as Action['analytics_role'] }
          : {}),
        ...(patch.archived_at !== undefined
          ? { archived_at: (patch.archived_at as string | null) ?? null }
          : {}),
        period_id: nextPeriodId,
        bound_time_period_id: nextBoundIds[0] ?? null,
        bound_time_period_ids: nextBoundIds,
        default_disabled_days: nextDisabledDays,
        disabled_days_schedule: nextSchedule,
      };
    },
    [],
  );

  const enqueueOptimisticSchemaTask = useCallback(
    (params: {
      applyOptimistic: () => void;
      runServer: (signal: AbortSignal) => Promise<CrudResponse>;
      failureLabel: string;
      timeoutMs?: number;
    }): Promise<CrudResponse> => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return Promise.resolve({
          ok: false,
          errorCode: 'OFFLINE',
          errorMessage: 'تعديل الإعدادات يتطلب اتصالاً بالإنترنت.',
        });
      }

      const epoch = sessionEpochRef.current;
      params.applyOptimistic();

      schemaPendingCountRef.current += 1;
      if (mountedRef.current) {
        setSchemaPendingCount(schemaPendingCountRef.current);
      }

      const runQueued = async () => {
        let shouldRollback = false;
        let errorMsg = params.failureLabel;

        try {
          if (epoch !== sessionEpochRef.current) return;
          const controller = new AbortController();
          const timeoutBudget = params.timeoutMs ?? SCHEMA_OPTIMISTIC_TIMEOUT_MS;
          const timer =
            timeoutBudget > 0
              ? setTimeout(() => {
                  controller.abort();
                }, timeoutBudget)
              : null;

          let res: CrudResponse;
          try {
            res = await params.runServer(controller.signal);
          } finally {
            if (timer) clearTimeout(timer);
          }

          if (epoch !== sessionEpochRef.current) return;
          if (!res.ok) {
            shouldRollback = true;
            if (res.errorCode === 'TIMEOUT') {
              errorMsg = `${params.failureLabel} — انتهت مهلة الاتصال، تمت استعادة الحالة الحقيقية من الخادم.`;
            } else if (res.errorMessage) {
              errorMsg = `${params.failureLabel}: ${res.errorMessage}`;
            }
          } else {
            schemaNeedsBootstrapSyncRef.current = true;
          }
        } catch (err) {
          if (epoch !== sessionEpochRef.current) return;
          shouldRollback = true;
          if (err instanceof Error && err.name === 'AbortError') {
            errorMsg = `${params.failureLabel} — استغرق الخادم وقتاً طويلاً، تمت استعادة الحالة الحقيقية.`;
          }
        } finally {
          if (epoch !== sessionEpochRef.current) return;

          if (shouldRollback) {
            schemaRollbackNeededRef.current = true;
            showSchemaSyncError(errorMsg);
          }

          schemaPendingCountRef.current = Math.max(
            0,
            schemaPendingCountRef.current - 1,
          );
          if (mountedRef.current) {
            setSchemaPendingCount(schemaPendingCountRef.current);
          }

          if (schemaPendingCountRef.current === 0) {
            if (schemaRollbackNeededRef.current) {
              schemaRollbackNeededRef.current = false;
              schemaNeedsBootstrapSyncRef.current = false;
              schemaPostSyncInFlightRef.current = true;
              try {
                const ok = await refreshBootstrap({ full: true });
                if (!ok && epoch === sessionEpochRef.current) {
                  await syncStateFromIdb({ allowDuringPostSync: true });
                }
              } finally {
                if (epoch === sessionEpochRef.current) {
                  schemaPostSyncInFlightRef.current = false;
                }
              }
            } else if (schemaNeedsBootstrapSyncRef.current) {
              schemaNeedsBootstrapSyncRef.current = false;
              schemaPostSyncInFlightRef.current = true;
              try {
                await refreshBootstrap({ full: true });
              } finally {
                if (epoch === sessionEpochRef.current) {
                  schemaPostSyncInFlightRef.current = false;
                }
              }
            }
          }
        }
      };

      schemaQueueRef.current = schemaQueueRef.current
        .then(runQueued)
        .catch(() => {});

      return Promise.resolve({ ok: true });
    },
    [refreshBootstrap, showSchemaSyncError, syncStateFromIdb],
  );

  const fetchSchemaJson = useCallback(
    async <T = unknown>(
      url: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body: Record<string, unknown> | undefined,
      signal: AbortSignal,
    ): Promise<CrudResponse<T>> => {
      const headers: Record<string, string> = {
        'X-Requested-With': 'fetch',
      };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
      }
      const netStart = performance.now();
      try {
        const res = await fetchWithTimeout(url, {
          method,
          headers,
          credentials: 'same-origin',
          keepalive: true,
          signal,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const netMs = performance.now() - netStart;
        const timing = parseServerTimingHeader(res.headers.get('server-timing'));
        const reqId = res.headers.get('x-request-id') ?? undefined;

        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          setEpochMismatch(null);
          setAuthStatus('locked');
          const err = await parseApiError(res);
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }

        if (!res.ok) {
          const err = await parseApiError(res);
          recordDebugEvent({
            level: res.status >= 500 ? 'error' : 'warn',
            kind: 'api',
            name: `${method} ${url}`,
            status: res.status,
            netMs,
            ...timing,
            reqId,
            detail: `${err.code}: ${err.message}`,
          });
          return {
            ok: false,
            errorCode: err.code,
            errorMessage: err.message,
            errorDetails: err.details,
          };
        }

        const data = (await res.json()) as T;
        recordDebugEvent({
          level: netMs > 1800 ? 'warn' : 'info',
          kind: 'api',
          name: `${method} ${url}`,
          status: res.status,
          netMs,
          ...timing,
          reqId,
        });
        return { ok: true, data };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return {
            ok: false,
            errorCode: 'TIMEOUT',
            errorMessage: 'Request timed out.',
          };
        }
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'تعذر الاتصال بالخادم — تحقق من اتصالك بالإنترنت.',
        };
      }
    },
    [engine],
  );

  const updateSettings = useCallback(
    (patch: Record<string, unknown>, options?: { optimistic?: boolean }) => {
      // Drain outbox & serialize server-side for secrets OR rollover/location/prayer changes (REL-P2-03)
      const requiresStrictDrain =
        'ntfy_topic_url' in patch ||
        'ntfy_access_token' in patch ||
        'rollover_mode' in patch ||
        'iana_timezone' in patch ||
        'latitude' in patch ||
        'longitude' in patch ||
        'calc_method' in patch ||
        'asr_madhhab' in patch ||
        'prayer_offsets' in patch;
      const shouldOptimistic = options?.optimistic ?? !requiresStrictDrain;
      if (!shouldOptimistic) {
        return executeOnlineCrud('/api/settings', 'PATCH', patch);
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setSettings((prev) =>
            prev ? ({ ...prev, ...(patch as Partial<AppSettings>) } as AppSettings) : prev,
          );
        },
        runServer: (signal) =>
          fetchSchemaJson('/api/settings', 'PATCH', patch, signal),
        failureLabel: 'تعذر حفظ التفضيلات',
      });
    },
    [enqueueOptimisticSchemaTask, executeOnlineCrud, fetchSchemaJson],
  );

  const testNtfy = useCallback(
    () => executeOnlineCrud('/api/settings/test-ntfy', 'POST', {}),
    [executeOnlineCrud],
  );

  const revealNtfyTopicUrl = useCallback(
    () =>
      executeOnlineCrud<{ url: string; source: 'db' }>(
        '/api/settings/ntfy-reveal',
        'POST',
        undefined,
        { skipDrain: true, skipRefresh: true },
      ),
    [executeOnlineCrud],
  );

  const createPeriod = useCallback(
    (input: Record<string, unknown>) =>
      executeOnlineCrud('/api/periods', 'POST', input),
    [executeOnlineCrud],
  );

  const updatePeriod = useCallback(
    (
      id: string,
      patch: Record<string, unknown>,
      options?: { skipRefresh?: boolean; optimistic?: boolean },
    ) => {
      const shouldOptimistic = options?.optimistic ?? true;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/periods/${encodeURIComponent(id)}`,
          'PATCH',
          patch,
          options,
        );
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setPeriods((prev) =>
            prev.map((p) =>
              p.id === id ? ({ ...p, ...(patch as Partial<Period>) } as Period) : p,
            ),
          );
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/periods/${encodeURIComponent(id)}`,
            'PATCH',
            patch,
            signal,
          ),
        failureLabel: 'تعذر حفظ تعديل الفترة',
      });
    },
    [enqueueOptimisticSchemaTask, executeOnlineCrud, fetchSchemaJson],
  );

  const deletePeriod = useCallback(
    (id: string, options?: { force?: boolean }) =>
      executeOnlineCrud<{ ok: true; workspace_epoch?: number }>(
        `/api/periods/${encodeURIComponent(id)}${options?.force ? '?force=true' : ''}`,
        'DELETE',
        options?.force ? { force: true } : undefined,
        {
          onSuccessBeforeRefresh: async (data) => {
            if (typeof data?.workspace_epoch === 'number') {
              await setLocalWorkspaceEpoch(data.workspace_epoch, engine.dbName);
              if (mountedRef.current) {
                setEpochMismatch(null);
              }
            }
          },
        },
      ),
    [engine.dbName, executeOnlineCrud],
  );

  const createAction = useCallback(
    (input: Record<string, unknown>) =>
      executeOnlineCrud('/api/actions', 'POST', input),
    [executeOnlineCrud],
  );

  const updateAction = useCallback(
    (
      id: string,
      patch: Record<string, unknown>,
      options?: { optimistic?: boolean },
    ) => {
      // Schema-validity-critical mutations must drain pending outbox first (REL-P2-03)
      const isSchemaCritical =
        'archived_at' in patch ||
        'supports_percentage' in patch ||
        'is_qadaa_eligible' in patch ||
        'active_from' in patch;
      const shouldOptimistic = options?.optimistic ?? !isSchemaCritical;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/actions/${encodeURIComponent(id)}`,
          'PATCH',
          patch,
        );
      }
      const effectiveToday = settings
        ? resolveIslamicDate(Date.now(), settings)
        : new Date().toISOString().slice(0, 10);
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setActions((prev) =>
            prev.map((a) =>
              a.id === id
                ? applyActionPatchLocally(a, patch, periods, effectiveToday)
                : a,
            ),
          );
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/actions/${encodeURIComponent(id)}`,
            'PATCH',
            patch,
            signal,
          ),
        failureLabel: 'تعذر حفظ تعديل العمل',
      });
    },
    [
      applyActionPatchLocally,
      enqueueOptimisticSchemaTask,
      executeOnlineCrud,
      fetchSchemaJson,
      periods,
      settings,
    ],
  );

  const batchUpdateActions = useCallback(
    (
      updates: ReadonlyArray<{ id: string; patch: Record<string, unknown> }>,
    ): Promise<CrudResponse> => {
      if (updates.length === 0) return Promise.resolve({ ok: true });
      const effectiveToday = settings
        ? resolveIslamicDate(Date.now(), settings)
        : new Date().toISOString().slice(0, 10);
      const updatesById = new Map(updates.map((u) => [u.id, u.patch]));
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setActions((prev) =>
            prev.map((a) => {
              const p = updatesById.get(a.id);
              return p
                ? applyActionPatchLocally(a, p, periods, effectiveToday)
                : a;
            }),
          );
        },
        timeoutMs: 0,
        runServer: async () => {
          const CHUNK_SIZE = 3;
          for (let i = 0; i < updates.length; i += CHUNK_SIZE) {
            const chunk = updates.slice(i, i + CHUNK_SIZE);
            const results = await Promise.all(
              chunk.map(async (item) => {
                const itemController = new AbortController();
                const itemTimer = setTimeout(() => {
                  itemController.abort();
                }, SCHEMA_OPTIMISTIC_TIMEOUT_MS);
                try {
                  return await fetchSchemaJson(
                    `/api/actions/${encodeURIComponent(item.id)}`,
                    'PATCH',
                    item.patch,
                    itemController.signal,
                  );
                } finally {
                  clearTimeout(itemTimer);
                }
              }),
            );
            const firstFailure = results.find((r) => !r.ok);
            if (firstFailure) return firstFailure;
          }
          return { ok: true };
        },
        failureLabel: 'تعذر حفظ بعض تعديلات الأعمال',
      });
    },
    [
      applyActionPatchLocally,
      enqueueOptimisticSchemaTask,
      fetchSchemaJson,
      periods,
      settings,
    ],
  );

  const deleteAction = useCallback(
    (id: string, options?: { force?: boolean }) =>
      executeOnlineCrud<{ ok: true; workspace_epoch?: number }>(
        `/api/actions/${encodeURIComponent(id)}${options?.force ? '?force=true' : ''}`,
        'DELETE',
        options?.force ? { force: true } : undefined,
        {
          onSuccessBeforeRefresh: async (data) => {
            if (typeof data?.workspace_epoch === 'number') {
              await setLocalWorkspaceEpoch(data.workspace_epoch, engine.dbName);
              if (mountedRef.current) {
                setEpochMismatch(null);
              }
            }
          },
        },
      ),
    [engine.dbName, executeOnlineCrud],
  );

  const createTargetVersion = useCallback(
    (input: Record<string, unknown>, options?: { optimistic?: boolean }) => {
      // Target version mutations are schema-critical: default to executeOnlineCrud (REL-P2-03)
      const shouldOptimistic = options?.optimistic ?? false;
      if (!shouldOptimistic) {
        return executeOnlineCrud('/api/target-versions', 'POST', input);
      }
      const optimisticId =
        typeof input.id === 'string' ? input.id : crypto.randomUUID();
      const payload = { ...input, id: optimisticId };
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          const nextVer: TargetVersion = {
            id: optimisticId,
            action_id: String(input.action_id),
            effective_from: String(input.effective_from),
            target_label: String(input.target_label),
            target_value:
              typeof input.target_value === 'number' ? input.target_value : null,
            target_unit:
              typeof input.target_unit === 'string' ? input.target_unit : null,
            direction: (input.direction as TargetVersion['direction']) ?? 'level_up',
          };
          setTargetVersions((prev) => [
            ...prev.filter(
              (v) =>
                !(
                  v.action_id === nextVer.action_id &&
                  v.effective_from === nextVer.effective_from
                ),
            ),
            nextVer,
          ]);
        },
        runServer: (signal) =>
          fetchSchemaJson('/api/target-versions', 'POST', payload, signal),
        failureLabel: 'تعذر حفظ نسخة الهدف',
      });
    },
    [enqueueOptimisticSchemaTask, executeOnlineCrud, fetchSchemaJson],
  );

  const updateTargetVersion = useCallback(
    (
      id: string,
      patch: Record<string, unknown>,
      options?: { optimistic?: boolean },
    ) => {
      const shouldOptimistic = options?.optimistic ?? true;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/target-versions/${encodeURIComponent(id)}`,
          'PATCH',
          patch,
        );
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setTargetVersions((prev) =>
            prev.map((v) =>
              v.id === id
                ? ({ ...v, ...(patch as Partial<TargetVersion>) } as TargetVersion)
                : v,
            ),
          );
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/target-versions/${encodeURIComponent(id)}`,
            'PATCH',
            patch,
            signal,
          ),
        failureLabel: 'تعذر تحديث نسخة الهدف',
      });
    },
    [enqueueOptimisticSchemaTask, executeOnlineCrud, fetchSchemaJson],
  );

  const deleteTargetVersion = useCallback(
    (id: string, options?: { optimistic?: boolean }) => {
      // Target version deletions are schema-critical: default to executeOnlineCrud (REL-P2-03)
      const shouldOptimistic = options?.optimistic ?? false;
      if (!shouldOptimistic) {
        return executeOnlineCrud(
          `/api/target-versions/${encodeURIComponent(id)}`,
          'DELETE',
          {},
        );
      }
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          setTargetVersions((prev) => prev.filter((v) => v.id !== id));
        },
        runServer: (signal) =>
          fetchSchemaJson(
            `/api/target-versions/${encodeURIComponent(id)}`,
            'DELETE',
            {},
            signal,
          ),
        failureLabel: 'تعذر حذف نسخة الهدف',
      });
    },
    [enqueueOptimisticSchemaTask, executeOnlineCrud, fetchSchemaJson],
  );

  const reorderSchema = useCallback(
    (input: Record<string, unknown>, options?: { optimistic?: boolean }) => {
      const shouldOptimistic = options?.optimistic ?? true;
      if (!shouldOptimistic) {
        return executeOnlineCrud('/api/schema/reorder', 'POST', input);
      }
      const target = input.target;
      const items = Array.isArray(input.items)
        ? (input.items as Array<{
            id: string;
            sort_order: number;
            period_id?: string;
          }>)
        : [];
      return enqueueOptimisticSchemaTask({
        applyOptimistic: () => {
          const itemMap = new Map(items.map((it) => [it.id, it]));
          if (target === 'periods') {
            setPeriods((prev) =>
              prev.map((p) => {
                const upd = itemMap.get(p.id);
                return upd ? { ...p, sort_order: upd.sort_order } : p;
              }),
            );
          } else if (target === 'actions') {
            const periodSideById = new Map(periods.map((p) => [p.id, p.side]));
            setActions((prev) =>
              prev.map((a) => {
                const upd = itemMap.get(a.id);
                if (!upd) return a;
                const nextPeriodId = upd.period_id ?? a.period_id;
                const movedToTimeBound =
                  upd.period_id !== undefined &&
                  periodSideById.get(upd.period_id) === 'TIME_BOUND';
                return {
                  ...a,
                  sort_order: upd.sort_order,
                  period_id: nextPeriodId,
                  ...(movedToTimeBound
                    ? { bound_time_period_id: null, bound_time_period_ids: [] }
                    : {}),
                };
              }),
            );
          }
        },
        runServer: (signal) =>
          fetchSchemaJson('/api/schema/reorder', 'POST', input, signal),
        failureLabel: 'تعذر حفظ الترتيب الجديد',
      });
    },
    [enqueueOptimisticSchemaTask, executeOnlineCrud, fetchSchemaJson, periods],
  );

  const importBackupChunk = useCallback(
    async (
      payload: Record<string, unknown>,
      options?: { bumpWorkspaceEpoch?: boolean; skipRefresh?: boolean },
    ): Promise<
      CrudResponse<{
        ok: true;
        remap_mode?: string;
        target_id_remap?: Record<string, string>;
        workspace_epoch?: number;
      }>
    > => {
      flushPausedRef.current += 1;
      try {
        const requestPayload = options?.bumpWorkspaceEpoch
          ? { ...payload, bump_workspace_epoch: true }
          : payload;
        return await executeOnlineCrud<{
          ok: true;
          remap_mode?: string;
          target_id_remap?: Record<string, string>;
          workspace_epoch?: number;
        }>('/api/import', 'POST', requestPayload, {
          skipRefresh: options?.skipRefresh,
          onSuccessBeforeRefresh: async (data) => {
            if (typeof data?.workspace_epoch === 'number') {
              await setLocalWorkspaceEpoch(data.workspace_epoch, engine.dbName);
              if (mountedRef.current) {
                setEpochMismatch(null);
              }
            }
          },
        });
      } finally {
        flushPausedRef.current = Math.max(0, flushPausedRef.current - 1);
        if (
          flushPausedRef.current === 0 &&
          deferredFlushWhilePausedRef.current &&
          mountedRef.current
        ) {
          deferredFlushWhilePausedRef.current = false;
          void flushOutboxRef.current();
        }
      }
    },
    [engine.dbName, executeOnlineCrud],
  );

  const resolveEpochMismatch = useCallback(
    async (
      exportFirst: boolean,
    ): Promise<{ ok: boolean; error?: string }> => {
      if (exportFirst) {
        const snapshot = await engine.buildOfflineEmergencyExport();
        triggerJsonDownloadFromProvider(
          `mohasba-epoch-backup-${new Date().toISOString().slice(0, 10)}.json`,
          snapshot,
        );
      }
      const onlineNow =
        isOnline &&
        (typeof navigator === 'undefined' || navigator.onLine !== false);
      if (!onlineNow) {
        return {
          ok: false,
          error:
            'أنت غير متصل بالإنترنت — تم حفظ النسخة الاحتياطية إن اخترتها، أعد المحاولة عند عودة الاتصال.',
        };
      }
      const ok = await refreshBootstrap({
        full: true,
        forceReplaceEpoch: true,
      });
      await syncStateFromIdb({ allowDuringPostSync: true });
      if (!ok) {
        return {
          ok: false,
          error:
            'تعذر تحديث الجدول من الخادم حالياً — تأكد من الاتصال وأعد المحاولة.',
        };
      }
      if (mountedRef.current) {
        setEpochMismatch(null);
      }
      return { ok: true };
    },
    [engine, isOnline, refreshBootstrap, syncStateFromIdb],
  );

  const refreshBell = useCallback(async (): Promise<void> => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return;
    }
    const epoch = sessionEpochRef.current;
    if (mountedRef.current) {
      setBellLoading(true);
    }
    try {
      const res = await fetchWithTimeout('/api/notifications', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (epoch !== sessionEpochRef.current || !mountedRef.current) {
        return;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return;
      }
      const data = (await res.json()) as {
        notifications?: BellNotificationItem[];
        announcements?: AnnouncementItem[];
        unread_count?: number;
      };
      if (epoch !== sessionEpochRef.current || !mountedRef.current) {
        return;
      }
      setBellNotifications(
        Array.isArray(data.notifications) ? data.notifications : [],
      );
      setBellAnnouncements(
        Array.isArray(data.announcements) ? data.announcements : [],
      );
      setBellUnreadCount(
        typeof data.unread_count === 'number' ? data.unread_count : 0,
      );
    } catch {
      // Best-effort bell fetch; ignore network failures
    } finally {
      if (mountedRef.current) {
        setBellLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    refreshBellRef.current = refreshBell;
  }, [refreshBell]);

  const markBellRead = useCallback(
    async (payload: {
      notification_ids?: string[];
      announcement_ids?: string[];
      dismiss_announcement_ids?: string[];
      mark_all_read?: boolean;
    }): Promise<void> => {
      try {
        const res = await fetchWithTimeout('/api/notifications/read', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'fetch',
          },
          credentials: 'same-origin',
          body: JSON.stringify(payload),
        });
        if (res.status === 401) {
          await engine.markAuthRequired('AUTH_REQUIRED');
          if (mountedRef.current) {
            setEpochMismatch(null);
            setAuthStatus('locked');
          }
          return;
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => {});
          void refreshBell();
          return;
        }
        const data = (await res.json()) as {
          notifications?: BellNotificationItem[];
          announcements?: AnnouncementItem[];
          unread_count?: number;
        };
        if (!mountedRef.current) return;
        if (Array.isArray(data.notifications)) {
          setBellNotifications(data.notifications);
        }
        if (Array.isArray(data.announcements)) {
          setBellAnnouncements(data.announcements);
        }
        if (typeof data.unread_count === 'number') {
          setBellUnreadCount(data.unread_count);
        }
      } catch {
        // Ignore transient offline errors
      }
    },
    [engine, refreshBell],
  );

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

  const signOut = useCallback(async (): Promise<{
    ok: boolean;
    errorMessage?: string;
  }> => {
    sessionEpochRef.current += 1;
    resetOptimisticSchemaQueueState();
    bootstrapAbortRef.current?.abort();
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);

    const pushSub = await getCurrentBrowserPushSubscription();
    const pushEndpoint = pushSub?.endpoint?.trim() || null;

    let logoutSucceeded = false;
    try {
      const res = await fetchWithTimeout('/api/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'fetch',
          ...(pushEndpoint ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(pushEndpoint
          ? { body: JSON.stringify({ push_endpoint: pushEndpoint }) }
          : {}),
      });
      if (res.ok || res.status === 401) {
        logoutSucceeded = true;
      }
      await res.body?.cancel().catch(() => {});
    } catch {
      logoutSucceeded = false;
    } finally {
      await pushSub?.unsubscribe().catch(() => {});
      clearBrowserAppBadge();
      if (inFlightBootstrapRef.current) {
        await inFlightBootstrapRef.current.catch(() => false);
      }
      await engine.wipeForAccountSwitch({
        nextUser: null,
        pendingLogout: !logoutSucceeded,
        reason: 'logout',
      });
      clearDebugEvents();
      clearUiLocalStorageKeys();
      resetClientSessionState();
      if (mountedRef.current) {
        setAuthStatus('locked');
      }
    }

    return { ok: true };
  }, [engine, resetClientSessionState, resetOptimisticSchemaQueueState]);

  const applySwUpdate = useCallback(() => {
    applyWaitingServiceWorker(swRegistration);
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

  // Trigger an exact boundary refresh when the next TIME_BOUND window opens or closes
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

  const adaptingActionIds = useMemo<ReadonlySet<string>>(() => {
    if (!todayIslamicDate) return new Set<string>();
    const periodsById = new Map(periods.map((p) => [p.id, p]));
    const ids = new Set<string>();

    for (const action of actions) {
      const period = periodsById.get(action.period_id) ?? null;
      if (!isActionActiveOnDate(action, todayIslamicDate)) continue;
      if (period && !isPeriodActiveOnDate(period, todayIslamicDate)) continue;

      const effectiveVersions = targetVersions
        .filter(
          (v) =>
            v.action_id === action.id && v.effective_from <= todayIslamicDate,
        )
        .sort((a, b) => a.effective_from.localeCompare(b.effective_from));

      if (effectiveVersions.length < 2) continue;
      const latestVersion = effectiveVersions[effectiveVersions.length - 1]!;
      if (latestVersion.direction === 'step_down') continue;

      const daysSinceUpgrade = diffDaysIso(
        latestVersion.effective_from,
        todayIslamicDate,
      );
      if (daysSinceUpgrade < 0 || daysSinceUpgrade >= 7) continue;

      let loggedUnderNewCount = 0;
      for (let offset = 0; offset <= daysSinceUpgrade; offset += 1) {
        const d = addDaysIso(latestVersion.effective_from, offset);
        if (!isActionActiveOnDate(action, d)) continue;
        const log = logsByKey.get(makeCellKey(action.id, d));
        if (!resolveCellAvailability(action, log, d).isEnabled) continue;
        if (scoreLoggedCell(log) === null || !log) continue;
        if (
          log.target_version_id === latestVersion.id ||
          log.target_version_id === null
        ) {
          loggedUnderNewCount += 1;
        }
      }

      if (loggedUnderNewCount < 5) {
        ids.add(action.id);
      }
    }

    return ids;
  }, [actions, logsByKey, periods, targetVersions, todayIslamicDate]);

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

  const value = useMemo<MohasbaContextValue>(
    () => ({
      hydrated,
      authStatus,
      storageErrorMessage,
      retryBoot,
      currentUser,
      appVersion,
      webPushConfigured,
      epochMismatch,
      resolveEpochMismatch,
      bellNotifications,
      bellAnnouncements,
      bellUnreadCount,
      bellLoading,
      refreshBell,
      markBellRead,
      markChangelogSeen,
      isOnline,
      isSyncing,
      ntfyConfigured,
      ntfySource,
      ntfyTopicHint,
      ntfyHasToken,
      isIosA2hsPromptVisible,
      swUpdateAvailable,
      settings,
      periods,
      actions,
      targetVersions,
      logs,
      logsByKey,
      outbox,
      lastSyncedAt,
      syncBadge,
      activeUndoToast,
      nowMs,
      activeWindowResolution,
      todayIslamicDate,
      openQadaaQueue,
      catchUp48hItems,
      adaptingActionIds,
      logCellTap,
      logCellBatch,
      logBulkMosqueDone,
      logBulkPeriodDone,
      logBulkNormalDay,
      logBulkDeferToQadaa,
      logBulkExcuseDay,
      undoMutation,
      undoBatch,
      undoLastAction,
      getLastUndoCreatedAt,
      dismissUndoToast,
      flushOutbox,
      refreshBootstrap,
      fetchLogsRange,
      retryAttentionItem,
      discardAttentionItem,
      exportAndDiscardAttentionItem,
      buildOfflineExport,
      drainBeforeCrud,
      login,
      register,
      completeGoogleSignup,
      resetPasswordWithToken,
      pendingRecoveryCodes,
      dismissPendingRecoveryCodes,
      deleteOwnAccount,
      updateProfile,
      signOutAllDevices,
      startGoogleLink,
      unlinkGoogle,
      clearLocalOfflineData,
      changePassword,
      initOnboarding,
      mergeTemplate,
      resetWorkspace,
      schemaPendingCount,
      schemaSyncNotice,
      dismissSchemaSyncNotice,
      updateSettings,
      testNtfy,
      revealNtfyTopicUrl,
      createPeriod,
      updatePeriod,
      deletePeriod,
      createAction,
      updateAction,
      batchUpdateActions,
      deleteAction,
      createTargetVersion,
      updateTargetVersion,
      deleteTargetVersion,
      reorderSchema,
      importBackupChunk,
      signOut,
      applySwUpdate,
    }),
    [
      actions,
      activeUndoToast,
      activeWindowResolution,
      adaptingActionIds,
      appVersion,
      applySwUpdate,
      authStatus,
      storageErrorMessage,
      retryBoot,
      batchUpdateActions,
      bellAnnouncements,
      bellLoading,
      bellNotifications,
      bellUnreadCount,
      buildOfflineExport,
      catchUp48hItems,
      changePassword,
      clearLocalOfflineData,
      completeGoogleSignup,
      createAction,
      createPeriod,
      createTargetVersion,
      currentUser,
      deleteAction,
      deletePeriod,
      deleteTargetVersion,
      discardAttentionItem,
      dismissSchemaSyncNotice,
      dismissUndoToast,
      drainBeforeCrud,
      epochMismatch,
      exportAndDiscardAttentionItem,
      fetchLogsRange,
      flushOutbox,
      getLastUndoCreatedAt,
      hydrated,
      importBackupChunk,
      initOnboarding,
      isIosA2hsPromptVisible,
      isOnline,
      isSyncing,
      lastSyncedAt,
      logBulkDeferToQadaa,
      logBulkExcuseDay,
      logBulkMosqueDone,
      logBulkNormalDay,
      logBulkPeriodDone,
      logCellBatch,
      logCellTap,
      login,
      logs,
      logsByKey,
      markBellRead,
      markChangelogSeen,
      mergeTemplate,
      nowMs,
      ntfyConfigured,
      ntfyHasToken,
      ntfySource,
      ntfyTopicHint,
      openQadaaQueue,
      deleteOwnAccount,
      dismissPendingRecoveryCodes,
      outbox,
      pendingRecoveryCodes,
      periods,
      refreshBell,
      refreshBootstrap,
      register,
      reorderSchema,
      resetPasswordWithToken,
      resetWorkspace,
      resolveEpochMismatch,
      retryAttentionItem,
      revealNtfyTopicUrl,
      schemaPendingCount,
      schemaSyncNotice,
      settings,
      signOut,
      signOutAllDevices,
      startGoogleLink,
      swUpdateAvailable,
      syncBadge,
      targetVersions,
      testNtfy,
      todayIslamicDate,
      undoBatch,
      undoLastAction,
      undoMutation,
      unlinkGoogle,
      updateAction,
      updatePeriod,
      updateProfile,
      updateSettings,
      updateTargetVersion,
      webPushConfigured,
    ],
  );

  return (
    <KeyboardShortcutsContext.Provider value={settings?.keyboard_shortcuts}>
      <MohasbaContext.Provider value={value}>{children}</MohasbaContext.Provider>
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
