import { describe, expect, it } from 'vitest';
import { AppBadgeModeSchema, computeAppBadgeCount } from '@/domain';

describe('domain/badge', () => {
  it('validates all four AppBadgeMode values and rejects invalid ones', () => {
    for (const mode of [
      'off',
      'current_period',
      'today_remaining',
      'open_qadaa',
    ] as const) {
      expect(AppBadgeModeSchema.parse(mode)).toBe(mode);
    }

    expect(AppBadgeModeSchema.safeParse('invalid_mode').success).toBe(false);
  });

  it('computes badge count per selected mode and clamps negative or non-finite values to 0', () => {
    const sample = {
      activePeriodRemaining: 3,
      todayTotalRemaining: 8,
      openQadaaCount: 5,
    };

    expect(computeAppBadgeCount({ mode: 'off', ...sample })).toBe(0);
    expect(computeAppBadgeCount({ mode: 'current_period', ...sample })).toBe(3);
    expect(computeAppBadgeCount({ mode: 'today_remaining', ...sample })).toBe(
      8,
    );
    expect(computeAppBadgeCount({ mode: 'open_qadaa', ...sample })).toBe(5);

    expect(
      computeAppBadgeCount({
        mode: 'current_period',
        activePeriodRemaining: -4,
        todayTotalRemaining: -2,
        openQadaaCount: -1,
      }),
    ).toBe(0);

    expect(
      computeAppBadgeCount({
        mode: 'today_remaining',
        activePeriodRemaining: 1,
        todayTotalRemaining: Number.NaN,
        openQadaaCount: 2,
      }),
    ).toBe(0);

    expect(
      computeAppBadgeCount({
        mode: 'open_qadaa',
        activePeriodRemaining: 1,
        todayTotalRemaining: 2,
        openQadaaCount: 4.9,
      }),
    ).toBe(4);
  });
});
