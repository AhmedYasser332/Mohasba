import { z } from 'zod';
import { DisplayNameSchema, UsernameSchema } from '@/domain/auth-rules';
import {
  buildSessionSetCookieHeader,
  hashClientIp,
  parseCookieHeader,
  resolveClientIpForRateLimit,
} from '@/server/access/guard';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { completeGoogleSignup } from '@/server/services/auth-service';
import {
  GOOGLE_PENDING_COOKIE_NAME,
  buildClearGooglePendingCookieHeader,
  verifyGooglePendingCookie,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

const GoogleCompleteBodySchema = z.object({
  username: UsernameSchema,
  display_name: DisplayNameSchema.nullable().optional(),
  invite_code: z.string().max(128).optional().default(''),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/google/complete',
      requireAuth: false,
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const rawPending = parseCookieHeader(
        request.headers.get('cookie'),
        GOOGLE_PENDING_COOKIE_NAME,
      );
      const pending = rawPending
        ? await verifyGooglePendingCookie(rawPending, config)
        : null;

      if (!pending) {
        return jsonError({
          status: 401,
          code: 'GOOGLE_PENDING_EXPIRED',
          message:
            'Your Google sign-up session has expired. Please start again.',
          requestId,
          headers: {
            'Set-Cookie': buildClearGooglePendingCookieHeader(request, config),
          },
        });
      }

      const body = await parseJsonBody(
        request,
        GoogleCompleteBodySchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const ip = resolveClientIpForRateLimit(request, config.isProduction);
      const ipHash = ip
        ? await hashClientIp(ip, config.sessionSecret ?? config.cronSecret)
        : null;

      const effectiveInviteCode =
        body.data.invite_code.trim().length > 0
          ? body.data.invite_code
          : (pending.inviteCode ?? '');

      const result = await completeGoogleSignup({
        supabase,
        config,
        ipHash,
        username: body.data.username,
        displayName:
          body.data.display_name !== undefined
            ? body.data.display_name
            : pending.suggestedDisplayName,
        inviteCode: effectiveInviteCode,
        googleSub: pending.googleSub,
        googleEmail: pending.email,
        requestId,
      });

      if (!result.ok) {
        // Preserve mohasba_google_pending cookie on retryable errors (e.g. username_taken, invite_invalid)
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          requestId,
          headers: result.headers,
        });
      }

      const headers = new Headers();
      headers.append(
        'Set-Cookie',
        buildClearGooglePendingCookieHeader(request, config),
      );
      headers.append(
        'Set-Cookie',
        buildSessionSetCookieHeader(request, config, result.token),
      );

      return jsonOk(
        { ok: true, user: result.user },
        {
          status: 201,
          requestId,
          headers,
        },
      );
    },
  );
}
