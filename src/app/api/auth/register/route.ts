import { z } from 'zod';
import {
  DisplayNameSchema,
  NewPasswordSchema,
  UsernameSchema,
} from '@/domain/auth-rules';
import {
  buildSessionSetCookieHeader,
  checkRateLimitBucket,
  extractClientIp,
  getRegisterFailureBucketKey,
  resolveHashedClientIp,
} from '@/server/access/guard';
import {
  MAX_AUTH_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { verifyTurnstileToken } from '@/server/security/turnstile';
import { registerUser } from '@/server/services/auth-service';
import { recordRegisterFailure } from '@/server/services/auth/invite-policy';

export const dynamic = 'force-dynamic';

const RegisterBodySchema = z.object({
  username: UsernameSchema,
  password: NewPasswordSchema,
  display_name: DisplayNameSchema.nullable().optional(),
  invite_code: z.string().max(128).optional().default(''),
  turnstile_token: z.string().trim().max(4096).optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/register',
      requireAuth: false,
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const body = await parseJsonBody(request, RegisterBodySchema, requestId, {
        maxBytes: MAX_AUTH_BODY_BYTES,
      });
      if (!body.ok) {
        return body.response;
      }

      const ipHash = await resolveHashedClientIp(request, config);
      const webIpBucket = getRegisterFailureBucketKey(ipHash, 'web');

      const rateState = await checkRateLimitBucket(supabase, webIpBucket);
      if (rateState.locked) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many registration attempts. Try again shortly.',
          requestId,
          headers: { 'Retry-After': String(Math.max(1, rateState.retryAfterSec)) },
        });
      }

      const turnstileRes = await verifyTurnstileToken({
        config,
        token: body.data.turnstile_token,
        remoteIp: extractClientIp(request, config.clientIpHeaderMode ?? 'caddy'),
        expectedAction: 'register',
      });
      if (!turnstileRes.ok) {
        if (turnstileRes.kind === 'rejected') {
          const lockedRes = await recordRegisterFailure({
            supabase,
            ipBucket: webIpBucket,
            ipHash,
            requestId,
          });
          if (lockedRes && !lockedRes.ok) {
            return jsonError({
              status: lockedRes.status,
              code: lockedRes.code,
              message: lockedRes.message,
              requestId,
              headers: lockedRes.headers,
            });
          }
        }
        return jsonError({
          status: turnstileRes.status,
          code: turnstileRes.code,
          message: turnstileRes.message,
          requestId,
        });
      }

      const result = await registerUser({
        supabase,
        config,
        ipHash,
        username: body.data.username,
        password: body.data.password,
        displayName: body.data.display_name ?? null,
        inviteCode: body.data.invite_code,
        channel: 'web',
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
        {
          ok: true,
          user: result.user,
          recovery_codes: result.recoveryCodes ?? [],
        },
        {
          status: 201,
          requestId,
          headers: { 'Set-Cookie': setCookie },
        },
      );
    },
  );
}
