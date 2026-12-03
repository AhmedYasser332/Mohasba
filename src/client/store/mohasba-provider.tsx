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
  addDaysIso,
  detectNewlyCompletedMilestone,
  diffDaysIso,
  get48hCatchUpItems,
  getOpenQadaaQueue,
  getWeekDates,
  isActionActiveOnDate,
  isPeriodActiveOnDate,
  planDeferToQadaa,
  planMosqueDone,
  planNormalDay,
  planPeriodDone,
  resolveActiveWindow,
  resolveCellAvailability,
  scoreLoggedCell,
  type Action,
  type ActiveWindowResolution,
  type AppSettings,
  type AuthUser,
  type CatchUpItem,
  type DailyLog,
  type NtfySource,
  type Period,
  type QadaaQueueItem,
  type TargetVersion,
  type TemplateLevelId,
  makeCellKey,
} from '@/domain';
import type { LocalDailyLog, OutboxItem } from '../db/idb';
import {
  applyWaitingServiceWorker,
  isIosNonStandalone,
  registerServiceWorker,
} from '../pwa/register-sw';
import {
  computeBackoffMs,
  computeSyncBadgeState,
  OutboxEngine,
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
import { emitCompletionCelebration } from '../utils/celebration';
import { formatArabicDateFull } from '../components/cell-display';

const DEFAULT_PROVIDER_HOLD_MS = 0;
const UNDO_MEMORY_WINDOW_MS = 30_000;
const MAX_DELTA_BOOTSTRAP_AGE_MS = 6 * 60 * 60 * 1000;
const VISIBILITY_PULL_THROTTLE_MS = 30_000;
const WAKE_BOOTSTRAP_RETRY_MS = 1_500;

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
  | 'setup_incomplete';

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
  currentUser: AuthUser | null;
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
  logBulkPeriodDone: (periodId: string, logDate: string) => Promise<EnqueueResult>;
  logBulkNormalDay: (logDate: string) => Promise<EnqueueResult>;
  logBulkDeferToQadaa: (logDate: string) => Promise<EnqueueResult>;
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
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  changePassword: (
    currentPassword: string,
    newPassword: string,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  initOnboarding: (
    modeOrPayload: 'starter_pack' | 'blank' | InitOnboardingPayload,
    activeFrom?: string,
  ) => Promise<CrudResponse>;
  mergeTemplate: (payload: MergeTemplatePayload) => Promise<CrudResponse>;
  resetWorkspace: () => Promise<CrudResponse>;
  updateSettings: (patch: Record<string, unknown>) => Promise<CrudResponse>;
  testNtfy: () => Promise<CrudResponse>;
  revealNtfyTopicUrl: () => Promise<
    CrudResponse<{ url: string; source: 'db' }>
  >;
  createPeriod: (input: Record<string, unknown>) => Promise<CrudResponse>;
  updatePeriod: (
    id: string,
    patch: Record<string, unknown>,
    options?: { skipRefresh?: boolean },
  ) => Promise<CrudResponse>;
  deletePeriod: (
    id: string,
    options?: { force?: boolean },
  ) => Promise<CrudResponse>;
  createAction: (input: Record<string, unknown>) => Promise<CrudResponse>;
  updateAction: (id: string, patch: Record<string, unknown>) => Promise<CrudResponse>;
  deleteAction: (
    id: string,
    options?: { force?: boolean },
  ) => Promise<CrudResponse>;
  createTargetVersion: (input: Record<string, unknown>) => Promise<CrudResponse>;
  updateTargetVersion: (
    id: string,
    patch: Record<string, unknown>,
  ) => Promise<CrudResponse>;
  deleteTargetVersion: (id: string) => Promise<CrudResponse>;
  reorderSchema: (input: Record<string, unknown>) => Promise<CrudResponse>;
  importBackupChunk: (payload: Record<string, unknown>) => Promise<CrudResponse>;
  signOut: () => Promise<{ ok: boolean; errorMessage?: string }>;
  applySwUpdate: () => void;
}

const MohasbaContext = createContext<MohasbaContextValue | null>(null);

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
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('mohasba.ui.')) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage errors
  }
}

