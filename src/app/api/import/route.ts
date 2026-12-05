import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  hashRateLimitInput,
  recordRateLimitFailure,
} from '@/server/access/guard';
import {
  MAX_IMPORT_JSON_BODY_BYTES,
  jsonError,
  jsonOk,
  parseJsonBody,
} from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  ImportChunkInputSchema,
  processImportChunk,
} from '@/server/services/export-import-service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/import',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(
        request,
        ImportChunkInputSchema,
        requestId,
        { maxBytes: MAX_IMPORT_JSON_BODY_BYTES },
      );
      if (!body.ok) {
        return body.response;
      }

      // Rate-limit only Chunk 1 (schema/settings import) so large multi-chunk restores
      // (200 logs/chunk) aren't throttled mid-restore while preventing abuse.
      const isInitialChunk = Boolean(
        body.data.settings ||
          (body.data.periods && body.data.periods.length > 0) ||
          (body.data.actions && body.data.actions.length > 0),
      );
      if (isInitialChunk) {
        const bucketKey = await hashRateLimitInput(
          `import:${user.id}`,
          config.sessionSecret,
        );
        const rateState = await checkRateLimitBucket(supabase, bucketKey);
        if (rateState.locked) {
          return jsonError({
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Too many backup imports. Please wait a few minutes.',
            requestId,
            headers: { 'Retry-After': String(rateState.retryAfterSec) },
          });
        }
        await recordRateLimitFailure(
          supabase,
          bucketKey,
          RATE_LIMIT_POLICIES.importUser,
        );
      }

      const result = await processImportChunk({
        supabase,
        userId: user.id,
        input: body.data,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
