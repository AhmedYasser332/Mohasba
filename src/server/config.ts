import { MIN_CLIENT_VERSION, parseSemver } from '@/domain/changelog';

export type ClientIpHeaderMode = 'caddy' | 'cloudflare' | 'direct';

export interface RuntimeConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  postgrestDirectMode: boolean;
  cronSecret: string | null;
  sessionSecret: string | null;
  inviteCode: string | null;
  appUrl: string | null;
  ownerUsername: string | null;
  googleClientId: string | null;
  googleClientSecret: string | null;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string | null;
  fcmProjectId?: string | null;
  fcmClientEmail?: string | null;
  fcmPrivateKey?: string | null;
  turnstileSiteKey?: string | null;
  turnstileSecretKey?: string | null;
  turnstileHostnames?: string[];
  signupVelocityIpMax?: number;
  signupVelocityGlobalOpenMax?: number;
  nativeSignupVelocityIpMax?: number;
  nativeSignupVelocityGlobalOpenMax?: number;
  realtimeMaxGlobalStreams?: number;
  feedbackTelegramBotToken?: string | null;
  feedbackTelegramChatId?: string | null;
  githubFeedbackToken?: string | null;
  githubFeedbackRepo?: string | null;
  clientIpHeaderMode?: ClientIpHeaderMode;
  opsAlertNtfyUrl?: string | null;
  allowOwnerResetTokens?: boolean | null;
  pushExtraAllowedHosts?: string[];
  supportUrl?: string | null;
  minClientVersion?: string;
  nativeExtraCorsOrigins?: string[];
  nodeEnv: string;
  isProduction: boolean;
}

function trimToNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function isValidHttpUrl(value: string | null): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function isValidVapidSubject(value: string | null): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:') {
      return Boolean(parsed.hostname);
    }
    if (parsed.protocol === 'mailto:') {
      return parsed.pathname.trim().length > 0;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Returns true only when Google OAuth 2.0 + PKCE has both credentials AND a valid
 * http(s) APP_URL (required behind Docker/Caddy reverse proxies for redirect_uri).
 */
export function isGoogleOAuthConfigured(config: RuntimeConfig): boolean {
  return Boolean(
    config.googleClientId &&
      config.googleClientSecret &&
      isValidHttpUrl(config.appUrl),
  );
}

/**
 * Returns true only when Native Web Push has both VAPID keys AND a valid RFC 8292
 * subject (`mailto:` address or `https:` URL).
 */
export function isWebPushConfigured(config: RuntimeConfig): boolean {
  return Boolean(
    config.vapidPublicKey &&
      config.vapidPrivateKey &&
      isValidVapidSubject(config.vapidSubject),
  );
}

/**
 * Returns true only when optional Firebase Cloud Messaging HTTP v1 service-account
 * credentials are fully configured for closed-app Android widget / alarm / announcement pushes.
 */
export function isFcmConfigured(config: RuntimeConfig): boolean {
  return Boolean(
    config.fcmProjectId && config.fcmClientEmail && config.fcmPrivateKey,
  );
}

const GITHUB_REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function parseClampedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = trimToNull(raw);
  if (!trimmed || !/^-?\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function isTurnstileGateActive(config: RuntimeConfig): boolean {
  return Boolean(config.turnstileSiteKey || config.turnstileSecretKey);
}

export function isTurnstileConfigured(config: RuntimeConfig): boolean {
  return Boolean(
    config.turnstileSiteKey &&
      config.turnstileSecretKey &&
      (config.turnstileHostnames?.length ?? 0) > 0,
  );
}

export function isTurnstilePartiallyConfigured(config: RuntimeConfig): boolean {
  return isTurnstileGateActive(config) && !isTurnstileConfigured(config);
}

export function isFeedbackTelegramConfigured(config: RuntimeConfig): boolean {
  return Boolean(
    config.feedbackTelegramBotToken && config.feedbackTelegramChatId,
  );
}

export function isFeedbackGitHubConfigured(config: RuntimeConfig): boolean {
  return Boolean(
    config.githubFeedbackToken &&
      config.githubFeedbackRepo &&
      GITHUB_REPO_REGEX.test(config.githubFeedbackRepo),
  );
}

export function isFeedbackConfigured(config: RuntimeConfig): boolean {
  return (
    isFeedbackTelegramConfigured(config) || isFeedbackGitHubConfigured(config)
  );
}

function normalizePemPrivateKey(raw: string | null): string | null {
  if (!raw) return null;
  const unescaped = raw.replace(/\\n/g, '\n').trim();
  return unescaped.includes('BEGIN PRIVATE KEY') ||
    unescaped.includes('BEGIN RSA PRIVATE KEY')
    ? unescaped
    : null;
}

function parseFcmCredentials(env: Record<string, string | undefined>): {
  fcmProjectId: string | null;
  fcmClientEmail: string | null;
  fcmPrivateKey: string | null;
} {
  let projectId = trimToNull(env.FCM_PROJECT_ID);
  let clientEmail = trimToNull(env.FCM_CLIENT_EMAIL);
  let privateKey = normalizePemPrivateKey(trimToNull(env.FCM_PRIVATE_KEY));

  const rawJson = trimToNull(env.FCM_SERVICE_ACCOUNT_JSON);
  if (rawJson && (!projectId || !clientEmail || !privateKey)) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      if (!projectId && typeof parsed.project_id === 'string') {
        projectId = trimToNull(parsed.project_id);
      }
      if (!clientEmail && typeof parsed.client_email === 'string') {
        clientEmail = trimToNull(parsed.client_email);
      }
      if (!privateKey && typeof parsed.private_key === 'string') {
        privateKey = normalizePemPrivateKey(trimToNull(parsed.private_key));
      }
    } catch {
      // Ignore malformed optional JSON so server startup never fails
    }
  }

  return { fcmProjectId: projectId, fcmClientEmail: clientEmail, fcmPrivateKey: privateKey };
}

