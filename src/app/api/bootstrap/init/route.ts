import { z } from 'zod';
import { TemplateLevelIdSchema } from '@/domain/templates';
import { IsoDateSchema } from '@/domain/types';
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
import { initStarterPack } from '@/server/services/bootstrap-service';
import { SettingsPatchSchema } from '@/server/services/crud-service';

export const dynamic = 'force-dynamic';

const CustomOnboardingActionInputSchema = z.object({
  id: z.string().uuid().optional(),
  period_id: z.string().uuid(),
  title: z.string().trim().min(1).max(120),
});

const BootstrapInitSchema = z
  .object({
    mode: z.enum(['starter_pack', 'blank', 'template']),
    level: TemplateLevelIdSchema.optional(),
    active_from: IsoDateSchema.optional(),
    excluded_period_ids: z.array(z.string().uuid()).max(50).optional(),
    excluded_action_ids: z.array(z.string().uuid()).max(250).optional(),
    custom_actions: z.array(CustomOnboardingActionInputSchema).max(50).optional(),
    ntfy_all_periods_enabled: z.boolean().optional(),
    settings_patch: SettingsPatchSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'template' && !val.level) {
      ctx.addIssue({
        code: 'custom',
        path: ['level'],
        message: 'level is required when mode is "template".',
      });
    }
  });

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/bootstrap/init',
      requireCsrf: true,
      requireJsonContentType: true,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const body = await parseJsonBody(request, BootstrapInitSchema, requestId);
      if (!body.ok) {
        return body.response;
      }

      const rawNtfyUrl = body.data.settings_patch?.ntfy_topic_url;
      if (typeof rawNtfyUrl === 'string' && rawNtfyUrl.trim().length > 0) {
        const staticUrlCheck = validateNtfyTopicUrl(rawNtfyUrl);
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

      const result = await initStarterPack({
        supabase,
        userId: user.id,
        mode: body.data.mode,
        level: body.data.level,
        excludedPeriodIds: body.data.excluded_period_ids,
        excludedActionIds: body.data.excluded_action_ids,
        customActions: body.data.custom_actions,
        ntfyAllPeriodsEnabled: body.data.ntfy_all_periods_enabled,
        settingsPatch: body.data.settings_patch,
        requestId,
        activeFromIso: body.data.active_from,
      });

      return jsonOk(result, { requestId });
    },
  );
}
