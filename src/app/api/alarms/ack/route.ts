import { jsonError, jsonOk, parseJsonBody } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  ALARM_ACK_GET_RATE_LIMIT,
  ALARM_ACK_POST_RATE_LIMIT,
  AlarmAckKeySchema,
  AlarmAckPostBodySchema,
  AlarmPeriodKeySchema,
  checkAlarmAckStatus,
  recordAlarmAck,
} from '@/server/services/alarm-ack-service';
import { publishUserRealtimeEvent } from '@/server/services/realtime/event-bus';
import { sendFcmAlarmAck } from '@/server/services/realtime/fcm-sender';
import { checkInMemoryRateLimit } from '@/server/services/widget-cache';

export const dynamic = 'force-dynamic';

const MAX_ACK_BODY_BYTES = 4 * 1024;
const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' } as const;

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/alarms/ack',
      requireCsrf: false,
      allowBearerCache: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const rl = checkInMemoryRateLimit({
        bucketKey: `alarm_ack_get:${user.deviceTokenId ?? user.id}`,
        limit: ALARM_ACK_GET_RATE_LIMIT.limit,
        windowMs: ALARM_ACK_GET_RATE_LIMIT.windowMs,
      });
      if (!rl.allowed) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many alarm acknowledgement checks.',
          requestId,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(rl.retryAfterSec),
          },
        });
      }

      const url = new URL(request.url);
      const parsedKey = AlarmAckKeySchema.safeParse(
        url.searchParams.get('alarmKey') ?? '',
      );
      if (!parsedKey.success) {
        return jsonError({
          status: 400,
          code: 'VALIDATION_ERROR',
          message: 'Query parameter alarmKey (1..160 chars) is required.',
          requestId,
          headers: NO_STORE_HEADERS,
        });
      }

      const rawPeriodKey = url.searchParams.get('periodKey');
      let periodKey: string | null = null;
      if (rawPeriodKey !== null && rawPeriodKey.trim() !== '') {
        const parsedPeriod = AlarmPeriodKeySchema.safeParse(rawPeriodKey);
        if (!parsedPeriod.success) {
          return jsonError({
            status: 400,
            code: 'VALIDATION_ERROR',
            message: 'Invalid periodKey query parameter.',
            requestId,
            headers: NO_STORE_HEADERS,
          });
        }
        periodKey = parsedPeriod.data;
      }

      const result = await checkAlarmAckStatus({
        supabase,
        user,
        alarmKey: parsedKey.data,
        periodKey,
      });

      return jsonOk(result, {
        requestId,
        headers: NO_STORE_HEADERS,
      });
    },
  );
}

export async function POST(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/alarms/ack',
      allowBearerCache: true,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, config, supabase, user }) => {
      const rl = checkInMemoryRateLimit({
        bucketKey: `alarm_ack_post:${user.deviceTokenId ?? user.id}`,
        limit: ALARM_ACK_POST_RATE_LIMIT.limit,
        windowMs: ALARM_ACK_POST_RATE_LIMIT.windowMs,
      });
      if (!rl.allowed) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many alarm acknowledgement submissions.',
          requestId,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(rl.retryAfterSec),
          },
        });
      }

      const parsedBody = await parseJsonBody(
        request,
        AlarmAckPostBodySchema,
        requestId,
        { maxBytes: MAX_ACK_BODY_BYTES },
      );
      if (!parsedBody.ok) {
        parsedBody.response.headers.set('Cache-Control', 'private, no-store');
        return parsedBody.response;
      }

      const result = await recordAlarmAck({
        supabase,
        user,
        alarmKey: parsedBody.data.alarm_key,
        action: parsedBody.data.action,
      });

      publishUserRealtimeEvent(user.id, {
        kind: 'alarm_ack',
        alarmKey: parsedBody.data.alarm_key,
        action: parsedBody.data.action,
        sourceDeviceId: user.deviceTokenId ?? null,
        ts: Date.now(),
      });
      void sendFcmAlarmAck(supabase, config, user.id, {
        alarmKey: parsedBody.data.alarm_key,
        action: parsedBody.data.action,
        excludeDeviceTokenId: user.deviceTokenId ?? null,
      }).catch(() => {});

      return jsonOk(result, {
        requestId,
        headers: NO_STORE_HEADERS,
      });
    },
  );
}
