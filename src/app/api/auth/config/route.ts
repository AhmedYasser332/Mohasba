import { jsonOk } from '@/server/http/response';
import { handleAppRoute } from '@/server/http/route-handler';
import { getAuthConfig } from '@/server/services/auth-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAppRoute(
    req,
    {
      route: '/api/auth/config',
      requireAuth: false,
      requireCsrf: false,
    },
    async ({ requestId, config, supabase }) => {
      const data = await getAuthConfig({ supabase, config });
      return jsonOk(data, { requestId });
    },
  );
}
