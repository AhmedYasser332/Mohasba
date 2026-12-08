import { isIP } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendNotification, WebPushError } from 'web-push';
import { z } from 'zod';
import type { PushSubscriptionSummary } from '@/domain/types';
import {
  checkRateLimitBucket,
  hashRateLimitInput,
  RATE_LIMIT_POLICIES,
  recordRateLimitFailure,
  type RateLimitPolicy,
} from '../access/guard';
import { isWebPushConfigured, type RuntimeConfig } from '../config';
import { chunkArray } from '../db/pagination';
import { ServiceError } from '../errors';
import {
  BLOCKED_EXACT_HOSTS,
  BLOCKED_HOST_SUFFIXES,
  createPinnedHttpsAgent,
  isAllowedPushGatewayHost,
  parseIpv4Dotted,
  resolveAndValidatePublicHost,
  type DnsLookupAddress,
  type DnsLookupFn,
  type ResolvedPublicAddress,
} from '../security/ssrf';

export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;
export const PUSH_SEND_TIMEOUT_MS = 5000;
export const MAX_PUSH_FAILURE_COUNT = 10;

export const PUSH_TEST_RATE_LIMIT_POLICY: RateLimitPolicy =
  RATE_LIMIT_POLICIES.pushTestUser;

export type { DnsLookupAddress, DnsLookupFn };
export type SendNotificationFn = typeof sendNotification;
export type ResolvedPushAddress = ResolvedPublicAddress;

export type PushEndpointValidationResult =
  | { ok: true; url: string; resolved: ResolvedPushAddress[] }
  | { ok: false; reason: string };

export interface StoredPushSubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_label: string;
  session_version: number;
  failure_count: number;
  last_used_at: string | null;
  created_at: string;
}

export interface WebPushNotificationPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  badgeCount?: number;
}

export interface SendPushResult {
  ok: boolean;
  statusCode: number | null;
  gone: boolean;
  errorMessage?: string;
}

export const PushSubscribeInputSchema = z.object({
  endpoint: z.string().trim().min(10).max(2048),
  keys: z.object({
    p256dh: z.string().trim().min(10).max(512),
    auth: z.string().trim().min(8).max(256),
  }),
  device_label: z.string().trim().max(80).optional(),
});

export const PushUnsubscribeInputSchema = z.object({
  endpoint: z.string().trim().min(10).max(2048),
});

/**
 * Validates a Web Push subscription endpoint against strict HTTPS, port 443,
 * official browser push gateway allowlist, IP-literal rejection, and DNS-resolved
 * private/loopback/link-local/CGNAT/multicast/ULA SSRF rules.
 * Must be invoked at BOTH subscribe-time and send-time.
 */
export async function validatePushEndpointSafe(
  endpoint: string,
  dnsLookupImpl?: DnsLookupFn,
  options?: { extraAllowedHosts?: readonly string[] },
): Promise<PushEndpointValidationResult> {
  const trimmed = endpoint.trim();
  if (trimmed.length < 10 || trimmed.length > 2048) {
    return {
      ok: false,
      reason: 'Push endpoint URL length must be between 10 and 2048 characters.',
    };
  }

  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    return {
      ok: false,
      reason: 'Push endpoint URL must not contain whitespace or control characters.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'Invalid push endpoint URL.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Push endpoint URL must use https://.' };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return {
      ok: false,
      reason: 'Push endpoint URL must not contain embedded credentials.',
    };
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    return {
      ok: false,
      reason: 'Push endpoint URL must use standard HTTPS port 443.',
    };
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost || rawHost.endsWith('..')) {
    return { ok: false, reason: 'Invalid push endpoint hostname.' };
  }

  if (rawHost.startsWith('[') && rawHost.endsWith(']')) {
    return {
      ok: false,
      reason: 'IP-literal hostnames are not allowed for push endpoints.',
    };
  }

  const host = rawHost.endsWith('.') ? rawHost.slice(0, -1) : rawHost;
  if (!host || isIP(host) !== 0 || parseIpv4Dotted(host) !== null) {
    return {
      ok: false,
      reason: 'IP-literal hostnames are not allowed for push endpoints.',
    };
  }

  if (
    BLOCKED_EXACT_HOSTS.has(host) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    !host.includes('.')
  ) {
    return {
      ok: false,
      reason: 'Local or internal hostnames are not allowed for push endpoints.',
    };
  }

  if (!isAllowedPushGatewayHost(host, options?.extraAllowedHosts)) {
    return {
      ok: false,
      reason: 'Push endpoint host is not a supported browser Web Push service.',
    };
  }

  const dnsRes = await resolveAndValidatePublicHost(host, dnsLookupImpl);
  if (!dnsRes.ok) {
    return { ok: false, reason: dnsRes.reason };
  }

  return { ok: true, url: parsed.toString(), resolved: dnsRes.resolved };
}

