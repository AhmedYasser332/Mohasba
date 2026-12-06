import type { SupabaseClient } from '@supabase/supabase-js';
import {
  SESSION_COOKIE_NAME,
  buildSessionSetCookieHeader,
  constantTimeStringEqual,
  createSessionToken,
  getEffectiveSessionSecret,
  isHttpsContext,
  parseCookieHeader,
  verifySessionToken,
} from '../access/guard';
import { isGoogleOAuthConfigured, type RuntimeConfig } from '../config';
import { writeAuditLog } from '../observability/logger';
import {
  loadAuthSystemPolicy,
  writeSecurityNotification,
} from './auth-service';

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
  user: { id: string; sessionVersion: number; googleLinked?: boolean },
): Promise<boolean> {
  if (!user.googleLinked) return false;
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

function sanitizeDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, 60);
}

export async function exchangeGoogleCodeForProfile(params: {
  config: RuntimeConfig;
  code: string;
  codeVerifier: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; profile: GoogleUserProfile }
  | {
      ok: false;
      errorCode: 'google_email_unverified' | 'google_exchange_failed';
      detail: string;
    }
> {
  const { config, code, codeVerifier, fetchImpl = fetch } = params;
  if (
    !isGoogleOAuthConfigured(config) ||
    !config.googleClientId ||
    !config.googleClientSecret
  ) {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail: 'Google OAuth is not configured.',
    };
  }

  const tokenBody = new URLSearchParams({
    client_id: config.googleClientId,
    client_secret: config.googleClientSecret,
    code,
    code_verifier: codeVerifier,
    grant_type: 'authorization_code',
    redirect_uri: getGoogleRedirectUri(config),
  });

  let tokenRes: Response;
  try {
    tokenRes = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: tokenBody.toString(),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail:
        err instanceof Error ? err.message : 'Google token request failed.',
    };
  }

  if (!tokenRes.ok) {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail: `Google token endpoint returned HTTP ${tokenRes.status}.`,
    };
  }

  let tokenJson: Record<string, unknown>;
  try {
    tokenJson = (await tokenRes.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail: 'Malformed JSON from Google token endpoint.',
    };
  }

  const accessToken =
    typeof tokenJson.access_token === 'string'
      ? tokenJson.access_token.trim()
      : '';
  if (!accessToken) {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail: 'Google token response missing access_token.',
    };
  }

  let userInfoRes: Response;
  try {
    userInfoRes = await fetchImpl(GOOGLE_USERINFO_URL, {
      method: 'GET',
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail:
        err instanceof Error ? err.message : 'Google userinfo request failed.',
    };
  }

  if (!userInfoRes.ok) {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail: `Google userinfo endpoint returned HTTP ${userInfoRes.status}.`,
    };
  }

  let info: Record<string, unknown>;
  try {
    info = (await userInfoRes.json()) as Record<string, unknown>;
  } catch {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail: 'Malformed JSON from Google userinfo endpoint.',
    };
  }

  const sub = typeof info.sub === 'string' ? info.sub.trim() : '';
  const email = typeof info.email === 'string' ? info.email.trim() : '';

  if (info.email_verified !== true) {
    return {
      ok: false,
      errorCode: 'google_email_unverified',
      detail: 'Google account email is not verified.',
    };
  }

  if (!sub || !email) {
    return {
      ok: false,
      errorCode: 'google_exchange_failed',
      detail: 'Google userinfo response missing required sub or email.',
    };
  }

  return {
    ok: true,
    profile: {
      sub,
      email,
      emailVerified: true,
      name: sanitizeDisplayName(info.name),
    },
  };
}

