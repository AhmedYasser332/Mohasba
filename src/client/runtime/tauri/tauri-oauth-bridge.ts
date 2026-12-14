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
import { isTauriDesktopRuntime, tauriInvoke } from './tauri-invoke';

interface LoopbackStartResponse {
  flowId: string;
  redirectUri: string;
}

interface LoopbackAwaitResponse {
  ok: boolean;
  ticket?: string | null;
  error?: string | null;
}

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

function getDesktopDeviceLabel(): string {
  const platform = getClientPlatformTag();
  if (platform === 'desktop_mac') return 'Mohasba Desktop (macOS)';
  if (platform === 'desktop_linux') return 'Mohasba Desktop (Linux)';
  return 'Mohasba Desktop (Windows)';
}

function mapLoopbackErrorAr(code: string | null | undefined): string {
  switch (code) {
    case 'access_denied':
    case 'google_cancelled':
      return 'تم إلغاء تسجيل الدخول عبر Google.';
    case 'timeout':
      return 'انتهت مهلة انتظار استجابة Google — أعد المحاولة.';
    case 'cancelled':
      return 'تم إلغاء محاولة تسجيل الدخول عبر Google.';
    case 'google_not_configured':
      return 'تسجيل الدخول بـ Google غير مفعّل على هذا الخادم.';
    case 'account_suspended':
      return 'هذا الحساب موقوف مؤقتاً.';
    default:
      return 'تعذر إتمام المصادقة عبر Google — أعد المحاولة.';
  }
}

export function createTauriOAuthBridge(): NativeOAuthBridge {
  return {
    async cancelGoogleOAuth(): Promise<void> {
      await tauriInvoke<void>('oauth_loopback_cancel', { flowId: null }).catch(
        () => {},
      );
    },
    async startGoogleOAuth(params): Promise<NativeOAuthResult> {
      let flowId: string | null = null;
      const startedOrigin = getConfiguredServerOrigin();
      const omitNativeAuth = params.purpose === 'login';
      try {
        const started = await tauriInvoke<LoopbackStartResponse>(
          'oauth_loopback_start',
        );
        flowId = started.flowId;

        const { codeVerifier, codeChallenge } = await generatePkcePair();
        const startRes = await apiFetch('/api/auth/native/google/start', {
          method: 'POST',
          omitNativeAuth,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: params.purpose,
            native_redirect_uri: started.redirectUri,
            code_challenge: codeChallenge,
            device_label: getDesktopDeviceLabel(),
            platform: getClientPlatformTag(),
            ...(params.currentPassword
              ? { current_password: params.currentPassword }
              : {}),
          }),
        });

        if (!startRes.ok) {
          const errJson = (await startRes.json().catch(() => ({}))) as {
            error?: { message?: string; code?: string };
          };
          await tauriInvoke<void>('oauth_loopback_cancel', { flowId }).catch(
            () => {},
          );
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
        if (!startBody.authorize_url) {
          await tauriInvoke<void>('oauth_loopback_cancel', { flowId }).catch(
            () => {},
          );
          return {
            ok: false,
            errorMessage: 'لم يُرجع الخادم رابط مصادقة Google صالحاً.',
          };
        }

        const callback = await tauriInvoke<LoopbackAwaitResponse>(
          'oauth_loopback_await',
          {
            flowId,
            authorizeUrl: startBody.authorize_url,
          },
        );
        flowId = null;

        if (!callback.ok || !callback.ticket) {
          return {
            ok: false,
            errorMessage: mapLoopbackErrorAr(callback.error),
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
            ticket: callback.ticket,
            code_verifier: codeVerifier,
            client_version: APP_VERSION,
          }),
        });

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
        if (flowId) {
          await tauriInvoke<void>('oauth_loopback_cancel', { flowId }).catch(
            () => {},
          );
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

export function registerTauriOAuthBridge(): void {
  if (!isTauriDesktopRuntime()) return;
  registerNativeOAuthBridge(createTauriOAuthBridge());
}
