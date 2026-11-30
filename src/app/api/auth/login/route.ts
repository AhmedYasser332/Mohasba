import { z } from 'zod';
import { LoginPasswordSchema, normalizeUsername } from '@/domain/auth-rules';
import {
  buildSessionSetCookieHeader,
  hashClientIp,
  resolveClientIpForRateLimit,
} from '@/server/access/guard';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { loginUser } from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

const LoginBodySchema = z.object({
  username: z.string().min(1).max(64).transform(normalizeUsername),
  password: LoginPasswordSchema,
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/login',
      requireAuth: false,
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(request, LoginBodySchema, requestId);
      if (!body.ok) {
        return body.response;
      }

      const ip = resolveClientIpForRateLimit(request, config.isProduction);
      const ipHash = ip
        ? await hashClientIp(ip, config.sessionSecret ?? config.cronSecret)
        : null;

      const result = await loginUser({
        supabase,
        config,
        ipHash,
        username: body.data.username,
        password: body.data.password,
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
