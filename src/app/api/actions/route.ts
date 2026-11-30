import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  CreateActionInputSchema,
  createAction,
} from '@/server/services/crud-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/actions',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        CreateActionInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await createAction({
        supabase,
        userId: user.id,
        input: body.data,
        requestId,
      });

      return jsonOk(result, { status: 201, requestId });
    },
  );
}
