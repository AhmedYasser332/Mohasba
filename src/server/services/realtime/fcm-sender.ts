import { createSign } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isFcmConfigured, type RuntimeConfig } from '../../config';
import { fetchAllRangePages } from '../../db/pagination';
import { createServerSupabaseClient } from '../../db/supabase';
import { getLiveRuntimeLimits } from '../runtime-policy-cache';
import type { AlarmAckAction } from '../widget-cache';

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const OAUTH_TTL_MS = 50 * 60_000;
const SYNC_DEBOUNCE_MS = 2_000;
const NO_FCM_CACHE_TTL_MS = 5 * 60_000;
const NO_FCM_CACHE_MAX = 5_000;
const HOURLY_WINDOW_MS = 60 * 60_000;
const DEFAULT_HOURLY_SOFT_HIGH_CAP = 40;
const DEFAULT_HOURLY_HARD_CAP = 100;
const MAX_PENDING_SYNC_USERS = 2_000;
const MAX_HOURLY_BUCKETS = 5_000;
const FCM_REQUEST_TIMEOUT_MS = 5_000;
const BROADCAST_CONCURRENCY = 10;

interface PendingSyncPing {
  timer: ReturnType<typeof setTimeout>;
  rev: number;
  /**
   * Intersection exclusion semantics:
   * - `undefined` means no event recorded yet.
   * - `string` means every event in this 2s window came from this exact deviceTokenId.
   * - `null` means at least one event came from Web or a different device, so NO device is excluded.
   */
  excludeDeviceTokenId: string | null | undefined;
  supabase: SupabaseClient | null;
  config: RuntimeConfig;
}

interface HourlyCounter {
  count: number;
  resetAtMs: number;
}

interface CachedAccessToken {
  projectKey: string;
  token: string;
  expiresAtMs: number;
}

interface FcmGlobalState {
  pendingSync: Map<string, PendingSyncPing>;
  hourlyCounters: Map<string, HourlyCounter>;
  noFcmTargetUntilMs: Map<string, number>;
  cachedToken: CachedAccessToken | null;
  inFlightTokenPromise: Promise<string | null> | null;
}

const FCM_GLOBAL_SYMBOL = Symbol.for('mohasba.realtime.fcm.v1');

function getFcmState(): FcmGlobalState {
  const g = globalThis as Record<symbol, FcmGlobalState | undefined>;
  let state = g[FCM_GLOBAL_SYMBOL];
  if (!state) {
    state = {
      pendingSync: new Map<string, PendingSyncPing>(),
      hourlyCounters: new Map<string, HourlyCounter>(),
      noFcmTargetUntilMs: new Map<string, number>(),
      cachedToken: null,
      inFlightTokenPromise: null,
    };
    g[FCM_GLOBAL_SYMBOL] = state;
  } else if (!state.noFcmTargetUntilMs) {
    state.noFcmTargetUntilMs = new Map<string, number>();
  }
  return state;
}

export function invalidateUserFcmTargetCache(userId: string): void {
  getFcmState().noFcmTargetUntilMs.delete(userId);
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function setBoundedMap<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxSize: number,
): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function buildServiceAccountJwt(
  clientEmail: string,
  privateKeyPem: string,
  nowSec: number,
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      sub: clientEmail,
      aud: OAUTH_TOKEN_URL,
      scope: FCM_SCOPE,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKeyPem);
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

async function fetchGoogleAccessToken(
  config: RuntimeConfig,
  fetchImpl: typeof fetch,
  forceRefresh = false,
): Promise<string | null> {
  if (!isFcmConfigured(config)) return null;
  const projectKey = `${config.fcmProjectId}|${config.fcmClientEmail}`;
  const state = getFcmState();
  const nowMs = Date.now();

  if (
    !forceRefresh &&
    state.cachedToken &&
    state.cachedToken.projectKey === projectKey &&
    state.cachedToken.expiresAtMs > nowMs
  ) {
    return state.cachedToken.token;
  }

  if (forceRefresh) {
    state.cachedToken = null;
  }

  if (state.inFlightTokenPromise) {
    return state.inFlightTokenPromise;
  }

  let task: Promise<string | null> | null = null;
  task = (async () => {
    try {
      const jwt = buildServiceAccountJwt(
        config.fcmClientEmail!,
        config.fcmPrivateKey!,
        Math.floor(Date.now() / 1000),
      );
      const body = new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwt,
      });
      const res = await fetchImpl(OAUTH_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const json = (await res.json()) as { access_token?: string };
      if (!json.access_token) return null;
      state.cachedToken = {
        projectKey,
        token: json.access_token,
        expiresAtMs: Date.now() + OAUTH_TTL_MS,
      };
      return json.access_token;
    } catch {
      return null;
    } finally {
      if (state.inFlightTokenPromise === task) {
        state.inFlightTokenPromise = null;
      }
    }
  })();

  state.inFlightTokenPromise = task;
  return task;
}

