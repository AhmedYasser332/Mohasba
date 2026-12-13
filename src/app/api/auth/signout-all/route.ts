import { z } from 'zod';
import { buildSessionSetCookieHeader } from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  readBodyTextWithLimit,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { signOutAllOtherSessions } from '@/server/services/auth-service';
import { buildClearGoogleReauthCookieHeader } from '@/server/services/google-oauth';

export const dynamic = 'force-dynamic';

const SignoutAllBodySchema = z.object({
  current_push_endpoint: z.string().trim().min(1).max(2048).nullable().optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/signout-all',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      let currentPushEndpoint: string | null = null;
      const bodyRead = await readBodyTextWithLimit(request, MAX_AUTH_BODY_BYTES);
      if (!bodyRead.ok) {
        return jsonError({
          status: 413,
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Request body exceeds maximum allowed size.',
          requestId,
        });
      }
      const rawText = bodyRead.text.trim();
      if (rawText.length > 0) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawText);
        } catch {
          return jsonError({
            status: 400,
            code: 'INVALID_JSON',
            message: 'Request body must be valid JSON.',
            requestId,
          });
        }
        const validated = SignoutAllBodySchema.safeParse(parsedJson);
        if (!validated.success) {
          return jsonError({
            status: 400,
            code: 'VALIDATION_ERROR',
            message: 'Request validation failed.',
            details: validated.error.flatten(),
            requestId,
          });
        }
        currentPushEndpoint = validated.data.current_push_endpoint ?? null;
      }

      const result = await signOutAllOtherSessions({
        supabase,
        config,
        user,
        currentPushEndpoint,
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
      if (user.authMode !== 'bearer') {
        headers.append(
          'Set-Cookie',
          buildSessionSetCookieHeader(request, config, result.token),
        );
        headers.append(
          'Set-Cookie',
          buildClearGoogleReauthCookieHeader(request, config),
        );
      }

      return jsonOk(
        { ok: true, user: result.user },
        {
          requestId,
          headers,
        },
      );
    },
  );
}
