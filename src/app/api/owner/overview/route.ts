import { jsonOk } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import { getOwnerOverview } from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    { route: '/api/owner/overview' },
    async ({ requestId, config, supabase }) => {
      const overview = await getOwnerOverview({ supabase, config });
      return jsonOk(overview, { requestId });
    },
  );
}