function normalizeSubscriptionSummary(
  row: Record<string, unknown>,
): PushSubscriptionSummary {
  return {
    id: String(row.id),
    endpoint: String(row.endpoint),
    device_label: String(row.device_label ?? 'جهاز غير مسمى'),
    failure_count: Number(row.failure_count ?? 0),
    last_used_at:
      row.last_used_at === null || row.last_used_at === undefined
        ? null
        : String(row.last_used_at),
    created_at: String(row.created_at),
  };
}

export async function upsertPushSubscription(params: {
  supabase: SupabaseClient;
  userId: string;
  sessionVersion: number;
  input: z.infer<typeof PushSubscribeInputSchema>;
  dnsLookupImpl?: DnsLookupFn;
  extraAllowedHosts?: readonly string[];
}): Promise<PushSubscriptionSummary> {
  const {
    supabase,
    userId,
    sessionVersion,
    input,
    dnsLookupImpl,
    extraAllowedHosts,
  } = params;

  const check = await validatePushEndpointSafe(input.endpoint, dnsLookupImpl, {
    extraAllowedHosts,
  });
  if (!check.ok) {
    throw new ServiceError(400, 'INVALID_PUSH_ENDPOINT', check.reason);
  }

  // Enforce max 10 subscriptions per user ONLY when endpoint is not already owned by userId
  const { data: existingRows, error: listErr } = await supabase
    .from('push_subscriptions')
    .select('id, endpoint')
    .eq('user_id', userId);

  if (listErr) {
    throw new Error(`Failed checking push_subscriptions: ${listErr.message}`);
  }

  const ownedEndpoints = new Set(
    (existingRows ?? []).map((r) => String((r as { endpoint: unknown }).endpoint)),
  );
  if (
    !ownedEndpoints.has(check.url) &&
    ownedEndpoints.size >= MAX_PUSH_SUBSCRIPTIONS_PER_USER
  ) {
    throw new ServiceError(
      409,
      'PUSH_SUBSCRIPTION_LIMIT_REACHED',
      `Maximum of ${MAX_PUSH_SUBSCRIPTIONS_PER_USER} push devices per account reached.`,
    );
  }

  const deviceLabel =
    input.device_label && input.device_label.trim().length > 0
      ? input.device_label.trim()
      : 'جهاز غير مسمى';

  // Prevent silent cross-tenant row mutation on shared devices: remove any prior
  // subscription owned by another user for this endpoint so a fresh row/id is created.
  if (!ownedEndpoints.has(check.url)) {
    const deleteOther = supabase
      .from('push_subscriptions')
      .delete()
      .eq('endpoint', check.url);
    if (typeof (deleteOther as { neq?: unknown }).neq === 'function') {
      await (deleteOther as unknown as { neq: (col: string, val: string) => PromiseLike<unknown> }).neq(
        'user_id',
        userId,
      );
    }
  }

  const { data, error } = await supabase
    .from('push_subscriptions')
    .upsert(
      {
        user_id: userId,
        endpoint: check.url,
        p256dh: input.keys.p256dh,
        auth: input.keys.auth,
        device_label: deviceLabel,
        session_version: sessionVersion,
        failure_count: 0,
      },
      { onConflict: 'endpoint' },
    )
    .select('id, endpoint, device_label, failure_count, last_used_at, created_at')
    .single();

  if (error || !data) {
    throw new Error(
      `Failed saving push subscription: ${error?.message ?? 'missing row'}`,
    );
  }

  return normalizeSubscriptionSummary(data as Record<string, unknown>);
}

