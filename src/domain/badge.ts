import { z } from 'zod';

export const AppBadgeModeSchema = z.enum([
  'off',
  'current_period',
  'today_remaining',
  'open_qadaa',
]);
export type AppBadgeMode = z.infer<typeof AppBadgeModeSchema>;

export interface ComputeAppBadgeCountParams {
  mode: AppBadgeMode;
  activePeriodRemaining: number;
  todayTotalRemaining: number;
  openQadaaCount: number;
}

function clampNonNegativeInt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

/**
 * Computes the numeric PWA app icon badge count for the selected badge mode,
 * clamping negative or non-finite values to 0.
 */
export function computeAppBadgeCount(
  params: ComputeAppBadgeCountParams,
): number {
  switch (params.mode) {
    case 'off':
      return 0;
    case 'current_period':
      return clampNonNegativeInt(params.activePeriodRemaining);
    case 'today_remaining':
      return clampNonNegativeInt(params.todayTotalRemaining);
    case 'open_qadaa':
      return clampNonNegativeInt(params.openQadaaCount);
  }
}
