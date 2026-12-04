import { isGoogleOAuthConfigured } from '@/server/config';
import { jsonError } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import {
  buildClearGoogleStateCookieHeader,
  handleGoogleCallback,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/google/callback',
      requireAuth: false,
      requireCsrf: false,
    },
    async ({ req: request, requestId, config, supabase }) => {
      if (!isGoogleOAuthConfigured(config)) {
        return jsonError({
          status: 503,
          code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
          message: 'Google Sign-In is not configured on this server.',
          requestId,
          headers: {
            'Set-Cookie': buildClearGoogleStateCookieHeader(request, config),
          },
        });
      }

      return handleGoogleCallback({
        req: request,
        requestId,
        config,
        supabase,
      });
    },
  );
}
