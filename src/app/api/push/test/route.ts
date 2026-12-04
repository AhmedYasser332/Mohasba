import { jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { sendTestWebPush } from '@/server/services/web-push-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/push/test',
      requireCsrf: true,
      requireJsonContentType: false,
    },
    async ({ requestId, config, supabase, user }) => {
      const result = await sendTestWebPush({
        config,
        supabase,
        userId: user.id,
        sessionVersion: user.sessionVersion,
      });

      return jsonOk(result, { requestId });
    },
  );
}
