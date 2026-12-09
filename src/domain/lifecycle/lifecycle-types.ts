import type { ResolvedPeriodWindow } from '../prayer-engine';
import type { AvailabilityOverride, CellStatus } from '../types';

export class DomainRuleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DomainRuleError';
    this.code = code;
  }
}

export interface CellAvailability {
  isActive: boolean;
  isEnabled: boolean;
  reason:
    | 'inactive'
    | 'override_enabled'
    | 'override_disabled'
    | 'default_enabled'
    | 'default_disabled';
}

export interface CanonicalizedMutation {
  availability_override: AvailabilityOverride | null;
  status: CellStatus | null;
  percent_value: number | null;
  qadaa_resolved_at: string | null;
  qadaa_dismissed_at: string | null;
}

export interface PlannedCellMutation {
  action_id: string;
  log_date: string;
  availability_override: AvailabilityOverride | null;
  status: CellStatus | null;
  percent_value: null;
  qadaa_resolved_at: null;
  qadaa_dismissed_at?: null;
}

export type WindowLookupCache = Map<string, Map<string, ResolvedPeriodWindow>>;
