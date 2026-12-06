import { z } from 'zod';
import { LoginPasswordSchema } from '@/domain/auth-rules';
import { buildLogoutSetCookieHeader } from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { deleteOwnUserAccount } from '@/server/services/auth-service';
import {
  buildClearGooglePendingCookieHeader,
  buildClearGoogleReauthCookieHeader,
  buildClearGoogleStateCookieHeader,
  verifyGoogleReauthFromRequest,
} from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

const DeleteAccountBodySchema = z.object({
  current_password: LoginPasswordSchema.optional(),
  confirm_username: z.string().trim().min(1).max(64).optional(),
});

export async function DELETE(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/account',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        DeleteAccountBodySchema,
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

      const result = await deleteOwnUserAccount({
        supabase,
        user,
        currentPassword: body.data.current_password,
        confirmUsername: body.data.confirm_username,
        allowGoogleReauthBypass: googleReauthValid,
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

      return jsonOk({ ok: true }, { requestId, headers });
    },
  );
}
