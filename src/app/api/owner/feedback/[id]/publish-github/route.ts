import { z } from 'zod';
import { jsonError, jsonOk } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import { ownerPublishReportToGitHub } from '@/server/services/feedback-inbox-service';

export const dynamic = 'force-dynamic';

const IdSchema = z.string().uuid();

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/feedback/[id]/publish-github',
      requireCsrf: true,
      requireJsonContentType: false,
      affectsWidgetSnapshot: false,
    },
    async ({ requestId, config, supabase }) => {
      const { id } = await context.params;
      if (!IdSchema.safeParse(id).success) {
        return jsonError({
          status: 400,
          code: 'INVALID_ID',
          message: 'Invalid report ID.',
          requestId,
        });
      }
      const res = await ownerPublishReportToGitHub({
        supabase,
        config,
        reportId: id,
        requestId,
      });
      return jsonOk({ ok: true, ...res }, { requestId });
    },
  );
}
