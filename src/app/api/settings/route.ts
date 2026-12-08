import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  getEffectiveSessionSecret,
  hashRateLimitInput,
  recordRateLimitFailure,
} from '@/server/access/guard';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { validateNtfyTopicUrl } from '@/server/security/ntfy-url';
import {
  SettingsPatchSchema,
  updateSettings,
} from '@/server/services/crud-service';

export const dynamic = 'force-dynamic';

export async function PATCH(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/settings',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(request, SettingsPatchSchema, requestId);
      if (!body.ok) {
        return body.response;
      }

      if (
        typeof body.data.ntfy_topic_url === 'string' &&
        body.data.ntfy_topic_url.trim().length > 0
      ) {
        // Cheap static URL check BEFORE consuming a rate-limit slot
        const staticUrlCheck = validateNtfyTopicUrl(body.data.ntfy_topic_url);
        if (!staticUrlCheck.ok) {
          return jsonError({
            status: 400,
            code: 'VALIDATION_ERROR',
            message: staticUrlCheck.reason,
            requestId,
          });
        }
        const bucketKey = await hashRateLimitInput(
          `settings_ntfy:${user.id}`,
          getEffectiveSessionSecret(config),
        );
        const rateState = await checkRateLimitBucket(supabase, bucketKey);
        if (rateState.locked) {
          return jsonError({
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Too many ntfy URL updates. Please wait a few minutes.',
            requestId,
            details: { retry_after_sec: rateState.retryAfterSec },
            headers: { 'Retry-After': String(rateState.retryAfterSec) },
          });
        }
        await recordRateLimitFailure(
          supabase,
          bucketKey,
          RATE_LIMIT_POLICIES.settingsNtfyUser,
        );
      }

      const result = await updateSettings({
        supabase,
        userId: user.id,
        patch: body.data,
        requestId,
      });

      return jsonOk(result, { requestId });
    },
  );
}
