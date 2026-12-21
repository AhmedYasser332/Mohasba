import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  SettingsPatchSchema,
  updateSettings,
} from '@/server/services/crud-service';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/settings',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(request, SettingsPatchSchema, requestId);
      if (!body.ok) {
        return body.response;
      }

      const result = await updateSettings({
        supabase,
        userId: user.id,
        patch: body.data,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
