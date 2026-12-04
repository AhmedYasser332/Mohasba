import { suggestUsernameFromEmail } from '@/domain/auth-rules';
import { parseCookieHeader } from '@/server/access/guard';
import { jsonError, jsonOk } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import {
  GOOGLE_PENDING_COOKIE_NAME,
  buildClearGooglePendingCookieHeader,
  verifyGooglePendingCookie,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/google/pending',
      requireAuth: false,
      requireCsrf: false,
    },
    async ({ req: request, requestId, config }) => {
      const rawPending = parseCookieHeader(
        request.headers.get('cookie'),
        GOOGLE_PENDING_COOKIE_NAME,
      );
      const pending = rawPending
        ? await verifyGooglePendingCookie(rawPending, config)
        : null;

      if (!pending) {
        return jsonError({
          status: 404,
          code: 'GOOGLE_PENDING_NOT_FOUND',
          message: 'No pending Google signup session was found or it has expired.',
          requestId,
          headers: {
            'Set-Cookie': buildClearGooglePendingCookieHeader(request, config),
          },
        });
      }

      return jsonOk(
        {
          email: pending.email,
          suggested_display_name: pending.suggestedDisplayName,
          suggested_username: suggestUsernameFromEmail(pending.email),
          invite_code: pending.inviteCode,
        },
        { requestId },
      );
    },
  );
}
