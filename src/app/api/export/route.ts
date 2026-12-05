import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  hashRateLimitInput,
  recordRateLimitFailure,
} from '@/server/access/guard';
import { jsonError } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { buildStreamingExportStream } from '@/server/services/export-import-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/export',
      requireCsrf: false,
    },
    async ({ requestId, config, supabase, user }) => {
      const bucketKey = await hashRateLimitInput(
        `export:${user.id}`,
        config.sessionSecret,
      );
      const rateState = await checkRateLimitBucket(supabase, bucketKey);
      if (rateState.locked) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many backup exports. Please wait a few minutes.',
          requestId,
          headers: { 'Retry-After': String(rateState.retryAfterSec) },
        });
      }
      await recordRateLimitFailure(
        supabase,
        bucketKey,
        RATE_LIMIT_POLICIES.exportUser,
      );

      const { exportedAt, stream } = await buildStreamingExportStream({
        supabase,
        userId: user.id,
      });
      const dateStamp = exportedAt.slice(0, 10);

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="mohasba-${dateStamp}.json"`,
          'Cache-Control': 'no-store',
          'X-Request-Id': requestId,
        },
      });
    },
  );
}
