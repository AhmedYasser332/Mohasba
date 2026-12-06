import { z } from 'zod';
import { NewPasswordSchema, normalizeUsername } from '@/domain/auth-rules';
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
import { buildClearGoogleReauthCookieHeader } from '@/server/services/google-oauth';
import {
  resetPasswordWithRecoveryCode,
  resetPasswordWithToken,
} from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

const ResetPasswordBodySchema = z
  .object({
    username: z.string().min(1).max(64).transform(normalizeUsername),
    token: z.string().trim().min(16).max(256).optional(),
    recovery_code: z.string().trim().min(6).max(32).optional(),
    new_password: NewPasswordSchema,
  })
  .refine((data) => Boolean(data.token) !== Boolean(data.recovery_code), {
    message: 'Provide either a reset token or a recovery code.',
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
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) {
        return body.response;
      }

      const ipHash = await resolveHashedClientIp(request, config);

      const result = body.data.recovery_code
        ? await resetPasswordWithRecoveryCode({
            supabase,
            config,
            ipHash,
            username: body.data.username,
            recoveryCode: body.data.recovery_code,
            newPassword: body.data.new_password,
            requestId,
          })
        : await resetPasswordWithToken({
            supabase,
            config,
            ipHash,
            username: body.data.username,
            token: body.data.token!,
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

      const headers = new Headers();
      headers.append(
        'Set-Cookie',
        buildSessionSetCookieHeader(request, config, result.token),
      );
      headers.append(
        'Set-Cookie',
        buildClearGoogleReauthCookieHeader(request, config),
      );
      return jsonOk(
        {
          ok: true,
          user: result.user,
          ...(result.remainingCodes !== undefined
            ? { remaining_codes: result.remainingCodes }
            : {}),
        },
        {
          requestId,
          headers,
        },
      );
    },
  );
}
