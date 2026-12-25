/**
 * Startup environment fail-fast validator (Next.js instrumentation hook).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }
  // During `next build` static analysis, runtime env vars may not be injected yet.
  if (process.env.NEXT_PHASE === 'phase-production-build') {
    return;
  }
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd && (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)) {
    return;
  }

  const [
    { isSetupIncomplete, MIN_PRODUCTION_SESSION_SECRET_LEN },
    { isTurnstilePartiallyConfigured, loadRuntimeConfig },
  ] = await Promise.all([
    import('./server/access/guard'),
    import('./server/config'),
  ]);

  const config = loadRuntimeConfig();
  if (isSetupIncomplete(config)) {
    throw new Error(
      `[Mohasba] Fatal startup config error: SESSION_SECRET must be set (>= ${MIN_PRODUCTION_SESSION_SECRET_LEN} chars) in production.`,
    );
  }
  if (isTurnstilePartiallyConfigured(config)) {
    console.warn(
      '[Mohasba] Turnstile is partially configured (missing TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, or valid TURNSTILE_HOSTNAMES). Web password registration will fail closed with 503 TURNSTILE_MISCONFIGURED until completed.',
    );
  }
}
