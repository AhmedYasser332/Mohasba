import { z } from 'zod';
import {
  SESSION_COOKIE_NAME,
  buildLogoutSetCookieHeader,
  parseCookieHeader,
  verifySessionToken,
} from '@/server/access/guard';
import { jsonOk } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { writeAuditLog } from '@/server/observability/logger';
import {
  buildClearGooglePendingCookieHeader,
  buildClearGoogleStateCookieHeader,
} from '@/server/services/google-oauth';
import { buildPushEndpointCandidates } from '@/server/services/web-push-service';

export const dynamic = 'force-dynamic';

const LogoutBodySchema = z.object({
  push_endpoint: z.string().trim().min(1).max(2048).optional(),
});

async function parseOptionalPushEndpoint(req: Request): Promise<string | null> {
  try {
    const rawText = (await req.text()).trim();
    if (!rawText) {
      return null;
    }
    const parsedJson: unknown = JSON.parse(rawText);
    const validated = LogoutBodySchema.safeParse(parsedJson);
    return validated.success ? (validated.data.push_endpoint ?? null) : null;
  } catch {
    return null;
  }
}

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
      const pushEndpoint = await parseOptionalPushEndpoint(request);

      // Best-effort resolve user_id for push subscription cleanup & audit attribution
      const token = parseCookieHeader(
        request.headers.get('cookie'),
        SESSION_COOKIE_NAME,
      );
      const parsed = token ? await verifySessionToken(token, config) : null;

      const candidates = pushEndpoint
        ? buildPushEndpointCandidates(pushEndpoint)
        : [];
      if (parsed?.userId && candidates.length > 0) {
        try {
          await supabase
            .from('push_subscriptions')
            .delete()
            .eq('user_id', parsed.userId)
            .in('endpoint', candidates);
        } catch {
          // Best-effort push unsubscribe on logout
        }
      }

      await writeAuditLog(supabase, {
        user_id: parsed?.userId ?? null,
        level: 'INFO',
        category: 'AUTH',
        event_name: 'logout_succeeded',
        request_id: requestId,
        summary: 'User signed out and cleared session cookie.',
        context: { cleared_push_endpoint: Boolean(parsed?.userId && pushEndpoint) },
      });

      const headers = new Headers();
      headers.append('Set-Cookie', buildLogoutSetCookieHeader(request, config));
      headers.append(
        'Set-Cookie',
        buildClearGoogleStateCookieHeader(request, config),
      );
      headers.append(
        'Set-Cookie',
        buildClearGooglePendingCookieHeader(request, config),
      );

      return jsonOk(
        { ok: true },
        {
          requestId,
          headers,
        },
      );
    },
  );
}
