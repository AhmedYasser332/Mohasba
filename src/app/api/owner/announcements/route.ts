import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import {
  CreateAnnouncementSchema,
  createOwnerAnnouncement,
  listOwnerAnnouncements,
} from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    { route: '/api/owner/announcements' },
    async ({ requestId, supabase }) => {
      const result = await listOwnerAnnouncements({ supabase });
      return jsonOk(result, { requestId });
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/announcements',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        CreateAnnouncementSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await createOwnerAnnouncement({
        supabase,
        config,
        ownerUserId: user.id,
        input: body.data,
        requestId,
      });

      return jsonOk(result, { status: 201, requestId });
    },
  );
}
