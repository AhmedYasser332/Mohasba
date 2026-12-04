import { z } from 'zod';
import { NewPasswordSchema, normalizeUsername } from '@/domain/auth-rules';
import {
  buildSessionSetCookieHeader,
  hashClientIp,
  resolveClientIpForRateLimit,
} from '@/server/access/guard';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { resetPasswordWithToken } from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

const ResetPasswordBodySchema = z.object({
  username: z.string().min(1).max(64).transform(normalizeUsername),
  token: z.string().trim().min(16).max(256),
  new_password: NewPasswordSchema,
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/reset-password',
      requireAuth: false,
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(
        request,
        ResetPasswordBodySchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const ip = resolveClientIpForRateLimit(request, config.isProduction);
      const ipHash = ip
        ? await hashClientIp(ip, config.sessionSecret ?? config.cronSecret)
        : null;

      const result = await resetPasswordWithToken({
        supabase,
        config,
        ipHash,
        username: body.data.username,
        token: body.data.token,
        newPassword: body.data.new_password,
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