export function buildPushEndpointCandidates(endpoint: string): string[] {
  const trimmed = endpoint.trim();
  if (!trimmed) {
    return [];
  }
  const candidates = new Set<string>([trimmed]);
  try {
    candidates.add(new URL(trimmed).toString());
  } catch {
    // keep raw trimmed only
  }
  return Array.from(candidates);
}

export async function deletePushSubscriptionByEndpoint(params: {
  supabase: SupabaseClient;
  userId: string;
  endpoint: string;
}): Promise<{ deleted: true }> {
  const candidates = buildPushEndpointCandidates(params.endpoint);
  if (candidates.length === 0) {
    return { deleted: true };
  }

  const { error } = await params.supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', params.userId)
    .in('endpoint', candidates);

  if (error) {
    throw new Error(`Failed deleting push subscription: ${error.message}`);
  }

  return { deleted: true };
}

export async function listUserPushSubscriptions(params: {
  supabase: SupabaseClient;
  userId: string;
}): Promise<PushSubscriptionSummary[]> {
  const { data, error } = await params.supabase
    .from('push_subscriptions')
    .select('id, endpoint, device_label, failure_count, last_used_at, created_at')
    .eq('user_id', params.userId)
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(`Failed listing push subscriptions: ${error.message}`);
  }

  return (data ?? []).map((row) =>
    normalizeSubscriptionSummary(row as Record<string, unknown>),
  );
}

