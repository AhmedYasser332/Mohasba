import { randomUUID } from 'node:crypto';
import type { AlarmAckAction } from '../widget-cache';

export const MAX_STREAMS_PER_USER = 8;
export const DEFAULT_MAX_GLOBAL_STREAMS = 2_500;
export const MAX_GLOBAL_STREAMS = DEFAULT_MAX_GLOBAL_STREAMS;
export const SSE_HEARTBEAT_MS = 25_000;
export const SSE_MAX_STREAM_AGE_MS = 30 * 60_000;

export type UserRealtimeEvent =
  | {
      kind: 'sync';
      rev: number;
      sourceId: string | null;
      ts: number;
    }
  | {
      kind: 'alarm_ack';
      alarmKey: string;
      action: AlarmAckAction;
      sourceDeviceId: string | null;
      ts: number;
    }
  | {
      kind: 'feedback_update';
      reportId: string;
      unreadCount: number;
      ts: number;
    };

export interface BroadcastRealtimeEvent {
  kind: 'announcement';
  announcementRev: number;
  announcementId: string;
  ts: number;
}

export interface RealtimeClientHandle {
  id: string;
  userId: string;
  deviceTokenId: string | null;
  createdAtMs: number;
  send: (eventName: string, dataJson: string) => void;
  close: () => void;
}

interface RealtimeEventBusState {
  byUser: Map<string, Set<RealtimeClientHandle>>;
  totalStreams: number;
}

const REALTIME_BUS_GLOBAL_SYMBOL = Symbol.for('mohasba.realtime.eventBus.v1');

function getBusState(): RealtimeEventBusState {
  const g = globalThis as Record<symbol, RealtimeEventBusState | undefined>;
  let state = g[REALTIME_BUS_GLOBAL_SYMBOL];
  if (!state) {
    state = {
      byUser: new Map<string, Set<RealtimeClientHandle>>(),
      totalStreams: 0,
    };
    g[REALTIME_BUS_GLOBAL_SYMBOL] = state;
  }
  return state;
}

export function unregisterRealtimeClient(client: RealtimeClientHandle): void {
  const state = getBusState();
  const bucket = state.byUser.get(client.userId);
  if (!bucket || !bucket.has(client)) return;
  bucket.delete(client);
  state.totalStreams = Math.max(0, state.totalStreams - 1);
  if (bucket.size === 0) {
    state.byUser.delete(client.userId);
  }
}

export function registerRealtimeClient(params: {
  userId: string;
  deviceTokenId: string | null;
  send: (eventName: string, dataJson: string) => void;
  close: () => void;
  maxGlobalStreams?: number;
}):
  | { ok: true; client: RealtimeClientHandle }
  | { ok: false; reason: 'capacity' } {
  const state = getBusState();
  const effectiveMaxGlobalStreams =
    typeof params.maxGlobalStreams === 'number' &&
    Number.isFinite(params.maxGlobalStreams) &&
    params.maxGlobalStreams >= 1
      ? Math.floor(params.maxGlobalStreams)
      : DEFAULT_MAX_GLOBAL_STREAMS;
  let bucket = state.byUser.get(params.userId);

  // If user is already at their per-user cap, evict their oldest stream first
  // so they can reconnect without hitting global cap unnecessarily.
  if (bucket && bucket.size >= MAX_STREAMS_PER_USER) {
    const oldest = bucket.values().next().value;
    if (oldest) {
      unregisterRealtimeClient(oldest);
      try {
        oldest.close();
      } catch {
        // ignore already closed
      }
    }
    bucket = state.byUser.get(params.userId);
  }

  if (state.totalStreams >= effectiveMaxGlobalStreams) {
    return { ok: false, reason: 'capacity' };
  }

  const client: RealtimeClientHandle = {
    id: randomUUID(),
    userId: params.userId,
    deviceTokenId: params.deviceTokenId,
    createdAtMs: Date.now(),
    send: params.send,
    close: params.close,
  };

  if (!bucket) {
    bucket = new Set<RealtimeClientHandle>();
    state.byUser.set(params.userId, bucket);
  }
  bucket.add(client);
  state.totalStreams += 1;

  return { ok: true, client };
}

function safeDeliver(
  client: RealtimeClientHandle,
  eventName: string,
  dataJson: string,
): void {
  try {
    client.send(eventName, dataJson);
  } catch {
    unregisterRealtimeClient(client);
    try {
      client.close();
    } catch {
      // ignore
    }
  }
}

export function publishUserRealtimeEvent(
  userId: string,
  event: UserRealtimeEvent,
): number {
  const state = getBusState();
  const bucket = state.byUser.get(userId);
  if (!bucket || bucket.size === 0) return 0;

  const dataJson = JSON.stringify(event);
  let delivered = 0;
  for (const client of Array.from(bucket)) {
    safeDeliver(client, event.kind, dataJson);
    delivered += 1;
  }
  return delivered;
}

export function publishBroadcastRealtimeEvent(
  event: BroadcastRealtimeEvent,
): number {
  const state = getBusState();
  if (state.totalStreams === 0) return 0;

  const dataJson = JSON.stringify(event);
  let delivered = 0;
  for (const bucket of Array.from(state.byUser.values())) {
    for (const client of Array.from(bucket)) {
      safeDeliver(client, event.kind, dataJson);
      delivered += 1;
    }
  }
  return delivered;
}

/**
 * Immediately terminates active SSE streams for a user (all streams when
 * `deviceTokenId` is omitted, or only streams bound to a specific revoked device).
 */
export function disconnectUserRealtimeClients(
  userId: string,
  deviceTokenId?: string | null,
): number {
  const state = getBusState();
  const bucket = state.byUser.get(userId);
  if (!bucket || bucket.size === 0) return 0;

  let disconnected = 0;
  for (const client of Array.from(bucket)) {
    if (
      deviceTokenId !== undefined &&
      deviceTokenId !== null &&
      client.deviceTokenId !== deviceTokenId
    ) {
      continue;
    }
    unregisterRealtimeClient(client);
    try {
      client.close();
    } catch {
      // ignore
    }
    disconnected += 1;
  }
  return disconnected;
}

export function getRealtimeStreamStats(): {
  totalStreams: number;
  activeUsers: number;
} {
  const state = getBusState();
  return {
    totalStreams: state.totalStreams,
    activeUsers: state.byUser.size,
  };
}

export function resetRealtimeEventBusForTests(): void {
  const state = getBusState();
  for (const bucket of Array.from(state.byUser.values())) {
    for (const client of Array.from(bucket)) {
      try {
        client.close();
      } catch {
        // ignore
      }
    }
  }
  state.byUser.clear();
  state.totalStreams = 0;
}
