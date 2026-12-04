import { jsonOk, parseJsonBody } from '@/server/http/response';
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
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        PushSubscribeInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const subscription = await upsertPushSubscription({
        supabase,
        userId: user.id,
        sessionVersion: user.sessionVersion,
        input: body.data,
      });

      return jsonOk({ subscription }, { requestId });
    },
  );
}
