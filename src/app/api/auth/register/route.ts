import { z } from 'zod';
import {
  DisplayNameSchema,
  NewPasswordSchema,
  UsernameSchema,
} from '@/domain/auth-rules';
import {
  buildSessionSetCookieHeader,
  resolveHashedClientIp,
} from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { registerUser } from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

const RegisterBodySchema = z.object({
  username: UsernameSchema,
  password: NewPasswordSchema,
  display_name: DisplayNameSchema.nullable().optional(),
  invite_code: z.string().max(128).optional().default(''),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/register',
      requireAuth: false,
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(request, RegisterBodySchema, requestId, {
        maxBytes: MAX_AUTH_BODY_BYTES,
      });
      if (!body.ok) {
        return body.response;
      }

      const ipHash = await resolveHashedClientIp(request, config);

      const result = await registerUser({
        supabase,
        config,
        ipHash,
        username: body.data.username,
        password: body.data.password,
        displayName: body.data.display_name ?? null,
        inviteCode: body.data.invite_code,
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
        {
          ok: true,
          user: result.user,
          recovery_codes: result.recoveryCodes ?? [],
        },
        {
          status: 201,
          requestId,
          headers: { 'Set-Cookie': setCookie },
        },
      );
    },
  );
}
