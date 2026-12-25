import {
  DEFAULT_CLIENT_FETCH_TIMEOUT_MS,
  fetchWithTimeout,
} from '../utils/fetch-with-timeout';
import {
  emitServerVersionDetected,
  notifyClientUpdateRequired,
} from '../runtime/client-update-bus';
import {
  getAppClientVersion,
  getClientPlatformTag,
  isNativeRuntime,
} from '../runtime/platform';
import { getConfiguredServerOrigin } from '../runtime/server-config';
import { getStoredDeviceToken } from '../runtime/token-storage';

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

export type ApiFetchResult<T> =
  | {
      ok: true;
      status: number;
      data: T;
      response: Response;
    }
  | {
      ok: false;
      status: number;
      errorCode: string | null;
      errorMessage: string | null;
      details?: Record<string, unknown>;
      isNetworkError: boolean;
      response: Response | null;
    };

const CLIENT_INSTANCE_ID: string = (() => {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
})();

export function getClientInstanceId(): string {
  return CLIENT_INSTANCE_ID;
}

const UNAUTHENTICATED_NATIVE_PATHS = new Set<string>([
  '/api/health',
  '/api/auth/config',
  '/api/auth/native/login',
  '/api/auth/native/register',
  '/api/auth/native/reset-password',
  '/api/auth/native/google/complete',
]);

function isUnauthenticatedNativeEndpoint(url: string): boolean {
  try {
    const pathname = /^https?:\/\//i.test(url)
      ? new URL(url).pathname
      : url.split('?')[0] ?? url;
    return UNAUTHENTICATED_NATIVE_PATHS.has(pathname);
  } catch {
    return false;
  }
}

export function resolveApiUrl(pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  if (!isNativeRuntime()) {
    return pathOrUrl;
  }
  const baseOrigin = getConfiguredServerOrigin().replace(/\/+$/, '');
  if (!baseOrigin) {
    return pathOrUrl;
  }
  const cleanPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${baseOrigin}${cleanPath}`;
}

async function handlePotential426Response(res: Response): Promise<void> {
  if (res.status !== 426) return;
  const headerMin = res.headers.get('x-mohasba-min-client-version');
  const headerApp = res.headers.get('x-mohasba-app-version');
  try {
    const cloned = res.clone();
    const parsed = (await cloned.json()) as ApiErrorBody | null;
    const minFromBody =
      typeof parsed?.error?.details?.min_client_version === 'string'
        ? parsed.error.details.min_client_version
        : null;
    const appFromBody =
      typeof parsed?.error?.details?.app_version === 'string'
        ? parsed.error.details.app_version
        : null;
    notifyClientUpdateRequired({
      minClientVersion: minFromBody ?? headerMin ?? '2.2.0',
      appVersion: appFromBody ?? headerApp,
      message: parsed?.error?.message ?? null,
    });
  } catch {
    notifyClientUpdateRequired({
      minClientVersion: headerMin ?? '2.2.0',
      appVersion: headerApp,
      message: null,
    });
  }
}

/**
 * Unified transport for all `/api/*` calls across Web (Cookie + CSRF) and Native (Bearer + CORS).
 * - Resolves API origin dynamically in Native mode.
 * - Attaches `Authorization: Bearer <device_token>` + `X-Mohasba-Client-Version` + `X-Mohasba-Platform` in Native mode.
 * - Forces `credentials: 'omit'` and strips `keepalive` on cross-origin Native requests (preventing CORS preflight failures).
 * - Automatically detects HTTP `426 CLIENT_UPDATE_REQUIRED` and triggers the global update modal.
 */
export interface ApiFetchInit extends RequestInit {
  /** When true, skips attaching the stored Native Bearer token (e.g. fresh Google login). */
  omitNativeAuth?: boolean;
  /** When true (SSE streaming), timeout applies only until response headers resolve. */
  keepExternalSignalAfterHeaders?: boolean;
}

export async function apiFetch(
  input: string | URL,
  init: ApiFetchInit = {},
  timeoutMs: number = DEFAULT_CLIENT_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const native = isNativeRuntime();
  const {
    omitNativeAuth = false,
    keepExternalSignalAfterHeaders = false,
    ...restInit
  } = init;
  const url =
    typeof input === 'string' ? resolveApiUrl(input) : input.toString();

  const headers = new Headers(restInit.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'fetch');
  }
  if (!headers.has('X-Mohasba-Client-Id')) {
    headers.set('X-Mohasba-Client-Id', CLIENT_INSTANCE_ID);
  }

  let effectiveInit: RequestInit = {
    cache: 'no-store',
    ...restInit,
    headers,
  };

  if (native) {
    if (!headers.has('X-Mohasba-Client-Version')) {
      headers.set('X-Mohasba-Client-Version', getAppClientVersion());
    }
    if (!headers.has('X-Mohasba-Platform')) {
      headers.set('X-Mohasba-Platform', getClientPlatformTag());
    }
    if (
      !omitNativeAuth &&
      !headers.has('Authorization') &&
      !isUnauthenticatedNativeEndpoint(url)
    ) {
      const token = await getStoredDeviceToken();
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }
    // Cross-origin native shells NEVER send cookies and strip `keepalive` (which fails/caps on CORS preflights)
    effectiveInit = {
      ...effectiveInit,
      credentials: 'omit',
      keepalive: undefined,
    };
  } else if (!effectiveInit.credentials) {
    effectiveInit = {
      ...effectiveInit,
      credentials: 'same-origin',
    };
  }

  const res = await fetchWithTimeout(url, effectiveInit, timeoutMs, {
    keepExternalSignalAfterHeaders,
  });
  const headerApp = res.headers.get('x-mohasba-app-version');
  if (headerApp) {
    emitServerVersionDetected(headerApp);
  }
  if (res.status === 426) {
    await handlePotential426Response(res);
  }
  return res;
}

export async function apiFetchJson<T = unknown>(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_CLIENT_FETCH_TIMEOUT_MS,
): Promise<ApiFetchResult<T>> {
  const headers = new Headers(init.headers);
  const isFormDataBody =
    typeof FormData !== 'undefined' && init.body instanceof FormData;
  if (init.body !== undefined && !isFormDataBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await apiFetch(url, { ...init, headers }, timeoutMs);
  } catch {
    return {
      ok: false,
      status: 0,
      errorCode: 'NETWORK_ERROR',
      errorMessage: null,
      isNetworkError: true,
      response: null,
    };
  }

  const parsed = (await res.json().catch(() => null)) as
    | (T & ApiErrorBody)
    | null;

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      errorCode:
        typeof parsed?.error?.code === 'string' ? parsed.error.code : null,
      errorMessage:
        typeof parsed?.error?.message === 'string'
          ? parsed.error.message
          : null,
      details:
        parsed?.error?.details && typeof parsed.error.details === 'object'
          ? parsed.error.details
          : undefined,
      isNetworkError: false,
      response: res,
    };
  }

  return {
    ok: true,
    status: res.status,
    data: (parsed ?? ({} as T)) as T,
    response: res,
  };
}
