import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealtimeClient } from '@/client/sync/realtime-client';
import { fetchWithTimeout } from '@/client/utils/fetch-with-timeout';

function makeSseResponse(chunks: string[], status = 200, headers?: Record<string, string>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream', ...(headers ?? {}) },
  });
}

describe('v2.5 Client Real-Time SSE Consumer & Streaming Abort Signal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps external AbortSignal alive after response headers resolve when keepExternalSignalAfterHeaders is true', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Response('ok', { status: 200 });
    });

    const callerAbort = new AbortController();
    const res = await fetchWithTimeout(
      'https://mohasba.example.com/api/realtime/stream',
      { signal: callerAbort.signal },
      15_000,
      { keepExternalSignalAfterHeaders: true },
    );
    expect(res.status).toBe(200);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal!.aborted).toBe(false);

    callerAbort.abort();
    expect(capturedSignal!.aborted).toBe(true);
  });

  it('skips self-echo sync events, triggers remote sync/announcements/alarm_ack, and catches up on ready bootId/rev drift', async () => {
    const syncReasons: string[] = [];
    const annReasons: string[] = [];
    const acks: string[] = [];
    let callIdx = 0;

    const client = createRealtimeClient({
      clientInstanceId: 'tab-self',
      backoffStepsMs: [10],
      jitterRatio: 0,
      onSyncNeeded: (r) => syncReasons.push(r),
      onAnnouncementNeeded: (r) => annReasons.push(r),
      onAlarmAck: (e) => acks.push(`${e.alarmKey}:${e.action}`),
      fetchImpl: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return makeSseResponse([
            'event: ready\ndata: {"rev":5,"announcementRev":1,"bootId":"b1"}\n\n',
            'event: sync\ndata: {"kind":"sync","rev":6,"sourceId":"tab-self","ts":1}\n\n',
            'event: sync\ndata: {"kind":"sync","rev":7,"sourceId":"tab-other","ts":2}\n\n',
            'event: announcement\ndata: {"kind":"announcement","announcementRev":2,"announcementId":"a1","ts":3}\n\n',
            'event: alarm_ack\ndata: {"kind":"alarm_ack","alarmKey":"k1","action":"dismissed","sourceDeviceId":"d2","ts":4}\n\n',
            'event: rotate\ndata: {}\n\n',
          ]);
        }
        // Second connection after server restart (bootId changed) -> triggers both sync & announcement catch-up
        return makeSseResponse([
          'event: ready\ndata: {"rev":1,"announcementRev":0,"bootId":"b2"}\n\n',
        ]);
      },
    });

    client.start();
    await new Promise((r) => setTimeout(r, 350));
    client.stop();

    expect(syncReasons).toEqual(['sse_sync', 'ready_catchup']);
    expect(annReasons).toEqual(['sse_announcement', 'ready_catchup']);
    expect(acks).toEqual(['k1:dismissed']);
  });

  it('halts immediately on 401/426 fatal responses', async () => {
    const fatalStatuses: number[] = [];
    let calls = 0;
    const client = createRealtimeClient({
      onSyncNeeded: () => {},
      onAnnouncementNeeded: () => {},
      onFatalAuthError: (s) => fatalStatuses.push(s),
      fetchImpl: async () => {
        calls += 1;
        return new Response('unauthorized', { status: 401 });
      },
    });

    client.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(fatalStatuses).toEqual([401]);
    expect(calls).toBe(1);
    expect(client.isRunning()).toBe(false);
  });

  it('aborts silent half-open SSE streams via heartbeat watchdog and reconnects', async () => {
    let attempts = 0;
    const syncReasons: string[] = [];
    const client = createRealtimeClient({
      clientInstanceId: 'tab-watchdog',
      onSyncNeeded: (r) => syncReasons.push(r),
      onAnnouncementNeeded: () => {},
      backoffStepsMs: [20, 40],
      jitterRatio: 0,
      watchdogMs: 40,
      fetchImpl: async (_url, init) => {
        attempts += 1;
        if (attempts === 1) {
          // Hang silently until aborted by the heartbeat watchdog
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener('abort', () => {
                try {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                } catch {
                  // ignore
                }
              });
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: sync\ndata: {"kind":"sync","rev":9,"sourceId":"other","ts":1}\n\n',
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    });

    client.start();
    await new Promise((r) => setTimeout(r, 380));
    client.stop();

    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(syncReasons).toContain('sse_sync');
  });
});
