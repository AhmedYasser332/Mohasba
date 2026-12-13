import { z } from 'zod';
import { NewPasswordSchema, UsernameSchema } from '@/domain/auth-rules';
import { resolveHashedClientIp } from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import {
  resetPasswordWithRecoveryCode,
  resetPasswordWithToken,
} from '@/server/services/auth-service';
import {
  DeviceLabelSchema,
  DevicePlatformSchema,
  issueDeviceToken,
} from '@/server/services/auth/device-token-service';

export const dynamic = 'force-dynamic';

const NativeResetSchema = z
  .object({
    username: UsernameSchema,
    token: z.string().trim().min(1).max(256).optional(),
    recovery_code: z.string().trim().min(1).max(64).optional(),
    new_password: NewPasswordSchema,
    device_label: DeviceLabelSchema,
    platform: DevicePlatformSchema,
    client_version: z.string().trim().max(32).optional(),
  })
  .refine((v) => Boolean(v.token) !== Boolean(v.recovery_code), {
    message: 'Provide exactly one of token or recovery_code.',
  });

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/native/reset-password',
      requireAuth: false,
      requireCsrf: false,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(request, NativeResetSchema, requestId, {
        maxBytes: MAX_AUTH_BODY_BYTES,
      });
      if (!body.ok) return body.response;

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

      const issued = await issueDeviceToken({
        supabase,
        userId: result.user.id,
        sessionVersion: result.sessionVersion ?? 1,
        deviceLabel: body.data.device_label,
        platform: body.data.platform,
        clientVersion:
          body.data.client_version ??
          request.headers.get('x-mohasba-client-version'),
        requestId,
      });

      return jsonOk(
        {
          ok: true,
          device_token: issued.deviceToken,
          device_id: issued.deviceId,
          expires_at: issued.expiresAt,
          user: result.user,
          remaining_codes: result.remainingCodes,
        },
        { requestId },
      );
    },
  );
}
