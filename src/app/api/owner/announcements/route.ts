import { requireOwner } from '@/server/access/guard';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  CreateAnnouncementSchema,
  createOwnerAnnouncement,
  listOwnerAnnouncements,
} from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    { route: '/api/owner/announcements' },
    async ({ requestId, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

      const result = await listOwnerAnnouncements({ supabase });
      return jsonOk(result, { requestId });
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/owner/announcements',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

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
        ownerUserId: user.id,
        input: body.data,
        requestId,
      });

      return jsonOk(result, { status: 201, requestId });
    },
  );
}