function consumeHourlyFcmQuota(
  userId: string,
  caps?: { softHighCap?: number; hardCap?: number },
  nowMs: number = Date.now(),
): { allowed: boolean; priority: 'high' | 'normal' } {
  const softCap = Math.max(1, caps?.softHighCap ?? DEFAULT_HOURLY_SOFT_HIGH_CAP);
  const hardCap = Math.max(softCap, caps?.hardCap ?? DEFAULT_HOURLY_HARD_CAP);
  const state = getFcmState();
  const existing = state.hourlyCounters.get(userId);
  if (!existing || existing.resetAtMs <= nowMs) {
    setBoundedMap(
      state.hourlyCounters,
      userId,
      { count: 1, resetAtMs: nowMs + HOURLY_WINDOW_MS },
      MAX_HOURLY_BUCKETS,
    );
    return { allowed: true, priority: 'high' };
  }
  if (existing.count >= hardCap) {
    return { allowed: false, priority: 'normal' };
  }
  existing.count += 1;
  setBoundedMap(state.hourlyCounters, userId, existing, MAX_HOURLY_BUCKETS);
  return {
    allowed: true,
    priority: existing.count > softCap ? 'normal' : 'high',
  };
}

function isTokenPermanentlyInvalid(status: number, bodyText: string): boolean {
  if (status === 404 && bodyText.includes('UNREGISTERED')) {
    return true;
  }
  if (
    status === 400 &&
    bodyText.includes('INVALID_ARGUMENT') &&
    /registration token|not a valid fcm/i.test(bodyText)
  ) {
    return true;
  }
  return false;
}

async function pruneStaleFcmToken(
  supabase: SupabaseClient,
  deviceTokenId: string,
  staleFcmToken: string,
): Promise<void> {
  try {
    await supabase
      .from('device_tokens')
      .update({ fcm_token: null, fcm_token_updated_at: null })
      .eq('id', deviceTokenId)
      .eq('fcm_token', staleFcmToken);
  } catch {
    // best-effort prune
  }
}