function parseRetryAfterHeader(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const sec = Number(raw);
  return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec) : undefined;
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
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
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

  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bootstrapRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const mountedRef = useRef(true);
  const sessionEpochRef = useRef(0);
  const bootstrapAbortRef = useRef<AbortController | null>(null);
  const inFlightBootstrapRef = useRef<Promise<boolean> | null>(null);
  const inFlightBootstrapIsFullRef = useRef<boolean>(false);
  const authStatusRef = useRef<AuthStatus>(authStatus);
  const flushInFlightRef = useRef(false);
  const reflushRequestedRef = useRef(false);
  const lastBootstrapPullAtRef = useRef<number>(0);
  const lastUndoTargetRef = useRef<LastUndoMemoryEntry | null>(null);
  const flushOutboxRef = useRef<() => Promise<FlushResult>>(async () => ({
    ok: false,
    flushedCount: 0,
    appliedCount: 0,
    attentionCount: 0,
    remainingActiveCount: 0,
  }));
  const refreshBootstrapRef = useRef<
    (options?: {
      full?: boolean;
      flushAfter?: boolean;
      _isWakeRetry?: boolean;
    }) => Promise<boolean>
  >(async () => false);

  useEffect(() => {
    authStatusRef.current = authStatus;
  }, [authStatus]);

  const syncStateFromIdb = useCallback(async () => {
    const state = await engine.readHydrationState();
    if (!mountedRef.current) return state;

    setCurrentUser(state.currentUser);
    setSettings(state.settings);
    setPeriods(state.periods);
    setActions(state.actions);
    setTargetVersions(state.targetVersions);
    setLogs(state.logs);
    setOutbox(state.outbox);
    setLastSyncedAt(state.lastSyncedAt);
    setConsecutiveFailures(state.consecutiveFailures);
    setHasAuthError(state.hasAuthError);
    setHydrated(true);
    return state;
  }, [engine]);

  const resetClientSessionState = useCallback(() => {
    if (!mountedRef.current) return;
    setCurrentUser(null);
    setSettings(null);
    setPeriods([]);
    setActions([]);
    setTargetVersions([]);
    setLogs([]);
    setOutbox([]);
    setLastSyncedAt(null);
    setConsecutiveFailures(0);
    setHasAuthError(false);
    lastUndoTargetRef.current = null;
    setActiveUndoToast(null);
    setNtfyConfigured(false);
    setNtfySource('none');
    setNtfyTopicHint(null);
    setNtfyHasToken(false);
  }, []);

  const flushOutbox = useCallback(async (): Promise<FlushResult> => {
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
      do {
        reflushRequestedRef.current = false;
        const res = await engine.flushOutbox({
          releaseAllHolds: false,
          ifAvailableLock: true,
        });
        lastResult = res;
        await syncStateFromIdb();

        if (res.reason === 'auth_required') {
          setAuthStatus('locked');
          break;
        }
        if (res.reason === 'user_mismatch') {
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
          const response = await fetch(url, {
            method: 'GET',
            credentials: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          });
          const netMs = performance.now() - netStart;
          const timing = parseServerTimingHeader(
            response.headers.get('server-timing'),
          );
          const reqId = response.headers.get('x-request-id') ?? undefined;

          if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
            return false;
          }

          if (response.status === 401) {
            await response.body?.cancel().catch(() => {});
            await engine.markAuthRequired('AUTH_REQUIRED');
            recordDebugEvent({
              level: 'warn',
              kind: 'api',
              name: useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              status: 401,
              netMs,
              ...timing,
              reqId,
            });
            setAuthStatus('locked');
            await syncStateFromIdb();
            return false;
          }
          if (response.status === 503) {
            await response.body?.cancel().catch(() => {});
            recordDebugEvent({
              level: 'warn',
              kind: 'api',
              name: useDelta ? 'GET /api/bootstrap?since' : 'GET /api/bootstrap',
              status: 503,
              netMs,
              ...timing,
              reqId,
              detail: 'Setup incomplete',
            });
            setAuthStatus('setup_incomplete');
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
              const fullRes = await fetch('/api/bootstrap', {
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

          const idbStart = performance.now();
          await engine.mergeBootstrapIntoIdb(effectivePayload, {
            isDelta: effectiveIsDelta,
          });
          const idbMs = performance.now() - idbStart;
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
          await syncStateFromIdb();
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
    [engine, syncStateFromIdb],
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
    }).then((handle) => {
      swHandle = handle;
      if (mountedRef.current && handle.registration) {
        setSwRegistration(handle.registration);
      }
    });

    const boot = async () => {
      const initialState = await syncStateFromIdb();
      const onlineNow =
        typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
      if (mountedRef.current) {
        setIsOnline(onlineNow);
        setIsIosA2hsPromptVisible(isIosNonStandalone());
      }

      // Offline-logout resurrection guard: finish clearing server cookie before ever touching /api/bootstrap
      if (initialState.pendingLogout) {
        if (onlineNow) {
          try {
            const logoutRes = await fetch('/api/logout', {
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
          setAuthStatus('locked');
        }
        return;
      }

      await engine.promoteExpiredHolds();

      const ok = await refreshBootstrap({ full: true });
      if (ok) {
        const flushRes = await flushOutbox();
        if (flushRes.reason === 'user_mismatch') {
          await refreshBootstrap({ full: true });
        }
      } else if (mountedRef.current) {
        // Offline / lie-fi: unlock ONLY when a valid, non-revoked cached user snapshot exists locally.
        const canUnlockOffline =
          !initialState.hasAuthError &&
          !initialState.pendingLogout &&
          initialState.currentUser !== null &&
          initialState.settings !== null;
        setAuthStatus((prev) =>
          prev === 'checking'
            ? canUnlockOffline
              ? 'unlocked'
              : 'locked'
            : prev,
        );
      }
    };
    void boot();

    const handleOnline = () => {
      setIsOnline(true);
      void (async () => {
        const state = await engine.readHydrationState();
        if (state.pendingLogout) {
          try {
            const res = await fetch('/api/logout', {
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
      swHandle?.dispose();
    };
  }, [engine, flushOutbox, refreshBootstrap, resetClientSessionState, syncStateFromIdb]);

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
      return enqueuePlannedMutations(planned, DEFAULT_PROVIDER_HOLD_MS, false);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const logBulkPeriodDone = useCallback(
    async (periodId: string, logDate: string): Promise<EnqueueResult> => {
      const planned = planPeriodDone({
        periodId,
        logDate,
        actions,
        periods,
        logsByKey,
      });
      return enqueuePlannedMutations(planned, DEFAULT_PROVIDER_HOLD_MS, false);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const logBulkNormalDay = useCallback(
    async (logDate: string): Promise<EnqueueResult> => {
      const planned = planNormalDay({
        logDate,
        actions,
        periods,
        logsByKey,
      });
      return enqueuePlannedMutations(planned, DEFAULT_PROVIDER_HOLD_MS, false);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods],
  );

  const logBulkDeferToQadaa = useCallback(
    async (logDate: string): Promise<EnqueueResult> => {
      if (!settings) {
        return { batchId: null, items: [], logs: [], durationMs: 0 };
      }
      const planned = planDeferToQadaa({
        logDate,
        actions,
        periods,
        settings,
        logsByKey,
        now: Date.now(),
      });
      return enqueuePlannedMutations(planned);
    },
    [actions, enqueuePlannedMutations, logsByKey, periods, settings],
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
      setAuthStatus('locked');
    } else if (res.reason === 'user_mismatch') {
      void refreshBootstrap({ full: true });
    }
    return res;
  }, [engine, refreshBootstrap, syncStateFromIdb]);

  const executeOnlineCrud = useCallback(
    async <T = unknown>(
      url: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body?: Record<string, unknown>,
      options: { skipDrain?: boolean; skipRefresh?: boolean } = {},
    ): Promise<CrudResponse<T>> => {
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
                  : 'DRAIN_BLOCKED',
            errorMessage:
              drainResult.reason === 'offline'
                ? 'Offline: connect to internet before editing settings or targets.'
                : drainResult.reason === 'auth_required'
                  ? 'Sign in required to sync pending edits.'
                  : drainResult.reason === 'user_mismatch'
                    ? 'Active session switched to another account. Reloading...'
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
        const res = await fetch(url, {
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
          errorMessage: 'Network request failed.',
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
        const res = await fetch('/api/auth/login', {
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
          setAuthStatus('unlocked');
        }
        await refreshBootstrap({ full: true });
        await flushOutbox();
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'Network request failed.',
        };
      }
    },
    [engine, flushOutbox, refreshBootstrap, resetClientSessionState],
  );

  const register = useCallback(
    async (
      username: string,
      password: string,
      inviteCode: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            username,
            password,
            invite_code: inviteCode,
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
          setAuthStatus('unlocked');
        }
        await refreshBootstrap({ full: true });
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'Network request failed.',
        };
      }
    },
    [engine, refreshBootstrap, resetClientSessionState],
  );

  const changePassword = useCallback(
    async (
      currentPassword: string,
      newPassword: string,
    ): Promise<CrudResponse<{ ok: true; user: AuthUser }>> => {
      try {
        const res = await fetch('/api/auth/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            current_password: currentPassword,
            new_password: newPassword,
          }),
        });
        if (!res.ok) {
          const err = await parseApiError(res);
          // Only lock session when the session itself is revoked/invalid, NOT on wrong current_password
          if (res.status === 401 && err.code === 'AUTH_REQUIRED') {
            await engine.markAuthRequired('AUTH_REQUIRED');
            if (mountedRef.current) {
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
        return { ok: true, data };
      } catch {
        return {
          ok: false,
          errorCode: 'NETWORK_ERROR',
          errorMessage: 'Network request failed.',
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
    try {
      const res = await fetch('/api/bootstrap/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ confirm: 'RESET_WORKSPACE' }),
      });

      if (res.status === 401) {
        const err = await parseApiError(res);
        await engine.markAuthRequired('AUTH_REQUIRED');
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

      const data = await res.json();

      sessionEpochRef.current += 1;
      bootstrapAbortRef.current?.abort();
      if (inFlightBootstrapRef.current) {
        await inFlightBootstrapRef.current.catch(() => false);
      }

      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      const prevState = await engine.readHydrationState();
      await engine.wipeForAccountSwitch({
        nextUser: prevState.currentUser,
      });

      if (mountedRef.current) {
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
        errorMessage: 'Network request failed.',
      };
    }
  }, [engine, refreshBootstrap]);

  const updateSettings = useCallback(
    (patch: Record<string, unknown>) =>
      executeOnlineCrud('/api/settings', 'PATCH', patch),
    [executeOnlineCrud],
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
      options?: { skipRefresh?: boolean },
    ) =>
      executeOnlineCrud(
        `/api/periods/${encodeURIComponent(id)}`,
        'PATCH',
        patch,
        options,
      ),
    [executeOnlineCrud],
  );

  const deletePeriod = useCallback(
    (id: string, options?: { force?: boolean }) =>
      executeOnlineCrud(
        `/api/periods/${encodeURIComponent(id)}${options?.force ? '?force=true' : ''}`,
        'DELETE',
        options?.force ? { force: true } : undefined,
      ),
    [executeOnlineCrud],
  );

  const createAction = useCallback(
    (input: Record<string, unknown>) =>
      executeOnlineCrud('/api/actions', 'POST', input),
    [executeOnlineCrud],
  );

  const updateAction = useCallback(
    (id: string, patch: Record<string, unknown>) =>
      executeOnlineCrud(`/api/actions/${encodeURIComponent(id)}`, 'PATCH', patch),
    [executeOnlineCrud],
  );

  const deleteAction = useCallback(
    (id: string, options?: { force?: boolean }) =>
      executeOnlineCrud(
        `/api/actions/${encodeURIComponent(id)}${options?.force ? '?force=true' : ''}`,
        'DELETE',
        options?.force ? { force: true } : undefined,
      ),
    [executeOnlineCrud],
  );

  const createTargetVersion = useCallback(
    (input: Record<string, unknown>) =>
      executeOnlineCrud('/api/target-versions', 'POST', input),
    [executeOnlineCrud],
  );

  const updateTargetVersion = useCallback(
    (id: string, patch: Record<string, unknown>) =>
      executeOnlineCrud(
        `/api/target-versions/${encodeURIComponent(id)}`,
        'PATCH',
        patch,
      ),
    [executeOnlineCrud],
  );

  const deleteTargetVersion = useCallback(
    (id: string) =>
      executeOnlineCrud(
        `/api/target-versions/${encodeURIComponent(id)}`,
        'DELETE',
        {},
      ),
    [executeOnlineCrud],
  );

  const reorderSchema = useCallback(
    (input: Record<string, unknown>) =>
      executeOnlineCrud('/api/schema/reorder', 'POST', input),
    [executeOnlineCrud],
  );

  const importBackupChunk = useCallback(
    (payload: Record<string, unknown>) =>
      executeOnlineCrud('/api/import', 'POST', payload),
    [executeOnlineCrud],
  );

  const signOut = useCallback(async (): Promise<{
    ok: boolean;
    errorMessage?: string;
  }> => {
    sessionEpochRef.current += 1;
    bootstrapAbortRef.current?.abort();
    if (retryTimerRef.current) clearTimeout(retryTimerRef.current);

    let logoutSucceeded = false;
    try {
      const res = await fetch('/api/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
      if (res.ok || res.status === 401) {
        logoutSucceeded = true;
      }
      await res.body?.cancel().catch(() => {});
    } catch {
      logoutSucceeded = false;
    } finally {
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
  }, [engine, resetClientSessionState]);

  const applySwUpdate = useCallback(() => {
    applyWaitingServiceWorker(swRegistration);
  }, [swRegistration]);

  const syncBadge = useMemo(
    () =>
      computeSyncBadgeState({
        isOnline,
        outboxItems: outbox,
        isSyncing,
        consecutiveFailures,
        hasAuthError,
      }),
    [consecutiveFailures, hasAuthError, isOnline, isSyncing, outbox],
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

  const value = useMemo<MohasbaContextValue>(
    () => ({
      hydrated,
      authStatus,
      currentUser,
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
      changePassword,
      initOnboarding,
      mergeTemplate,
      resetWorkspace,
      updateSettings,
      testNtfy,
      revealNtfyTopicUrl,
      createPeriod,
      updatePeriod,
      deletePeriod,
      createAction,
      updateAction,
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
      applySwUpdate,
      authStatus,
      buildOfflineExport,
      catchUp48hItems,
      changePassword,
      createAction,
      createPeriod,
      createTargetVersion,
      currentUser,
      deleteAction,
      deletePeriod,
      deleteTargetVersion,
      discardAttentionItem,
      dismissUndoToast,
      drainBeforeCrud,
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
      logBulkMosqueDone,
      logBulkNormalDay,
      logBulkPeriodDone,
      logCellBatch,
      logCellTap,
      login,
      logs,
      logsByKey,
      mergeTemplate,
      nowMs,
      ntfyConfigured,
      ntfyHasToken,
      ntfySource,
      ntfyTopicHint,
      openQadaaQueue,
      outbox,
      periods,
      refreshBootstrap,
      register,
      reorderSchema,
      resetWorkspace,
      retryAttentionItem,
      revealNtfyTopicUrl,
      settings,
      signOut,
      swUpdateAvailable,
      syncBadge,
      targetVersions,
      testNtfy,
      todayIslamicDate,
      undoBatch,
      undoLastAction,
      undoMutation,
      updateAction,
      updatePeriod,
      updateSettings,
      updateTargetVersion,
    ],
  );

  return (
    <MohasbaContext.Provider value={value}>{children}</MohasbaContext.Provider>
  );
}

export function useMohasba(): MohasbaContextValue {
  const ctx = useContext(MohasbaContext);
  if (!ctx) {
    throw new Error('useMohasba must be used inside a MohasbaProvider.');
  }
  return ctx;
}
