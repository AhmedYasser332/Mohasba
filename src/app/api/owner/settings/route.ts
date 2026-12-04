import { requireOwner } from '@/server/access/guard';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  OwnerSystemSettingsPatchSchema,
  updateOwnerSystemSettings,
} from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/owner/settings',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const denied = requireOwner(user, requestId);
      if (denied) return denied;

      const body = await parseJsonBody(
        request,
        OwnerSystemSettingsPatchSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const system = await updateOwnerSystemSettings({
        supabase,
        ownerUserId: user.id,
        patch: body.data,
        requestId,
      });

      return jsonOk({ system }, { requestId });
    },
  );
}
