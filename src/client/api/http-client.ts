import { fetchWithTimeout } from '../utils/fetch-with-timeout';

export interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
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
      isNetworkError: boolean;
      response: Response | null;
    };

/**
 * Shared client HTTP helper for authenticated JSON API calls.
 * Enforces same-origin cookies, CSRF header (`X-Requested-With: fetch`),
 * `no-store` caching, bounded request timeouts, and structured error parsing.
 */
export async function apiFetchJson<T = unknown>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<ApiFetchResult<T>> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'fetch');
  }
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetchWithTimeout(
      url,
      {
        credentials: 'same-origin',
        cache: 'no-store',
        ...init,
        headers,
      },
      timeoutMs,
    );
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
