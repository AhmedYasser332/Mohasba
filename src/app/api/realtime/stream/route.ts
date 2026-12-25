import { APP_VERSION, MIN_CLIENT_VERSION, isClientVersionSupported } from '@/domain/changelog';
import { jsonError } from '@/server/http/response';
import { handleAuthedAppRoute } from '@/server/http/route-handler';
import {
  SSE_HEARTBEAT_MS,
  SSE_MAX_STREAM_AGE_MS,
  registerRealtimeClient,
  unregisterRealtimeClient,
  type RealtimeClientHandle,
} from '@/server/services/realtime/event-bus';
import {
  checkInMemoryRateLimit,
  getAnnouncementRevision,
  getOrCreateUserWidgetEntry,
  getWidgetCacheBootId,
} from '@/server/services/widget-cache';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SSE_CONNECT_RATE_LIMIT = { limit: 30, windowMs: 60_000 } as const;
const encoder = new TextEncoder();

export async function GET(req: Request): Promise<Response> {
  return handleAuthedAppRoute(
    req,
    {
      route: '/api/realtime/stream',
      requireCsrf: false,
      allowBearerCache: true,
      affectsWidgetSnapshot: false,
    },
    async ({ req: request, requestId, config, user }) => {
      // Explicit min_client_version 426 check on Native GET stream connections
      const minClientVersion = config.minClientVersion ?? MIN_CLIENT_VERSION;
      const clientVersionHeader = request.headers
        .get('x-mohasba-client-version')
        ?.trim();
      if (
        clientVersionHeader &&
        !isClientVersionSupported(clientVersionHeader, minClientVersion)
      ) {
        return jsonError({
          status: 426,
          code: 'CLIENT_UPDATE_REQUIRED',
          message: `Client version ${clientVersionHeader} is outdated. Minimum supported version is ${minClientVersion}.`,
          details: {
            min_client_version: minClientVersion,
            app_version: APP_VERSION,
          },
          requestId,
        });
      }

      const rl = checkInMemoryRateLimit({
        bucketKey: `sse_connect:${user.deviceTokenId ?? user.id}`,
        limit: SSE_CONNECT_RATE_LIMIT.limit,
        windowMs: SSE_CONNECT_RATE_LIMIT.windowMs,
      });
      if (!rl.allowed) {
        return jsonError({
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many real-time stream reconnections. Please slow down.',
          requestId,
          headers: { 'Retry-After': String(rl.retryAfterSec) },
        });
      }

      const widgetEntry = getOrCreateUserWidgetEntry(user.id);
      const readyPayload = JSON.stringify({
        rev: widgetEntry.revision,
        announcementRev: getAnnouncementRevision(),
        bootId: getWidgetCacheBootId(),
      });

      let registeredClient: RealtimeClientHandle | null = null;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let rotateTimer: ReturnType<typeof setTimeout> | null = null;
      let closed = false;
      let streamController: ReadableStreamDefaultController<Uint8Array> | null =
        null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (rotateTimer) {
          clearTimeout(rotateTimer);
          rotateTimer = null;
        }
        if (registeredClient) {
          unregisterRealtimeClient(registeredClient);
          registeredClient = null;
        }
        request.signal.removeEventListener('abort', onAbort);
        if (streamController) {
          try {
            streamController.close();
          } catch {
            // already closed
          }
          streamController = null;
        }
      };

      const onAbort = () => {
        cleanup();
      };

      const enqueueRaw = (chunk: string) => {
        if (closed || !streamController) return;
        try {
          streamController.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const registration = registerRealtimeClient({
        userId: user.id,
        deviceTokenId: user.deviceTokenId ?? null,
        maxGlobalStreams: config.realtimeMaxGlobalStreams,
        send: (eventName, dataJson) => {
          enqueueRaw(`event: ${eventName}\ndata: ${dataJson}\n\n`);
        },
        close: () => {
          cleanup();
        },
      });

      if (!registration.ok) {
        return jsonError({
          status: 503,
          code: 'REALTIME_CAPACITY_EXCEEDED',
          message: 'Real-time stream capacity reached. Retry shortly.',
          requestId,
          headers: { 'Retry-After': '5' },
        });
      }

      registeredClient = registration.client;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;

          if (request.signal.aborted) {
            cleanup();
            return;
          }

          request.signal.addEventListener('abort', onAbort, { once: true });

          // Zero-DB-hit initial handshake with current process bootId + rev + announcementRev
          enqueueRaw(`event: ready\ndata: ${readyPayload}\n\n`);

          heartbeatTimer = setInterval(() => {
            enqueueRaw(': ping\n\n');
          }, SSE_HEARTBEAT_MS);
          if (typeof heartbeatTimer.unref === 'function') {
            heartbeatTimer.unref();
          }

          rotateTimer = setTimeout(() => {
            enqueueRaw('event: rotate\ndata: {}\n\n');
            cleanup();
          }, SSE_MAX_STREAM_AGE_MS);
          if (typeof rotateTimer.unref === 'function') {
            rotateTimer.unref();
          }
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    },
  );
}
