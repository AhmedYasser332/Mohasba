import { z } from 'zod';
import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { getFeedbackReportDetail } from '@/server/services/feedback-inbox-service';

export const dynamic = 'force-dynamic';

const IdSchema = z.string().uuid();

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/feedback/[id]',
      requireCsrf: false,
    },
    async ({ requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!IdSchema.safeParse(id).success) {
        return jsonError({
          status: 400,
          code: 'INVALID_ID',
          message: 'معرّف البلاغ غير صالح.',
          requestId,
        });
      }
      const detail = await getFeedbackReportDetail({
        supabase,
        reportId: id,
        requester: user,
        ownerScope: false,
      });
      return jsonOk(detail, { requestId });
    },
  );
}
