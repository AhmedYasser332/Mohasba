import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import {
  CreateOwnerInviteSchema,
  createOwnerInvite,
  listOwnerInvites,
} from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    { route: '/api/owner/invites' },
    async ({ requestId, supabase }) => {
      const result = await listOwnerInvites({ supabase });
      return jsonOk(result, { requestId });
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/invites',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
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
