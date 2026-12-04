import dns from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendNotification, WebPushError } from 'web-push';
import { z } from 'zod';
import type { PushSubscriptionSummary } from '@/domain/types';
import {
  checkRateLimitBucket,
  hashRateLimitInput,
  recordRateLimitFailure,
  type RateLimitPolicy,
} from '../access/guard';
import { isWebPushConfigured, type RuntimeConfig } from '../config';
import { ServiceError } from '../errors';

export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 10;
export const PUSH_SEND_TIMEOUT_MS = 5000;
export const MAX_PUSH_FAILURE_COUNT = 10;

export const PUSH_TEST_RATE_LIMIT_POLICY: RateLimitPolicy = {
  maxAttempts: 5,
  lockMs: 120_000,
  windowMs: 15 * 60_000,
};

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<DnsLookupAddress[]>;

export type SendNotificationFn = typeof sendNotification;

export interface ResolvedPushAddress {
  address: string;
  family: 4 | 6;
}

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

const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'metadata',
  'metadata.goog',
  'metadata.google.internal',
]);

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
] as const;

function defaultDnsLookup(
  hostname: string,
  options: { all: true },
): Promise<DnsLookupAddress[]> {
  return dns.lookup(hostname, options);
}

function parseIpv4Dotted(host: string): [number, number, number, number] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return null;
  }
  const parts = host.split('.').map((p) => Number(p));
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return null;
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

function isBlockedIpv4(a: number, b: number, c: number, d: number): boolean {
  if (
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return true;
  }

  // 0.0.0.0/8 (unspecified / this-network)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local / cloud IMDS)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;

  return false;
}

