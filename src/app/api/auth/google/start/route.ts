import { isGoogleOAuthConfigured } from '@/server/config';
import { jsonError } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import {
  GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
  buildGoogleAuthorizeUrl,
  buildGoogleStateSetCookieHeader,
  generateOAuthState,
  generatePkcePair,
  signGoogleStateCookie,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/google/start',
      requireAuth: false,
      requireCsrf: false,
    },
    async ({ req: request, requestId, config }) => {
      if (!isGoogleOAuthConfigured(config)) {
        return jsonError({
          status: 503,
          code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
          message: 'Google Sign-In is not configured on this server.',
          requestId,
        });
      }

      const url = new URL(request.url);
      const rawInvite = url.searchParams.get('invite')?.trim() ?? '';
      const inviteCode =
        rawInvite.length > 0 ? rawInvite.slice(0, 128) : null;

      const state = generateOAuthState();
      const { codeVerifier, codeChallenge } = await generatePkcePair();
      const exp =
        Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS;

      // Login/signup initiation ONLY — linking requires CSRF-verified POST /api/auth/google/link-start
      const signedState = await signGoogleStateCookie(config, {
        state,
        codeVerifier,
        intent: 'login',
        expectedUserId: null,
        expectedSessionVersion: null,
        inviteCode,
        exp,
      });

      const authorizeUrl = buildGoogleAuthorizeUrl({
        config,
        state,
        codeChallenge,
      });

      const headers = new Headers({
        Location: authorizeUrl,
        'Cache-Control': 'no-store',
        'X-Request-Id': requestId,
      });
      headers.append(
        'Set-Cookie',
        buildGoogleStateSetCookieHeader(request, config, signedState),
      );

      return new Response(null, { status: 302, headers });
    },
  );
}
