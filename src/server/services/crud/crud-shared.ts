import { parseIsoDateParts } from '@/domain/prayer-engine';
import { ServiceError } from '../../errors';

export const MAX_PERIODS_PER_USER = 50;
export const MAX_ACTIONS_PER_USER = 250;
export const MAX_TARGET_VERSIONS_PER_USER = 1000;
export const MAX_ALARM_RULES_PER_USER = 60;

export function validateCalendarIsoDate(iso: string, fieldName: string): void {
  try {
    parseIsoDateParts(iso);
  } catch {
    throw new ServiceError(
      400,
      'VALIDATION_ERROR',
      `Invalid calendar date for ${fieldName}: ${iso}`,
    );
  }
}
