import { FeedbackStatusSchema } from '@/domain/feedback';
import { jsonOk } from '@/server/http/response';
import { handleOwnerAppRoute } from '@/server/http/route-handler';
import { listOwnerFeedbackReports } from '@/server/services/feedback-inbox-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleOwnerAppRoute(
    req,
    {
      route: '/api/owner/feedback',
      requireCsrf: false,
    },
    async ({ req: request, requestId, config, supabase }) => {
      const url = new URL(request.url);
      const rawStatus = url.searchParams.get('status') ?? 'all';
      const parsedStatus = FeedbackStatusSchema.safeParse(rawStatus);
      const page = Number(url.searchParams.get('page') ?? '1');
      const limit = Number(url.searchParams.get('limit') ?? '25');

      const result = await listOwnerFeedbackReports({
        supabase,
        config,
        status: parsedStatus.success ? parsedStatus.data : 'all',
        page: Number.isFinite(page) ? page : 1,
        limit: Number.isFinite(limit) ? limit : 25,
      });
      return jsonOk(result, { requestId });
    },
  );
}
