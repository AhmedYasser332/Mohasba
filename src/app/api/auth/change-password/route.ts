import { z } from 'zod';
import { LoginPasswordSchema, NewPasswordSchema } from '@/domain/auth-rules';
import { buildSessionSetCookieHeader } from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { changeUserPassword } from '@/server/services/auth-service';
import {
  buildClearGoogleReauthCookieHeader,
  verifyGoogleReauthFromRequest,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

const ChangePasswordBodySchema = z.object({
  current_password: LoginPasswordSchema.optional(),
  new_password: NewPasswordSchema,
  current_push_endpoint: z.string().trim().min(1).max(2048).nullable().optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/change-password',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        ChangePasswordBodySchema,
        requestId,
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) {
        return body.response;
      }

      const googleReauthValid = await verifyGoogleReauthFromRequest(
        request,
        config,
        user,
      );

      const result = await changeUserPassword({
        supabase,
        config,
        user,
        currentPassword: body.data.current_password,
        newPassword: body.data.new_password,
        currentPushEndpoint: body.data.current_push_endpoint ?? null,
        allowGoogleReauthBypass: googleReauthValid,
        requestId,
      });

      if (!result.ok) {
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          requestId,
          headers: result.headers,
        });
      }

      const headers = new Headers();
      if (user.authMode !== 'bearer') {
        headers.append(
          'Set-Cookie',
          buildSessionSetCookieHeader(request, config, result.token),
        );
        headers.append(
          'Set-Cookie',
          buildClearGoogleReauthCookieHeader(request, config),
        );
      }
      return jsonOk(
        { ok: true, user: result.user },
        {
          requestId,
          headers,
        },
      );
    },
  );
}
