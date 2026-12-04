import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  deletePushSubscriptionByEndpoint,
  PushUnsubscribeInputSchema,
} from '@/server/services/web-push-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/push/unsubscribe',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        PushUnsubscribeInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await deletePushSubscriptionByEndpoint({
        supabase,
        userId: user.id,
        endpoint: body.data.endpoint,
      });

      return jsonOk(result, { requestId });
    },
  );
}
