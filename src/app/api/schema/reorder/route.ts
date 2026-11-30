import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  ReorderSchemaInputSchema,
  reorderSchema,
} from '@/server/services/crud-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/schema/reorder',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        ReorderSchemaInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await reorderSchema({
        supabase,
        userId: user.id,
        input: body.data,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
