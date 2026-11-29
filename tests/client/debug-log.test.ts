import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearDebugEvents,
  computeDebugLatencyStats,
  formatDebugReportText,
  getDebugEvents,
  parseServerTimingHeader,
  recordDebugEvent,
} from '@/client/observability/debug-log';

describe('client debug-log observability', () => {
  beforeEach(() => {
    clearDebugEvents();
  });

  it('parses Server-Timing total, db duration, and db call count', () => {
    expect(
      parseServerTimingHeader('total;dur=423.4, db;dur=388.2;desc="calls=3", app;dur=35.2'),
    ).toEqual({
      serverMs: 423,
      dbMs: 388,
      dbCalls: 3,
    });

    expect(parseServerTimingHeader('total;dur=12, app;dur=12')).toEqual({
      serverMs: 12,
    });

    expect(parseServerTimingHeader(null)).toEqual({});
  });

  it('redacts sensitive tokens, JSON secret keys, and full URL paths from details', () => {
    const ev = recordDebugEvent({
      level: 'error',
      kind: 'api',
      name: 'POST /api/sync',
      status: 401,
      detail:
        'Bearer super_secret_tok {"passcode":"12345","token":"abc"} https://ntfy.sh/private-topic?auth=xyz',
    });

    expect(ev.detail).not.toContain('super_secret_tok');
    expect(ev.detail).not.toContain('12345');
    expect(ev.detail).not.toContain('abc');
    expect(ev.detail).not.toContain('private-topic');
    expect(ev.detail).not.toContain('auth=xyz');
    expect(ev.detail).toContain('https://ntfy.sh/[REDACTED]');
    expect(ev.detail).toContain('[REDACTED]');
  });

  it('caps ring buffer at 120 events and computes latency stats', () => {
    for (let i = 0; i < 140; i += 1) {
      recordDebugEvent({
        level: i % 50 === 0 ? 'error' : 'info',
        kind: 'sync',
        name: `ev-${i}`,
        netMs: 100 + i,
        dbMs: 50,
        idbMs: 10,
      });
    }

    const events = getDebugEvents();
    expect(events.length).toBe(120);
    expect(events[0]!.name).toBe('ev-20');
    expect(events[events.length - 1]!.name).toBe('ev-139');

    const stats = computeDebugLatencyStats(events);
    expect(stats.totalEvents).toBe(120);
    expect(stats.maxNetMs).toBe(239);
    expect(stats.avgDbMs).toBe(50);
    expect(stats.avgIdbMs).toBe(10);

    const report = formatDebugReportText(events);
    expect(report).toContain('Mohasba Client Diagnostics');
    expect(report).toContain('maxNet=239ms');
  });
});
