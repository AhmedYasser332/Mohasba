import { isIP } from 'node:net';
import {
  isTurnstileGateActive,
  isTurnstilePartiallyConfigured,
  type RuntimeConfig,
} from '../config';

const TURNSTILE_SITEVERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_VERIFY_TIMEOUT_MS = 5_000;

/**
 * Cloudflare error-codes that indicate a Cloudflare upstream outage or server-side
 * secret misconfiguration rather than a bad/forged client token. Never charge `registerIp`
 * on these codes so shared mosque/university NATs are never locked out.
 */
const PROVIDER_OR_CONFIG_ERROR_CODES = new Set([
  'internal-error',
  'invalid-input-secret',
  'missing-input-secret',
]);

export type TurnstileVerifyResult =
  | { ok: true; skipped: boolean }
  | {
      ok: false;
      kind: 'misconfigured' | 'missing' | 'unavailable' | 'rejected';
      status: 400 | 403 | 503;
      code:
        | 'TURNSTILE_MISCONFIGURED'
        | 'TURNSTILE_REQUIRED'
        | 'TURNSTILE_UNAVAILABLE'
        | 'TURNSTILE_FAILED';
      message: string;
      errorCodes?: string[];
    };

export function normalizeRemoteIpForTurnstile(
  rawIp: string | null | undefined,
): string | null {
  const trimmed = rawIp?.trim();
  if (!trimmed) return null;
  const unwrapped =
    trimmed.startsWith('[') && trimmed.endsWith(']')
      ? trimmed.slice(1, -1)
      : trimmed;
  const stripped = unwrapped.toLowerCase().startsWith('::ffff:')
    ? unwrapped.slice(7)
    : unwrapped;
  return isIP(stripped) !== 0 ? stripped : null;
}

export async function verifyTurnstileToken(params: {
  config: RuntimeConfig;
  token: string | null | undefined;
  remoteIp: string | null | undefined;
  expectedAction?: string;
  fetchImpl?: typeof fetch;
}): Promise<TurnstileVerifyResult> {
  const {
    config,
    token,
    remoteIp,
    expectedAction = 'register',
    fetchImpl = fetch,
  } = params;

  if (!isTurnstileGateActive(config)) {
    return { ok: true, skipped: true };
  }

  if (isTurnstilePartiallyConfigured(config)) {
    return {
      ok: false,
      kind: 'misconfigured',
      status: 503,
      code: 'TURNSTILE_MISCONFIGURED',
      message: 'Security verification is temporarily misconfigured.',
    };
  }

  const trimmedToken = token?.trim() ?? '';
  if (!trimmedToken) {
    return {
      ok: false,
      kind: 'missing',
      status: 400,
      code: 'TURNSTILE_REQUIRED',
      message: 'Please complete the security verification challenge.',
    };
  }

  const secret = config.turnstileSecretKey!;
  const allowedHostnames = (config.turnstileHostnames ?? []).map((h) =>
    h.toLowerCase(),
  );

  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', trimmedToken);
  const normalizedIp = normalizeRemoteIpForTurnstile(remoteIp);
  if (normalizedIp) {
    form.set('remoteip', normalizedIp);
  }

  let res: Response;
  try {
    res = await fetchImpl(TURNSTILE_SITEVERIFY_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(TURNSTILE_VERIFY_TIMEOUT_MS),
    });
  } catch (err) {
    console.warn('[Mohasba] Turnstile siteverify transport failure:', {
      error: err instanceof Error ? err.message : String(err),
    });
    return {
      ok: false,
      kind: 'unavailable',
      status: 503,
      code: 'TURNSTILE_UNAVAILABLE',
      message: 'Security verification service is temporarily unavailable.',
    };
  }

  if (!res.ok) {
    console.warn('[Mohasba] Turnstile siteverify non-2xx response:', {
      status: res.status,
    });
    return {
      ok: false,
      kind: 'unavailable',
      status: 503,
      code: 'TURNSTILE_UNAVAILABLE',
      message: 'Security verification service is temporarily unavailable.',
    };
  }

  let data: Record<string, unknown>;
  try {
    const parsed = (await res.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('non-object JSON');
    }
    data = parsed as Record<string, unknown>;
  } catch {
    console.warn('[Mohasba] Turnstile siteverify returned malformed JSON.');
    return {
      ok: false,
      kind: 'unavailable',
      status: 503,
      code: 'TURNSTILE_UNAVAILABLE',
      message: 'Security verification service is temporarily unavailable.',
    };
  }

  if (typeof data.success !== 'boolean') {
    console.warn('[Mohasba] Turnstile siteverify response missing boolean success.');
    return {
      ok: false,
      kind: 'unavailable',
      status: 503,
      code: 'TURNSTILE_UNAVAILABLE',
      message: 'Security verification service is temporarily unavailable.',
    };
  }

  const errorCodes = Array.isArray(data['error-codes'])
    ? data['error-codes'].filter((c): c is string => typeof c === 'string')
    : [];

  if (!data.success) {
    if (errorCodes.some((c) => PROVIDER_OR_CONFIG_ERROR_CODES.has(c))) {
      console.error('[Mohasba] Turnstile provider/secret error:', {
        errorCodes,
      });
      return {
        ok: false,
        kind: 'unavailable',
        status: 503,
        code: 'TURNSTILE_UNAVAILABLE',
        message: 'Security verification service is temporarily unavailable.',
        errorCodes,
      };
    }

    return {
      ok: false,
      kind: 'rejected',
      status: 403,
      code: 'TURNSTILE_FAILED',
      message: 'Security verification failed. Please retry.',
      errorCodes,
    };
  }

  const returnedAction = typeof data.action === 'string' ? data.action : '';
  const returnedHostname =
    typeof data.hostname === 'string' ? data.hostname.toLowerCase() : '';

  if (
    returnedAction !== expectedAction ||
    !returnedHostname ||
    !allowedHostnames.includes(returnedHostname)
  ) {
    return {
      ok: false,
      kind: 'rejected',
      status: 403,
      code: 'TURNSTILE_FAILED',
      message: 'Security verification failed. Please retry.',
    };
  }

  return { ok: true, skipped: false };
}
