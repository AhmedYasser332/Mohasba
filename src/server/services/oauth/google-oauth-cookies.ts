import {
  getEffectiveSessionSecret,
  isHttpsContext,
  parseCookieHeader,
} from '../../access/guard';
import { isGoogleOAuthConfigured, type RuntimeConfig } from '../../config';

export const GOOGLE_STATE_COOKIE_NAME = 'mohasba_google_state';
export const GOOGLE_PENDING_COOKIE_NAME = 'mohasba_google_pending';
export const GOOGLE_REAUTH_COOKIE_NAME = 'mohasba_google_reauth';
export const GOOGLE_COOKIE_PATH = '/api/auth/google';
export const GOOGLE_REAUTH_COOKIE_PATH = '/api/auth';
export const GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS = 600;

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_USERINFO_URL =
  'https://openidconnect.googleapis.com/v1/userinfo';

export interface GoogleOAuthStatePayload {
  state: string;
  codeVerifier: string;
  intent: 'login' | 'link' | 'reauth';
  expectedUserId: string | null;
  expectedSessionVersion: number | null;
  inviteCode: string | null;
  exp: number;
}

export interface GooglePendingSignupPayload {
  googleSub: string;
  email: string;
  suggestedDisplayName: string | null;
  inviteCode: string | null;
  exp: number;
}

export interface GoogleReauthPayload {
  userId: string;
  sessionVersion: number;
  exp: number;
}

export interface GoogleUserProfile {
  sub: string;
  email: string;
  emailVerified: true;
  name: string | null;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const base64 = padded + '='.repeat(padLen);
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function deriveGoogleCookieHmacKey(
  config: RuntimeConfig,
  purpose:
    | 'mohasba-google-state-v1'
    | 'mohasba-google-pending-v1'
    | 'mohasba-google-reauth-v1',
): Promise<CryptoKey> {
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
      info: encoder.encode(purpose),
    },
    keyMaterial,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
}

async function signSignedCookiePayload(
  config: RuntimeConfig,
  purpose:
    | 'mohasba-google-state-v1'
    | 'mohasba-google-pending-v1'
    | 'mohasba-google-reauth-v1',
  payload: object,
): Promise<string> {
  const encodedPayload = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await deriveGoogleCookieHmacKey(config, purpose);
  const sigBuf = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(encodedPayload),
  );
  const sig = toBase64Url(new Uint8Array(sigBuf));
  return `${encodedPayload}.${sig}`;
}

async function verifySignedCookiePayload(
  token: string,
  config: RuntimeConfig,
  purpose:
    | 'mohasba-google-state-v1'
    | 'mohasba-google-pending-v1'
    | 'mohasba-google-reauth-v1',
): Promise<Record<string, unknown> | null> {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const encodedPayload = parts[0] ?? '';
  const encodedSig = parts[1] ?? '';
  if (!encodedPayload || !encodedSig) {
    return null;
  }

  const sigBytes = fromBase64Url(encodedSig);
  if (!sigBytes) {
    return null;
  }

  const key = await deriveGoogleCookieHmacKey(config, purpose);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes.buffer as ArrayBuffer,
    encoder.encode(encodedPayload),
  );
  if (!valid) {
    return null;
  }

  const payloadBytes = fromBase64Url(encodedPayload);
  if (!payloadBytes) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(decoder.decode(payloadBytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function getAppBaseUrl(config: RuntimeConfig): string {
  if (!config.appUrl) {
    throw new Error('APP_URL is required for Google OAuth.');
  }
  const parsed = new URL(config.appUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('APP_URL must use http: or https: protocol.');
  }
  return config.appUrl.replace(/\/+$/, '');
}

export function getGoogleRedirectUri(config: RuntimeConfig): string {
  return `${getAppBaseUrl(config)}/api/auth/google/callback`;
}

export function generateOAuthState(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(24)));
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const codeVerifier = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(codeVerifier),
  );
  const codeChallenge = toBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

