import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import {
  OwnerSystemSettingsPatchSchema,
  updateOwnerSystemSettings,
} from '@/server/services/owner-service';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/settings',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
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
        config,
        ownerUserId: user.id,
        patch: body.data,
        requestId,
      });

      return jsonOk({ system }, { requestId });
    },
  );
}
