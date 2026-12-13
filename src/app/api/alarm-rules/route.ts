import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  CreateAlarmRuleInputSchema,
  createAlarmRule,
  listAlarmRules,
} from '@/server/services/crud-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/alarm-rules',
      requireCsrf: false,
    },
    async ({ requestId, supabase, user }) => {
      const result = await listAlarmRules({
        supabase,
        userId: user.id,
      });
      return jsonOk(result, { requestId });
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/alarm-rules',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        CreateAlarmRuleInputSchema,
        requestId,
      );
      if (!body.ok) {
        return body.response;
      }

      const result = await createAlarmRule({
        supabase,
        userId: user.id,
        input: body.data,
        requestId,
      });
      return jsonOk(result, { status: 201, requestId });
    },
  );
}
