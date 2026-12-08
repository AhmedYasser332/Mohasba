import { z } from 'zod';
import { DisplayNameSchema } from '@/domain/auth-rules';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { updateUserProfile } from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

const UpdateProfileBodySchema = z.object({
  display_name: DisplayNameSchema.nullable(),
});

export async function PATCH(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/profile',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        UpdateProfileBodySchema,
        requestId,
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await updateUserProfile({
        supabase,
        config,
        user,
        displayName: body.data.display_name,
        requestId,
      });

      if (!result.ok) {
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          requestId,
        });
      }

      return jsonOk({ ok: true, user: result.user }, { requestId });
    },
  );
}
