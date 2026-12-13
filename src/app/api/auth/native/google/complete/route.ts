import { z } from 'zod';
import { DisplayNameSchema, UsernameSchema } from '@/domain/auth-rules';
import { resolveHashedClientIp } from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { completeNativeGoogleRegister } from '@/server/services/oauth/native-oauth-service';

export const dynamic = 'force-dynamic';

const NativeGoogleCompleteSchema = z.object({
  pending_token: z.string().trim().min(16).max(256),
  code_verifier: z.string().trim().min(43).max(128),
  invite_code: z.string().trim().max(64).optional().default(''),
  username: UsernameSchema,
  display_name: DisplayNameSchema.nullable().optional(),
  client_version: z.string().trim().max(32).optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/native/google/complete',
      requireAuth: false,
      requireCsrf: false,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(
        request,
        NativeGoogleCompleteSchema,
        requestId,
        { maxBytes: MAX_AUTH_BODY_BYTES },
      );
      if (!body.ok) return body.response;

      const ipHash = await resolveHashedClientIp(request, config);
      const result = await completeNativeGoogleRegister({
        supabase,
        config,
        pendingToken: body.data.pending_token,
        codeVerifier: body.data.code_verifier,
        inviteCode: body.data.invite_code,
        username: body.data.username,
        displayName: body.data.display_name ?? null,
        clientVersion:
          body.data.client_version ??
          request.headers.get('x-mohasba-client-version'),
        ipHash,
        requestId,
      });

      if (!result.ok) {
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          details:
            result.retryable !== undefined ||
            result.attempts_remaining !== undefined
              ? {
                  ...(result.retryable !== undefined
                    ? { retryable: result.retryable }
                    : {}),
                  ...(result.attempts_remaining !== undefined
                    ? { attempts_remaining: result.attempts_remaining }
                    : {}),
                }
              : undefined,
          requestId,
          headers: result.headers,
        });
      }

      return jsonOk({ ok: true, ...result.data }, { requestId });
    },
  );
}
