import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { sendTestNtfy } from '@/server/services/ntfy-dispatcher';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/settings/test-ntfy',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, config, supabase, user }) => {
      const result = await sendTestNtfy(config, supabase, user.id);
      return jsonOk(result, { requestId });
    },
  );
}
