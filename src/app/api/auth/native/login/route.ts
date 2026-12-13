import { z } from 'zod';
import { LoginPasswordSchema, UsernameSchema } from '@/domain/auth-rules';
import { resolveHashedClientIp } from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { loginUser } from '@/server/services/auth-service';
import {
  DeviceLabelSchema,
  DevicePlatformSchema,
  issueDeviceToken,
} from '@/server/services/auth/device-token-service';

export const dynamic = 'force-dynamic';

const NativeLoginSchema = z.object({
  username: UsernameSchema,
  password: LoginPasswordSchema,
  device_label: DeviceLabelSchema,
  platform: DevicePlatformSchema,
  client_version: z.string().trim().max(32).optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/native/login',
      requireAuth: false,
      requireCsrf: false,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(request, NativeLoginSchema, requestId, {
        maxBytes: MAX_AUTH_BODY_BYTES,
      });
      if (!body.ok) return body.response;

      const ipHash = await resolveHashedClientIp(request, config);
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
        },
        { requestId },
      );
    },
  );
}
