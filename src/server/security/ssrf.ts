/**
 * Shared Node.js SSRF protection, DNS-pinned HTTPS agent, and bounded HTTPS transport.
 * Used by BOTH Web Push (`web-push-service.ts`) and `ntfy` (`ntfy-url.ts` / `ntfy-dispatcher.ts`).
 */
import dns from 'node:dns/promises';
import https from 'node:https';
import { isIP } from 'node:net';

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<DnsLookupAddress[]>;

export interface ResolvedPublicAddress {
  address: string;
  family: 4 | 6;
}

export type SafeHttpsUrlValidationResult =
  | { ok: true; url: string; host: string; resolved: ResolvedPublicAddress[] }
  | { ok: false; reason: string };

export const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024; // 16 KiB cap against response-bomb OOM
const DNS_CACHE_TTL_MS = 60_000;
const DNS_NEGATIVE_CACHE_TTL_MS = 60_000;
const DNS_CACHE_MAX_ENTRIES = 256;
const DNS_RESOLVE_TIMEOUT_MS = 2_500;
const DNS_HARD_DEADLINE_MS = 3_000;

const dnsCache = new Map<string, { expiresAt: number; records: DnsLookupAddress[] }>();
const negativeDnsCache = new Map<string, { expiresAt: number }>();

export function clearDnsCachesForTests(): void {
  dnsCache.clear();
  negativeDnsCache.clear();
}

function setBoundedCache<T>(
  map: Map<string, T>,
  key: string,
  value: T,
  maxEntries: number,
): void {
  if (map.size >= maxEntries) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) {
      map.delete(firstKey);
    }
  }
  map.set(key, value);
}

export const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'metadata',
  'metadata.goog',
  'metadata.google.internal',
]);

export const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
] as const;

export const DEFAULT_ALLOWED_PUSH_HOST_EXACT = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
]);

export const DEFAULT_ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.apple.com',
  '.notify.windows.com',
  '.push.services.mozilla.com',
  '.fcm.googleapis.com',
] as const;

export function isAllowedPushGatewayHost(
  host: string,
  extraAllowedHosts: readonly string[] = [],
): boolean {
  const normalized = host.trim().toLowerCase().replace(/\.$/, '');
  if (!normalized) return false;

  if (DEFAULT_ALLOWED_PUSH_HOST_EXACT.has(normalized)) {
    return true;
  }
  if (DEFAULT_ALLOWED_PUSH_HOST_SUFFIXES.some((s) => normalized.endsWith(s))) {
    return true;
  }
  for (const rawExtra of extraAllowedHosts) {
    const extra = rawExtra.trim().toLowerCase().replace(/\.$/, '');
    if (!extra) continue;
    if (extra.startsWith('.')) {
      if (normalized.endsWith(extra) && normalized.length > extra.length) {
        return true;
      }
    } else if (normalized === extra) {
      return true;
    }
  }
  return false;
}

export function isBlockedIpv4(a: number, b: number, c: number, d: number): boolean {
  if (
    a < 0 || a > 255 ||
    b < 0 || b > 255 ||
    c < 0 || c > 255 ||
    d < 0 || d > 255
  ) {
    return true;
  }
  // 0.0.0.0/8 (this-network / unspecified)
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918 private)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT / shared address space)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local / cloud IMDS)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24 (TEST-NET)
  if (a === 192 && b === 0 && c === 2) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  // 192.168.0.0/16 (RFC1918 private)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast >= 224)
  if (a >= 224) return true;
  return false;
}

export function parseIpv4Dotted(host: string): [number, number, number, number] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return null;
  }
  const parts = host.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

