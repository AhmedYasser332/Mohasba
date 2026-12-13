import { z } from 'zod';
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
import { verifyDeviceBearerToken } from '@/server/services/auth/device-token-service';
import { exchangeNativeGoogleTicket } from '@/server/services/oauth/native-oauth-service';

export const dynamic = 'force-dynamic';

const NativeGoogleExchangeSchema = z.object({
  ticket: z.string().trim().min(16).max(256),
  code_verifier: z.string().trim().min(43).max(128),
  client_version: z.string().trim().max(32).optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/native/google/exchange',
      requireAuth: false,
      requireCsrf: false,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(
        request,
        NativeGoogleExchangeSchema,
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
          clientVersion:
            body.data.client_version ??
            request.headers.get('x-mohasba-client-version'),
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
      const result = await exchangeNativeGoogleTicket({
        supabase,
        config,
        ticket: body.data.ticket,
        codeVerifier: body.data.code_verifier,
        clientVersion:
          body.data.client_version ??
          request.headers.get('x-mohasba-client-version'),
        callerUser,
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

      return jsonOk({ ok: true, ...result.data }, { requestId });
    },
  );
}
