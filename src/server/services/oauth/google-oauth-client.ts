import { isGoogleOAuthConfigured, type RuntimeConfig } from '../../config';
import {
  GOOGLE_TOKEN_URL,
  GOOGLE_USERINFO_URL,
  getGoogleRedirectUri,
  type GoogleUserProfile,
} from './google-oauth-cookies';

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