/**
 * Loads server runtime configuration from an injected env map (defaults to `process.env`).
 */
export function loadRuntimeConfig(
  env: Record<string, string | undefined> = process.env,
): RuntimeConfig {
  const supabaseUrl = trimToNull(env.SUPABASE_URL);
  const supabaseServiceRoleKey = trimToNull(env.SUPABASE_SERVICE_ROLE_KEY);

  if (!supabaseUrl) {
    throw new Error('Missing required environment variable: SUPABASE_URL');
  }
  if (!isValidHttpUrl(supabaseUrl)) {
    throw new Error('Invalid SUPABASE_URL: must be a valid http(s) URL');
  }
  if (!supabaseServiceRoleKey) {
    throw new Error(
      'Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY',
    );
  }

  const nodeEnv = trimToNull(env.NODE_ENV) ?? 'development';
  const rawOwner = trimToNull(env.OWNER_USERNAME);
  const rawIpMode = trimToNull(env.CLIENT_IP_HEADER_MODE)?.toLowerCase();
  const clientIpHeaderMode: ClientIpHeaderMode =
    rawIpMode === 'cloudflare' || rawIpMode === 'caddy' || rawIpMode === 'direct'
      ? rawIpMode
      : trimToNull(env.CLOUDFLARE_TUNNEL_TOKEN)
        ? 'cloudflare'
        : 'caddy';
  const rawAllowOwnerReset = trimToNull(env.ALLOW_OWNER_RESET_TOKENS)?.toLowerCase();
  const allowOwnerResetTokens =
    rawAllowOwnerReset === 'true'
      ? true
      : rawAllowOwnerReset === 'false'
        ? false
        : null;
  const pushExtraAllowedHosts = (trimToNull(env.PUSH_EXTRA_ALLOWED_HOSTS) ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);

  const rawSupportUrl = trimToNull(env.SUPPORT_URL);
  const supportUrl = isValidVapidSubject(rawSupportUrl) ? rawSupportUrl : null;

  const rawMinClientVersion = trimToNull(env.MIN_CLIENT_VERSION);
  const minClientVersion =
    rawMinClientVersion && parseSemver(rawMinClientVersion)
      ? rawMinClientVersion
      : MIN_CLIENT_VERSION;

  const nativeExtraCorsOrigins = (trimToNull(env.NATIVE_EXTRA_CORS_ORIGINS) ?? '')
    .split(',')
    .map((raw) => raw.trim())
    .filter((raw) => {
      if (!raw || raw === '*') return false;
      try {
        const u = new URL(raw);
        return Boolean(u.protocol && u.host) && u.origin !== 'null';
      } catch {
        return false;
      }
    })
    .map((raw) => new URL(raw).origin);

  const fcmCreds = parseFcmCredentials(env);
  const isProduction = nodeEnv === 'production';
  const postgrestDirectMode =
    trimToNull(env.POSTGREST_DIRECT_MODE)?.toLowerCase() === 'true';
  const appUrl = trimToNull(env.APP_URL);

  const turnstileSiteKey = trimToNull(env.TURNSTILE_SITE_KEY);
  const turnstileSecretKey = trimToNull(env.TURNSTILE_SECRET_KEY);
  const rawTurnstileHostnames = (trimToNull(env.TURNSTILE_HOSTNAMES) ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => Boolean(h) && !(isProduction && h === 'localhost'));
  let turnstileHostnames = rawTurnstileHostnames;
  if (turnstileHostnames.length === 0 && appUrl && isValidHttpUrl(appUrl)) {
    const appHost = new URL(appUrl).hostname.toLowerCase();
    if (appHost && !(isProduction && appHost === 'localhost')) {
      turnstileHostnames = [appHost];
    }
  }

  const rawGithubRepo = trimToNull(env.GITHUB_FEEDBACK_REPO);
  const githubFeedbackRepo =
    rawGithubRepo && GITHUB_REPO_REGEX.test(rawGithubRepo)
      ? rawGithubRepo
      : null;

  return {
    supabaseUrl,
    supabaseServiceRoleKey,
    postgrestDirectMode,
    cronSecret: trimToNull(env.CRON_SECRET),
    sessionSecret: trimToNull(env.SESSION_SECRET),
    inviteCode: trimToNull(env.INVITE_CODE),
    appUrl,
    ownerUsername: rawOwner ? rawOwner.toLowerCase() : null,
    googleClientId: trimToNull(env.GOOGLE_CLIENT_ID),
    googleClientSecret: trimToNull(env.GOOGLE_CLIENT_SECRET),
    vapidPublicKey: trimToNull(env.VAPID_PUBLIC_KEY),
    vapidPrivateKey: trimToNull(env.VAPID_PRIVATE_KEY),
    vapidSubject: trimToNull(env.VAPID_SUBJECT),
    fcmProjectId: fcmCreds.fcmProjectId,
    fcmClientEmail: fcmCreds.fcmClientEmail,
    fcmPrivateKey: fcmCreds.fcmPrivateKey,
    turnstileSiteKey,
    turnstileSecretKey,
    turnstileHostnames,
    signupVelocityIpMax: parseClampedInt(env.SIGNUP_VELOCITY_IP_MAX, 15, 1, 500),
    signupVelocityGlobalOpenMax: parseClampedInt(
      env.SIGNUP_VELOCITY_GLOBAL_OPEN_MAX,
      300,
      10,
      5000,
    ),
    nativeSignupVelocityIpMax: parseClampedInt(
      env.NATIVE_SIGNUP_VELOCITY_IP_MAX,
      5,
      1,
      100,
    ),
    nativeSignupVelocityGlobalOpenMax: parseClampedInt(
      env.NATIVE_SIGNUP_VELOCITY_GLOBAL_OPEN_MAX,
      30,
      5,
      500,
    ),
    realtimeMaxGlobalStreams: parseClampedInt(
      env.REALTIME_MAX_GLOBAL_STREAMS,
      2500,
      100,
      10000,
    ),
    feedbackTelegramBotToken: trimToNull(env.FEEDBACK_TELEGRAM_BOT_TOKEN),
    feedbackTelegramChatId: trimToNull(env.FEEDBACK_TELEGRAM_CHAT_ID),
    githubFeedbackToken: trimToNull(env.GITHUB_FEEDBACK_TOKEN),
    githubFeedbackRepo,
    clientIpHeaderMode,
    opsAlertNtfyUrl: trimToNull(env.OPS_ALERT_NTFY_URL),
    allowOwnerResetTokens,
    pushExtraAllowedHosts,
    supportUrl,
    minClientVersion,
    nativeExtraCorsOrigins,
    nodeEnv,
    isProduction,
  };
}