export function buildGoogleAuthorizeUrl(params: {
  config: RuntimeConfig;
  state: string;
  codeChallenge: string;
}): string {
  const { config, state, codeChallenge } = params;
  if (!isGoogleOAuthConfigured(config) || !config.googleClientId) {
    throw new Error('Google OAuth is not configured.');
  }

  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', config.googleClientId);
  url.searchParams.set('redirect_uri', getGoogleRedirectUri(config));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

export async function signGoogleStateCookie(
  config: RuntimeConfig,
  payload: GoogleOAuthStatePayload,
): Promise<string> {
  return signSignedCookiePayload(config, 'mohasba-google-state-v1', payload);
}

export async function verifyGoogleStateCookie(
  token: string,
  config: RuntimeConfig,
  nowMs: number = Date.now(),
): Promise<GoogleOAuthStatePayload | null> {
  const raw = await verifySignedCookiePayload(
    token,
    config,
    'mohasba-google-state-v1',
  );
  if (!raw) {
    return null;
  }

  const state = typeof raw.state === 'string' ? raw.state : '';
  const codeVerifier =
    typeof raw.codeVerifier === 'string' ? raw.codeVerifier : '';
  const intent = raw.intent;
  const exp = Number(raw.exp);

  if (
    !state ||
    !codeVerifier ||
    (intent !== 'login' && intent !== 'link' && intent !== 'reauth') ||
    !Number.isInteger(exp) ||
    exp <= Math.floor(nowMs / 1000)
  ) {
    return null;
  }

  const expectedUserId =
    typeof raw.expectedUserId === 'string' && raw.expectedUserId.length > 0
      ? raw.expectedUserId
      : null;
  const expectedSessionVersion =
    raw.expectedSessionVersion === null || raw.expectedSessionVersion === undefined
      ? null
      : Number(raw.expectedSessionVersion);

  if (intent === 'link' || intent === 'reauth') {
    if (
      !expectedUserId ||
      expectedSessionVersion === null ||
      !Number.isInteger(expectedSessionVersion) ||
      expectedSessionVersion < 1
    ) {
      return null;
    }
  }

  const inviteCode =
    typeof raw.inviteCode === 'string' && raw.inviteCode.trim().length > 0
      ? raw.inviteCode.trim()
      : null;

  return {
    state,
    codeVerifier,
    intent,
    expectedUserId,
    expectedSessionVersion,
    inviteCode,
    exp,
  };
}

export async function signGooglePendingCookie(
  config: RuntimeConfig,
  payload: GooglePendingSignupPayload,
): Promise<string> {
  return signSignedCookiePayload(config, 'mohasba-google-pending-v1', payload);
}

export async function verifyGooglePendingCookie(
  token: string,
  config: RuntimeConfig,
  nowMs: number = Date.now(),
): Promise<GooglePendingSignupPayload | null> {
  const raw = await verifySignedCookiePayload(
    token,
    config,
    'mohasba-google-pending-v1',
  );
  if (!raw) {
    return null;
  }

  const googleSub =
    typeof raw.googleSub === 'string' ? raw.googleSub.trim() : '';
  const email = typeof raw.email === 'string' ? raw.email.trim() : '';
  const exp = Number(raw.exp);

  if (
    !googleSub ||
    !email ||
    !Number.isInteger(exp) ||
    exp <= Math.floor(nowMs / 1000)
  ) {
    return null;
  }

  const suggestedDisplayName =
    typeof raw.suggestedDisplayName === 'string' &&
    raw.suggestedDisplayName.trim().length > 0
      ? raw.suggestedDisplayName.trim().slice(0, 60)
      : null;

  const inviteCode =
    typeof raw.inviteCode === 'string' && raw.inviteCode.trim().length > 0
      ? raw.inviteCode.trim()
      : null;

  return {
    googleSub,
    email,
    suggestedDisplayName,
    inviteCode,
    exp,
  };
}

export function buildGoogleStateSetCookieHeader(
  req: Request,
  config: RuntimeConfig,
  value: string,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${GOOGLE_STATE_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${GOOGLE_COOKIE_PATH}; Max-Age=${GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS}${secure}`;
}

export function buildClearGoogleStateCookieHeader(
  req: Request,
  config: RuntimeConfig,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${GOOGLE_STATE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=${GOOGLE_COOKIE_PATH}; Max-Age=0${secure}`;
}

export function buildGooglePendingSetCookieHeader(
  req: Request,
  config: RuntimeConfig,
  value: string,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${GOOGLE_PENDING_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${GOOGLE_COOKIE_PATH}; Max-Age=${GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS}${secure}`;
}

export function buildClearGooglePendingCookieHeader(
  req: Request,
  config: RuntimeConfig,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${GOOGLE_PENDING_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=${GOOGLE_COOKIE_PATH}; Max-Age=0${secure}`;
}

export async function signGoogleReauthCookie(
  config: RuntimeConfig,
  payload: GoogleReauthPayload,
): Promise<string> {
  return signSignedCookiePayload(config, 'mohasba-google-reauth-v1', payload);
}

export async function verifyGoogleReauthCookie(
  token: string,
  config: RuntimeConfig,
  nowMs: number = Date.now(),
): Promise<GoogleReauthPayload | null> {
  const raw = await verifySignedCookiePayload(
    token,
    config,
    'mohasba-google-reauth-v1',
  );
  if (!raw) return null;
  const userId = typeof raw.userId === 'string' ? raw.userId.trim() : '';
  const sessionVersion = Number(raw.sessionVersion);
  const exp = Number(raw.exp);
  if (
    !userId ||
    !Number.isInteger(sessionVersion) ||
    sessionVersion < 1 ||
    !Number.isInteger(exp) ||
    exp <= Math.floor(nowMs / 1000)
  ) {
    return null;
  }
  return { userId, sessionVersion, exp };
}

export async function verifyGoogleReauthFromRequest(
  req: Request,
  config: RuntimeConfig,
  user: {
    id: string;
    sessionVersion: number;
    googleLinked?: boolean;
    authMode?: 'cookie' | 'bearer';
    reauthVerifiedUntil?: string | null;
  },
): Promise<boolean> {
  if (!user.googleLinked) return false;

  // Native Bearer Mode: verify live 10-minute stamp on the caller's device_tokens row
  if (user.authMode === 'bearer') {
    if (!user.reauthVerifiedUntil) return false;
    const untilMs = Date.parse(user.reauthVerifiedUntil);
    return Number.isFinite(untilMs) && untilMs > Date.now();
  }

  // Web Cookie Mode: verify signed HttpOnly re-auth cookie
  const rawToken = parseCookieHeader(
    req.headers.get('cookie'),
    GOOGLE_REAUTH_COOKIE_NAME,
  );
  if (!rawToken) return false;
  const parsed = await verifyGoogleReauthCookie(rawToken, config);
  if (!parsed) return false;
  return (
    parsed.userId === user.id && parsed.sessionVersion === user.sessionVersion
  );
}

export function buildGoogleReauthSetCookieHeader(
  req: Request,
  config: RuntimeConfig,
  value: string,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${GOOGLE_REAUTH_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${GOOGLE_REAUTH_COOKIE_PATH}; Max-Age=${GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS}${secure}`;
}

export function buildClearGoogleReauthCookieHeader(
  req: Request,
  config: RuntimeConfig,
): string {
  const secure = isHttpsContext(req, config) ? '; Secure' : '';
  return `${GOOGLE_REAUTH_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=${GOOGLE_REAUTH_COOKIE_PATH}; Max-Age=0${secure}`;
}
