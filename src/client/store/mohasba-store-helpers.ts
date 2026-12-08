import {
  applyDisabledDaysScheduleUpdate,
  getActionBoundPeriodIds,
  normalizeDisabledDaysList,
  type Action,
  type Period,
} from '@/domain';
import { resetCelebrationSessionHistory } from '../utils/celebration';
import { detectFriendlyDeviceLabel } from '../utils/device-label';
import { clearDisclosureStoragePrefix } from '../utils/disclosure-storage';
import { downloadJsonBlob } from '../utils/download';
import { fetchWithTimeout } from '../utils/fetch-with-timeout';
import type { ApiErrorPayload } from './mohasba-store-types';

export const DEFAULT_PROVIDER_HOLD_MS = 0;
export const UNDO_MEMORY_WINDOW_MS = 30_000;
export const MAX_DELTA_BOOTSTRAP_AGE_MS = 6 * 60 * 60 * 1000;
export const VISIBILITY_PULL_THROTTLE_MS = 30_000;
export const WAKE_BOOTSTRAP_RETRY_MS = 1_500;
export const SCHEMA_OPTIMISTIC_TIMEOUT_MS = 15_000;

const PUSH_SYNC_FINGERPRINT_KEY = 'mohasba.push-sync-fp';
const PUSH_SYNC_THROTTLE_MS = 24 * 60 * 60 * 1000;

export function isJsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export async function parseApiError(res: Response): Promise<{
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

export function clearUiLocalStorageKeys(): void {
  clearDisclosureStoragePrefix('mohasba.ui.');
  try {
    window.localStorage.removeItem(PUSH_SYNC_FINGERPRINT_KEY);
  } catch {
    // ignore storage errors
  }
  resetCelebrationSessionHistory();
}

export function parseRetryAfterHeader(res: Response): number | undefined {
  const raw = res.headers.get('retry-after');
  if (!raw) return undefined;
  const sec = Number(raw);
  return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec) : undefined;
}

export type BadgeNavigator = Navigator & {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
};

export function clearBrowserAppBadge(): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as BadgeNavigator;
  if (typeof nav.clearAppBadge === 'function') {
    void nav.clearAppBadge().catch(() => {});
  }
}

export async function getCurrentBrowserPushSubscription(): Promise<PushSubscription | null> {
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

export async function getCurrentBrowserPushEndpoint(): Promise<string | null> {
  const sub = await getCurrentBrowserPushSubscription();
  const endpoint = sub?.endpoint?.trim();
  return endpoint && endpoint.length > 0 ? endpoint : null;
}

export async function syncBrowserPushSubscriptionHygiene(params: {
  userId: string;
  webPushConfigured: boolean;
  webPushEnabled: boolean;
}): Promise<void> {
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

export function triggerJsonDownloadFromProvider(
  filename: string,
  data: unknown,
): void {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }
  downloadJsonBlob(data, filename);
}

export function applyActionPatchLocally(
  action: Action,
  patch: Record<string, unknown>,
  currentPeriods: readonly Period[],
  effectiveToday: string,
): Action {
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
}
