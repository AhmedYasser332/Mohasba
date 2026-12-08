import { z } from 'zod';
import { isGoogleOAuthConfigured } from '@/server/config';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { verifyCurrentPasswordForGoogleLink } from '@/server/services/auth-service';
import {
  GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS,
  buildGoogleAuthorizeUrl,
  buildGoogleStateSetCookieHeader,
  generateOAuthState,
  generatePkcePair,
  signGoogleStateCookie,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

const GoogleLinkStartBodySchema = z.object({
  current_password: z.string().min(1).max(256),
});

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/google/link-start',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      if (!isGoogleOAuthConfigured(config)) {
        return jsonError({
          status: 503,
          code: 'GOOGLE_OAUTH_NOT_CONFIGURED',
          message: 'Google Sign-In is not configured on this server.',
          requestId,
        });
      }

      if (user.googleLinked) {
        return jsonError({
          status: 409,
          code: 'GOOGLE_ALREADY_LINKED',
          message: 'Your account is already linked to a Google account.',
          requestId,
        });
      }

      const body = await parseJsonBody(
        request,
        GoogleLinkStartBodySchema,
        requestId,
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) {
        return body.response;
      }

      const pwCheck = await verifyCurrentPasswordForGoogleLink({
        supabase,
        user,
        currentPassword: body.data.current_password,
        requestId,
      });
      if (!pwCheck.ok) {
        return jsonError({
          status: pwCheck.status,
          code: pwCheck.code,
          message: pwCheck.message,
          requestId,
          ...(pwCheck.retryAfterSec
            ? {
                details: { retry_after_sec: pwCheck.retryAfterSec },
                headers: { 'Retry-After': String(pwCheck.retryAfterSec) },
              }
            : {}),
        });
      }

      const state = generateOAuthState();
      const { codeVerifier, codeChallenge } = await generatePkcePair();
      const exp =
        Math.floor(Date.now() / 1000) + GOOGLE_OAUTH_COOKIE_MAX_AGE_SECONDS;

      const signedState = await signGoogleStateCookie(config, {
        state,
        codeVerifier,
        intent: 'link',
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
