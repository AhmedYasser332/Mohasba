import type { AppBadgeMode } from '../badge';
import type { AvailabilityOverride, CellStatus } from '../types';

export const WIDGET_ACTION_FLAG_COMPLETION_REQUIRED = 1;
export const WIDGET_ACTION_FLAG_BULK_MOSQUE = 2;
export const WIDGET_ACTION_FLAG_BULK_PERIOD = 4;

export interface WidgetActionMeta {
  actionId: string;
  periodId: string;
  title: string;
  sortOrder: number;
  isMosqueAction: boolean;
  supportsPercentage: boolean;
  activeTargetVersionId: string | null;
  targetLabel: string | null;
}

export interface WidgetCellLog {
  status: CellStatus | null;
  availabilityOverride: AvailabilityOverride | null;
  percentValue: number | null;
  rowVersion: number | null;
  note: string | null;
  noteUpdatedAt: string | null;
  updatedAtMs: number;
}

/**
 * Compact per-window entry in `WidgetHorizonSnapshot`:
 * `actions` stores `[actionIdx, flagsBitmask]` tuples indexing into `actionsCatalog`
 * (`1 = COMPLETION_REQUIRED`, `2 = BULK_MOSQUE`, `4 = BULK_PERIOD`), keeping a
 * 30-deed × 15-day horizon well under the 64 KiB cap instead of repeating 36-byte UUIDs.
 */
export interface WidgetHorizonWindow {
  periodId: string;
  periodKey: string;
  title: string;
  sortOrder: number;
  islamicDate: string;
  hijriLabel: string | null;
  isWhiteDay: boolean;
  startInstantMs: number;
  endInstantMs: number;
  actions: Array<[actionIdx: number, flags: number]>;
}

export interface WidgetHorizonSnapshot {
  version: 2;
  generatedAtMs: number;
  horizonDays: number;
  ianaTimezone: string;
  workspaceEpoch: number;
  excludePercentageFromBulkDone: boolean;
  excludeMultiBoundFromBulkDone: boolean;
  showHijriDate: boolean;
  appBadgeMode: AppBadgeMode;
  openQadaaCount: number;
  completedPeriodKeys: string[];
  dayRollovers: Array<[islamicDate: string, startInstantMs: number]>;
  actionsCatalog: WidgetActionMeta[];
  windows: WidgetHorizonWindow[];
  logsByCell: Record<string, WidgetCellLog>;
}

export interface PendingWidgetCellMutation {
  actionId: string;
  logDate: string;
  status: CellStatus;
  percentValue: number | null;
  updatedAtMs: number;
}

export interface ResolvedWidgetActionItem {
  action: WidgetActionMeta;
  flags: number;
  log: WidgetCellLog | null;
  isCompleted: boolean;
}

export interface ResolvedWidgetHorizonState {
  activeWindow: WidgetHorizonWindow | null;
  nextWindow: WidgetHorizonWindow | null;
  items: ResolvedWidgetActionItem[];
  remainingItems: ResolvedWidgetActionItem[];
  remainingBulkMosqueActionIds: string[];
  remainingBulkPeriodActionIds: string[];
  isActivePeriodCompletedOffline: boolean;
  nextTransitionMs: number;
}
