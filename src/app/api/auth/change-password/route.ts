import { z } from 'zod';
import { LoginPasswordSchema, NewPasswordSchema } from '@/domain/auth-rules';
import { buildSessionSetCookieHeader } from '@/server/access/guard';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { changeUserPassword } from '@/server/services/auth-service';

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
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await changeUserPassword({
        supabase,
        config,
        user,
        currentPassword: body.data.current_password,
        newPassword: body.data.new_password,
        currentPushEndpoint: body.data.current_push_endpoint ?? null,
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

      const setCookie = buildSessionSetCookieHeader(
        request,
        config,
        result.token,
      );
      return jsonOk(
        { ok: true, user: result.user },
        {
          requestId,
          headers: { 'Set-Cookie': setCookie },
        },
      );
    },
  );
}
