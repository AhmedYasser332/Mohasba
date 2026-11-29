'use client';

export type ClientDebugLevel = 'info' | 'warn' | 'error';
export type ClientDebugKind = 'action' | 'sync' | 'api' | 'runtime';

export interface ClientDebugEvent {
  id: number;
  ts: string;
  level: ClientDebugLevel;
  kind: ClientDebugKind;
  name: string;
  durationMs?: number;
  idbMs?: number;
  netMs?: number;
  serverMs?: number;
  dbMs?: number;
  dbCalls?: number;
  status?: number;
  reqId?: string;
  detail?: string;
}

export interface ServerTimingMetrics {
  serverMs?: number;
  dbMs?: number;
  dbCalls?: number;
}

const STORAGE_KEY = 'mohasba.debug.events.v1';
const MAX_DEBUG_EVENTS = 120;

let memoryEvents: ClientDebugEvent[] = [];
let hydratedFromStorage = false;
let nextEventId = 1;
const listeners = new Set<() => void>();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function sanitizeDetail(detail: string | undefined): string | undefined {
  if (!detail) return undefined;
  const cleaned = detail
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(
      /(["']?(?:passcode|token|secret|password|apikey|api_key|topic_url|authorization)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}\]]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/https?:\/\/[^\s"'<>]+/gi, (url) => {
      try {
        const parsed = new URL(url);
        return `${parsed.origin}/[REDACTED]`;
      } catch {
        return '[REDACTED_URL]';
      }
    })
    .trim();
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned;
}

function roundMs(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.round(value);
}

function hydrateOnce(): void {
  if (hydratedFromStorage || typeof window === 'undefined') return;
  hydratedFromStorage = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    const loaded: ClientDebugEvent[] = [];
    for (const item of parsed.slice(-MAX_DEBUG_EVENTS)) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as ClientDebugEvent).ts === 'string' &&
        typeof (item as ClientDebugEvent).name === 'string'
      ) {
        const ev = item as ClientDebugEvent;
        loaded.push({
          ...ev,
          id: nextEventId++,
        });
      }
    }
    memoryEvents = loaded;
  } catch {
    // Ignore storage errors (private mode / quota exceeded)
  }
}

function schedulePersist(): void {
  if (typeof window === 'undefined') return;
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(memoryEvents.slice(-MAX_DEBUG_EVENTS)),
      );
    } catch {
      // Ignore storage write errors
    }
  }, 400);
}

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Isolate listener errors
    }
  }
}

export function parseServerTimingHeader(
  header: string | null | undefined,
): ServerTimingMetrics {
  if (!header) return {};
  const result: ServerTimingMetrics = {};
  for (const part of header.split(',')) {
    const trimmed = part.trim();
    const metricMatch = /^([a-zA-Z0-9_-]+)/.exec(trimmed);
    if (!metricMatch) continue;
    const name = metricMatch[1]!.toLowerCase();
    const durMatch = /;\s*dur=([0-9.]+)/i.exec(trimmed);
    const dur = durMatch ? Number(durMatch[1]) : NaN;
    if (name === 'total' && Number.isFinite(dur)) {
      result.serverMs = Math.round(dur);
    } else if (name === 'db' && Number.isFinite(dur)) {
      result.dbMs = Math.round(dur);
      const callsMatch = /calls=(\d+)/i.exec(trimmed);
      if (callsMatch) {
        result.dbCalls = Number(callsMatch[1]);
      }
    }
  }
  return result;
}

export function recordDebugEvent(
  input: Omit<ClientDebugEvent, 'id' | 'ts'> & { ts?: string },
): ClientDebugEvent {
  hydrateOnce();
  const entry: ClientDebugEvent = {
    id: nextEventId++,
    ts: input.ts ?? new Date().toISOString(),
    level: input.level,
    kind: input.kind,
    name: input.name.slice(0, 80),
    ...(roundMs(input.durationMs) !== undefined
      ? { durationMs: roundMs(input.durationMs) }
      : {}),
    ...(roundMs(input.idbMs) !== undefined ? { idbMs: roundMs(input.idbMs) } : {}),
    ...(roundMs(input.netMs) !== undefined ? { netMs: roundMs(input.netMs) } : {}),
    ...(roundMs(input.serverMs) !== undefined
      ? { serverMs: roundMs(input.serverMs) }
      : {}),
    ...(roundMs(input.dbMs) !== undefined ? { dbMs: roundMs(input.dbMs) } : {}),
    ...(typeof input.dbCalls === 'number' && input.dbCalls > 0
      ? { dbCalls: input.dbCalls }
      : {}),
    ...(typeof input.status === 'number' ? { status: input.status } : {}),
    ...(input.reqId ? { reqId: input.reqId.slice(0, 64) } : {}),
    ...(sanitizeDetail(input.detail)
      ? { detail: sanitizeDetail(input.detail) }
      : {}),
  };

  memoryEvents = [...memoryEvents.slice(-(MAX_DEBUG_EVENTS - 1)), entry];
  schedulePersist();
  notifyListeners();
  return entry;
}

