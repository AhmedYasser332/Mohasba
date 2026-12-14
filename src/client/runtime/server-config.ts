import { APP_VERSION, isClientVersionSupported } from '@/domain/changelog';
import { fetchWithTimeout } from '../utils/fetch-with-timeout';
import { getMetaValue, setMetaValue } from '../db/idb';
import { isNativeRuntime } from './platform';
import {
  clearStoredDeviceToken,
  invalidateStoredTokenCache,
  isTokenStorageScopedPerOrigin,
  registerTokenOriginResolver,
} from './token-storage';

const SERVER_ORIGIN_STORAGE_KEY = 'mohasba.native.server_origin';

const DEFAULT_NATIVE_SERVER_ORIGIN =
  (typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_DEFAULT_SERVER_ORIGIN) ||
  'https://mohasba.medolingo.me';

function isLocalLoopbackHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}

/**
 * Validates and normalizes a user-provided server URL strictly down to `scheme://host[:port]`.
 * Rejects embedded credentials, paths/queries/fragments, and non-HTTPS remote servers.
 */
export function normalizeServerOrigin(
  rawInput: string,
): { ok: true; origin: string } | { ok: false; message: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, message: 'يرجى إدخال عنوان الخادم.' };
  }

  let parsed: URL;
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    parsed = new URL(withScheme);
  } catch {
    return {
      ok: false,
      message: 'صيغة عنوان الخادم غير صحيحة (مثال: https://mohasba.example.com).',
    };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, message: 'لا يُسمح بتضمين بيانات دخول في رابط الخادم.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, message: 'يجب استخدام بروتوكول HTTPS للاتصال بالخادم.' };
  }

  if (parsed.protocol === 'http:' && !isLocalLoopbackHostname(parsed.hostname)) {
    return {
      ok: false,
      message: 'يجب استخدام HTTPS للخوادم الخارجية (HTTP مسموح للمضيف المحلي فقط).',
    };
  }

  if (
    (parsed.pathname && parsed.pathname !== '/') ||
    parsed.search ||
    parsed.hash
  ) {
    return {
      ok: false,
      message: 'أدخل عنوان النطاق الرئيسي فقط بدون مسار أو معاملات إضافية.',
    };
  }

  if (!parsed.origin || parsed.origin === 'null') {
    return { ok: false, message: 'عنوان الخادم غير صالح.' };
  }

  return { ok: true, origin: parsed.origin };
}

export function getDefaultNativeServerOrigin(): string {
  const normalized = normalizeServerOrigin(DEFAULT_NATIVE_SERVER_ORIGIN);
  return normalized.ok ? normalized.origin : 'https://mohasba.medolingo.me';
}

