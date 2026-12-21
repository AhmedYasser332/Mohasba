import { randomBytes } from 'node:crypto';
import type { RolloverMode } from '@/domain/types';

export type AlarmAckAction = 'dismissed' | 'snoozed' | 'completed';

export interface UserWidgetCacheEntry {
  revision: number;
  etag: string | null;
  nextTransitionMs: number;
  completedPeriodKeys: Set<string> | null;
  completedRevision: number;
  completedExpiresAtMs: number | null;
  rolloverMode: RolloverMode | null;
}

export interface AlarmAckCacheEntry {
  acked: boolean;
  action: AlarmAckAction | null;
  sourceDeviceId: string | null;
  ackedAt: string | null;
  expiresAtMs: number;
}

interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

const MAX_USER_WIDGET_ENTRIES = 5_000;
const MAX_ALARM_ACK_ENTRIES = 5_000;
const MAX_RATE_LIMIT_BUCKETS = 10_000;

interface WidgetCacheGlobalState {
  processBootId: string;
  globalRevisionSeq: number;
  announcementRev: number;
  alarmAckWriteSeq: number;
  userWidgetCache: Map<string, UserWidgetCacheEntry>;
  alarmAckCache: Map<string, AlarmAckCacheEntry>;
  rateLimitBuckets: Map<string, RateLimitBucket>;
}

const WIDGET_CACHE_GLOBAL_SYMBOL = Symbol.for('mohasba.widgetCache.v1');

function getState(): WidgetCacheGlobalState {
  const g = globalThis as Record<symbol, WidgetCacheGlobalState | undefined>;
  let state = g[WIDGET_CACHE_GLOBAL_SYMBOL];
  if (!state) {
    state = {
      processBootId: randomBytes(4).toString('hex'),
      globalRevisionSeq: 0,
      announcementRev: 0,
      alarmAckWriteSeq: 0,
      userWidgetCache: new Map<string, UserWidgetCacheEntry>(),
      alarmAckCache: new Map<string, AlarmAckCacheEntry>(),
      rateLimitBuckets: new Map<string, RateLimitBucket>(),
    };
    g[WIDGET_CACHE_GLOBAL_SYMBOL] = state;
  }
  return state;
}

function nextGlobalRevision(): number {
  const state = getState();
  state.globalRevisionSeq += 1;
  return state.globalRevisionSeq;
}

function setBoundedLru<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

export function getWidgetCacheBootId(): string {
  return getState().processBootId;
}

export function getAnnouncementRevision(): number {
  return getState().announcementRev;
}

export function bumpAnnouncementRevision(): number {
  const state = getState();
  state.announcementRev += 1;
  return state.announcementRev;
}

export function getOrCreateUserWidgetEntry(
  userId: string,
): UserWidgetCacheEntry {
  const { userWidgetCache } = getState();
  const existing = userWidgetCache.get(userId);
  if (existing) {
    userWidgetCache.delete(userId);
    userWidgetCache.set(userId, existing);
    return existing;
  }
  const fresh: UserWidgetCacheEntry = {
    revision: nextGlobalRevision(),
    etag: null,
    nextTransitionMs: 0,
    completedPeriodKeys: null,
    completedRevision: 0,
    completedExpiresAtMs: null,
    rolloverMode: null,
  };
  setBoundedLru(userWidgetCache, userId, fresh, MAX_USER_WIDGET_ENTRIES);
  return fresh;
}

export function setUserRolloverModeCache(
  userId: string,
  rolloverMode: RolloverMode,
): void {
  const entry = getOrCreateUserWidgetEntry(userId);
  entry.rolloverMode = rolloverMode;
}

/**
 * Atomically advances the user's process-wide monotonic revision counter and
 * clears cached ETag + completedPeriodKeys + rolloverMode so no subsequent poll
 * can receive a stale 304, stale period completion state, or stale rollover gate.
 */
