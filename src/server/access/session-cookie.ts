import type { RuntimeConfig } from '../config';
import { fromBase64Url, toBase64Url, toHex } from '../security/encoding';

export const SESSION_COOKIE_NAME = 'mohasba_session';
export const SESSION_MAX_AGE_SECONDS = 180 * 24 * 60 * 60; // 15552000 (180 days)
export const MIN_PRODUCTION_SESSION_SECRET_LEN = 32;

export const DEV_FALLBACK_SESSION_SECRET =
  'dev-only-mohasba-session-secret-not-for-production';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encoder = new TextEncoder();

/**
 * Constant-time equality over SHA-256 digests so string length & prefix never leak via timing.
 */
export async function constantTimeStringEqual(
  a: string,
  b: string,
): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

export function getEffectiveSessionSecret(config: RuntimeConfig): string {
  if (config.sessionSecret && config.sessionSecret.length > 0) {
    return config.sessionSecret;
  }
  if (config.isProduction) {
    throw new Error('SESSION_SECRET is missing in production.');
  }
  return DEV_FALLBACK_SESSION_SECRET;
}

async function deriveSessionHmacKey(config: RuntimeConfig): Promise<CryptoKey> {
  const ikm = getEffectiveSessionSecret(config);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(ikm),
    'HKDF',
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(0),
      info: encoder.encode('mohasba-session-v2'),
    },
    keyMaterial,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

export async function createSessionToken(
  config: RuntimeConfig,
  user: { id: string; sessionVersion: number },
  nowMs: number = Date.now(),
): Promise<string> {
  const issuedSec = Math.floor(nowMs / 1000);
  const expSec = issuedSec + SESSION_MAX_AGE_SECONDS;
  const nonce = toHex(crypto.getRandomValues(new Uint8Array(12)));
  const payload = `v2.${user.id}.${user.sessionVersion}.${expSec}.${nonce}`;

  const key = await deriveSessionHmacKey(config);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  const sig = toBase64Url(new Uint8Array(sigBuf));
  return `${payload}.${sig}`;
}

export async function verifySessionToken(
  token: string,
  config: RuntimeConfig,
  nowMs: number = Date.now(),
): Promise<{ userId: string; sessionVersion: number } | null> {
  const parts = token.split('.');
  if (parts.length !== 6 || parts[0] !== 'v2') {
    return null;
  }
  const userId = parts[1] ?? '';
  if (!UUID_REGEX.test(userId)) {
    return null;
  }
  const sessionVersion = Number(parts[2]);
  if (!Number.isInteger(sessionVersion) || sessionVersion < 1) {
    return null;
  }
  const expSec = Number(parts[3]);
  if (!Number.isInteger(expSec) || expSec <= Math.floor(nowMs / 1000)) {
    return null;
  }
  const nonce = parts[4] ?? '';
  if (nonce.length < 16) {
    return null;
  }
  const sigBytes = fromBase64Url(parts[5] ?? '');
  if (!sigBytes) {
    return null;
  }

  const payload = `${parts[0]}.${userId}.${sessionVersion}.${expSec}.${nonce}`;
  const key = await deriveSessionHmacKey(config);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes.buffer as ArrayBuffer,
    encoder.encode(payload),
  );
  if (!valid) {
    return null;
  }
  return { userId, sessionVersion };
}

export function parseCookieHeader(
  cookieHeader: string | null,
  name: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const k = pair.slice(0, eqIdx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(pair.slice(eqIdx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function isHttpsContext(req: Request, config: RuntimeConfig): boolean {
  if (req.headers.get('x-forwarded-proto')?.toLowerCase() === 'https') {
    return true;
  }
  try {
    if (new URL(req.url).protocol === 'https:') {
      return true;
    }
  } catch {
    // ignore
  }
  if (config.appUrl) {
    try {
      if (new URL(config.appUrl).protocol === 'https:') {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

export function buildSessionSetCookieHeader(
  req: Request,
  config: RuntimeConfig,
  token: string,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`;
}

export function buildLogoutSetCookieHeader(
  req: Request,
  config: RuntimeConfig,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export function isSetupIncomplete(config: RuntimeConfig): boolean {
  return (
    config.isProduction &&
    (!config.sessionSecret ||
      config.sessionSecret.length < MIN_PRODUCTION_SESSION_SECRET_LEN)
  );
}
