/**
 * Strict CORS policy for Native WebView shells (Tauri v2 & Capacitor 8).
 *
 * Security invariants:
 * 1. NEVER emit `Access-Control-Allow-Credentials` (prevents cross-origin cookie CSRF).
 * 2. Echo ONLY exact allowlisted origins; never wildcard `*`.
 * 3. Always emit `Vary: Origin` so intermediate caches never poison cross-origin responses.
 * 4. Allow `Authorization, Content-Type, X-Requested-With, X-Mohasba-Client-Version, X-Mohasba-Platform`.
 */

export const STATIC_NATIVE_CORS_ORIGINS: readonly string[] = [
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
  'https://localhost',
  'capacitor://localhost',
];

export const DEV_ONLY_NATIVE_CORS_ORIGINS: readonly string[] = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export const NATIVE_CORS_ALLOW_METHODS = 'GET, POST, PATCH, DELETE, OPTIONS';
export const NATIVE_CORS_ALLOW_HEADERS =
  'Authorization, Content-Type, X-Requested-With, X-Mohasba-Client-Version, X-Mohasba-Platform, X-Mohasba-Client-Id, If-None-Match';
export const NATIVE_CORS_EXPOSE_HEADERS =
  'X-Mohasba-Min-Client-Version, X-Mohasba-App-Version, X-Request-Id, Retry-After, ETag, X-Mohasba-Widget-Next-Transition-Ms';

export function parseExtraCorsOrigins(rawEnv: string | undefined): string[] {
  if (!rawEnv) return [];
  const results: string[] = [];
  for (const part of rawEnv.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === '*') continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin && parsed.origin !== 'null') {
        results.push(parsed.origin);
      }
    } catch {
      // Ignore invalid origin entries safely
    }
  }
  return results;
}

export function getAllowedNativeCorsOrigins(options?: {
  isProduction?: boolean;
  extraOrigins?: readonly string[];
}): Set<string> {
  const isProd = options?.isProduction ?? process.env.NODE_ENV === 'production';
  const extra =
    options?.extraOrigins ??
    parseExtraCorsOrigins(process.env.NATIVE_EXTRA_CORS_ORIGINS);
  const allowed = new Set<string>(STATIC_NATIVE_CORS_ORIGINS);
  if (!isProd) {
    for (const devOrigin of DEV_ONLY_NATIVE_CORS_ORIGINS) {
      allowed.add(devOrigin);
    }
  }
  for (const extraOrigin of extra) {
    allowed.add(extraOrigin);
  }
  return allowed;
}

export function resolveAllowedNativeOrigin(
  originHeader: string | null,
  options?: { isProduction?: boolean; extraOrigins?: readonly string[] },
): string | null {
  if (!originHeader) return null;
  const trimmed = originHeader.trim();
  if (!trimmed || trimmed === 'null') return null;
  const allowed = getAllowedNativeCorsOrigins(options);
  return allowed.has(trimmed) ? trimmed : null;
}

function appendVaryOrigin(headers: Headers): void {
  const existing = headers.get('vary');
  if (!existing) {
    headers.set('vary', 'Origin');
    return;
  }
  const tokens = existing
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  if (!tokens.includes('origin')) {
    headers.set('vary', `${existing}, Origin`);
  }
}

export function applyNativeCorsHeaders(
  headers: Headers,
  allowedOrigin: string | null,
  isPreflight = false,
): void {
  appendVaryOrigin(headers);
  // Defense in depth: guarantee Access-Control-Allow-Credentials is NEVER present
  headers.delete('access-control-allow-credentials');

  if (!allowedOrigin) return;

  headers.set('access-control-allow-origin', allowedOrigin);
  headers.set('access-control-expose-headers', NATIVE_CORS_EXPOSE_HEADERS);
  if (isPreflight) {
    headers.set('access-control-allow-methods', NATIVE_CORS_ALLOW_METHODS);
    headers.set('access-control-allow-headers', NATIVE_CORS_ALLOW_HEADERS);
    headers.set('access-control-max-age', '86400');
  }
}
