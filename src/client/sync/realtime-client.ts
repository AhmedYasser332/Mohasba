import { apiFetch, getClientInstanceId } from '../api/api-client';

export interface RealtimeReadyEvent {
  rev: number;
  announcementRev: number;
  bootId: string;
}

export interface RealtimeSyncEvent {
  kind: 'sync';
  rev: number;
  sourceId: string | null;
  ts: number;
}

export interface RealtimeAnnouncementEvent {
  kind: 'announcement';
  announcementRev: number;
  announcementId: string;
  ts: number;
}

export interface RealtimeAlarmAckEvent {
  kind: 'alarm_ack';
  alarmKey: string;
  action: 'dismissed' | 'snoozed' | 'completed';
  sourceDeviceId: string | null;
  ts: number;
}

export interface RealtimeFeedbackUpdateEvent {
  kind: 'feedback_update';
  reportId: string;
  unreadCount: number;
  ts: number;
}

export interface RealtimeClientOptions {
  onSyncNeeded: (reason: 'sse_sync' | 'ready_catchup') => void;
  onAnnouncementNeeded: (reason: 'sse_announcement' | 'ready_catchup') => void;
  onAlarmAck?: (event: RealtimeAlarmAckEvent) => void;
  onFeedbackUpdate?: (event: RealtimeFeedbackUpdateEvent) => void;
  onFatalAuthError?: (status: number) => void;
  clientInstanceId?: string;
  fetchImpl?: typeof apiFetch;
  backoffStepsMs?: readonly number[];
  jitterRatio?: number;
  watchdogMs?: number;
}

export interface RealtimeClientHandle {
  start: () => void;
  stop: () => void;
  isRunning: () => boolean;
}

const DEFAULT_BACKOFF_STEPS_MS = [1_000, 2_000, 5_000, 15_000, 30_000] as const;
const CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_HEARTBEAT_WATCHDOG_MS = 65_000;
const HEALTHY_CONNECTION_RESET_MS = 15_000;