export function parseIpv6Hextets(rawInner: string): number[] | null {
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

export function isBlockedIpv6(h: readonly number[]): boolean {
  if (h.length !== 8) return true;

  // ::/96 (unspecified, ::1 loopback, IPv4-compatible)
  if (
    h[0] === 0 && h[1] === 0 && h[2] === 0 &&
    h[3] === 0 && h[4] === 0 && h[5] === 0
  ) {
    return true;
  }
  // 100::/64 (discard-only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  // fc00::/7 (Unique Local Address)
  if ((h[0]! & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-Local)
  if ((h[0]! & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (Deprecated Site-Local)
  if ((h[0]! & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (Multicast)
  if ((h[0]! & 0xff00) === 0xff00) return true;
  // 2002::/16 (6to4 — embeds IPv4 in hextets 1..2)
  if (h[0] === 0x2002) {
    const a = (h[1]! >> 8) & 0xff;
    const b = h[1]! & 0xff;
    const c = (h[2]! >> 8) & 0xff;
    const d = h[2]! & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }
  // 2001:0000::/32 (Teredo)
  if (h[0] === 0x2001 && h[1] === 0x0000) return true;
  // ::ffff:0:0/96 (IPv4-mapped IPv6)
  if (
    h[0] === 0 && h[1] === 0 && h[2] === 0 &&
    h[3] === 0 && h[4] === 0 && h[5] === 0xffff
  ) {
    const a = (h[6]! >> 8) & 0xff;
    const b = h[6]! & 0xff;
    const c = (h[7]! >> 8) & 0xff;
    const d = h[7]! & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }
  // 64:ff9b::/96 (NAT64 well-known)
  if (
    h[0] === 0x0064 && h[1] === 0xff9b &&
    h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0
  ) {
    const a = (h[6]! >> 8) & 0xff;
    const b = h[6]! & 0xff;
    const c = (h[7]! >> 8) & 0xff;
    const d = h[7]! & 0xff;
    return isBlockedIpv4(a, b, c, d);
  }
  // 64:ff9b:1::/48 (NAT64 local-use)
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;

  return false;
}

export function isBlockedResolvedIp(address: string): boolean {
  const trimmed = address.trim().toLowerCase();
  if (!trimmed || trimmed.includes('%')) return true;

  const ipv4 = parseIpv4Dotted(trimmed);
  if (ipv4) {
    return isBlockedIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }
  const hextets = parseIpv6Hextets(trimmed);
  if (hextets) {
    return isBlockedIpv6(hextets);
  }
  return true;
}

export async function cachedDefaultDnsLookup(
  hostname: string,
  _options: { all: true },
): Promise<DnsLookupAddress[]> {
  void _options;
  const trimmed = hostname.trim();
  const literalFamily = isIP(trimmed);
  if (literalFamily === 4 || literalFamily === 6) {
    return [{ address: trimmed, family: literalFamily }];
  }

  const key = trimmed.toLowerCase();
  const now = Date.now();
  const hit = dnsCache.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.records;
  }

  const negHit = negativeDnsCache.get(key);
  if (negHit && negHit.expiresAt > now) {
    const cachedErr = new Error(
      `Negative DNS cache hit for ${hostname}`,
    ) as NodeJS.ErrnoException;
    cachedErr.code = 'ENOTFOUND';
    throw cachedErr;
  }

  // Use c-ares non-blocking Resolver instead of dns.lookup() so slow/tarpitted
  // domains can NEVER starve Node's 4-thread libuv pool or block PBKDF2/DB work.
  // Collect IPv4 & IPv6 into a shared array so a slow/dropped AAAA query NEVER
  // discards already-resolved IPv4 records or poisons negativeDnsCache.
  const resolver = new dns.Resolver({
    timeout: DNS_RESOLVE_TIMEOUT_MS,
    tries: 1,
  });

  const records: DnsLookupAddress[] = [];
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const v4Task = resolver
    .resolve4(trimmed)
    .then((addrs) => {
      for (const addr of addrs) {
        records.push({ address: addr, family: 4 });
      }
    })
    .catch(() => {});

  const v6Task = resolver
    .resolve6(trimmed)
    .then((addrs) => {
      for (const addr of addrs) {
        records.push({ address: addr, family: 6 });
      }
    })
    .catch(() => {});

  const deadlinePromise = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        resolver.cancel();
      } catch {
        // ignore cancel errors
      }
      resolve();
    }, DNS_HARD_DEADLINE_MS);
  });

  try {
    await Promise.race([Promise.all([v4Task, v6Task]), deadlinePromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (records.length === 0) {
    setBoundedCache(
      negativeDnsCache,
      key,
      { expiresAt: Date.now() + DNS_NEGATIVE_CACHE_TTL_MS },
      DNS_CACHE_MAX_ENTRIES,
    );
    const err = new Error(
      timedOut
        ? `DNS resolution timed out for ${hostname}`
        : `No A or AAAA DNS records found for ${hostname}`,
    ) as NodeJS.ErrnoException;
    err.code = timedOut ? 'ETIMEOUT' : 'ENOTFOUND';
    throw err;
  }

  negativeDnsCache.delete(key);
  setBoundedCache(
    dnsCache,
    key,
    { expiresAt: Date.now() + DNS_CACHE_TTL_MS, records },
    DNS_CACHE_MAX_ENTRIES,
  );
  return records;
}

export async function resolveAndValidatePublicHost(
  host: string,
  dnsLookupImpl?: DnsLookupFn,
): Promise<
  | { ok: true; resolved: ResolvedPublicAddress[] }
  | { ok: false; reason: string }
> {
  const lookup = dnsLookupImpl ?? cachedDefaultDnsLookup;
  let records: DnsLookupAddress[];
  try {
    records = await lookup(host, { all: true });
  } catch {
    return { ok: false, reason: 'Failed resolving hostname via DNS.' };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, reason: 'Hostname did not resolve to any IP address.' };
  }

  const resolved: ResolvedPublicAddress[] = [];
  for (const record of records) {
    if (
      !record ||
      typeof record.address !== 'string' ||
      isBlockedResolvedIp(record.address)
    ) {
      return {
        ok: false,
        reason: 'Hostname resolved to a private, loopback, link-local, or reserved IP address.',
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

  return { ok: true, resolved };
}

/**
 * Builds an HTTPS agent pinned strictly to the DNS-validated public IP addresses
 * AND caps incoming socket bytes to protect Node.js from response-bomb OOM attacks.
 */
export function createPinnedHttpsAgent(
  expectedHost: string,
  resolved: readonly ResolvedPublicAddress[],
  options?: {
    maxResponseBytes?: number;
    keepAlive?: boolean;
  },
): https.Agent {
  const normalizedExpectedHost = expectedHost.toLowerCase().replace(/\.$/, '');
  const maxBytes = options?.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  const lookup = (
    hostname: string,
    lookupOptions: unknown,
    callbackArg?: unknown,
  ): void => {
    const callback = (
      typeof lookupOptions === 'function' ? lookupOptions : callbackArg
    ) as (
      err: NodeJS.ErrnoException | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void;
    const opts =
      typeof lookupOptions === 'object' && lookupOptions !== null
        ? (lookupOptions as { all?: boolean; family?: number })
        : {};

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

  const agent = new https.Agent({
    keepAlive: options?.keepAlive ?? false,
    lookup,
  });

  // Guard every TLS socket created by this agent against unbounded response streams
  if (maxBytes > 0) {
    const origCreateConnection = agent.createConnection.bind(agent);
    agent.createConnection = ((...args: Parameters<typeof origCreateConnection>) => {
      const socket = origCreateConnection(...args);
      if (socket) {
        let bytesRead = 0;
        socket.on('data', (chunk: Buffer) => {
          bytesRead += chunk.byteLength;
          // Allow small overhead for HTTP response headers + maxBytes body
          if (bytesRead > maxBytes + 8192) {
            socket.destroy(new Error('Upstream response exceeded maximum allowed size.'));
          }
        });
      }
      return socket;
    }) as typeof agent.createConnection;
  }

  return agent;
}

/**
 * Executes a DNS-pinned HTTPS POST with a hard wall-clock deadline, zero redirects,
 * and bounded response-body buffering (used for `ntfy` outbound delivery).
 */
export async function pinnedHttpsPost(params: {
  url: string;
  resolved: readonly ResolvedPublicAddress[];
  headers: Record<string, string>;
  body: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}): Promise<{ ok: boolean; status: number }> {
  const {
    url,
    resolved,
    headers,
    body,
    timeoutMs = 5000,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  } = params;

  const parsed = new URL(url);
  const agent = createPinnedHttpsAgent(parsed.hostname, resolved, {
    maxResponseBytes,
    keepAlive: false,
  });

  return new Promise<{ ok: boolean; status: number }>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      agent.destroy();
      fn();
    };

    const payloadBuf = Buffer.from(body, 'utf8');
    const req = https.request(
      {
        protocol: 'https:',
        hostname: parsed.hostname,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'POST',
        agent,
        headers: {
          ...headers,
          'Content-Length': String(payloadBuf.byteLength),
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.byteLength;
          if (received > maxResponseBytes) {
            req.destroy(new Error('Upstream response body exceeded limit.'));
          }
        });
        res.on('end', () => {
          finish(() => resolve({ ok: status >= 200 && status < 300, status }));
        });
        res.on('error', (err) => {
          finish(() => reject(err));
        });
      },
    );

    const deadline = setTimeout(() => {
      req.destroy(new Error('Upstream HTTPS request timed out.'));
    }, timeoutMs);

    req.on('error', (err) => {
      finish(() => reject(err));
    });

    req.write(payloadBuf);
    req.end();
  });
}