export function bumpUserWidgetRevision(userId: string): number {
  const { userWidgetCache } = getState();
  const nextRev = nextGlobalRevision();
  const entry = userWidgetCache.get(userId);
  if (entry) {
    entry.revision = nextRev;
    entry.etag = null;
    entry.nextTransitionMs = 0;
    entry.completedPeriodKeys = null;
    entry.completedRevision = 0;
    entry.completedExpiresAtMs = null;
    entry.rolloverMode = null;
    userWidgetCache.delete(userId);
    userWidgetCache.set(userId, entry);
  } else {
    setBoundedLru(
      userWidgetCache,
      userId,
      {
        revision: nextRev,
        etag: null,
        nextTransitionMs: 0,
        completedPeriodKeys: null,
        completedRevision: 0,
        completedExpiresAtMs: null,
        rolloverMode: null,
      },
      MAX_USER_WIDGET_ENTRIES,
    );
  }
  return nextRev;
}

/**
 * Helper for non-route mutation writers (e.g., maintenance/rollover scripts)
 * to ensure user widget caches are invalidated immediately after a mutation.
 */
export async function withUserMutation<T>(
  userId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const result = await fn();
  bumpUserWidgetRevision(userId);
  return result;
}

/**
 * Compare-And-Set cache commit for `GET /api/widget/snapshot`:
 * writes ETag, transition boundary, and completedPeriodKeys ONLY if the user's
 * revision has not moved since `expectedRevision` was captured before DB reads.
 */
export function commitUserWidgetSnapshotCache(params: {
  userId: string;
  expectedRevision: number;
  etag: string;
  nextTransitionMs: number;
  completedPeriodKeys: Set<string>;
  completedExpiresAtMs: number;
  rolloverMode?: RolloverMode;
}): boolean {
  const { userWidgetCache } = getState();
  const entry = userWidgetCache.get(params.userId);
  if (!entry || entry.revision !== params.expectedRevision) {
    return false;
  }
  entry.etag = params.etag;
  entry.nextTransitionMs = params.nextTransitionMs;
  entry.completedPeriodKeys = params.completedPeriodKeys;
  entry.completedRevision = params.expectedRevision;
  entry.completedExpiresAtMs = params.completedExpiresAtMs;
  if (params.rolloverMode) {
    entry.rolloverMode = params.rolloverMode;
  }
  userWidgetCache.delete(params.userId);
  userWidgetCache.set(params.userId, entry);
  return true;
}

/**
 * Compare-And-Set cache commit for `GET /api/alarms/ack` `completedPeriodKeys`
 * repopulation on cache miss.
 */
export function commitUserCompletedPeriodKeysCache(params: {
  userId: string;
  expectedRevision: number;
  completedPeriodKeys: Set<string>;
  completedExpiresAtMs: number;
}): boolean {
  const { userWidgetCache } = getState();
  const entry = userWidgetCache.get(params.userId);
  if (!entry || entry.revision !== params.expectedRevision) {
    return false;
  }
  entry.completedPeriodKeys = params.completedPeriodKeys;
  entry.completedRevision = params.expectedRevision;
  entry.completedExpiresAtMs = params.completedExpiresAtMs;
  userWidgetCache.delete(params.userId);
  userWidgetCache.set(params.userId, entry);
  return true;
}

function stripOptionalWeakPrefix(rawTag: string): string {
  const trimmed = rawTag.trim();
  if (trimmed.startsWith('W/') || trimmed.startsWith('w/')) {
    return trimmed.slice(2).trim();
  }
  return trimmed;
}

/**
 * RFC 9110 weak ETag comparison (`If-None-Match` vs current weak ETag).
 * Handles single or comma-separated entity-tags safely.
 */
export function weakEtagMatches(
  ifNoneMatchHeader: string | null,
  currentEtag: string | null,
): boolean {
  if (!ifNoneMatchHeader || !currentEtag) return false;
  const target = stripOptionalWeakPrefix(currentEtag);
  if (!target.startsWith('"') || !target.endsWith('"')) return false;

  const candidates = ifNoneMatchHeader.split(',');
  for (const candidate of candidates) {
    const normalized = stripOptionalWeakPrefix(candidate);
    if (normalized === target) {
      return true;
    }
  }
  return false;
}

