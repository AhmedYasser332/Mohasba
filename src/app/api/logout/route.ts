import {
  SESSION_COOKIE_NAME,
  buildLogoutSetCookieHeader,
  parseCookieHeader,
  verifySessionToken,
} from '@/server/access/guard';
import { jsonOk } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { writeAuditLog } from '@/server/observability/logger';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/logout',
      requireAuth: false,
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const clearCookie = buildLogoutSetCookieHeader(request, config);

      // Best-effort resolve user_id for audit attribution without failing on expired/revoked cookies
      const token = parseCookieHeader(
        request.headers.get('cookie'),
        SESSION_COOKIE_NAME,
      );
      const parsed = token ? await verifySessionToken(token, config) : null;

      await writeAuditLog(supabase, {
        user_id: parsed?.userId ?? null,
        level: 'INFO',
        category: 'AUTH',
        event_name: 'logout_succeeded',
        request_id: requestId,
        summary: 'User signed out and cleared session cookie.',
      });

      return jsonOk(
        { ok: true },
        {
          requestId,
          headers: { 'Set-Cookie': clearCookie },
        },
      );
    },
  );
}
