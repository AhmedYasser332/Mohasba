import {
  AR_STRINGS,
  getActionBoundPeriodIds,
  normalizeDisabledDaysList,
  suggestEvolutionEffectiveDate,
  type Action,
  type AnalyticsRole,
  type Period,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import {
  areNumberArraysEqual,
  areStringSetsEqual,
} from '../../quick-edit-dialogs';

export interface ActionFormState {
  id: string | null;
  title: string;
  period_id: string;
  bound_time_period_ids: string[];
  default_disabled_days: number[];
  disabled_days_effective_from: string;
  apply_disabled_days_from_start: boolean;
  disabled_days_touched: boolean;
  include_in_normal_day_preset: boolean;
  is_mosque_action: boolean;
  is_qadaa_eligible: boolean;
  supports_percentage: boolean;
  analytics_role: AnalyticsRole;
  initial_target_label: string;
  original_is_qadaa_eligible: boolean;
}

export const ROLE_LABELS: Record<AnalyticsRole, string> = {
  standard: 'عادي / سنن وأذكار',
  core_jamaah: AR_STRINGS.analytics.coreJamaahLabel,
  core_habit: 'عادة أساسية',
};

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = ((target as HTMLInputElement).type || 'text').toLowerCase();
    if (
      inputType === 'checkbox' ||
      inputType === 'radio' ||
      inputType === 'button' ||
      inputType === 'submit' ||
      inputType === 'reset'
    ) {
      return false;
    }
    return true;
  }
  return target.isContentEditable;
}

export function buildFormStateFromAction(
  action: Action,
  effectiveToday: string,
  todayLog?: LocalDailyLog,
): ActionFormState {
  return {
    id: action.id,
    title: action.title,
    period_id: action.period_id,
    bound_time_period_ids: getActionBoundPeriodIds(action),
    default_disabled_days: normalizeDisabledDaysList(
      action.default_disabled_days,
    ),
    disabled_days_effective_from: suggestEvolutionEffectiveDate(
      todayLog,
      effectiveToday,
    ),
    apply_disabled_days_from_start: false,
    disabled_days_touched: false,
    include_in_normal_day_preset: action.include_in_normal_day_preset,
    is_mosque_action: action.is_mosque_action,
    is_qadaa_eligible: action.is_qadaa_eligible,
    supports_percentage: action.supports_percentage,
    analytics_role: action.analytics_role,
    initial_target_label: '',
    original_is_qadaa_eligible: action.is_qadaa_eligible,
  };
}

export function isActionDraftDirty(
  draft: ActionFormState,
  saved: Action,
  periodsById: ReadonlyMap<string, Period>,
  activeTimeBoundIdSet: ReadonlySet<string>,
): boolean {
  if (draft.title.trim() !== saved.title) return true;
  if (draft.period_id !== saved.period_id) return true;

  const targetPeriod = periodsById.get(draft.period_id);
  const draftBoundIds =
    targetPeriod?.side === 'DAILY_GROUP'
      ? draft.bound_time_period_ids.filter((id) => activeTimeBoundIdSet.has(id))
      : [];
  const savedBoundIds = getActionBoundPeriodIds(saved).filter((id) =>
    activeTimeBoundIdSet.has(id),
  );
  if (!areStringSetsEqual(draftBoundIds, savedBoundIds)) return true;

  const normDraftDays = normalizeDisabledDaysList(draft.default_disabled_days);
  const normSavedDays = normalizeDisabledDaysList(saved.default_disabled_days);
  if (
    draft.disabled_days_touched ||
    !areNumberArraysEqual(normDraftDays, normSavedDays)
  ) {
    return true;
  }

  if (draft.include_in_normal_day_preset !== saved.include_in_normal_day_preset)
    return true;
  if (draft.is_mosque_action !== saved.is_mosque_action) return true;
  if (draft.is_qadaa_eligible !== saved.is_qadaa_eligible) return true;
  if (draft.supports_percentage !== saved.supports_percentage) return true;
  if (draft.analytics_role !== saved.analytics_role) return true;

  return false;
}

export function buildActionPatchFromDraft(
  draft: ActionFormState,
  saved: Action,
  periodsById: ReadonlyMap<string, Period>,
  activeTimeBoundIdSet: ReadonlySet<string>,
): Record<string, unknown> {
  const targetPeriod = periodsById.get(draft.period_id);
  const boundIds =
    targetPeriod?.side === 'DAILY_GROUP'
      ? draft.bound_time_period_ids.filter((id) => activeTimeBoundIdSet.has(id))
      : [];

  const patch: Record<string, unknown> = {
    title: draft.title.trim(),
    period_id: draft.period_id,
    bound_time_period_ids: boundIds,
    bound_time_period_id: boundIds[0] ?? null,
    include_in_normal_day_preset: draft.include_in_normal_day_preset,
    is_mosque_action: draft.is_mosque_action,
    is_qadaa_eligible: draft.is_qadaa_eligible,
    supports_percentage: draft.supports_percentage,
    analytics_role: draft.analytics_role,
  };

  const normDraftDays = normalizeDisabledDaysList(draft.default_disabled_days);
  const normSavedDays = normalizeDisabledDaysList(saved.default_disabled_days);
  if (
    draft.disabled_days_touched ||
    !areNumberArraysEqual(normDraftDays, normSavedDays)
  ) {
    patch.default_disabled_days = normDraftDays;
    if (draft.apply_disabled_days_from_start) {
      patch.apply_disabled_days_from_start = true;
    } else {
      patch.disabled_days_effective_from = draft.disabled_days_effective_from;
    }
  }

  return patch;
}

export function formatUnsavedCountLabel(count: number): string {
  if (count === 1) return 'لديك عمل واحد بتعديلات غير محفوظة';
  if (count === 2) return 'لديك عملان بتعديلات غير محفوظة';
  return `لديك ${count} أعمال بتعديلات غير محفوظة`;
}