export function createRealtimeClient(
  options: RealtimeClientOptions,
): RealtimeClientHandle {
  const selfId = options.clientInstanceId ?? getClientInstanceId();
  const fetchFn = options.fetchImpl ?? apiFetch;
  const backoffSteps = options.backoffStepsMs ?? DEFAULT_BACKOFF_STEPS_MS;
  const jitterRatio = options.jitterRatio ?? 0.2;

  let running = false;
  let connectionGen = 0;
  let activeAbort: AbortController | null = null;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attemptIndex = 0;

  let lastBootId: string | null = null;
  let lastSeenRev = 0;
  let lastAnnouncementRev = 0;

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const computeBackoffMs = (retryAfterSec: number | null): number => {
    const idx = Math.min(attemptIndex, backoffSteps.length - 1);
    const base = backoffSteps[idx] ?? 30_000;
    attemptIndex = Math.min(attemptIndex + 1, backoffSteps.length - 1);
    const jitterSpan = base * jitterRatio;
    const jittered = Math.max(
      250,
      Math.round(base + (Math.random() * 2 - 1) * jitterSpan),
    );
    if (retryAfterSec !== null && retryAfterSec > 0) {
      return Math.max(jittered, retryAfterSec * 1_000);
    }
    return jittered;
  };

  const handleFrame = (eventName: string, rawData: string): boolean => {
    if (eventName === 'rotate') {
      return true; // signal immediate rotation reconnect
    }

    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return false;
    }
    if (!parsed || typeof parsed !== 'object') return false;

    if (eventName === 'ready') {
      const bootId = typeof parsed.bootId === 'string' ? parsed.bootId : '';
      const rev = Number(parsed.rev ?? 0);
      const announcementRev = Number(parsed.announcementRev ?? 0);
      if (lastBootId !== null) {
        const bootChanged = bootId !== '' && bootId !== lastBootId;
        if (bootChanged || (Number.isFinite(rev) && rev !== lastSeenRev)) {
          options.onSyncNeeded('ready_catchup');
        }
        if (
          bootChanged ||
          (Number.isFinite(announcementRev) &&
            announcementRev !== lastAnnouncementRev)
        ) {
          options.onAnnouncementNeeded('ready_catchup');
        }
      }
      if (bootId) lastBootId = bootId;
      if (Number.isFinite(rev)) lastSeenRev = rev;
      if (Number.isFinite(announcementRev)) {
        lastAnnouncementRev = announcementRev;
      }
      return false;
    }

    if (eventName === 'sync') {
      const rev = Number(parsed.rev ?? 0);
      if (Number.isFinite(rev) && rev > lastSeenRev) {
        lastSeenRev = rev;
      }
      const sourceId =
        typeof parsed.sourceId === 'string' ? parsed.sourceId : null;
      if (sourceId && sourceId === selfId) {
        return false;
      }
      options.onSyncNeeded('sse_sync');
      return false;
    }

    if (eventName === 'announcement') {
      const announcementRev = Number(parsed.announcementRev ?? 0);
      if (
        Number.isFinite(announcementRev) &&
        announcementRev > lastAnnouncementRev
      ) {
        lastAnnouncementRev = announcementRev;
      }
      options.onAnnouncementNeeded('sse_announcement');
      return false;
    }

    if (eventName === 'alarm_ack' && options.onAlarmAck) {
      const alarmKey =
        typeof parsed.alarmKey === 'string' ? parsed.alarmKey : '';
      const action = parsed.action;
      if (
        alarmKey &&
        (action === 'dismissed' ||
          action === 'snoozed' ||
          action === 'completed')
      ) {
        options.onAlarmAck({
          kind: 'alarm_ack',
          alarmKey,
          action,
          sourceDeviceId:
            typeof parsed.sourceDeviceId === 'string'
              ? parsed.sourceDeviceId
              : null,
          ts: Number(parsed.ts ?? Date.now()),
        });
      }
    }

    if (eventName === 'feedback_update' && options.onFeedbackUpdate) {
      const reportId =
        typeof parsed.reportId === 'string' ? parsed.reportId : '';
      const unreadCount = Number(parsed.unreadCount ?? 0);
      if (reportId && Number.isFinite(unreadCount)) {
        options.onFeedbackUpdate({
          kind: 'feedback_update',
          reportId,
          unreadCount: Math.max(0, Math.floor(unreadCount)),
          ts: Number(parsed.ts ?? Date.now()),
        });
      }
    }

    return false;
  };

  const scheduleReconnect = (delayMs: number) => {
    if (!running) return;
    clearReconnectTimer();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (running) {
        void connectOnce();
      }
    }, delayMs);
  };

  const connectOnce = async () => {
    if (!running) return;
    const myGen = ++connectionGen;
    clearReconnectTimer();
    if (activeAbort) {
      activeAbort.abort();
    }
    const controller = new AbortController();
    activeAbort = controller;

    let rotateRequested = false;
    let staleTimedOut = false;
    let retryAfterSec: number | null = null;
    let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
    let healthyTimer: ReturnType<typeof setTimeout> | null = null;
    let currentReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    const watchdogMs = options.watchdogMs ?? DEFAULT_HEARTBEAT_WATCHDOG_MS;

    const clearWatchdog = () => {
      if (watchdogTimer !== null) {
        clearTimeout(watchdogTimer);
        watchdogTimer = null;
      }
    };

    const clearHealthyTimer = () => {
      if (healthyTimer !== null) {
        clearTimeout(healthyTimer);
        healthyTimer = null;
      }
    };

    const armWatchdog = () => {
      clearWatchdog();
      if (watchdogMs <= 0) return;
      watchdogTimer = setTimeout(() => {
        watchdogTimer = null;
        if (running && activeAbort === controller && !controller.signal.aborted) {
          staleTimedOut = true;
          controller.abort();
          void currentReader?.cancel().catch(() => {});
        }
      }, watchdogMs);
    };

    try {
      const res = await fetchFn(
        '/api/realtime/stream',
        {
          method: 'GET',
          headers: { Accept: 'text/event-stream' },
          signal: controller.signal,
          keepExternalSignalAfterHeaders: true,
        },
        CONNECT_TIMEOUT_MS,
      );

      if (!running || controller.signal.aborted) {
        await res.body?.cancel().catch(() => {});
        return;
      }

      if (res.status === 401 || res.status === 403 || res.status === 426) {
        await res.body?.cancel().catch(() => {});
        running = false;
        options.onFatalAuthError?.(res.status);
        return;
      }

      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        const rawRetry = res.headers?.get?.('retry-after');
        if (rawRetry) {
          const parsedSec = Number.parseInt(rawRetry, 10);
          if (Number.isFinite(parsedSec) && parsedSec > 0) {
            retryAfterSec = parsedSec;
          }
        }
        if (running && !controller.signal.aborted) {
          scheduleReconnect(computeBackoffMs(retryAfterSec));
        }
        return;
      }

      // Stream connected — arm heartbeat watchdog and only reset backoff after sustained health
      armWatchdog();
      healthyTimer = setTimeout(() => {
        healthyTimer = null;
        if (running && activeAbort === controller && !controller.signal.aborted) {
          attemptIndex = 0;
        }
      }, HEALTHY_CONNECTION_RESET_MS);

      const reader = res.body.getReader();
      currentReader = reader;
      activeReader = reader;
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let dataLines: string[] = [];

      const flushFrame = () => {
        if (dataLines.length > 0) {
          const joined = dataLines.join('\n');
          if (handleFrame(currentEvent, joined)) {
            rotateRequested = true;
          }
        }
        currentEvent = 'message';
        dataLines = [];
      };

      while (running && !controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        armWatchdog();
        if (!value) continue;

        buffer += decoder.decode(value, { stream: true });
        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const rawLine = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          const line = rawLine.endsWith('\r')
            ? rawLine.slice(0, -1)
            : rawLine;

          if (line === '') {
            flushFrame();
          } else if (line.startsWith(':')) {
            // heartbeat comment — watchdog already reset above
          } else if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim() || 'message';
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }

          newlineIdx = buffer.indexOf('\n');
        }

        if (rotateRequested) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          break;
        }
      }
      if (running && myGen === connectionGen && !controller.signal.aborted) {
        flushFrame();
      }
    } catch {
      // Aborted or transient network disconnect — handled below
    } finally {
      clearWatchdog();
      clearHealthyTimer();
      if (activeReader === currentReader) {
        activeReader = null;
      }
      if (activeAbort === controller) {
        activeAbort = null;
      }
    }

    if (
      running &&
      myGen === connectionGen &&
      (!controller.signal.aborted || staleTimedOut)
    ) {
      scheduleReconnect(
        rotateRequested ? 150 : computeBackoffMs(retryAfterSec),
      );
    }
  };

  return {
    start() {
      if (running) return;
      running = true;
      attemptIndex = 0;
      void connectOnce();
    },
    stop() {
      running = false;
      connectionGen += 1;
      clearReconnectTimer();
      if (activeAbort) {
        activeAbort.abort();
        activeAbort = null;
      }
      if (activeReader) {
        void activeReader.cancel().catch(() => {});
        activeReader = null;
      }
    },
    isRunning() {
      return running;
    },
  };
}
