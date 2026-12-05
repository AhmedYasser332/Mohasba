/**
 * SSRF-hardened ntfy topic URL validation (static + DNS-pinned), masking, and secret scrubbing.
 */
import { isIP } from 'node:net';
import {
  BLOCKED_EXACT_HOSTS,
  BLOCKED_HOST_SUFFIXES,
  isBlockedIpv4,
  isBlockedIpv6,
  parseIpv4Dotted,
  parseIpv6Hextets,
  resolveAndValidatePublicHost,
  type DnsLookupFn,
  type ResolvedPublicAddress,
} from './ssrf';

export type NtfyUrlValidationResult =
  | { ok: true; url: string }
  | { ok: false; reason: string };

export type NtfyUrlDnsValidationResult =
  | { ok: true; url: string; host: string; resolved: ResolvedPublicAddress[] }
  | { ok: false; reason: string };

/**
 * Validates an in-app ntfy topic URL against strict HTTPS + anti-SSRF rules.
 */
export function validateNtfyTopicUrl(raw: string): NtfyUrlValidationResult {
  const trimmed = raw.trim();

  // 1. Length & control/whitespace check
  if (trimmed.length < 10 || trimmed.length > 500) {
    return {
      ok: false,
      reason: 'ntfy topic URL must be between 10 and 500 characters.',
    };
  }
  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    return {
      ok: false,
      reason: 'ntfy topic URL must not contain whitespace or control characters.',
    };
  }

  // Pre-check raw authority & path before WHATWG URL dot-segment collapsing
  if (!/^https:\/\//i.test(trimmed)) {
    return {
      ok: false,
      reason: 'ntfy topic URL must use https://.',
    };
  }
  const slashIdx = trimmed.indexOf('/', 8);
  if (slashIdx === -1) {
    return {
      ok: false,
      reason: 'ntfy topic URL must include a topic path segment.',
    };
  }
  const rawAuthority = trimmed.slice(8, slashIdx);
  if (rawAuthority.includes('@')) {
    return {
      ok: false,
      reason: 'ntfy topic URL must not contain credentials.',
    };
  }
  const rawPathPart = trimmed.slice(slashIdx);
  if (rawPathPart.includes('?') || rawPathPart.includes('#')) {
    return {
      ok: false,
      reason: 'ntfy topic URL must not contain query parameters or fragments.',
    };
  }
  const rawSegments = rawPathPart.split('/').filter((s) => s.length > 0);
  if (rawSegments.length < 1 || rawSegments.some((s) => s === '.' || s === '..')) {
    return {
      ok: false,
      reason: 'ntfy topic URL must include a valid topic path without dot segments.',
    };
  }

  // 2. Parse via WHATWG URL
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      reason: 'Invalid ntfy topic URL.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: 'ntfy topic URL must use https://.',
    };
  }

  // Enforce standard HTTPS port 443 to prevent internal/external port scanning
  if (parsed.port !== '' && parsed.port !== '443') {
    return {
      ok: false,
      reason: 'ntfy topic URL must use standard HTTPS port 443.',
    };
  }

  // 3. Reject credentials, query, and hash
  if (parsed.username !== '' || parsed.password !== '') {
    return {
      ok: false,
      reason: 'ntfy topic URL must not contain credentials.',
    };
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return {
      ok: false,
      reason: 'ntfy topic URL must not contain query parameters or fragments.',
    };
  }

  // 4. Require non-empty topic path segment without . or ..
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length < 1 || segments.some((s) => s === '.' || s === '..')) {
    return {
      ok: false,
      reason: 'ntfy topic URL must include a valid topic path.',
    };
  }

  // 5-8. Hostname normalization & SSRF IPv4 / IPv6 blocklists (reject IP literals)
  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) {
    return { ok: false, reason: 'ntfy topic URL hostname is missing.' };
  }

  if (rawHost.startsWith('[') && rawHost.endsWith(']')) {
    const inner = rawHost.slice(1, -1);
    const hextets = parseIpv6Hextets(inner);
    if (!hextets || isBlockedIpv6(hextets)) {
      return {
        ok: false,
        reason: 'Private, loopback, link-local, or reserved IPv6 hosts are not allowed.',
      };
    }
    return {
      ok: false,
      reason: 'IP-literal hostnames are not allowed for ntfy topic URL.',
    };
  }

  if (rawHost.endsWith('..')) {
    return { ok: false, reason: 'Invalid hostname in ntfy topic URL.' };
  }
  const host = rawHost.replace(/\.$/, '');
  if (!host) {
    return { ok: false, reason: 'Invalid hostname in ntfy topic URL.' };
  }

  if (
    BLOCKED_EXACT_HOSTS.has(host) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    return {
      ok: false,
      reason: 'Local or internal hostnames are not allowed for ntfy topic URL.',
    };
  }

  const ipv4 = parseIpv4Dotted(host);
  if (ipv4) {
    if (isBlockedIpv4(ipv4[0], ipv4[1], ipv4[2], ipv4[3])) {
      return {
        ok: false,
        reason: 'Private, loopback, link-local, or reserved IPv4 addresses are not allowed.',
      };
    }
    return {
      ok: false,
      reason: 'IP-literal hostnames are not allowed for ntfy topic URL.',
    };
  }

  if (isIP(host) !== 0) {
    return {
      ok: false,
      reason: 'IP-literal hostnames are not allowed for ntfy topic URL.',
    };
  }

  // Block single-label internal DNS names (e.g. postgres, redis, cloudflared)
  if (!host.includes('.')) {
    return {
      ok: false,
      reason: 'Single-label internal hostnames are not allowed.',
    };
  }
  const labels = host.split('.');
  if (labels.some((l) => l.length === 0)) {
    return { ok: false, reason: 'Invalid hostname in ntfy topic URL.' };
  }

  return { ok: true, url: trimmed };
}

