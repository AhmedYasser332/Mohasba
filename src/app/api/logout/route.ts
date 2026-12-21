import { z } from 'zod';
import {
  SESSION_COOKIE_NAME,
  buildLogoutSetCookieHeader,
  parseCookieHeader,
  verifySessionToken,
} from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  readBodyTextWithLimit,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { writeAuditLog } from '@/server/observability/logger';
import {
  buildClearGooglePendingCookieHeader,
  buildClearGoogleReauthCookieHeader,
  buildClearGoogleStateCookieHeader,
} from '@/server/services/google-oauth';
import { disconnectUserRealtimeClients } from '@/server/services/realtime/event-bus';
import { deletePushSubscriptionByEndpoint } from '@/server/services/web-push-service';

export const dynamic = 'force-dynamic';

const LogoutBodySchema = z.object({
  push_endpoint: z.string().trim().min(1).max(2048).optional(),
});

async function parseOptionalPushEndpoint(
  req: Request,
): Promise<{ ok: true; pushEndpoint: string | null } | { ok: false }> {
  const bodyRead = await readBodyTextWithLimit(req, MAX_AUTH_BODY_BYTES);
  if (!bodyRead.ok) {
    return { ok: false };
  }
  const rawText = bodyRead.text.trim();
  if (!rawText) {
    return { ok: true, pushEndpoint: null };
  }
  try {
    const parsedJson: unknown = JSON.parse(rawText);
    const validated = LogoutBodySchema.safeParse(parsedJson);
    return {
      ok: true,
      pushEndpoint: validated.success ? (validated.data.push_endpoint ?? null) : null,
    };
  } catch {
    return { ok: true, pushEndpoint: null };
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
      allowOutdatedClient: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const parsedBody = await parseOptionalPushEndpoint(request);
      if (!parsedBody.ok) {
        return jsonError({
          status: 413,
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds maximum allowed size.',
          requestId,
        });
      }
      const { pushEndpoint } = parsedBody;

      // Verify cookie cryptographically AND against DB (is_active + session_version)
      // before any DB write so unauthenticated/revoked callers cannot flood audit_logs.
      const token = parseCookieHeader(
        request.headers.get('cookie'),
        SESSION_COOKIE_NAME,
      );
      const parsed = token ? await verifySessionToken(token, config) : null;

      let verifiedUserId: string | null = null;
      if (parsed?.userId) {
        const { data: userRow } = await supabase
          .from('users')
          .select('id, is_active, session_version')
          .eq('id', parsed.userId)
          .maybeSingle();
        if (
          userRow &&
          userRow.is_active === true &&
          Number(userRow.session_version) === parsed.sessionVersion
        ) {
          verifiedUserId = String(userRow.id);
        }
      }

      if (verifiedUserId) {
        disconnectUserRealtimeClients(verifiedUserId);
        if (pushEndpoint) {
          try {
            await deletePushSubscriptionByEndpoint({
              supabase,
              userId: verifiedUserId,
              endpoint: pushEndpoint,
            });
          } catch {
            // Best-effort push unsubscribe on logout
          }
        }

        await writeAuditLog(supabase, {
          user_id: verifiedUserId,
          level: 'INFO',
          category: 'AUTH',
          event_name: 'logout_succeeded',
          request_id: requestId,
          summary: 'User signed out and cleared session cookie.',
          context: { cleared_push_endpoint: Boolean(pushEndpoint) },
        });
      }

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
      headers.append(
        'Set-Cookie',
        buildClearGoogleReauthCookieHeader(request, config),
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
