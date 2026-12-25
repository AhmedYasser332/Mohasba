import { z } from 'zod';
import {
  FeedbackMessageBodySchema,
  FeedbackStatusSchema,
} from '@/domain/feedback';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import {
  getFeedbackReportDetail,
  markFeedbackReportRead,
  postOwnerFeedbackReplyOrStatus,
} from '@/server/services/feedback-inbox-service';

export const dynamic = 'force-dynamic';

const IdSchema = z.string().uuid();

const OwnerReplyPatchSchema = z
  .object({
    status: FeedbackStatusSchema.optional(),
    reply_body: FeedbackMessageBodySchema.optional(),
    mark_read: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.status !== undefined ||
      v.reply_body !== undefined ||
      v.mark_read === true,
    { message: 'Provide status, reply_body, or mark_read.' },
  );

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/feedback/[id]',
      requireCsrf: false,
    },
    async ({ requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!IdSchema.safeParse(id).success) {
        return jsonError({
          status: 400,
          code: 'INVALID_ID',
          message: 'Invalid report ID.',
          requestId,
        });
      }
      const detail = await getFeedbackReportDetail({
        supabase,
        reportId: id,
        requester: user,
        ownerScope: true,
      });
      return jsonOk(detail, { requestId });
    },
  );
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/feedback/[id]',
      requireCsrf: true,
      requireJsonContentType: true,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const { id } = await context.params;
      if (!IdSchema.safeParse(id).success) {
        return jsonError({
          status: 400,
          code: 'INVALID_ID',
          message: 'Invalid report ID.',
          requestId,
        });
      }
      const parsed = await parseJsonBody(
        request,
        OwnerReplyPatchSchema,
        requestId,
        { maxBytes: 8_192 },
      );
      if (!parsed.ok) return parsed.response;

      if (
        parsed.data.mark_read &&
        parsed.data.status === undefined &&
        parsed.data.reply_body === undefined
      ) {
        const owner_unread_total = await markFeedbackReportRead({
          supabase,
          reportId: id,
          readerRole: 'owner',
          userId: user.id,
        });
        return jsonOk({ ok: true, owner_unread_total }, { requestId });
      }

      const res = await postOwnerFeedbackReplyOrStatus({
        supabase,
        owner: user,
        reportId: id,
        body: parsed.data.reply_body ?? null,
        status: parsed.data.status ?? null,
      });
      return jsonOk({ ok: true, ...res }, { requestId });
    },
  );
}
