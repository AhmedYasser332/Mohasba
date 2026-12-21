import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import type { PluginListenerHandle } from '@capacitor/core';
import type { AuthUser } from '@/domain';
import { APP_VERSION } from '@/domain/changelog';
import { apiFetch } from '../../api/api-client';
import {
  registerNativeOAuthBridge,
  type NativeOAuthBridge,
  type NativeOAuthResult,
} from '../native-oauth-bridge';
import { getClientPlatformTag } from '../platform';
import { getConfiguredServerOrigin } from '../server-config';
import { setStoredDeviceToken } from '../token-storage';
import {
  isCapacitorAndroidRuntime,
  isCapacitorNativeRuntime,
} from './capacitor-plugins';
import {
  clearNativePendingOAuthPkce,
  consumeNativePendingOAuthCallbackUrl,
  getNativePendingOAuthPkce,
  saveNativePendingOAuthPkce,
} from './capacitor-push';

export const CAPACITOR_OAUTH_REDIRECT_URI = 'mohasba://oauth/callback';
const OAUTH_TIMEOUT_MS = 180_000;
const BROWSER_CLOSE_GRACE_MS = 6_000;
const PKCE_PERSIST_TTL_MS = 10 * 60_000;

interface PersistedNativeOAuthPkce {
  codeVerifier: string;
  startedOrigin: string;
  purpose: 'login' | 'link' | 'reauth';
  createdAtMs: number;
}

export interface RecoveredNativeGooglePending {
  pendingToken: string;
  codeVerifier: string;
  googleEmail: string;
  googleName: string | null;
}

export type ColdBootOAuthRecoveryResult =
  | { outcome: 'authenticated'; user: AuthUser }
  | { outcome: 'needs_invite'; pending: RecoveredNativeGooglePending }
  | { outcome: 'linked_or_reauth'; status: 'linked' | 'reauthenticated' }
  | { outcome: 'error'; purpose: 'login' | 'link' | 'reauth'; errorMessage: string }
  | null;

let recoveredPendingInvite: RecoveredNativeGooglePending | null = null;
let recoveredOAuthError: string | null = null;

export function peekRecoveredNativeGooglePending(): RecoveredNativeGooglePending | null {
  return recoveredPendingInvite;
}

export function clearRecoveredNativeGooglePending(): void {
  recoveredPendingInvite = null;
}

export function peekRecoveredNativeGoogleError(): string | null {
  return recoveredOAuthError;
}

export function clearRecoveredNativeGoogleError(): void {
  recoveredOAuthError = null;
}

export function consumeRecoveredNativeGooglePending(): RecoveredNativeGooglePending | null {
  const value = recoveredPendingInvite;
  recoveredPendingInvite = null;
  return value;
}

/**
 * Cold-boot / Activity-recreation consumer called once on Android startup strictly
 * AFTER `hydrateServerOriginFromIdb()`. Drains any `mohasba://oauth/callback` URL
 * buffered by `MainActivity` along with the 10-minute persisted PKCE record and executes
 * `/api/auth/native/google/exchange` cleanly across all 3 server outcomes.
 */
