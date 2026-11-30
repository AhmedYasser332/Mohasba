export interface RuntimeConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  cronSecret: string | null;
  sessionSecret: string | null;
  inviteCode: string | null;
  appUrl: string | null;
  nodeEnv: string;
  isProduction: boolean;
}

function trimToNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Loads server runtime configuration from an injected env map (defaults to `process.env`).
 * Keeps `src/server/*` free of hidden globals for Node 20 and Cloudflare Workers parity.
 */
export function loadRuntimeConfig(
  env: Record<string, string | undefined> = process.env,
): RuntimeConfig {
  const supabaseUrl = trimToNull(env.SUPABASE_URL);
  const supabaseServiceRoleKey = trimToNull(env.SUPABASE_SERVICE_ROLE_KEY);

  if (!supabaseUrl) {
    throw new Error('Missing required environment variable: SUPABASE_URL');
  }
  if (!supabaseServiceRoleKey) {
    throw new Error(
      'Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY',
    );
  }

  const nodeEnv = trimToNull(env.NODE_ENV) ?? 'development';

  return {
    supabaseUrl,
    supabaseServiceRoleKey,
    cronSecret: trimToNull(env.CRON_SECRET),
    sessionSecret: trimToNull(env.SESSION_SECRET),
    inviteCode: trimToNull(env.INVITE_CODE),
    appUrl: trimToNull(env.APP_URL),
    nodeEnv,
    isProduction: nodeEnv === 'production',
  };
}
