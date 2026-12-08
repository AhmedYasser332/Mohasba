import { isGoogleOAuthConfigured } from '@/server/config';
import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
  buildGoogleAuthorizeUrl,
  buildGoogleStateSetCookieHeader,
  generateOAuthState,
  generatePkcePair,
  signGoogleStateCookie,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/google/reauth-start',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ req: request, requestId, config, user }) => {
      if (!isGoogleOAuthConfigured(config)) {
        return jsonError({
          status: 503,
          code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
          message: 'Google Sign-In is not configured on this server.',
          requestId,
        });
      }

      if (!user.googleLinked) {
        return jsonError({
          status: 400,
          code: 'GOOGLE_NOT_LINKED',
          message: 'Your account is not linked to a Google account.',
          requestId,
        });
      }

      if (user.hasPassword) {
        return jsonError({
          status: 400,
          code: 'PASSWORD_REAUTH_REQUIRED',
          message:
            'Accounts with a password must confirm sensitive actions using their current password.',
          requestId,
        });
      }

      const state = generateOAuthState();
      const { codeVerifier, codeChallenge } = await generatePkcePair();
      const exp =
        Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS;

      const signedState = await signGoogleStateCookie(config, {
        state,
        codeVerifier,
        intent: 'reauth',
        expectedUserId: user.id,
        expectedSessionVersion: user.sessionVersion,
        inviteCode: null,
        exp,
      });

      const authorizeUrl = buildGoogleAuthorizeUrl({
        config,
        state,
        codeChallenge,
      });

      return jsonOk(
        { authorize_url: authorizeUrl },
        {
          requestId,
          headers: {
            'Set-Cookie': buildGoogleStateSetCookieHeader(
              request,
              config,
              signedState,
            ),
          },
        },
      );
    },
  );
}