function parseIpv6Hextets(rawInner: string): number[] | null {
  if (!rawInner || rawInner.includes('%')) {
    return null;
  }

  let input = rawInner;
  const lastColon = input.lastIndexOf(':');
  if (lastColon !== -1 && input.slice(lastColon + 1).includes('.')) {
    const ipv4 = parseIpv4Dotted(input.slice(lastColon + 1));
    if (!ipv4) return null;
    const hi = ((ipv4[0] << 8) | ipv4[1]).toString(16);
    const lo = ((ipv4[2] << 8) | ipv4[3]).toString(16);
    input = `${input.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = input.split('::');
  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/i.test(token)) {
        return null;
      }
      out.push(parseInt(token, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]!);
  const right = parseSide(doubleColonParts[1]!);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }

  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6(h: readonly number[]): boolean {
  if (h.length !== 8) return true;

  // ::/96 (:: unspecified, ::1 loopback, and IPv4-compatible IPv6)
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0
  ) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) -> unwrap into IPv4 check
  if (
    h[0] === 0 &&
    h[1] === 0 &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0xffff
  ) {
    const a = (h[6]! >> 8) & 0xff;
    const b = h[6]! & 0xff;
    const c = (h[7]! >> 8) & 0xff;
    const d = h[7]! & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }

  // 100::/64 (discard-only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
    return true;
  }

  // fc00::/7 (Unique Local Address)
  if ((h[0]! & 0xfe00) === 0xfc00) {
    return true;
  }

  // fe80::/10 (Link-Local)
  if ((h[0]! & 0xffc0) === 0xfe80) {
    return true;
  }

  // fec0::/10 (Deprecated Site-Local)
  if ((h[0]! & 0xffc0) === 0xfec0) {
    return true;
  }

  // ff00::/8 (Multicast)
  if ((h[0]! & 0xff00) === 0xff00) {
    return true;
  }

  // 64:ff9b::/96 (NAT64 well-known prefix) -> unwrap embedded IPv4
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    h[2] === 0 &&
    h[3] === 0 &&
    h[4] === 0 &&
    h[5] === 0
  ) {
    const a = (h[6]! >> 8) & 0xff;
    const b = h[6]! & 0xff;
    const c = (h[7]! >> 8) & 0xff;
    const d = h[7]! & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }

  // 64:ff9b:1::/48 (NAT64 local-use)
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) {
    return true;
  }

  return false;
}

function isBlockedResolvedIp(rawAddress: string): boolean {
  const addr = rawAddress.trim();
  if (!addr || addr.includes('%')) {
    return true;
  }

  const ipv4 = parseIpv4Dotted(addr);
  if (ipv4) {
    return isBlockedIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }

  const ipv6 = parseIpv6Hextets(addr);
  if (ipv6) {
    return isBlockedIpv6(ipv6);
  }

  // Fail closed on unparseable address
  return true;
}

/**
 * Validates a Web Push subscription endpoint against strict HTTPS, port, IP-literal,
 * and DNS-resolved private/loopback/link-local/CGNAT/multicast/ULA SSRF rules.
 * Must be invoked at BOTH subscribe-time and send-time.
 */
export async function validatePushEndpointSafe(
  endpoint: string,
  dnsLookupImpl: DnsLookupFn = defaultDnsLookup,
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

  // Reject bracketed IPv6 literals and any IP-literal hostname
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

  let records: DnsLookupAddress[];
  try {
    records = await dnsLookupImpl(host, { all: true });
  } catch {
    return {
      ok: false,
      reason: 'Failed resolving push endpoint hostname via DNS.',
    };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return {
      ok: false,
      reason: 'Push endpoint hostname did not resolve to any IP address.',
    };
  }

  const resolved: ResolvedPushAddress[] = [];
  for (const record of records) {
    if (
      !record ||
      typeof record.address !== 'string' ||
      isBlockedResolvedIp(record.address)
    ) {
      return {
        ok: false,
        reason:
          'Push endpoint resolved to a private, loopback, link-local, or reserved IP address.',
      };
    }
    const address = record.address.trim();
    const detectedFamily = isIP(address);
    const family: 4 | 6 =
      detectedFamily === 6 || (detectedFamily === 0 && record.family === 6)
        ? 6
        : 4;
    resolved.push({ address, family });
  }

  return { ok: true, url: parsed.toString(), resolved };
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
}): Promise<PushSubscriptionSummary> {
  const { supabase, userId, sessionVersion, input, dnsLookupImpl } = params;

  const check = await validatePushEndpointSafe(input.endpoint, dnsLookupImpl);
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

function createPinnedPushHttpsAgent(
  expectedHost: string,
  resolved: readonly ResolvedPushAddress[],
): https.Agent {
  const normalizedExpectedHost = expectedHost.toLowerCase().replace(/\.$/, '');
  const lookup: NonNullable<https.AgentOptions['lookup']> = (
    hostname,
    options,
    cb,
  ) => {
    const callback = (
      typeof options === 'function' ? options : cb
    ) as unknown as (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void;
    const opts =
      typeof options === 'object' && options !== null ? options : {};

    const normalizedHostname = hostname.toLowerCase().replace(/\.$/, '');
    if (normalizedHostname !== normalizedExpectedHost) {
      const err = new Error(
        `Pinned DNS lookup rejected unexpected hostname: ${hostname}`,
      ) as NodeJS.ErrnoException;
      err.code = 'ENOTFOUND';
      if (opts.all) {
        callback(err, []);
      } else {
        callback(err, '');
      }
      return;
    }

    const requestedFamily =
      opts.family === 4 || opts.family === 6 ? opts.family : undefined;
    const matching = requestedFamily
      ? resolved.filter((r) => r.family === requestedFamily)
      : resolved;

    if (matching.length === 0) {
      const err = new Error(
        `No validated address for family ${String(requestedFamily)}`,
      ) as NodeJS.ErrnoException;
      err.code = 'ENOTFOUND';
      if (opts.all) {
        callback(err, []);
      } else {
        callback(err, '');
      }
      return;
    }

    if (opts.all) {
      callback(
        null,
        matching.map((r) => ({ address: r.address, family: r.family })),
      );
      return;
    }

    const first = matching[0]!;
    callback(null, first.address, first.family);
  };

  return new https.Agent({
    keepAlive: false,
    lookup,
  });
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
  const agent = createPinnedPushHttpsAgent(pinnedHost, endpointCheck.resolved);

  try {
    const res = await sendNotificationImpl(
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
    );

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
    agent.destroy();
  }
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
    await supabase
      .from('push_subscriptions')
      .update({
        failure_count: 0,
        last_used_at: nowIso,
      })
      .eq('id', subscriptionId);
    return { pruned: false };
  }

  if (result.gone) {
    await supabase.from('push_subscriptions').delete().eq('id', subscriptionId);
    return { pruned: true };
  }

  const nextFailures = currentFailureCount + 1;
  if (nextFailures >= MAX_PUSH_FAILURE_COUNT) {
    await supabase.from('push_subscriptions').delete().eq('id', subscriptionId);
    return { pruned: true };
  }

  await supabase
    .from('push_subscriptions')
    .update({ failure_count: nextFailures })
    .eq('id', subscriptionId);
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
    throw new ServiceError(
      429,
      'RATE_LIMITED',
      'Too many test push requests. Please wait before trying again.',
      { retry_after_sec: bucket.retryAfterSec },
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