async function sendSingleFcmMessage(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  deviceTokenId: string;
  fcmToken: string;
  data: Record<string, string>;
  priority: 'high' | 'normal';
  collapseKey: string;
  ttl: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const fetchImpl = params.fetchImpl ?? fetch;
  if (!isFcmConfigured(params.config)) return false;

  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(params.config.fcmProjectId!)}/messages:send`;
  const payload = JSON.stringify({
    message: {
      token: params.fcmToken,
      data: params.data,
      android: {
        priority: params.priority,
        collapse_key: params.collapseKey,
        ttl: params.ttl,
      },
    },
  });

  const attempt = async (forceRefreshToken: boolean): Promise<Response | null> => {
    const accessToken = await fetchGoogleAccessToken(
      params.config,
      fetchImpl,
      forceRefreshToken,
    );
    if (!accessToken) return null;
    try {
      return await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: payload,
        signal: AbortSignal.timeout(FCM_REQUEST_TIMEOUT_MS),
      });
    } catch {
      return null;
    }
  };

  let res = await attempt(false);
  if (res && res.status === 401) {
    await res.body?.cancel().catch(() => {});
    res = await attempt(true);
  }
  if (!res) return false;
  if (res.ok) {
    await res.body?.cancel().catch(() => {});
    return true;
  }

  const errText = await res.text().catch(() => '');
  console.warn('[Mohasba] FCM send failed:', {
    status: res.status,
    deviceIdPrefix: params.deviceTokenId.slice(0, 8),
    permanentInvalid: isTokenPermanentlyInvalid(res.status, errText),
  });
  if (isTokenPermanentlyInvalid(res.status, errText)) {
    await pruneStaleFcmToken(
      params.supabase,
      params.deviceTokenId,
      params.fcmToken,
    );
  }
  return false;
}

async function loadUserActiveFcmTargets(
  supabase: SupabaseClient,
  userId: string,
  excludeDeviceTokenId: string | null,
): Promise<Array<{ id: string; fcm_token: string }> | null> {
  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from('device_tokens')
    .select('id, fcm_token')
    .eq('user_id', userId)
    .is('revoked_at', null)
    .gt('expires_at', nowIso)
    .not('fcm_token', 'is', null);

  if (error || !data) return null;
  const targets: Array<{ id: string; fcm_token: string }> = [];
  for (const row of data as Array<Record<string, unknown>>) {
    const id = String(row.id ?? '');
    const token = typeof row.fcm_token === 'string' ? row.fcm_token.trim() : '';
    if (!id || !token) continue;
    if (excludeDeviceTokenId && id === excludeDeviceTokenId) continue;
    targets.push({ id, fcm_token: token });
  }
  return targets;
}

async function executeUserSyncPing(
  pending: {
    supabase: SupabaseClient | null;
    config: RuntimeConfig;
    userId: string;
    rev: number;
    excludeDeviceTokenId: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  if (!isFcmConfigured(pending.config)) return 0;

  const state = getFcmState();
  const cachedNoneUntil = state.noFcmTargetUntilMs.get(pending.userId) ?? 0;
  if (cachedNoneUntil > Date.now()) {
    return 0;
  }

  const supabase =
    pending.supabase ?? createServerSupabaseClient(pending.config);
  const allTargets = await loadUserActiveFcmTargets(
    supabase,
    pending.userId,
    null,
  );
  if (allTargets === null) {
    // Transient DB error — do NOT poison the negative cache
    return 0;
  }
  if (allTargets.length === 0) {
    setBoundedMap(
      state.noFcmTargetUntilMs,
      pending.userId,
      Date.now() + NO_FCM_CACHE_TTL_MS,
      NO_FCM_CACHE_MAX,
    );
    return 0;
  }

  const targets = pending.excludeDeviceTokenId
    ? allTargets.filter((t) => t.id !== pending.excludeDeviceTokenId)
    : allTargets;
  if (targets.length === 0) return 0;

  // Consume hourly quota ONLY when at least one non-source device will actually be woken
  const { limits } = await getLiveRuntimeLimits({
    supabase,
    config: pending.config,
  });
  const quota = consumeHourlyFcmQuota(pending.userId, {
    softHighCap: limits.fcm_hourly_soft_high_cap,
    hardCap: limits.fcm_hourly_hard_cap,
  });
  if (!quota.allowed) return 0;

  let sent = 0;
  await Promise.allSettled(
    targets.map(async (target) => {
      const ok = await sendSingleFcmMessage({
        supabase,
        config: pending.config,
        deviceTokenId: target.id,
        fcmToken: target.fcm_token,
        data: {
          kind: 'sync',
          rev: String(pending.rev),
          ts: String(Date.now()),
        },
        priority: quota.priority,
        collapseKey: 'mohasba_sync',
        ttl: '300s',
        fetchImpl,
      });
      if (ok) sent += 1;
    }),
  );
  return sent;
}

/**
 * Schedules a 2s trailing-debounced Zero-PII FCM `sync` ping for a user's
 * Android devices. Uses intersection semantics for `excludeDeviceTokenId`:
 * a device is excluded ONLY if every mutation in the 2s window originated from it.
 */
export function scheduleFcmSyncPing(
  supabase: SupabaseClient | null,
  config: RuntimeConfig,
  userId: string,
  params: {
    rev: number;
    sourceDeviceTokenId: string | null;
    debounceMs?: number;
    fetchImpl?: typeof fetch;
  },
): void {
  if (!isFcmConfigured(config)) return;
  const state = getFcmState();
  const cachedNoneUntil = state.noFcmTargetUntilMs.get(userId) ?? 0;
  if (cachedNoneUntil > Date.now()) return;
  const existing = state.pendingSync.get(userId);
  const delayMs = params.debounceMs ?? SYNC_DEBOUNCE_MS;

  let nextExclude: string | null;
  if (!existing) {
    nextExclude = params.sourceDeviceTokenId ?? null;
  } else {
    clearTimeout(existing.timer);
    if (
      existing.excludeDeviceTokenId &&
      params.sourceDeviceTokenId &&
      existing.excludeDeviceTokenId === params.sourceDeviceTokenId
    ) {
      nextExclude = existing.excludeDeviceTokenId;
    } else {
      nextExclude = null;
    }
  }

  const nextRev = Math.max(existing?.rev ?? 0, params.rev);

  const timer = setTimeout(() => {
    const current = state.pendingSync.get(userId);
    if (!current || current.timer !== timer) return;
    state.pendingSync.delete(userId);
    void executeUserSyncPing(
      {
        supabase: current.supabase,
        config: current.config,
        userId,
        rev: current.rev,
        excludeDeviceTokenId: current.excludeDeviceTokenId ?? null,
      },
      params.fetchImpl,
    ).catch(() => {});
  }, delayMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  setBoundedMap(
    state.pendingSync,
    userId,
    {
      timer,
      rev: nextRev,
      excludeDeviceTokenId: nextExclude,
      supabase,
      config,
    },
    MAX_PENDING_SYNC_USERS,
  );
}

/**
 * Immediately sends a high-priority Zero-PII FCM `alarm_ack` ping to the user's
 * other active Android devices (no 2s debounce).
 */
export async function sendFcmAlarmAck(
  supabase: SupabaseClient,
  config: RuntimeConfig,
  userId: string,
  params: {
    alarmKey: string;
    action: AlarmAckAction;
    excludeDeviceTokenId: string | null;
    fetchImpl?: typeof fetch;
  },
): Promise<number> {
  if (!isFcmConfigured(config)) return 0;

  const targets = await loadUserActiveFcmTargets(
    supabase,
    userId,
    params.excludeDeviceTokenId,
  );
  if (!targets || targets.length === 0) return 0;

  let sent = 0;
  await Promise.allSettled(
    targets.map(async (target) => {
      const ok = await sendSingleFcmMessage({
        supabase,
        config,
        deviceTokenId: target.id,
        fcmToken: target.fcm_token,
        data: {
          kind: 'alarm_ack',
          alarmKey: params.alarmKey,
          action: params.action,
          ts: String(Date.now()),
        },
        priority: 'high',
        collapseKey: 'mohasba_alarm_ack',
        ttl: '120s',
        fetchImpl: params.fetchImpl,
      });
      if (ok) sent += 1;
    }),
  );
  return sent;
}

/**
 * Detached paginated Zero-PII broadcast for newly active public Owner Announcements
 * to opted-in (`fcm_announcements_enabled = true`) active non-suspended Android devices.
 */
export async function sendFcmAnnouncementBroadcast(
  supabase: SupabaseClient,
  config: RuntimeConfig,
  params: {
    announcementId: string;
    title: string;
    body: string;
    fetchImpl?: typeof fetch;
  },
): Promise<number> {
  if (!isFcmConfigured(config)) return 0;

  const nowIso = new Date().toISOString();
  const rows = await fetchAllRangePages<Record<string, unknown>>(
    async (from, to) => {
      const res = await supabase
        .from('device_tokens')
        .select('id, fcm_token, users!inner(is_active)')
        .eq('users.is_active', true)
        .eq('fcm_announcements_enabled', true)
        .is('revoked_at', null)
        .gt('expires_at', nowIso)
        .not('fcm_token', 'is', null)
        .order('id', { ascending: true })
        .range(from, to);
      return {
        data: (res.data ?? null) as Record<string, unknown>[] | null,
        error: res.error,
      };
    },
    { pageSize: 500, label: 'fcm.announcementBroadcast' },
  );

  const targets: Array<{ id: string; fcm_token: string }> = [];
  for (const row of rows) {
    const id = String(row.id ?? '');
    const token = typeof row.fcm_token === 'string' ? row.fcm_token.trim() : '';
    if (id && token) {
      targets.push({ id, fcm_token: token });
    }
  }
  if (targets.length === 0) return 0;

  const safeTitle = params.title.trim().slice(0, 120);
  const safeBody = params.body.trim().slice(0, 240);
  let sent = 0;

  for (let i = 0; i < targets.length; i += BROADCAST_CONCURRENCY) {
    const batch = targets.slice(i, i + BROADCAST_CONCURRENCY);
    await Promise.allSettled(
      batch.map(async (target) => {
        const ok = await sendSingleFcmMessage({
          supabase,
          config,
          deviceTokenId: target.id,
          fcmToken: target.fcm_token,
          data: {
            kind: 'announcement',
            announcementId: params.announcementId,
            title: safeTitle,
            body: safeBody,
            ts: String(Date.now()),
          },
          priority: 'normal',
          collapseKey: 'mohasba_announcement',
          ttl: '3600s',
          fetchImpl: params.fetchImpl,
        });
        if (ok) sent += 1;
      }),
    );
  }
  return sent;
}

export function resetFcmSenderForTests(): void {
  const state = getFcmState();
  for (const pending of state.pendingSync.values()) {
    clearTimeout(pending.timer);
  }
  state.pendingSync.clear();
  state.hourlyCounters.clear();
  state.noFcmTargetUntilMs.clear();
  state.cachedToken = null;
  state.inFlightTokenPromise = null;
}
