import { z } from 'zod';
import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { markFeedbackReportRead } from '@/server/services/feedback-inbox-service';

export const dynamic = 'force-dynamic';

const IdSchema = z.string().uuid();

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/feedback/[id]/read',
      requireCsrf: true,
      requireJsonContentType: false,
      affectsWidgetSnapshot: false,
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
      const unread_total = await markFeedbackReportRead({
        supabase,
        reportId: id,
        readerRole: 'user',
        userId: user.id,
      });
      return jsonOk({ ok: true, unread_total }, { requestId });
    },
  );
}