function makeAlarmAckCacheKey(userId: string, alarmKey: string): string {
  return `${userId}|${alarmKey}`;
}

export function getAlarmAckCache(
  userId: string,
  alarmKey: string,
  nowMs: number = Date.now(),
): AlarmAckCacheEntry | null {
  const { alarmAckCache } = getState();
  const key = makeAlarmAckCacheKey(userId, alarmKey);
  const entry = alarmAckCache.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    alarmAckCache.delete(key);
    return null;
  }
  alarmAckCache.delete(key);
  alarmAckCache.set(key, entry);
  return entry;
}

export function getAlarmAckWriteSeq(): number {
  return getState().alarmAckWriteSeq;
}

export function setAlarmAckCache(
  userId: string,
  alarmKey: string,
  entry: AlarmAckCacheEntry,
): void {
  const state = getState();
  state.alarmAckWriteSeq += 1;
  const key = makeAlarmAckCacheKey(userId, alarmKey);
  setBoundedLru(state.alarmAckCache, key, entry, MAX_ALARM_ACK_ENTRIES);
}

/**
 * Compare-And-Set cache commit for `GET /api/alarms/ack` cache-miss reads:
 * writes ONLY if no authoritative `POST /api/alarms/ack` write occurred while the
 * read was in flight, preventing stale negative-cache overwrites.
 */
export function commitAlarmAckReadCache(
  userId: string,
  alarmKey: string,
  entry: AlarmAckCacheEntry,
  expectedWriteSeq: number,
): boolean {
  const state = getState();
  if (state.alarmAckWriteSeq !== expectedWriteSeq) {
    return false;
  }
  const key = makeAlarmAckCacheKey(userId, alarmKey);
  setBoundedLru(state.alarmAckCache, key, entry, MAX_ALARM_ACK_ENTRIES);
  return true;
}

/**
 * Bounded in-memory fixed-window per-device rate limiter for zero-DB-hit
 * polling endpoints (`/api/widget/snapshot`, `/api/realtime/stream`, and `/api/alarms/ack`).
 */
export function checkInMemoryRateLimit(params: {
  bucketKey: string;
  limit: number;
  windowMs: number;
  nowMs?: number;
}): { allowed: boolean; retryAfterSec: number; remaining: number } {
  const { rateLimitBuckets } = getState();
  const nowMs = params.nowMs ?? Date.now();
  const existing = rateLimitBuckets.get(params.bucketKey);

  if (!existing || existing.resetAtMs <= nowMs) {
    const fresh: RateLimitBucket = {
      count: 1,
      resetAtMs: nowMs + params.windowMs,
    };
    setBoundedLru(
      rateLimitBuckets,
      params.bucketKey,
      fresh,
      MAX_RATE_LIMIT_BUCKETS,
    );
    return {
      allowed: true,
      retryAfterSec: 0,
      remaining: Math.max(0, params.limit - 1),
    };
  }

  if (existing.count >= params.limit) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((existing.resetAtMs - nowMs) / 1000),
    );
    return { allowed: false, retryAfterSec, remaining: 0 };
  }

  existing.count += 1;
  rateLimitBuckets.delete(params.bucketKey);
  rateLimitBuckets.set(params.bucketKey, existing);
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: Math.max(0, params.limit - existing.count),
  };
}

/**
 * Test-only reset helper for deterministic Vitest isolation.
 */
export function resetWidgetCacheForTests(options?: { bootId?: string }): void {
  const state = getState();
  state.userWidgetCache.clear();
  state.alarmAckCache.clear();
  state.rateLimitBuckets.clear();
  state.globalRevisionSeq = 0;
  state.announcementRev = 0;
  state.alarmAckWriteSeq = 0;
  state.processBootId = options?.bootId ?? randomBytes(4).toString('hex');
}