export async function recoverColdBootCapacitorOAuth(): Promise<ColdBootOAuthRecoveryResult> {
  if (!isCapacitorAndroidRuntime()) return null;
  const [rawCallbackUrl, rawPkceJson] = await Promise.all([
    consumeNativePendingOAuthCallbackUrl(),
    getNativePendingOAuthPkce(),
  ]);
  if (!rawCallbackUrl || !rawPkceJson) {
    return null;
  }

  const parsedUrl = parseCapacitorOAuthCallbackUrl(rawCallbackUrl);
  await clearNativePendingOAuthPkce();
  if (!parsedUrl.matched) {
    return null;
  }

  let pkce: PersistedNativeOAuthPkce | null = null;
  try {
    const obj = JSON.parse(rawPkceJson) as Partial<PersistedNativeOAuthPkce>;
    if (
      typeof obj.codeVerifier === 'string' &&
      obj.codeVerifier.length >= 32 &&
      typeof obj.startedOrigin === 'string' &&
      (obj.purpose === 'login' ||
        obj.purpose === 'link' ||
        obj.purpose === 'reauth') &&
      typeof obj.createdAtMs === 'number'
    ) {
      pkce = obj as PersistedNativeOAuthPkce;
    }
  } catch {
    pkce = null;
  }
  if (!pkce) return null;

  const ageMs = Date.now() - pkce.createdAtMs;
  if (ageMs < -60_000 || ageMs > PKCE_PERSIST_TTL_MS) {
    return null;
  }
  if (getConfiguredServerOrigin() !== pkce.startedOrigin) {
    return null;
  }

  if (!parsedUrl.ticket) {
    const errorMessage = mapOAuthErrorAr(parsedUrl.error);
    if (pkce.purpose === 'login') {
      recoveredOAuthError = errorMessage;
    }
    return { outcome: 'error', purpose: pkce.purpose, errorMessage };
  }

  const omitNativeAuth = pkce.purpose === 'login';
  try {
    const exchangeRes = await apiFetch('/api/auth/native/google/exchange', {
      method: 'POST',
      omitNativeAuth,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ticket: parsedUrl.ticket,
        code_verifier: pkce.codeVerifier,
        client_version: APP_VERSION,
      }),
    });
    if (!exchangeRes.ok) {
      const errJson = (await exchangeRes.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      const errorMessage =
        errJson.error?.message ||
        'تعذر تأكيد تذكرة Google مع الخادم — أعد المحاولة.';
      if (pkce.purpose === 'login') {
        recoveredOAuthError = errorMessage;
      }
      return { outcome: 'error', purpose: pkce.purpose, errorMessage };
    }

    const exchangeData = (await exchangeRes.json()) as {
      status?: 'authenticated' | 'needs_invite' | 'linked' | 'reauthenticated';
      device_token?: string;
      device_id?: string;
      user?: AuthUser;
      pending_token?: string;
      google_email?: string;
      google_name?: string | null;
    };

    if (
      exchangeData.status === 'authenticated' &&
      exchangeData.device_token &&
      exchangeData.user
    ) {
      if (getConfiguredServerOrigin() !== pkce.startedOrigin) {
        return null;
      }
      await setStoredDeviceToken(
        exchangeData.device_token,
        exchangeData.device_id ?? null,
      );
      return { outcome: 'authenticated', user: exchangeData.user };
    }

    if (
      exchangeData.status === 'needs_invite' &&
      exchangeData.pending_token
    ) {
      const pending: RecoveredNativeGooglePending = {
        pendingToken: exchangeData.pending_token,
        codeVerifier: pkce.codeVerifier,
        googleEmail: exchangeData.google_email ?? '',
        googleName: exchangeData.google_name ?? null,
      };
      recoveredPendingInvite = pending;
      return { outcome: 'needs_invite', pending };
    }

    if (
      exchangeData.status === 'linked' ||
      exchangeData.status === 'reauthenticated'
    ) {
      return { outcome: 'linked_or_reauth', status: exchangeData.status };
    }
    return null;
  } catch {
    return null;
  }
}

export interface CapacitorOAuthDeps {
  openBrowser: (url: string) => Promise<void>;
  closeBrowser: () => Promise<void>;
  onAppUrlOpen: (
    cb: (event: { url: string }) => void,
  ) => Promise<PluginListenerHandle>;
  onBrowserFinished: (cb: () => void) => Promise<PluginListenerHandle>;
}

const defaultDeps: CapacitorOAuthDeps = {
  openBrowser: async (url) => {
    await Browser.open({ url, presentationStyle: 'popover' });
  },
  closeBrowser: async () => {
    await Browser.close().catch(() => {});
  },
  onAppUrlOpen: (cb) => App.addListener('appUrlOpen', cb),
  onBrowserFinished: (cb) => Browser.addListener('browserFinished', cb),
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
}> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const codeVerifier = bytesToBase64Url(random);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(codeVerifier),
  );
  const codeChallenge = bytesToBase64Url(new Uint8Array(digest));
  return { codeVerifier, codeChallenge };
}

