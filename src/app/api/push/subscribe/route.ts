import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  hashRateLimitInput,
  recordRateLimitFailure,
} from '@/server/access/guard';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  PushSubscribeInputSchema,
  upsertPushSubscription,
} from '@/server/services/web-push-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/push/subscribe',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const bucketKey = await hashRateLimitInput(
        `push-sub:${user.id}`,
        config.sessionSecret,
      );
      const rateState = await checkRateLimitBucket(supabase, bucketKey);
      if (rateState.locked) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many push subscription updates. Please wait shortly.',
          requestId,
          headers: { 'Retry-After': String(rateState.retryAfterSec) },
        });
      }

      const body = await parseJsonBody(
        request,
        PushSubscribeInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      await recordRateLimitFailure(
        supabase,
        bucketKey,
        RATE_LIMIT_POLICIES.pushSubscribeUser,
      );

      const subscription = await upsertPushSubscription({
        supabase,
        userId: user.id,
        sessionVersion: user.sessionVersion,
        input: body.data,
        extraAllowedHosts: config.pushExtraAllowedHosts,
      });

      return jsonOk({ subscription }, { requestId });
    },
  );
}
