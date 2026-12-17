import { NextResponse, type NextRequest } from 'next/server';
import { APP_VERSION } from '@/domain/changelog';
import {
  applyNativeCorsHeaders,
  resolveAllowedNativeOrigin,
} from '@/server/security/cors';

/**
 * Next.js 16 dynamic CORS proxy for `/api/*`.
 * - Short-circuits `OPTIONS` preflights cleanly for allowlisted Native WebView origins.
 * - Preserves `Access-Control-Allow-Origin` & `Vary: Origin` on normal AND error responses
 *   (`401`/`403`/`426`/`429`) so Tauri/Capacitor WebViews can read JSON error codes.
 * - NEVER sets `Access-Control-Allow-Credentials`.
 * - NEVER intercepts `Authorization` headers (so `/api/cron/tick` CRON_SECRET stays untouched).
 */
export function proxy(req: NextRequest): NextResponse {
  const allowedOrigin = resolveAllowedNativeOrigin(req.headers.get('origin'));

  if (req.method === 'OPTIONS') {
    const res = new NextResponse(null, { status: 204 });
    applyNativeCorsHeaders(res.headers, allowedOrigin, true);
    return res;
  }

  const res = NextResponse.next();
  applyNativeCorsHeaders(res.headers, allowedOrigin, false);
  res.headers.set('X-Mohasba-App-Version', APP_VERSION);
  return res;
}

export const config = {
  matcher: ['/api/:path*'],
};