function mapOAuthErrorAr(code: string | null | undefined): string {
  switch (code) {
    case 'access_denied':
    case 'google_cancelled':
    case 'cancelled':
      return 'تم إلغاء تسجيل الدخول عبر Google.';
    case 'timeout':
      return 'انتهت مهلة انتظار استجابة Google — أعد المحاولة.';
    case 'google_not_configured':
      return 'تسجيل الدخول بـ Google غير مفعّل على هذا الخادم.';
    case 'account_suspended':
      return 'هذا الحساب موقوف مؤقتاً.';
    default:
      return 'تعذر إتمام المصادقة عبر Google — أعد المحاولة.';
  }
}

export function parseCapacitorOAuthCallbackUrl(
  rawUrl: string,
): { matched: true; ticket: string | null; error: string | null } | { matched: false } {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'mohasba:' ||
      parsed.hostname.toLowerCase() !== 'oauth' ||
      parsed.pathname !== '/callback'
    ) {
      return { matched: false };
    }
    const ticket = parsed.searchParams.get('ticket')?.trim() || null;
    const error = parsed.searchParams.get('error')?.trim() || null;
    return { matched: true, ticket, error };
  } catch {
    return { matched: false };
  }
}

export function createCapacitorOAuthBridge(
  deps: CapacitorOAuthDeps = defaultDeps,
  options?: { browserCloseGraceMs?: number; timeoutMs?: number },
): NativeOAuthBridge {
  const closeGraceMs = options?.browserCloseGraceMs ?? BROWSER_CLOSE_GRACE_MS;
  const timeoutMs = options?.timeoutMs ?? OAUTH_TIMEOUT_MS;
  let activeFlowGen = 0;
  let activeCancel: (() => void) | null = null;

  return {
    async cancelGoogleOAuth(): Promise<void> {
      activeFlowGen += 1;
      activeCancel?.();
      await clearNativePendingOAuthPkce().catch(() => {});
      await deps.closeBrowser().catch(() => {});
    },

    async startGoogleOAuth(params): Promise<NativeOAuthResult> {
      // Cancel any prior in-flight OAuth flow and advance generation atomically
      const myGen = ++activeFlowGen;
      activeCancel?.();

      const startedOrigin = getConfiguredServerOrigin();
      const omitNativeAuth = params.purpose === 'login';
      let urlHandle: PluginListenerHandle | null = null;
      let finishHandle: PluginListenerHandle | null = null;
      let mainTimer: ReturnType<typeof setTimeout> | null = null;
      let closeTimer: ReturnType<typeof setTimeout> | null = null;
      let myCancel: (() => void) | null = null;

      const isStale = () => myGen !== activeFlowGen;

      const cleanupListeners = async () => {
        if (mainTimer !== null) {
          clearTimeout(mainTimer);
          mainTimer = null;
        }
        if (closeTimer !== null) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
        if (activeCancel === myCancel) {
          activeCancel = null;
        }
        const h1 = urlHandle;
        const h2 = finishHandle;
        urlHandle = null;
        finishHandle = null;
        await Promise.allSettled([h1?.remove(), h2?.remove()]);
      };

      try {
        const { codeVerifier, codeChallenge } = await generatePkcePair();
        if (isStale()) {
          return { ok: false, errorMessage: mapOAuthErrorAr('cancelled') };
        }

        const startRes = await apiFetch('/api/auth/native/google/start', {
          method: 'POST',
          omitNativeAuth,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: params.purpose,
            native_redirect_uri: CAPACITOR_OAUTH_REDIRECT_URI,
            code_challenge: codeChallenge,
            device_label: 'Mohasba Android',
            platform: getClientPlatformTag(),
            ...(params.currentPassword
              ? { current_password: params.currentPassword }
              : {}),
          }),
        });

        if (isStale()) {
          return { ok: false, errorMessage: mapOAuthErrorAr('cancelled') };
        }

        if (!startRes.ok) {
          const errJson = (await startRes.json().catch(() => ({}))) as {
            error?: { message?: string; code?: string };
          };
          return {
            ok: false,
            errorMessage:
              errJson.error?.code === 'INVALID_CURRENT_PASSWORD'
                ? 'كلمة المرور الحالية غير صحيحة.'
                : errJson.error?.message ||
                  'تعذر بدء تسجيل الدخول عبر Google مع الخادم.',
          };
        }

        const startBody = (await startRes.json()) as {
          ok?: boolean;
          authorize_url?: string;
        };
        if (isStale()) {
          return { ok: false, errorMessage: mapOAuthErrorAr('cancelled') };
        }
        if (!startBody.authorize_url) {
          return {
            ok: false,
            errorMessage: 'لم يُرجع الخادم رابط مصادقة Google صالحاً.',
          };
        }

        const callback = await new Promise<{
          ok: boolean;
          ticket?: string | null;
          error?: string | null;
        }>((resolve) => {
          let settled = false;
          let acceptingCallbacks = false;

          const settle = (res: {
            ok: boolean;
            ticket?: string | null;
            error?: string | null;
          }) => {
            if (settled) return;
            settled = true;
            void cleanupListeners();
            resolve(res);
          };

          myCancel = () => settle({ ok: false, error: 'cancelled' });
          activeCancel = myCancel;

          void (async () => {
            try {
              const registeredUrlHandle = await deps.onAppUrlOpen((event) => {
                // Ignore any stale retained appUrlOpen event replayed before openBrowser() ran
                if (!acceptingCallbacks || settled || isStale()) return;
                const parsed = parseCapacitorOAuthCallbackUrl(event.url);
                if (!parsed.matched) return;
                void deps.closeBrowser().catch(() => {});
                if (parsed.ticket) {
                  settle({ ok: true, ticket: parsed.ticket });
                } else {
                  settle({ ok: false, error: parsed.error ?? 'access_denied' });
                }
              });
              if (settled || isStale()) {
                await registeredUrlHandle.remove().catch(() => {});
                settle({ ok: false, error: 'cancelled' });
                return;
              }
              urlHandle = registeredUrlHandle;

              const registeredFinishHandle = await deps.onBrowserFinished(() => {
                if (!acceptingCallbacks || settled || isStale()) return;
                if (closeTimer !== null) clearTimeout(closeTimer);
                closeTimer = setTimeout(() => {
                  settle({ ok: false, error: 'cancelled' });
                }, closeGraceMs);
              });
              if (settled || isStale()) {
                await registeredFinishHandle.remove().catch(() => {});
                settle({ ok: false, error: 'cancelled' });
                return;
              }
              finishHandle = registeredFinishHandle;

              mainTimer = setTimeout(() => {
                void deps.closeBrowser().catch(() => {});
                settle({ ok: false, error: 'timeout' });
              }, timeoutMs);

              // Drain any stale buffered callback URL before persisting fresh PKCE & opening Custom Tabs
              await consumeNativePendingOAuthCallbackUrl().catch(() => null);
              if (settled || isStale()) {
                settle({ ok: false, error: 'cancelled' });
                return;
              }

              // Persist 10-minute PKCE payload in native Android prefs (survives Activity recreation)
              await saveNativePendingOAuthPkce(
                JSON.stringify({
                  codeVerifier,
                  startedOrigin,
                  purpose: params.purpose,
                  createdAtMs: Date.now(),
                } satisfies PersistedNativeOAuthPkce),
              );
              if (settled || isStale()) {
                settle({ ok: false, error: 'cancelled' });
                return;
              }

              // Enable callback acceptance right as Custom Tabs launches (after retained stale events flushed)
              acceptingCallbacks = true;
              await deps.openBrowser(startBody.authorize_url!);
            } catch {
              settle({ ok: false, error: 'browser_open_failed' });
            }
          })();
        });

        // Must check staleness BEFORE touching shared native prefs/callback buffer so a superseded flow
        // never wipes a newer flow's persisted PKCE or steals its buffered callback URL!
        if (isStale()) {
          return { ok: false, errorMessage: mapOAuthErrorAr('cancelled') };
        }

        // Drain native callback buffer & clear persisted PKCE; rescue valid buffered ticket if appUrlOpen missed
        const [bufferedUrlRes] = await Promise.allSettled([
          consumeNativePendingOAuthCallbackUrl(),
          clearNativePendingOAuthPkce(),
        ]);
        const bufferedUrl =
          bufferedUrlRes.status === 'fulfilled' ? bufferedUrlRes.value : null;
        let effectiveTicket = callback.ok ? callback.ticket ?? null : null;
        let effectiveError = callback.error;
        if (!effectiveTicket && bufferedUrl) {
          const parsedBuffered = parseCapacitorOAuthCallbackUrl(bufferedUrl);
          if (parsedBuffered.matched && parsedBuffered.ticket) {
            effectiveTicket = parsedBuffered.ticket;
            effectiveError = null;
          }
        }

        if (isStale()) {
          return { ok: false, errorMessage: mapOAuthErrorAr('cancelled') };
        }

        if (!effectiveTicket) {
          return {
            ok: false,
            errorMessage: mapOAuthErrorAr(effectiveError),
          };
        }

        if (getConfiguredServerOrigin() !== startedOrigin) {
          return {
            ok: false,
            errorMessage:
              'تم تغيير عنوان الخادم أثناء تسجيل الدخول — أعد المحاولة.',
          };
        }

        const exchangeRes = await apiFetch('/api/auth/native/google/exchange', {
          method: 'POST',
          omitNativeAuth,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ticket: effectiveTicket,
            code_verifier: codeVerifier,
            client_version: APP_VERSION,
          }),
        });

        if (isStale()) {
          return { ok: false, errorMessage: mapOAuthErrorAr('cancelled') };
        }

        if (!exchangeRes.ok) {
          const errJson = (await exchangeRes.json().catch(() => ({}))) as {
            error?: { message?: string };
          };
          return {
            ok: false,
            errorMessage:
              errJson.error?.message ||
              'تعذر تأكيد تذكرة Google مع الخادم — أعد المحاولة.',
          };
        }

        const exchangeData = (await exchangeRes.json()) as {
          status?: 'authenticated' | 'needs_invite' | 'linked' | 'reauthenticated';
          device_token?: string;
          device_id?: string;
          user?: AuthUser;
          pending_token?: string;
          google_email?: string;
          google_name?: string | null;
        };

        if (isStale()) {
          return { ok: false, errorMessage: mapOAuthErrorAr('cancelled') };
        }

        if (
          exchangeData.status === 'authenticated' &&
          exchangeData.device_token &&
          exchangeData.user
        ) {
          if (getConfiguredServerOrigin() !== startedOrigin) {
            return {
              ok: false,
              errorMessage:
                'تم تغيير عنوان الخادم أثناء تسجيل الدخول — أعد المحاولة.',
            };
          }
          await setStoredDeviceToken(
            exchangeData.device_token,
            exchangeData.device_id ?? null,
          );
          return {
            ok: true,
            authenticatedUser: exchangeData.user,
          };
        }

        if (
          exchangeData.status === 'needs_invite' &&
          exchangeData.pending_token
        ) {
          return {
            ok: true,
            pendingToken: exchangeData.pending_token,
            codeVerifier,
            googleEmail: exchangeData.google_email ?? '',
            googleName: exchangeData.google_name ?? null,
          };
        }

        if (
          exchangeData.status === 'linked' ||
          exchangeData.status === 'reauthenticated'
        ) {
          return {
            ok: true,
            googleEmail: exchangeData.google_email,
          };
        }

        return {
          ok: false,
          errorMessage: 'استجابة غير متوقعة من الخادم بعد مصادقة Google.',
        };
      } catch (err) {
        await cleanupListeners();
        if (!isStale()) {
          await clearNativePendingOAuthPkce().catch(() => {});
        }
        return {
          ok: false,
          errorMessage:
            err instanceof Error
              ? err.message
              : 'تعذر إتمام تسجيل الدخول عبر Google.',
        };
      }
    },
  };
}

export function registerCapacitorOAuthBridge(): void {
  if (!isCapacitorNativeRuntime()) return;
  registerNativeOAuthBridge(createCapacitorOAuthBridge());
}
