import {
  AppBadgeModeSchema,
  type AppBadgeMode,
} from '@/domain/badge';
import type { AppSettings, ReminderKind } from '@/domain/types';

export interface NtfyTestResult {
  ok: boolean;
  status: number;
}

export interface NtfyRevealResult {
  url: string;
  source: 'db';
}

export interface CronTickSummary {
  ok: true;
  utc_date: string;
  pruned: boolean;
  users_evaluated: number;
  dispatched_count: number;
  skipped_count: number;
  failed_count: number;
  failed_users_count: number;
}

export interface CronPushSubscription {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_label: string;
  session_version: number;
  failure_count: number;
}

export interface PendingDispatch {
  claimId: string;
  periodId: string | null;
  islamicDate: string;
  reminderKind: ReminderKind;
  titleAscii: string;
  titleAr: string;
  body: string;
  clickUrl?: string;
  relativeUrl: string;
  pushTag: string;
  viaNtfy: boolean;
  viaPush: boolean;
}

export interface PerUserCronStats {
  dispatched: number;
  skipped: number;
  failed: number;
}

/**
 * Mirrors `reminder_dispatches_unique_claim (user_id, period_id, islamic_date, reminder_kind) NULLS NOT DISTINCT`
 * scoped per user so pre-fetched dispatches can short-circuit redundant queries & 23505 inserts in O(1).
 */
export function makeDispatchDedupeKey(
  periodId: string | null,
  islamicDate: string,
  reminderKind: string,
): string {
  return `${periodId ?? '__NULL__'}|${islamicDate}|${reminderKind}`;
}

export function resolveUserSessionVersion(
  row: Record<string, unknown>,
): number {
  const rawUsers = row.users;
  const userObj = Array.isArray(rawUsers) ? rawUsers[0] : rawUsers;
  if (userObj && typeof userObj === 'object' && 'session_version' in userObj) {
    const ver = Number(
      (userObj as { session_version?: unknown }).session_version,
    );
    if (Number.isInteger(ver) && ver >= 1) {
      return ver;
    }
  }
  return 1;
}

export function resolveWebPushEnabled(
  settings: AppSettings,
  row: Record<string, unknown>,
): boolean {
  if (typeof settings.web_push_enabled === 'boolean') {
    return settings.web_push_enabled;
  }
  return row.web_push_enabled === undefined || row.web_push_enabled === null
    ? true
    : Boolean(row.web_push_enabled);
}

export function resolveAppBadgeMode(
  settings: AppSettings,
  row: Record<string, unknown>,
): AppBadgeMode {
  const fromSettings = AppBadgeModeSchema.safeParse(settings.app_badge_mode);
  if (fromSettings.success) {
    return fromSettings.data;
  }
  const fromRow = AppBadgeModeSchema.safeParse(row.app_badge_mode);
  return fromRow.success ? fromRow.data : 'current_period';
}
