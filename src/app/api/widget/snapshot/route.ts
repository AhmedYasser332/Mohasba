import { jsonError, jsonOk } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import { checkInMemoryRateLimit } from '@/server/services/widget-cache';
import {
  WIDGET_SNAPSHOT_RATE_LIMIT,
  loadUnifiedWidgetSnapshot,
  tryResolveWidgetSnapshot304,
} from '@/server/services/widget-snapshot-service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/widget/snapshot',
      requireCsrf: false,
      allowBearerCache: true,
    },
    async ({ req: request, requestId, supabase, user }) => {
      const rateKey = `widget_snapshot:${user.deviceTokenId ?? user.id}`;
      const rl = checkInMemoryRateLimit({
        bucketKey: rateKey,
        limit: WIDGET_SNAPSHOT_RATE_LIMIT.limit,
        windowMs: WIDGET_SNAPSHOT_RATE_LIMIT.windowMs,
      });
      if (!rl.allowed) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many widget snapshot requests. Please retry shortly.',
          requestId,
          headers: {
            'Retry-After': String(rl.retryAfterSec),
            'Cache-Control': 'private, no-store',
          },
        });
      }

      const nowMs = Date.now();
      const fast304 = tryResolveWidgetSnapshot304({
        userId: user.id,
        ifNoneMatchHeader: request.headers.get('if-none-match'),
        nowMs,
      });

      if (fast304.hit) {
        return new Response(null, {
          status: 304,
          headers: {
            ETag: fast304.etag,
            'Cache-Control': 'private, no-cache',
            'X-Mohasba-Widget-Next-Transition-Ms': String(
              fast304.nextTransitionMs,
            ),
            'X-Request-Id': requestId,
          },
        });
      }

      const payload = await loadUnifiedWidgetSnapshot({
        supabase,
        userId: user.id,
        nowMs,
      });

      return jsonOk(
        {
          serverRevision: payload.serverRevision,
          widgetHorizon: payload.widgetHorizon,
          schedulerSnapshot: payload.schedulerSnapshot,
        },
        {
          requestId,
          headers: {
            ETag: payload.etag,
            'Cache-Control': 'private, no-cache',
            'X-Mohasba-Widget-Next-Transition-Ms': String(
              payload.nextTransitionMs,
            ),
          },
        },
      );
    },
  );
}