export function getConfiguredServerOrigin(): string {
  if (!isNativeRuntime()) {
    return '';
  }
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(SERVER_ORIGIN_STORAGE_KEY);
      if (saved) {
        const normalized = normalizeServerOrigin(saved);
        if (normalized.ok) {
          return normalized.origin;
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return getDefaultNativeServerOrigin();
}

registerTokenOriginResolver(() => getConfiguredServerOrigin());

let originSwitchCleanup: (() => Promise<void>) | null = null;

export function registerOriginSwitchCleanup(
  cleanup: () => Promise<void>,
): void {
  originSwitchCleanup = cleanup;
}

export async function setConfiguredServerOrigin(
  rawOrigin: string,
  dbName?: string,
): Promise<{ ok: true; origin: string } | { ok: false; message: string }> {
  const normalized = normalizeServerOrigin(rawOrigin);
  if (!normalized.ok) {
    return normalized;
  }
  const previousOrigin = getConfiguredServerOrigin();
  if (previousOrigin && previousOrigin !== normalized.origin) {
    if (originSwitchCleanup) {
      await originSwitchCleanup().catch(() => {});
    }
    if (isTokenStorageScopedPerOrigin()) {
      // Preserve previous server's isolated OS Keyring drawer; only flush in-memory cache
      invalidateStoredTokenCache();
    } else {
      await clearStoredDeviceToken().catch(() => {});
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SERVER_ORIGIN_STORAGE_KEY, normalized.origin);
    } catch {
      // ignore storage errors
    }
  }
  invalidateStoredTokenCache();
  try {
    await setMetaValue('server_origin', normalized.origin, dbName);
  } catch {
    // non-fatal if IDB is unavailable
  }
  return normalized;
}

export async function hydrateServerOriginFromIdb(
  dbName?: string,
): Promise<string> {
  if (!isNativeRuntime()) return '';
  if (typeof window !== 'undefined') {
    try {
      const localSaved = window.localStorage.getItem(SERVER_ORIGIN_STORAGE_KEY);
      if (localSaved) {
        const localNormalized = normalizeServerOrigin(localSaved);
        if (localNormalized.ok) {
          return localNormalized.origin;
        }
      }
    } catch {
      // fall through to IDB
    }
  }
  try {
    const saved = await getMetaValue('server_origin', dbName);
    if (typeof saved === 'string' && saved.trim().length > 0) {
      const normalized = normalizeServerOrigin(saved);
      if (normalized.ok) {
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(
              SERVER_ORIGIN_STORAGE_KEY,
              normalized.origin,
            );
          } catch {
            // ignore
          }
        }
        return normalized.origin;
      }
    }
    return getDefaultNativeServerOrigin();
  } catch {
    return getConfiguredServerOrigin();
  }
}

export interface ServerHealthProbeResult {
  ok: boolean;
  origin: string;
  appVersion: string | null;
  minClientVersion: string | null;
  clientSupported: boolean;
  errorMessage?: string;
}

export async function probeServerHealth(
  rawOrigin: string,
): Promise<ServerHealthProbeResult> {
  const normalized = normalizeServerOrigin(rawOrigin);
  if (!normalized.ok) {
    return {
      ok: false,
      origin: rawOrigin,
      appVersion: null,
      minClientVersion: null,
      clientSupported: true,
      errorMessage: normalized.message,
    };
  }

  try {
    const res = await fetchWithTimeout(
      `${normalized.origin}/api/health`,
      {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          'X-Mohasba-Client-Version': APP_VERSION,
        },
      },
      8_000,
    );
    const body = (await res.json().catch(() => null)) as {
      ok?: boolean;
      app_version?: string;
      min_client_version?: string;
    } | null;

    if (!res.ok || !body || body.ok !== true) {
      return {
        ok: false,
        origin: normalized.origin,
        appVersion: null,
        minClientVersion: null,
        clientSupported: true,
        errorMessage: `تعذر التحقق من الخادم (HTTP ${res.status}).`,
      };
    }

    const appVersion =
      typeof body.app_version === 'string' ? body.app_version : null;
    const minClientVersion =
      typeof body.min_client_version === 'string'
        ? body.min_client_version
        : null;
    if (!minClientVersion) {
      return {
        ok: false,
        origin: normalized.origin,
        appVersion,
        minClientVersion: null,
        clientSupported: false,
        errorMessage:
          'هذا الخادم يعمل بإصدار قديم لا يدعم تطبيقات الأجهزة (يلزم خادم v2.2.0 أو أحدث).',
      };
    }
    const clientSupported = isClientVersionSupported(
      APP_VERSION,
      minClientVersion,
    );

    return {
      ok: true,
      origin: normalized.origin,
      appVersion,
      minClientVersion,
      clientSupported,
      ...(clientSupported
        ? {}
        : {
            errorMessage: `هذا الإصدار (${APP_VERSION}) أقدم من الحد الأدنى المطلوب للخادم (${minClientVersion}).`,
          }),
    };
  } catch {
    return {
      ok: false,
      origin: normalized.origin,
      appVersion: null,
      minClientVersion: null,
      clientSupported: true,
      errorMessage: 'تعذر الوصول إلى الخادم — تأكد من العنوان والاتصال بالإنترنت.',
    };
  }
}
