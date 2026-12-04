import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { listUserPushSubscriptions } from '@/server/services/web-push-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/push/subscriptions',
    },
    async ({ requestId, supabase, user }) => {
      const subscriptions = await listUserPushSubscriptions({
        supabase,
        userId: user.id,
      });

      return jsonOk({ subscriptions }, { requestId });
    },
  );
}
