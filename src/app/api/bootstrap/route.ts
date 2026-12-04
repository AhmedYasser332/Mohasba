import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { getBootstrap } from '@/server/services/bootstrap-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/bootstrap',
      requireCsrf: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const url = new URL(request.url);
      const since = url.searchParams.get('since');
      const data = await getBootstrap({ supabase, config, user, since });
      return jsonOk(data, { requestId });
    },
  );
}
