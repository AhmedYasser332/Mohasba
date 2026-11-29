import { describe, expect, it } from 'vitest';
import { computeAnalytics } from '@/domain/analytics';
import { resolveSyncConflict } from '@/domain/conflict';
import { canonicalizeLogMutation } from '@/domain/lifecycle';
import {
  countOpenQadaaForAction,
  getNonRecoverableMisses,
  getOpenQadaaQueue,
} from '@/domain/qadaa';
import {
  buildStarterPack,
  STARTER_PACK_ACTION_IDS,
} from '@/domain/starter-pack';
import type { DailyLog } from '@/domain/types';

function makeLog(
  actionId: string,
  logDate: string,
  overrides: Partial<DailyLog> = {},
): DailyLog {
  return {
    action_id: actionId,
    log_date: logDate,
    availability_override: null,
    status: 'MISSED',
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at: null,
    target_version_id: null,
    note: null,
    note_updated_at: null,
    row_version: 1,
    last_mutation_id: null,
    last_device_id: null,
    client_updated_at: '2026-11-20T10:00:00.000Z',
    ...overrides,
  };
}

describe('Per-occurrence Qadaa dismissal', () => {
  const { periods, actions, targetVersions } = buildStarterPack('2026-11-01');
  const quranId = STARTER_PACK_ACTION_IDS.QURAN_WIRD; // is_qadaa_eligible: true
  const quranAction = actions.find((a) => a.id === quranId)!;

  it('excludes dismissed MISSED logs from open Qadaa queue and count while keeping them in non-recoverable misses with isDismissedQadaa=true', () => {
    const openLog = makeLog(quranId, '2026-11-18', {
      status: 'MISSED',
      qadaa_dismissed_at: null,
    });
    const dismissedLog = makeLog(quranId, '2026-11-19', {
      status: 'MISSED',
      qadaa_dismissed_at: '2026-11-20T09:00:00.000Z',
    });
    const logs = [openLog, dismissedLog];

    const openQueue = getOpenQadaaQueue({
      actions,
      periods,
      targetVersions,
      logs,
      todayIslamicDate: '2026-11-20',
    });
    expect(openQueue).toHaveLength(1);
    expect(openQueue[0]?.logDate).toBe('2026-11-18');

    expect(countOpenQadaaForAction(quranId, logs, '2026-11-20')).toBe(1);

    const nonRec = getNonRecoverableMisses({
      actions,
      periods,
      targetVersions,
      logs,
      todayIslamicDate: '2026-11-20',
    });
    const dismissedEntry = nonRec.find(
      (item) =>
        item.action.id === quranId && item.logDate === '2026-11-19',
    );
    expect(dismissedEntry).toBeDefined();
    expect(dismissedEntry?.isDismissedQadaa).toBe(true);
  });

  it('still counts a dismissed Qadaa item as MISSED in Analytics while excluding it from open Qadaa pulse', () => {
    const logs = [
      makeLog(quranId, '2026-11-18', { status: 'DONE' }),
      makeLog(quranId, '2026-11-19', {
        status: 'MISSED',
        qadaa_dismissed_at: '2026-11-20T09:00:00.000Z',
      }),
    ];

    const analytics = computeAnalytics({
      periods,
      actions: [quranAction],
      targetVersions,
      logs,
      todayIso: '2026-11-20',
      windowDays: 7,
    });

    const quranGroup = analytics.breakdown.dailyGroups.find(
      (g) => g.period.id === quranAction.period_id,
    );
    expect(quranGroup).toBeDefined();
    expect(quranGroup?.overall.doneCount).toBe(1);
    expect(quranGroup?.overall.missedCount).toBe(1);
    expect(quranGroup?.overall.loggedCount).toBe(2);
    expect(analytics.pulse.qadaa.openQadaaCount).toBe(0);
    expect(analytics.pulse.qadaa.added7d).toBe(0);
    expect(analytics.pulse.nonRecoverable.totalNonRecoverableMisses7d).toBe(1);
  });

  it('canonicalizeLogMutation preserves qadaa_dismissed_at only when status is MISSED and clears it otherwise', () => {
    const ts = '2026-11-20T12:00:00.000Z';

    const missedCanonical = canonicalizeLogMutation(
      quranAction,
      {
        availability_override: null,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: ts,
      },
      ts,
      '2026-11-19',
    );
    expect(missedCanonical.qadaa_dismissed_at).toBe(ts);

    const doneCanonical = canonicalizeLogMutation(
      quranAction,
      {
        availability_override: null,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: ts,
      },
      ts,
      '2026-11-19',
    );
    expect(doneCanonical.qadaa_dismissed_at).toBeNull();

    const qadaaDoneCanonical = canonicalizeLogMutation(
      quranAction,
      {
        availability_override: null,
        status: 'QADAA_DONE',
        percent_value: null,
        qadaa_resolved_at: ts,
        qadaa_dismissed_at: ts,
      },
      ts,
      '2026-11-19',
    );
    expect(qadaaDoneCanonical.qadaa_dismissed_at).toBeNull();
    expect(qadaaDoneCanonical.qadaa_resolved_at).toBe(ts);

    const emptyCanonical = canonicalizeLogMutation(
      quranAction,
      {
        availability_override: null,
        status: null,
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: ts,
      },
      ts,
      '2026-11-19',
    );
    expect(emptyCanonical.qadaa_dismissed_at).toBeNull();
  });

  it('rejects malformed qadaa_dismissed_at timestamps in resolveSyncConflict before DB cast', () => {
    const res = resolveSyncConflict({
      serverRow: null,
      mutation: {
        mutation_id: '00000000-0000-4000-8000-000000000123',
        parent_mutation_id: null,
        device_id: '00000000-0000-4000-8000-000000000999',
        action_id: quranId,
        log_date: '2026-11-19',
        base_row_version: null,
        availability_override: null,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: 'not-a-timestamp',
        client_target_version_id: null,
        note: null,
        note_updated_at: null,
        client_updated_at: '2026-11-20T10:00:00.000Z',
      },
      action: quranAction,
      targetVersions,
      serverNow: '2026-11-20T10:01:00.000Z',
    });

    expect(res.kind).toBe('rejected');
    if (res.kind === 'rejected') {
      expect(res.code).toBe('INVALID_QADAA_DISMISSED_AT');
    }
  });
});