export async function deleteUserPushSubscriptionById(params: {
  supabase: SupabaseClient;
  userId: string;
  subscriptionId: string;
}): Promise<{ deleted: true; id: string }> {
  const { data, error } = await params.supabase
    .from('push_subscriptions')
    .delete()
    .eq('id', params.subscriptionId)
    .eq('user_id', params.userId)
    .select('id')
    .maybeSingle();

  if (error) {
    throw new Error(`Failed deleting push subscription: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(404, 'NOT_FOUND', 'Push subscription not found.');
  }

  return { deleted: true, id: String(data.id) };
}

function extractPushErrorStatusCode(err: unknown): number | null {
  if (err instanceof WebPushError) {
    return err.statusCode;
  }
  if (err && typeof err === 'object' && 'statusCode' in err) {
    const code = (err as { statusCode?: unknown }).statusCode;
    if (typeof code === 'number' && Number.isFinite(code)) {
      return code;
    }
  }
  return null;
}

export async function sendPushToSubscription(params: {
  config: RuntimeConfig;
  subscription: {
    endpoint: string;
    p256dh: string;
    auth: string;
  };
  payload: WebPushNotificationPayload;
  dnsLookupImpl?: DnsLookupFn;
  sendNotificationImpl?: SendNotificationFn;
}): Promise<SendPushResult> {
  const {
    config,
    subscription,
    payload,
    dnsLookupImpl,
    sendNotificationImpl = sendNotification,
  } = params;

  if (!isWebPushConfigured(config)) {
    return {
      ok: false,
      statusCode: null,
      gone: false,
      errorMessage: 'Web Push VAPID configuration is incomplete.',
    };
  }

  const endpointCheck = await validatePushEndpointSafe(
    subscription.endpoint,
    dnsLookupImpl,
    { extraAllowedHosts: config.pushExtraAllowedHosts },
  );
  if (!endpointCheck.ok) {
    return {
      ok: false,
      statusCode: null,
      gone: false,
      errorMessage: endpointCheck.reason,
    };
  }

  const serializedPayload = JSON.stringify({
    title: payload.title,
    body: payload.body,
    ...(payload.url !== undefined ? { url: payload.url } : {}),
    ...(payload.tag !== undefined ? { tag: payload.tag } : {}),
    ...(typeof payload.badgeCount === 'number' &&
    Number.isFinite(payload.badgeCount)
      ? { badgeCount: Math.max(0, Math.floor(payload.badgeCount)) }
      : {}),
  });

  const pinnedHost = new URL(endpointCheck.url).hostname;
  const agent = createPinnedHttpsAgent(pinnedHost, endpointCheck.resolved, {
    keepAlive: false,
  });

  // Hard wall-clock deadline (guards against Slowloris servers that reset Node's idle timeout)
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
  const deadlinePromise = new Promise<never>((_, reject) => {
    deadlineTimer = setTimeout(() => {
      agent.destroy();
      reject(new Error('Web Push request exceeded hard wall-clock deadline.'));
    }, PUSH_SEND_TIMEOUT_MS);
  });

  try {
    const res = await Promise.race([
      sendNotificationImpl(
        {
          endpoint: endpointCheck.url,
          keys: {
            p256dh: subscription.p256dh,
            auth: subscription.auth,
          },
        },
        serializedPayload,
        {
          vapidDetails: {
            subject: config.vapidSubject!,
            publicKey: config.vapidPublicKey!,
            privateKey: config.vapidPrivateKey!,
          },
          timeout: PUSH_SEND_TIMEOUT_MS,
          TTL: 3600,
          agent,
        },
      ),
      deadlinePromise,
    ]);

    return {
      ok: true,
      statusCode: res?.statusCode ?? 201,
      gone: false,
    };
  } catch (err) {
    const statusCode = extractPushErrorStatusCode(err);
    const gone = statusCode === 404 || statusCode === 410;
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      statusCode,
      gone,
      errorMessage: rawMsg.slice(0, 300),
    };
  } finally {
    if (deadlineTimer !== null) {
      clearTimeout(deadlineTimer);
    }
    agent.destroy();
  }
}

export interface PushOutcomeBatchEntry {
  subscriptionId: string;
  currentFailureCount: number;
  result: SendPushResult;
}

export async function recordPushDeliveryOutcomesBatch(params: {
  supabase: SupabaseClient;
  entries: readonly PushOutcomeBatchEntry[];
  nowIso: string;
}): Promise<{ prunedIds: string[] }> {
  const { supabase, entries, nowIso } = params;
  if (entries.length === 0) {
    return { prunedIds: [] };
  }

  const okIds: string[] = [];
  const pruneIds: string[] = [];
  const incrementByNextCount = new Map<number, string[]>();

  for (const entry of entries) {
    if (entry.result.ok) {
      okIds.push(entry.subscriptionId);
    } else if (entry.result.gone || entry.currentFailureCount + 1 >= MAX_PUSH_FAILURE_COUNT) {
      pruneIds.push(entry.subscriptionId);
    } else {
      const nextCount = entry.currentFailureCount + 1;
      const bucket = incrementByNextCount.get(nextCount);
      if (bucket) {
        bucket.push(entry.subscriptionId);
      } else {
        incrementByNextCount.set(nextCount, [entry.subscriptionId]);
      }
    }
  }

  const tasks: Array<PromiseLike<{ error: { message: string } | null }>> = [];
  for (const chunk of chunkArray(okIds, 100)) {
    tasks.push(
      supabase
        .from('push_subscriptions')
        .update({ failure_count: 0, last_used_at: nowIso })
        .in('id', chunk),
    );
  }
  for (const chunk of chunkArray(pruneIds, 100)) {
    tasks.push(supabase.from('push_subscriptions').delete().in('id', chunk));
  }
  for (const [nextCount, ids] of incrementByNextCount.entries()) {
    for (const chunk of chunkArray(ids, 100)) {
      tasks.push(
        supabase
          .from('push_subscriptions')
          .update({ failure_count: nextCount })
          .in('id', chunk),
      );
    }
  }

  await Promise.allSettled(tasks);
  return { prunedIds: pruneIds };
}

export async function recordPushDeliveryOutcome(params: {
  supabase: SupabaseClient;
  subscriptionId: string;
  currentFailureCount: number;
  result: SendPushResult;
  nowIso: string;
}): Promise<{ pruned: boolean }> {
  const { supabase, subscriptionId, currentFailureCount, result, nowIso } = params;

  if (result.ok) {
    const { error } = await supabase
      .from('push_subscriptions')
      .update({
        failure_count: 0,
        last_used_at: nowIso,
      })
      .eq('id', subscriptionId);
    if (error) {
      console.warn('[web-push] failed updating last_used_at:', error.message);
    }
    return { pruned: false };
  }

  if (result.gone) {
    const { error } = await supabase
      .from('push_subscriptions')
      .delete()
      .eq('id', subscriptionId);
    if (error) {
      console.warn('[web-push] failed pruning gone subscription:', error.message);
    }
    return { pruned: true };
  }

  const nextFailures = currentFailureCount + 1;
  if (nextFailures >= MAX_PUSH_FAILURE_COUNT) {
    const { error } = await supabase
      .from('push_subscriptions')
      .delete()
      .eq('id', subscriptionId);
    if (error) {
      console.warn('[web-push] failed pruning failed subscription:', error.message);
    }
    return { pruned: true };
  }

  const { error } = await supabase
    .from('push_subscriptions')
    .update({ failure_count: nextFailures })
    .eq('id', subscriptionId);
  if (error) {
    console.warn('[web-push] failed incrementing failure_count:', error.message);
  }
  return { pruned: false };
}

export async function sendTestWebPush(params: {
  config: RuntimeConfig;
  supabase: SupabaseClient;
  userId: string;
  sessionVersion: number;
  dnsLookupImpl?: DnsLookupFn;
  sendNotificationImpl?: SendNotificationFn;
  nowMs?: number;
}): Promise<{ sent: number; failed: number; pruned: number }> {
  const {
    config,
    supabase,
    userId,
    sessionVersion,
    dnsLookupImpl,
    sendNotificationImpl,
    nowMs = Date.now(),
  } = params;

  if (!isWebPushConfigured(config)) {
    throw new ServiceError(
      400,
      'WEB_PUSH_NOT_CONFIGURED',
      'Web Push VAPID is not configured on this server.',
    );
  }

  const bucketKey = await hashRateLimitInput(
    `push-test:${userId}`,
    config.sessionSecret,
  );
  const bucket = await checkRateLimitBucket(supabase, bucketKey, nowMs);
  if (bucket.locked) {
    const retryAfterSec = Math.max(1, bucket.retryAfterSec);
    throw new ServiceError(
      429,
      'RATE_LIMITED',
      'Too many test push requests. Please wait before trying again.',
      { retry_after_sec: retryAfterSec },
      { 'Retry-After': String(retryAfterSec) },
    );
  }

  const { data: rows, error: listErr } = await supabase
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth, session_version, failure_count')
    .eq('user_id', userId);

  if (listErr) {
    throw new Error(`Failed loading push subscriptions: ${listErr.message}`);
  }

  const allSubs = (rows ?? []) as Array<{
    id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    session_version: number;
    failure_count: number;
  }>;

  const activeSubs = allSubs.filter(
    (sub) => Number(sub.session_version) === sessionVersion,
  );

  if (activeSubs.length === 0) {
    throw new ServiceError(
      400,
      'NO_PUSH_SUBSCRIPTIONS',
      'No active push subscriptions found for this account.',
    );
  }

  await recordRateLimitFailure(
    supabase,
    bucketKey,
    PUSH_TEST_RATE_LIMIT_POLICY,
    nowMs,
  );

  const nowIso = new Date(nowMs).toISOString();
  const payload: WebPushNotificationPayload = {
    title: 'جدول المحاسبة — تنبيه تجريبي',
    body: 'تنبيه تجريبي من جدول المحاسبة — إشعارات المتصفح تعمل بنجاح.',
    url: '/?view=settings',
    tag: 'mohasba-test-push',
  };

  let sent = 0;
  let failed = 0;
  let pruned = 0;
  const CONCURRENCY = 5;

  for (let i = 0; i < activeSubs.length; i += CONCURRENCY) {
    const batch = activeSubs.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (sub) => {
        const result = await sendPushToSubscription({
          config,
          subscription: {
            endpoint: sub.endpoint,
            p256dh: sub.p256dh,
            auth: sub.auth,
          },
          payload,
          dnsLookupImpl,
          sendNotificationImpl,
        });
        const outcome = await recordPushDeliveryOutcome({
          supabase,
          subscriptionId: String(sub.id),
          currentFailureCount: Number(sub.failure_count ?? 0),
          result,
          nowIso,
        });
        return { result, pruned: outcome.pruned };
      }),
    );

    for (const item of results) {
      if (item.result.ok) {
        sent += 1;
      } else {
        failed += 1;
        if (item.pruned) {
          pruned += 1;
        }
      }
    }
  }

  return { sent, failed, pruned };
}
