import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { getUserBellFeed } from '@/server/services/notifications-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    { route: '/api/notifications' },
    async ({ requestId, supabase, user }) => {
      const feed = await getUserBellFeed(supabase, user.id);
      return jsonOk(feed, { requestId });
    },
  );
}
