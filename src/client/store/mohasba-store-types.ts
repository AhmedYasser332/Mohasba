import type React from 'react';
import type {
  Action,
  ActiveWindowResolution,
  AlarmRule,
  AnnouncementItem,
  AppSettings,
  AuthUser,
  BellNotificationItem,
  CatchUpItem,
  DailyLog,
  Period,
  QadaaQueueItem,
  ResolvedPeriodWindow,
  TargetVersion,
  TemplateLevelId,
  UserProfilePatchInput,
} from '@/domain';
import type { LocalDailyLog, OutboxItem } from '../db/idb';
import type {
  CellMutationInput,
  DrainBeforeCrudResult,
  EnqueueResult,
  FlushResult,
  OfflineEmergencyExport,
  SyncBadgeSummary,
  UndoResult,
} from '../sync/outbox-engine';

export interface UndoMemorySnapshot {
  action: Action;
  logDate: string;
  priorLog: LocalDailyLog | null;
}

export type LastUndoMemoryEntry = ActiveUndoToast & {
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

export interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

export type RefreshBootstrapFn = (options?: {
  full?: boolean;
  flushAfter?: boolean;
  forceReplaceEpoch?: boolean;
  bypassPendingLogout?: boolean;
  _isWakeRetry?: boolean;
}) => Promise<boolean>;

export type ExecuteOnlineCrudFn = <T = unknown>(
  url: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: Record<string, unknown>,
  options?: {
    skipDrain?: boolean;
    skipRefresh?: boolean;
    onSuccessBeforeRefresh?: (data: T) => Promise<void>;
  },
) => Promise<CrudResponse<T>>;

export interface ProviderCoreRefs {
  mountedRef: React.MutableRefObject<boolean>;
  sessionEpochRef: React.MutableRefObject<number>;
  retryTimerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>;
  bootstrapRetryTimerRef: React.MutableRefObject<
    ReturnType<typeof setTimeout> | null
  >;
  schemaNoticeTimerRef: React.MutableRefObject<
    ReturnType<typeof setTimeout> | null
  >;
  schemaQueueRef: React.MutableRefObject<Promise<void>>;
  schemaPendingCountRef: React.MutableRefObject<number>;
  schemaNeedsBootstrapSyncRef: React.MutableRefObject<boolean>;
  schemaRollbackNeededRef: React.MutableRefObject<boolean>;
  schemaPostSyncInFlightRef: React.MutableRefObject<boolean>;
  bootstrapAbortRef: React.MutableRefObject<AbortController | null>;
  inFlightBootstrapRef: React.MutableRefObject<Promise<boolean> | null>;
  inFlightBootstrapIsFullRef: React.MutableRefObject<boolean>;
  authStatusRef: React.MutableRefObject<AuthStatus>;
  flushInFlightRef: React.MutableRefObject<boolean>;
  reflushRequestedRef: React.MutableRefObject<boolean>;
  flushPausedRef: React.MutableRefObject<number>;
  deferredFlushWhilePausedRef: React.MutableRefObject<boolean>;
  lastBootstrapPullAtRef: React.MutableRefObject<number>;
  lastUndoTargetRef: React.MutableRefObject<LastUndoMemoryEntry | null>;
  flushOutboxRef: React.MutableRefObject<() => Promise<FlushResult>>;
  refreshBellRef: React.MutableRefObject<() => Promise<void>>;
  refreshBootstrapRef: React.MutableRefObject<RefreshBootstrapFn>;
}

export interface MohasbaClockContextValue {
  nowMs: number;
  activeWindowResolution: ActiveWindowResolution | null;
  todayIslamicDate: string | null;
  catchUp48hItems: CatchUpItem[];
}

export interface MohasbaContextValue {
  hydrated: boolean;
  authStatus: AuthStatus;
  storageErrorMessage: string | null;
  retryBoot: () => void;
  currentUser: AuthUser | null;
  /** Authoritative local client version compiled into this Web/Desktop/Android bundle. */
  appVersion: string;
  /** Latest server version reported reactively by `/api/bootstrap` or `X-Mohasba-App-Version`. */
  serverVersion: string | null;
  webPushConfigured: boolean;
  feedbackEnabled: boolean;
  feedbackChannels: { telegram: boolean; github: boolean; max_images: number };
  feedbackUnreadCount: number;
  setFeedbackUnreadCount: React.Dispatch<React.SetStateAction<number>>;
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
  isIosA2hsPromptVisible: boolean;
  swUpdateAvailable: boolean;
  settings: AppSettings | null;
  periods: Period[];
  actions: Action[];
  targetVersions: TargetVersion[];
  alarmRules: AlarmRule[];
  logs: LocalDailyLog[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  outbox: OutboxItem[];
  lastSyncedAt: string | null;
  syncBadge: SyncBadgeSummary;
  activeUndoToast: ActiveUndoToast | null;
  todayIslamicDate: string | null;
  primaryWindowIslamicDate: string | null;
  windowBoundaryNowMs: number;
  openQadaaQueue: QadaaQueueItem[];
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
  logBulkMosqueDone: (
    periodId: string,
    logDate: string,
  ) => Promise<EnqueueResult>;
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
    turnstileToken?: string | null,
  ) => Promise<
    CrudResponse<{ ok: true; user: AuthUser; recovery_codes?: string[] }>
  >;
  completeGoogleSignup: (payload: {
    username: string;
    display_name?: string | null;
    invite_code?: string;
    pending_token?: string;
    code_verifier?: string;
  }) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
  finalizeNativeOAuthLogin: (
    user: AuthUser,
  ) => Promise<CrudResponse<{ ok: true; user: AuthUser }>>;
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
    patch: UserProfilePatchInput | string | null,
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
  createAlarmRule: (
    input: Record<string, unknown>,
  ) => Promise<CrudResponse<{ alarm_rule: AlarmRule }>>;
  updateAlarmRule: (
    id: string,
    patch: Record<string, unknown>,
  ) => Promise<CrudResponse<{ alarm_rule: AlarmRule }>>;
  deleteAlarmRule: (
    id: string,
  ) => Promise<CrudResponse<{ ok: true; deleted_id: string }>>;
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
