import { z } from 'zod';
import { LoginPasswordSchema } from '@/domain/auth-rules';
import {
  resolveHashedClientIp,
  type AuthenticatedUser,
} from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import {
  DeviceLabelSchema,
  DevicePlatformSchema,
  verifyDeviceBearerToken,
} from '@/server/services/auth/device-token-service';
import { startNativeGoogleOAuth } from '@/server/services/oauth/native-oauth-service';

export const dynamic = 'force-dynamic';

const NativeGoogleStartSchema = z.object({
  mode: z.enum(['login', 'register', 'link', 'reauth']),
  native_redirect_uri: z.string().trim().min(1).max(256),
  code_challenge: z.string().trim().min(43).max(128),
  device_label: DeviceLabelSchema,
  platform: DevicePlatformSchema,
  current_password: LoginPasswordSchema.optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/native/google/start',
      requireAuth: false,
      requireCsrf: false,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(
        request,
        NativeGoogleStartSchema,
        requestId,
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) return body.response;

      let callerUser: AuthenticatedUser | null = null;
      const authHeader = request.headers.get('authorization')?.trim();
      if (authHeader) {
        if (!/^Bearer\s+/i.test(authHeader)) {
          return jsonError({
            status: 401,
            code: 'AUTH_REQUIRED',
            message: 'Invalid Authorization header.',
            requestId,
          });
        }
        const rawToken = authHeader.replace(/^Bearer\s+/i, '').trim();
        const verified = await verifyDeviceBearerToken({
          supabase,
          config,
          rawToken,
          clientVersion: request.headers.get('x-mohasba-client-version'),
        });
        if (!verified.ok) {
          return jsonError({
            status: verified.status,
            code: verified.code,
            message: verified.message,
            requestId,
          });
        }
        callerUser = verified.user;
      }

      const ipHash = await resolveHashedClientIp(request, config);
      const result = await startNativeGoogleOAuth({
        supabase,
        config,
        mode: body.data.mode,
        nativeRedirectUri: body.data.native_redirect_uri,
        codeChallenge: body.data.code_challenge,
        deviceLabel: body.data.device_label,
        platform: body.data.platform,
        user: callerUser,
        currentPassword: body.data.current_password,
        ipHash,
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

      return jsonOk(
        { ok: true, authorize_url: result.authorizeUrl },
        { requestId },
      );
    },
  );
}
