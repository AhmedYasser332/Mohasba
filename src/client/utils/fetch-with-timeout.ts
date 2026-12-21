export const DEFAULT_CLIENT_FETCH_TIMEOUT_MS = 15_000;

export interface FetchWithTimeoutOptions {
  /**
   * When true (for streaming responses such as SSE), the timeout applies strictly
   * until response headers resolve while `init.signal` stays wired for the full
   * lifetime of reading the response body stream.
   */
  keepExternalSignalAfterHeaders?: boolean;
}

/**
 * Safari-safe fetch wrapper enforcing a hard timeout via AbortController + setTimeout
 * (avoids Safari <16.4 missing AbortSignal.timeout / AbortSignal.any).
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_CLIENT_FETCH_TIMEOUT_MS,
  options?: FetchWithTimeoutOptions,
): Promise<Response> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return fetch(input, init);
  }

  const externalSignal = init.signal;
  const keepExternal = Boolean(options?.keepExternalSignalAfterHeaders);

  if (
    keepExternal &&
    externalSignal &&
    typeof AbortSignal !== 'undefined' &&
    'any' in AbortSignal &&
    typeof AbortSignal.any === 'function'
  ) {
    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort(
        new DOMException('Request timed out.', 'TimeoutError'),
      );
    }, timeoutMs);
    const composedSignal = AbortSignal.any([
      externalSignal,
      timeoutController.signal,
    ]);
    try {
      return await fetch(input, { ...init, signal: composedSignal });
    } finally {
      clearTimeout(timer);
    }
  }

  const controller = new AbortController();
  let onExternalAbort: (() => void) | null = null;

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      onExternalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    controller.abort(new DOMException('Request timed out.', 'TimeoutError'));
  }, timeoutMs);

  let resolvedResponse = false;
  try {
    const res = await fetch(input, { ...init, signal: controller.signal });
    resolvedResponse = true;
    return res;
  } finally {
    clearTimeout(timer);
    // Keep external abort listener linked when streaming response headers succeeded
    // so caller abort() still tears down the open ReadableStream on Safari < 16.4.
    if (externalSignal && onExternalAbort && !(keepExternal && resolvedResponse)) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