const EMPTY_DEBUG_EVENTS: readonly ClientDebugEvent[] = Object.freeze([]);

export function getEmptyDebugEvents(): readonly ClientDebugEvent[] {
  return EMPTY_DEBUG_EVENTS;
}

export function getDebugEvents(): readonly ClientDebugEvent[] {
  hydrateOnce();
  return memoryEvents;
}

export function clearDebugEvents(): void {
  hydrateOnce();
  memoryEvents = [];
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  notifyListeners();
}

export function subscribeDebugEvents(listener: () => void): () => void {
  hydrateOnce();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface DebugLatencyStats {
  totalEvents: number;
  errorCount: number;
  warnCount: number;
  avgNetMs: number | null;
  maxNetMs: number | null;
  avgDbMs: number | null;
  avgIdbMs: number | null;
}

export function computeDebugLatencyStats(
  events: readonly ClientDebugEvent[],
): DebugLatencyStats {
  let errorCount = 0;
  let warnCount = 0;
  const netValues: number[] = [];
  const dbValues: number[] = [];
  const idbValues: number[] = [];

  for (const ev of events) {
    if (ev.level === 'error') errorCount += 1;
    else if (ev.level === 'warn') warnCount += 1;
    if (typeof ev.netMs === 'number') netValues.push(ev.netMs);
    if (typeof ev.dbMs === 'number') dbValues.push(ev.dbMs);
    if (typeof ev.idbMs === 'number') idbValues.push(ev.idbMs);
  }

  const avg = (arr: number[]) =>
    arr.length > 0
      ? Math.round(arr.reduce((sum, v) => sum + v, 0) / arr.length)
      : null;

  return {
    totalEvents: events.length,
    errorCount,
    warnCount,
    avgNetMs: avg(netValues),
    maxNetMs: netValues.length > 0 ? Math.max(...netValues) : null,
    avgDbMs: avg(dbValues),
    avgIdbMs: avg(idbValues),
  };
}

export function formatDebugReportText(
  events: readonly ClientDebugEvent[] = getDebugEvents(),
): string {
  const stats = computeDebugLatencyStats(events);
  const envLine =
    typeof window !== 'undefined'
      ? `online=${navigator.onLine} viewport=${window.innerWidth}x${window.innerHeight} dpr=${window.devicePixelRatio ?? 1} tz=${Intl.DateTimeFormat().resolvedOptions().timeZone}`
      : 'ssr';

  const header = [
    `Mohasba Client Diagnostics (${new Date().toISOString()})`,
    `Env: ${envLine}`,
    `Summary: events=${stats.totalEvents} errors=${stats.errorCount} warns=${stats.warnCount} avgNet=${stats.avgNetMs ?? '-'}ms maxNet=${stats.maxNetMs ?? '-'}ms avgDb=${stats.avgDbMs ?? '-'}ms avgIdb=${stats.avgIdbMs ?? '-'}ms`,
    '---',
  ];

  const lines = [...events].reverse().map((ev) => {
    const parts = [
      ev.ts.slice(11, 23),
      ev.level.toUpperCase().padEnd(5, ' '),
      `${ev.kind}:${ev.name}`,
    ];
    if (ev.status !== undefined) parts.push(`http=${ev.status}`);
    if (ev.netMs !== undefined) parts.push(`net=${ev.netMs}ms`);
    if (ev.serverMs !== undefined) parts.push(`srv=${ev.serverMs}ms`);
    if (ev.dbMs !== undefined) parts.push(`db=${ev.dbMs}ms`);
    if (ev.idbMs !== undefined) parts.push(`idb=${ev.idbMs}ms`);
    if (ev.durationMs !== undefined && ev.netMs === undefined && ev.idbMs === undefined) {
      parts.push(`ms=${ev.durationMs}ms`);
    }
    if (ev.reqId) parts.push(`req=${ev.reqId.slice(0, 8)}`);
    if (ev.detail) parts.push(`| ${ev.detail}`);
    return parts.join(' ');
  });

  return [...header, ...lines].join('\n');
}

export function installGlobalDebugErrorHandlers(): () => void {
  if (typeof window === 'undefined') return () => {};

  const onError = (event: ErrorEvent) => {
    recordDebugEvent({
      level: 'error',
      kind: 'runtime',
      name: 'window.error',
      detail: `${event.message || 'Unhandled error'}${event.filename ? ` @ ${event.filename.split('/').pop()}:${event.lineno}` : ''}`,
    });
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const msg =
      reason instanceof Error
        ? `${reason.name}: ${reason.message}`
        : typeof reason === 'string'
          ? reason
          : 'Unhandled promise rejection';
    recordDebugEvent({
      level: 'error',
      kind: 'runtime',
      name: 'unhandledrejection',
      detail: msg,
    });
  };

  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
