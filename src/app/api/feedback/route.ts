import { FeedbackSubmissionSchema } from '@/domain/feedback';
import { resolveHashedClientIp } from '@/server/access/guard';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { submitUserFeedback } from '@/server/services/feedback-service';

export const dynamic = 'force-dynamic';

const MAX_FEEDBACK_BODY_BYTES = 16_384;

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/feedback',
      requireCsrf: true,
      requireJsonContentType: true,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        FeedbackSubmissionSchema,
        requestId,
        { maxBytes: MAX_FEEDBACK_BODY_BYTES },
      );
      if (!body.ok) {
        return body.response;
      }

      const ipHash = await resolveHashedClientIp(request, config);
      const result = await submitUserFeedback({
        supabase,
        config,
        user,
        ipHash,
        input: body.data,
        requestId,
      });

      if (!result.ok) {
        return jsonError({
          status: result.status,
          code: result.code,
          message: result.message,
          requestId,
          headers: result.headers,
        });
      }

      return jsonOk(
        {
          ok: true,
          ...(result.accepted ? { accepted: true } : {}),
          issue_number: result.issue_number,
          issue_url: result.issue_url,
        },
        { status: result.status, requestId },
      );
    },
  );
}
