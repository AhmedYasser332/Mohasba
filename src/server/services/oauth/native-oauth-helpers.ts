import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { getEffectiveSessionSecret } from '../../access/guard';
import type { RuntimeConfig } from '../../config';

export const NATIVE_OAUTH_STATE_PREFIX = 'nat_';
export const FLOW_START_TTL_MS = 10 * 60_000;
export const TICKET_TTL_MS = 2 * 60_000;

export const LOOPBACK_REDIRECT_REGEX =
  /^http:\/\/127\.0\.0\.1:(\d{4,5})\/oauth\/callback$/;
export const CAPACITOR_CUSTOM_SCHEME_REDIRECT = 'mohasba://oauth/callback';
export const PKCE_CHALLENGE_REGEX = /^[A-Za-z0-9_-]{43,128}$/;
export const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9._~-]{43,128}$/;

export function isAllowedNativeRedirectUri(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed === CAPACITOR_CUSTOM_SCHEME_REDIRECT) {
    return true;
  }
  const match = LOOPBACK_REDIRECT_REGEX.exec(trimmed);
  if (!match) return false;
  const port = Number.parseInt(match[1]!, 10);
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

export function computePkceS256Challenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

export function sha256HexSync(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function deriveOAuthVerifierAesKey(config: RuntimeConfig): Buffer {
  const secret = getEffectiveSessionSecret(config);
  return Buffer.from(
    hkdfSync(
      'sha256',
      Buffer.from(secret, 'utf8'),
      Buffer.from('mohasba-native-oauth-salt-v1', 'utf8'),
      Buffer.from('mohasba-native-oauth-verifier-aes256gcm', 'utf8'),
      32,
    ),
  );
}

export function encryptOAuthVerifier(
  plaintext: string,
  config: RuntimeConfig,
): string {
  const key = deriveOAuthVerifierAesKey(config);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptOAuthVerifier(
  encoded: string,
  config: RuntimeConfig,
): string | null {
  const parts = encoded.split('.');
  if (parts.length !== 3) return null;
  try {
    const key = deriveOAuthVerifierAesKey(config);
    const iv = Buffer.from(parts[0]!, 'base64url');
    const tag = Buffer.from(parts[1]!, 'base64url');
    const ciphertext = Buffer.from(parts[2]!, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function buildNativeHandoffResponse(params: {
  redirectUri: string;
  queryParams: Record<string, string>;
  requestId: string;
  isError?: boolean;
}): Response {
  const { redirectUri, queryParams, requestId, isError = false } = params;
  const qs = new URLSearchParams(queryParams).toString();
  const targetUrl = `${redirectUri}?${qs}`;

  if (LOOPBACK_REDIRECT_REGEX.test(redirectUri)) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: targetUrl,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Request-Id': requestId,
      },
    });
  }

  const escapedTarget = escapeHtmlAttr(targetUrl);
  const titleText = isError
    ? 'تعذّر إكمال الدخول بحساب Google'
    : 'تم التحقق من حساب Google بنجاح';
  const subtitleText = isError
    ? 'اضغط الزر بالأسفل للعودة إلى تطبيق جدول المحاسبة.'
    : 'جارٍ إعادتك إلى تطبيق جدول المحاسبة — إن لم يفتح تلقائياً اضغط الزر بالأسفل.';

  const html = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="0;url=${escapedTarget}" />
  <title>جدول المحاسبة</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f8f7f4; color: #1a1916; display: grid; place-items: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 420px; width: 100%; background: #ffffff; border: 1px solid #e4e1d8; border-radius: 14px; padding: 24px; text-align: center; box-sizing: border-box; }
    h1 { font-size: 1.15rem; margin: 0 0 10px; }
    p { font-size: 0.95rem; color: #555148; margin: 0 0 20px; line-height: 1.6; }
    a.btn { display: inline-block; padding: 12px 22px; min-height: 44px; line-height: 20px; border-radius: 10px; background: #26604d; color: #ffffff; text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${titleText}</h1>
    <p>${subtitleText}</p>
    <a class="btn" href="${escapedTarget}">العودة إلى تطبيق المحاسبة</a>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'X-Request-Id': requestId,
    },
  });
}
