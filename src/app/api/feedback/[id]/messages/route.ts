import { z } from 'zod';
import { FeedbackMessageBodySchema } from '@/domain/feedback';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { postUserFeedbackFollowUp } from '@/server/services/feedback-inbox-service';

export const dynamic = 'force-dynamic';

const IdSchema = z.string().uuid();
const BodySchema = z.object({ body: FeedbackMessageBodySchema }).strict();

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/feedback/[id]/messages',
      requireCsrf: true,
      requireJsonContentType: true,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const { id } = await context.params;
      if (!IdSchema.safeParse(id).success) {
        return jsonError({
          status: 400,
          code: 'INVALID_ID',
          message: 'معرّف البلاغ غير صالح.',
          requestId,
        });
      }
      const parsed = await parseJsonBody(request, BodySchema, requestId, {
        maxBytes: 8_192,
      });
      if (!parsed.ok) return parsed.response;

      const res = await postUserFeedbackFollowUp({
        supabase,
        config,
        user,
        reportId: id,
        body: parsed.data.body,
      });
      return jsonOk({ ok: true, ...res }, { status: 201, requestId });
    },
  );
}
