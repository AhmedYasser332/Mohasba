import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  MarkBellReadSchema,
  markBellItemsRead,
} from '@/server/services/notifications-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/notifications/read',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(request, MarkBellReadSchema, requestId);
      if (!body.ok) {
        return body.response;
      }

      const feed = await markBellItemsRead(supabase, user.id, body.data);
      return jsonOk({ ok: true, ...feed }, { requestId });
    },
  );
}
