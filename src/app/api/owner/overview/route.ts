import { requireOwner } from '@/server/access/guard';
import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { getOwnerOverview } from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    { route: '/api/owner/overview' },
    async ({ requestId, config, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

      const overview = await getOwnerOverview({ supabase, config });
      return jsonOk(overview, { requestId });
    },
  );
}
