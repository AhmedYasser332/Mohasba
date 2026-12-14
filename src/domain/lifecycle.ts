export {
  DomainRuleError,
  type CanonicalizedMutation,
  type CellAvailability,
  type PlannedCellMutation,
  type WindowLookupCache,
} from './lifecycle/lifecycle-types';

export {
  applyDisabledDaysScheduleUpdate,
  computeHistorySafeArchiveDate,
  getActionBoundPeriodIds,
  getEffectiveCellState,
  isActionActiveOnDate,
  isActionArchivedOnDate,
  isPeriodActiveOnDate,
  isPeriodArchivedOnDate,
  normalizeDisabledDaysList,
  resolveActionEffectiveBoundPeriodId,
  resolveCellAvailability,
  resolveDisabledDaysForDate,
} from './lifecycle/lifecycle-availability';

export { canonicalizeLogMutation } from './lifecycle/lifecycle-mutation';

export {
  buildWindowLookupForDate,
  getGoverningWindowForAction,
  isActionCellExpired,
} from './lifecycle/lifecycle-expiration';

export {
  countExcludedPercentageInPeriod,
  planDeferToQadaa,
  planExcuseDay,
  planMosqueDone,
  planNormalDay,
  planPeriodDone,
  type PlanPeriodDoneParams,
} from './lifecycle/lifecycle-planners';
