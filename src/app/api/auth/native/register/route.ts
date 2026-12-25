import { z } from 'zod';
import {
  DisplayNameSchema,
  NewPasswordSchema,
  UsernameSchema,
} from '@/domain/auth-rules';
import { resolveHashedClientIp } from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { registerUser } from '@/server/services/auth-service';
import {
  DeviceLabelSchema,
  DevicePlatformSchema,
  issueDeviceToken,
} from '@/server/services/auth/device-token-service';

export const dynamic = 'force-dynamic';

const NativeRegisterSchema = z.object({
  invite_code: z.string().trim().max(128).default(''),
  username: UsernameSchema,
  password: NewPasswordSchema,
  display_name: DisplayNameSchema.nullable().optional(),
  device_label: DeviceLabelSchema,
  platform: DevicePlatformSchema,
  client_version: z.string().trim().max(32).optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/native/register',
      requireAuth: false,
      requireCsrf: false,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(
        request,
        NativeRegisterSchema,
        requestId,
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) return body.response;

      const ipHash = await resolveHashedClientIp(request, config);
      const result = await registerUser({
        supabase,
        config,
        ipHash,
        inviteCode: body.data.invite_code,
        username: body.data.username,
        password: body.data.password,
        displayName: body.data.display_name ?? null,
        channel: 'native',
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
          recovery_codes: result.recoveryCodes ?? [],
        },
        { status: 201, requestId },
      );
    },
  );
}