/**
 * Full SSRF-hardened ntfy URL validator with DNS resolution check (blocks DNS rebinding).
 */
export async function validateNtfyTopicUrlWithDns(
  raw: string,
  dnsLookupImpl?: DnsLookupFn,
): Promise<NtfyUrlDnsValidationResult> {
  const staticCheck = validateNtfyTopicUrl(raw);
  if (!staticCheck.ok) {
    return staticCheck;
  }
  const parsed = new URL(staticCheck.url);
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const dnsRes = await resolveAndValidatePublicHost(host, dnsLookupImpl);
  if (!dnsRes.ok) {
    return { ok: false, reason: dnsRes.reason };
  }
  return {
    ok: true,
    url: staticCheck.url,
    host,
    resolved: dnsRes.resolved,
  };
}

/**
 * Formats a secret ntfy topic URL into a safe masked hint (`${origin}/••••${tail}`).
 */
export function formatNtfyTopicHint(url: string | null): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  const last = segments[segments.length - 1]!;
  let tail = '';
  if (last.length > 8) {
    tail = last.slice(-4);
  } else if (last.length > 4) {
    tail = last.slice(-2);
  }

  return `${parsed.origin}/••••${tail}`;
}

/**
 * Scrubs raw ntfy topic URLs and Bearer tokens from error messages and log strings.
 */
export function scrubNtfySecrets(
  text: string,
  effectiveUrl?: string | null,
  accessToken?: string | null,
): string {
  let out = text;

  if (effectiveUrl) {
    const trimmed = effectiveUrl.trim();
    const hint = formatNtfyTopicHint(trimmed) ?? '[REDACTED_NTFY_URL]';
    if (trimmed) {
      out = out.split(trimmed).join(hint);
      try {
        const canonical = new URL(trimmed).toString();
        if (canonical !== trimmed) {
          out = out.split(canonical).join(hint);
        }
      } catch {
        // ignore unparseable effectiveUrl
      }
    }
  }

  if (accessToken) {
    out = out.split(accessToken).join('[REDACTED]');
  }

  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  return out;
}

/**
 * Produces a secret-scrubbed Error/string suitable for audit_logs persistence.
 */
export function scrubNtfyError(
  error: unknown,
  effectiveUrl?: string | null,
  accessToken?: string | null,
): Error | string {
  if (error instanceof Error) {
    const safeErr = new Error(
      scrubNtfySecrets(error.message, effectiveUrl, accessToken),
    );
    safeErr.name = error.name;
    if (error.stack) {
      safeErr.stack = scrubNtfySecrets(error.stack, effectiveUrl, accessToken);
    }
    return safeErr;
  }

  const raw = typeof error === 'string' ? error : JSON.stringify(error);
  return scrubNtfySecrets(raw ?? 'Unknown error', effectiveUrl, accessToken);
}
