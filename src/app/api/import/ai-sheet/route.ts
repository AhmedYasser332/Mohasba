import {
  AI_IMPORT_MAX_BODY_BYTES,
  AiImportServerRequestSchema,
} from '@/domain/ai-import';
import { jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { executeAiSmartImport } from '@/server/services/ai-import-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/import/ai-sheet',
      requireCsrf: true,
      requireJsonContentType: true,
      affectsWidgetSnapshot: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        AiImportServerRequestSchema,
        requestId,
        { maxBytes: AI_IMPORT_MAX_BODY_BYTES },
      );
      if (!body.ok) return body.response;

      const result = await executeAiSmartImport({
        supabase,
        userId: user.id,
        input: body.data,
        requestId,
      });

      return jsonOk({ ok: true, ...result }, { requestId });
    },
  );
}
