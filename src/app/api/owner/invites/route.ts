import { requireOwner } from '@/server/access/guard';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  CreateOwnerInviteSchema,
  createOwnerInvite,
  listOwnerInvites,
} from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    { route: '/api/owner/invites' },
    async ({ requestId, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

      const result = await listOwnerInvites({ supabase });
      return jsonOk(result, { requestId });
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/owner/invites',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

      const body = await parseJsonBody(
        request,
        CreateOwnerInviteSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await createOwnerInvite({
        supabase,
        ownerUserId: user.id,
        input: body.data,
        requestId,
      });

      return jsonOk(result, { status: 201, requestId });
    },
  );
}
