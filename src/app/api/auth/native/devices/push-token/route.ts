import { z } from 'zod';
import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { invalidateUserFcmTargetCache } from '@/server/services/realtime/fcm-sender';
import { checkInMemoryRateLimit } from '@/server/services/widget-cache';

export const dynamic = 'force-dynamic';

const PUSH_TOKEN_RATE_LIMIT = { limit: 30, windowMs: 15 * 60_000 } as const;

const RegisterPushTokenSchema = z.object({
  fcm_token: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .refine((v) => !/[\s\x00-\x1F\x7F]/.test(v), {
      message: 'FCM token must not contain whitespace or control characters.',
    }),
  announcements_enabled: z.boolean().optional(),
});

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/native/devices/push-token',
      requireCsrf: false,
      requireJsonContentType: true,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, supabase, user }) => {
      if (user.authMode !== 'bearer' || !user.deviceTokenId) {
        return jsonError({
          status: 403,
          code: 'NATIVE_BEARER_REQUIRED',
          message: 'Device push tokens require Native Bearer authentication.',
          requestId,
        });
      }

      const rl = checkInMemoryRateLimit({
        bucketKey: `fcm_reg:${user.deviceTokenId}`,
        limit: PUSH_TOKEN_RATE_LIMIT.limit,
        windowMs: PUSH_TOKEN_RATE_LIMIT.windowMs,
      });
      if (!rl.allowed) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many push token updates. Please retry later.',
          requestId,
          headers: { 'Retry-After': String(rl.retryAfterSec) },
        });
      }

      const parsed = await parseJsonBody(
        request,
        RegisterPushTokenSchema,
        requestId,
      );
      if (!parsed.ok) {
        return parsed.response;
      }

      const { data, error } = await supabase.rpc(
        'register_device_push_token_atomic',
        {
          p_device_token_id: user.deviceTokenId,
          p_user_id: user.id,
          p_fcm_token: parsed.data.fcm_token,
          p_announcements_enabled: parsed.data.announcements_enabled ?? null,
        },
      );

      if (error) {
        throw new Error(
          `Failed registering device push token: ${error.message}`,
        );
      }

      const rpcPayload = (data ?? {}) as {
        outcome?: string;
        fcm_announcements_enabled?: boolean;
        updated_at?: string;
      };

      if (rpcPayload.outcome === 'device_not_found') {
        return jsonError({
          status: 401,
          code: 'AUTH_REQUIRED',
          message: 'Device session is no longer active.',
          requestId,
        });
      }
      if (rpcPayload.outcome !== 'ok') {
        return jsonError({
          status: 400,
          code: 'VALIDATION_ERROR',
          message: 'Invalid device push token registration request.',
          requestId,
        });
      }

      invalidateUserFcmTargetCache(user.id);
      return jsonOk(
        {
          ok: true,
          device_token_id: user.deviceTokenId,
          fcm_announcements_enabled: Boolean(
            rpcPayload.fcm_announcements_enabled ?? true,
          ),
          updated_at: rpcPayload.updated_at ?? new Date().toISOString(),
        },
        { requestId },
      );
    },
  );
}

export async function DELETE(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/auth/native/devices/push-token',
      requireCsrf: false,
      requireJsonContentType: false,
      allowOutdatedClient: true,
      affectsWidgetSnapshot: false,
    },
    async ({ requestId, supabase, user }) => {
      if (user.authMode !== 'bearer' || !user.deviceTokenId) {
        return jsonError({
          status: 403,
          code: 'NATIVE_BEARER_REQUIRED',
          message: 'Device push tokens require Native Bearer authentication.',
          requestId,
        });
      }

      const { error } = await supabase
        .from('device_tokens')
        .update({ fcm_token: null, fcm_token_updated_at: null })
        .eq('id', user.deviceTokenId)
        .eq('user_id', user.id);

      if (error) {
        throw new Error(`Failed clearing device push token: ${error.message}`);
      }

      invalidateUserFcmTargetCache(user.id);
      return jsonOk({ ok: true }, { requestId });
    },
  );
}
