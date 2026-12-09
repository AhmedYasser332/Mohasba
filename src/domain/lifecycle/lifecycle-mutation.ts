import { getIsoDayOfWeek } from '../prayer-engine';
import type { Action, AvailabilityOverride, CellStatus } from '../types';
import { resolveDisabledDaysForDate } from './lifecycle-availability';
import { DomainRuleError, type CanonicalizedMutation } from './lifecycle-types';

export function canonicalizeLogMutation(
  action: Pick<
    Action,
    | 'supports_percentage'
    | 'is_qadaa_eligible'
    | 'default_disabled_days'
    | 'disabled_days_schedule'
  >,
  input: {
    availability_override: AvailabilityOverride | null;
    status: CellStatus | null;
    percent_value: number | null;
    qadaa_resolved_at: string | null;
    qadaa_dismissed_at?: string | null;
  },
  nowIso: string,
  logDate?: string,
): CanonicalizedMutation {
  if (input.availability_override === 'DISABLED') {
    return {
      availability_override: 'DISABLED',
      status: null,
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
    };
  }

  let availabilityOverride = input.availability_override;
  if (
    logDate &&
    availabilityOverride === null &&
    input.status !== null &&
    resolveDisabledDaysForDate(action, logDate).includes(getIsoDayOfWeek(logDate))
  ) {
    availabilityOverride = 'ENABLED';
  }

  if (input.status === 'PERCENT') {
    if (
      input.percent_value === null ||
      input.percent_value === undefined ||
      !Number.isFinite(input.percent_value) ||
      input.percent_value < 0 ||
      input.percent_value > 100
    ) {
      throw new DomainRuleError(
        'INVALID_PERCENT_VALUE',
        'PERCENT status requires percent_value between 0 and 100.',
      );
    }

    const rounded = Math.round(input.percent_value);
    if (rounded === 100) {
      return {
        availability_override: availabilityOverride,
        status: 'DONE',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
      };
    }
    if (rounded === 0) {
      return {
        availability_override: availabilityOverride,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: input.qadaa_dismissed_at ?? null,
      };
    }
    if (!action.supports_percentage) {
      throw new DomainRuleError(
        'PERCENT_NOT_SUPPORTED',
        'Action does not support partial percentage values.',
      );
    }
    return {
      availability_override: availabilityOverride,
      status: 'PERCENT',
      percent_value: rounded,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
    };
  }

  if (input.status === 'QADAA_DONE') {
    if (!action.is_qadaa_eligible) {
      throw new DomainRuleError(
        'QADAA_NOT_ELIGIBLE',
        'Action is not eligible for Qadaa resolution.',
      );
    }
    return {
      availability_override: availabilityOverride,
      status: 'QADAA_DONE',
      percent_value: null,
      qadaa_resolved_at: input.qadaa_resolved_at ?? nowIso,
      qadaa_dismissed_at: null,
    };
  }

  return {
    availability_override: availabilityOverride,
    status: input.status,
    percent_value: null,
    qadaa_resolved_at: null,
    qadaa_dismissed_at:
      input.status === 'MISSED' ? (input.qadaa_dismissed_at ?? null) : null,
  };
}
