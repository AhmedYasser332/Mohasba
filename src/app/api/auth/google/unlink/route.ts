import { z } from 'zod';
import { LoginPasswordSchema } from '@/domain/auth-rules';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { unlinkGoogleAccount } from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

const UnlinkGoogleBodySchema = z.object({
  current_password: LoginPasswordSchema,
});

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/google/unlink',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        UnlinkGoogleBodySchema,
        requestId,
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await unlinkGoogleAccount({
        supabase,
        config,
        user,
        currentPassword: body.data.current_password,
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

      return jsonOk({ ok: true, user: result.user }, { requestId });
    },
  );
}
