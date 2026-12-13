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

      // Rate-limit schema/settings chunks strictly (never trusting client-supplied
      // remap_mode to downgrade the bucket) and reserve the generous continuation
      // bucket exclusively for target_versions-only and daily_logs-only chunks.
      const isInitialChunk = Boolean(
        body.data.settings ||
          body.data.replace_existing === true ||
          (body.data.periods && body.data.periods.length > 0) ||
          (body.data.actions && body.data.actions.length > 0) ||
          (body.data.alarm_rules && body.data.alarm_rules.length > 0),
      );
      const bucketPrefix = isInitialChunk ? 'import' : 'import_cont';
      const policy = isInitialChunk
        ? RATE_LIMIT_POLICIES.importUser
        : RATE_LIMIT_POLICIES.importContinueUser;
      const bucketKey = await hashRateLimitInput(
        `${bucketPrefix}:${user.id}`,
        config.sessionSecret,
      );
      const rateState = await checkRateLimitBucket(supabase, bucketKey);
      if (rateState.locked) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many backup imports. Please wait a few minutes.',
          requestId,
          details: { retry_after_sec: rateState.retryAfterSec },
          headers: { 'Retry-After': String(rateState.retryAfterSec) },
        });
      }
      await recordRateLimitFailure(supabase, bucketKey, policy);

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