export async function handleGoogleCallback(params: {
  req: Request;
  requestId: string;
  config: RuntimeConfig;
  supabase: SupabaseClient;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const { req, requestId, config, supabase, fetchImpl = fetch } = params;
  const clearStateCookie = buildClearGoogleStateCookieHeader(req, config);
  const appBaseUrl = getAppBaseUrl(config);

  const buildRedirect = (
    location: string,
    extraCookies: readonly string[] = [],
  ): Response => {
    const headers = new Headers({
      Location: location,
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
    });
    headers.append('Set-Cookie', clearStateCookie);
    for (const cookie of extraCookies) {
      headers.append('Set-Cookie', cookie);
    }
    return new Response(null, { status: 302, headers });
  };

  // Parse state cookie FIRST so even cancelled/error exits respect intent=link redirect target
  const rawStateCookie = parseCookieHeader(
    req.headers.get('cookie'),
    GOOGLE_STATE_COOKIE_NAME,
  );
  const parsedState = rawStateCookie
    ? await verifyGoogleStateCookie(rawStateCookie, config)
    : null;

  const redirectError = (code: string): Response => {
    if (parsedState?.intent === 'link' || parsedState?.intent === 'reauth') {
      return buildRedirect(
        `${appBaseUrl}/?view=settings&section=account&google_error=${encodeURIComponent(code)}`,
      );
    }
    return buildRedirect(`${appBaseUrl}/?auth_error=${encodeURIComponent(code)}`);
  };

  if (!parsedState) {
    return redirectError('google_state_invalid');
  }

  const callbackUrl = new URL(req.url);
  const oauthError = callbackUrl.searchParams.get('error')?.trim();
  if (oauthError) {
    return redirectError('google_cancelled');
  }

  const incomingState = callbackUrl.searchParams.get('state')?.trim() ?? '';
  const code = callbackUrl.searchParams.get('code')?.trim() ?? '';
  if (
    !incomingState ||
    !code ||
    !(await constantTimeStringEqual(incomingState, parsedState.state))
  ) {
    return redirectError('google_state_invalid');
  }

  const exchanged = await exchangeGoogleCodeForProfile({
    config,
    code,
    codeVerifier: parsedState.codeVerifier,
    fetchImpl,
  });

  if (!exchanged.ok) {
    return redirectError(exchanged.errorCode);
  }

  const { profile } = exchanged;
  const nowIso = new Date().toISOString();

  // Branch A: Link Google account to an already-signed-in user
  if (parsedState.intent === 'link') {
    const sessionToken = parseCookieHeader(
      req.headers.get('cookie'),
      SESSION_COOKIE_NAME,
    );
    const session = sessionToken
      ? await verifySessionToken(sessionToken, config)
      : null;

    if (
      !session ||
      !parsedState.expectedUserId ||
      session.userId !== parsedState.expectedUserId ||
      session.sessionVersion !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    const { data: userRow, error: userErr } = await supabase
      .from('users')
      .select('id, username, session_version, is_active, google_sub')
      .eq('id', parsedState.expectedUserId)
      .maybeSingle();

    if (
      userErr ||
      !userRow ||
      userRow.is_active !== true ||
      Number(userRow.session_version) !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    if (userRow.google_sub && String(userRow.google_sub) !== profile.sub) {
      return redirectError('google_already_linked');
    }

    const { data: existingSubOwner, error: subCheckErr } = await supabase
      .from('users')
      .select('id')
      .eq('google_sub', profile.sub)
      .maybeSingle();

    if (subCheckErr) {
      return redirectError('google_link_failed');
    }
    if (existingSubOwner && String(existingSubOwner.id) !== String(userRow.id)) {
      return redirectError('google_sub_taken');
    }

    const { error: linkErr } = await supabase
      .from('users')
      .update({
        google_sub: profile.sub,
        google_email: profile.email,
        updated_at: nowIso,
      })
      .eq('id', userRow.id);

    if (linkErr) {
      if (linkErr.code === '23505') {
        return redirectError('google_sub_taken');
      }
      return redirectError('google_link_failed');
    }

    await writeSecurityNotification(supabase, {
      userId: String(userRow.id),
      title: 'تم ربط حساب جوجل',
      body: 'تم ربط حسابك بحساب جوجل بنجاح.',
    });

    await writeAuditLog(supabase, {
      user_id: String(userRow.id),
      level: 'INFO',
      category: 'AUTH',
      event_name: 'google_account_linked',
      request_id: requestId,
      summary: `Linked Google account for @${String(userRow.username)}.`,
    });

    return buildRedirect(
      `${appBaseUrl}/?view=settings&section=account&google_linked=1`,
    );
  }

  // Branch A2: Fresh Google Re-Auth proof for sensitive account actions (v2.1.4)
  if (parsedState.intent === 'reauth') {
    const sessionToken = parseCookieHeader(
      req.headers.get('cookie'),
      SESSION_COOKIE_NAME,
    );
    const session = sessionToken
      ? await verifySessionToken(sessionToken, config)
      : null;

    if (
      !session ||
      !parsedState.expectedUserId ||
      session.userId !== parsedState.expectedUserId ||
      session.sessionVersion !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    const { data: userRow, error: userErr } = await supabase
      .from('users')
      .select('id, username, session_version, is_active, google_sub')
      .eq('id', parsedState.expectedUserId)
      .maybeSingle();

    if (
      userErr ||
      !userRow ||
      userRow.is_active !== true ||
      Number(userRow.session_version) !== parsedState.expectedSessionVersion
    ) {
      return redirectError('session_mismatch');
    }

    if (!userRow.google_sub || String(userRow.google_sub) !== profile.sub) {
      return redirectError('google_reauth_mismatch');
    }

    const reauthCookieValue = await signGoogleReauthCookie(config, {
      userId: String(userRow.id),
      sessionVersion: Number(userRow.session_version),
      exp: Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
    });

    await writeAuditLog(supabase, {
      user_id: String(userRow.id),
      level: 'INFO',
      category: 'AUTH',
      event_name: 'google_reauth_succeeded',
      request_id: requestId,
      summary: `Confirmed Google re-auth for @${String(userRow.username)}.`,
    });

    return buildRedirect(
      `${appBaseUrl}/?view=settings&section=account&google_reauth=1`,
      [buildGoogleReauthSetCookieHeader(req, config, reauthCookieValue)],
    );
  }

  // Branch B: Sign-In or New Registration via Google
  const { data: existingUser, error: lookupErr } = await supabase
    .from('users')
    .select('id, username, session_version, is_active, google_email')
    .eq('google_sub', profile.sub)
    .maybeSingle();

  if (lookupErr) {
    return redirectError('google_exchange_failed');
  }

  if (existingUser) {
    if (existingUser.is_active !== true) {
      return redirectError('account_suspended');
    }

    try {
      await supabase
        .from('users')
        .update({
          last_seen_at: nowIso,
          ...(existingUser.google_email !== profile.email
            ? { google_email: profile.email, updated_at: nowIso }
            : {}),
        })
        .eq('id', existingUser.id);
    } catch {
      // best-effort activity update
    }

    const sessionToken = await createSessionToken(config, {
      id: String(existingUser.id),
      sessionVersion: Number(existingUser.session_version ?? 1),
    });

    const reauthCookieValue = await signGoogleReauthCookie(config, {
      userId: String(existingUser.id),
      sessionVersion: Number(existingUser.session_version ?? 1),
      exp: Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
    });

    await writeAuditLog(supabase, {
      user_id: String(existingUser.id),
      level: 'INFO',
      category: 'AUTH',
      event_name: 'google_login_succeeded',
      request_id: requestId,
      summary: `Account @${String(existingUser.username)} signed in with Google.`,
    });

    return buildRedirect(`${appBaseUrl}/`, [
      buildSessionSetCookieHeader(req, config, sessionToken),
      buildGoogleReauthSetCookieHeader(req, config, reauthCookieValue),
    ]);
  }

  // New user via Google: check registration policy BEFORE setting pending cookie
  const policy = await loadAuthSystemPolicy(supabase);
  if (policy.registration_mode === 'closed') {
    return redirectError('registration_closed');
  }
  if (policy.allowed_auth_methods === 'password_only') {
    return redirectError('google_signup_disabled');
  }

  const pendingValue = await signGooglePendingCookie(config, {
    googleSub: profile.sub,
    email: profile.email,
    suggestedDisplayName: profile.name,
    inviteCode: parsedState.inviteCode,
    exp: Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
  });

  return buildRedirect(`${appBaseUrl}/?google_signup=1`, [
    buildGooglePendingSetCookieHeader(req, config, pendingValue),
  ]);
}
