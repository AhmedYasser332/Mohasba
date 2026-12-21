'use client';

import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  countOpenQadaaForAction,
  isValidCalendarIsoDate,
  makeCellKey,
  normalizeDisabledDaysList,
  type Action,
  type Period,
} from '@/domain';
import type { LocalDailyLog } from '../../../db/idb';
import type { CrudResponse } from '../../../store/mohasba-provider';
import { areNumberArraysEqual } from '../../quick-edit-dialogs';
import {
  buildActionPatchFromDraft,
  buildFormStateFromAction,
  isActionDraftDirty,
  isEditableTarget,
  type ActionFormState,
} from './actions-form-utils';

interface UseActionsEditorArgs {
  actions: Action[];
  actionsById: ReadonlyMap<string, Action>;
  periodsById: ReadonlyMap<string, Period>;
  sortedPeriods: Period[];
  activeTimeBoundIdSet: ReadonlySet<string>;
  dndActions: Action[];
  logs: LocalDailyLog[];
  logsByKey: ReadonlyMap<string, LocalDailyLog>;
  effectiveToday: string;
  isOnline: boolean;
  deleteConfirmOpen: boolean;
  createAction: (payload: Record<string, unknown>) => Promise<CrudResponse>;
  updateAction: (
    id: string,
    payload: Record<string, unknown>,
    options?: { optimistic?: boolean },
  ) => Promise<CrudResponse>;
  batchUpdateActions: (
    updates: Array<{ id: string; patch: Record<string, unknown> }>,
  ) => Promise<CrudResponse>;
  setExpandedPeriodIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  setFeedback: React.Dispatch<
    React.SetStateAction<{ text: string; isError: boolean } | null>
  >;
}

export function useActionsEditor({
  actions,
  actionsById,
  periodsById,
  sortedPeriods,
  activeTimeBoundIdSet,
  dndActions,
  logs,
  logsByKey,
  effectiveToday,
  isOnline,
  deleteConfirmOpen,
  createAction,
  updateAction,
  batchUpdateActions,
  setExpandedPeriodIds,
  setFeedback,
}: UseActionsEditorArgs) {
  const [createBusy, setCreateBusy] = useState(false);
  const [saveAllBusy, setSaveAllBusy] = useState(false);
  const [savingEntityIds, setSavingEntityIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [failedEditRecovery, setFailedEditRecovery] = useState<{
    form: ActionFormState;
    message: string;
  } | null>(null);
  const [pendingActionDrafts, setPendingActionDrafts] = useState<
    Record<string, ActionFormState>
  >({});
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [form, setForm] = useState<ActionFormState | null>(null);
  const [renameTarget, setRenameTarget] = useState<Action | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [evolveAction, setEvolveAction] = useState<Action | null>(null);

  const liveQadaaWarningCount = useMemo(() => {
    if (!form || !form.id) return 0;
    if (!form.original_is_qadaa_eligible || form.is_qadaa_eligible) return 0;
    const actionObj = actionsById.get(form.id);
    if (!actionObj) return 0;
    return countOpenQadaaForAction(
      actionObj.id,
      logs,
      effectiveToday,
      actionObj,
    );
  }, [actionsById, effectiveToday, form, logs]);

  const effectiveDrafts = useMemo(() => {
    const next: Record<string, ActionFormState> = {};
    for (const [id, draft] of Object.entries(pendingActionDrafts)) {
      const saved = actionsById.get(id);
      if (
        saved &&
        isActionDraftDirty(draft, saved, periodsById, activeTimeBoundIdSet)
      ) {
        next[id] = draft;
      }
    }
    if (editDialogOpen && form?.id) {
      const saved = actionsById.get(form.id);
      if (
        saved &&
        isActionDraftDirty(form, saved, periodsById, activeTimeBoundIdSet)
      ) {
        next[form.id] = form;
      } else {
        delete next[form.id];
      }
    } else if (renameTarget) {
      const saved = actionsById.get(renameTarget.id);
      if (saved) {
        const base =
          next[saved.id] ??
          buildFormStateFromAction(
            saved,
            effectiveToday,
            logsByKey.get(makeCellKey(saved.id, effectiveToday)),
          );
        const merged: ActionFormState = { ...base, title: renameTitle };
        if (
          isActionDraftDirty(merged, saved, periodsById, activeTimeBoundIdSet)
        ) {
          next[saved.id] = merged;
        } else {
          delete next[saved.id];
        }
      }
    }
    return next;
  }, [
    actionsById,
    activeTimeBoundIdSet,
    editDialogOpen,
    effectiveToday,
    form,
    logsByKey,
    pendingActionDrafts,
    periodsById,
    renameTarget,
    renameTitle,
  ]);

  const unsavedCount = Object.keys(effectiveDrafts).length;
  const activeDialogActionId =
    editDialogOpen && form?.id
      ? form.id
      : renameTarget
        ? renameTarget.id
        : null;
  const otherUnsavedCount = Object.keys(effectiveDrafts).filter(
    (id) => id !== activeDialogActionId,
  ).length;
  const isEditOrRenameOpen = Boolean((editDialogOpen && form) || renameTarget);

  const clearDraftForActionId = useCallback((actionId: string) => {
    setPendingActionDrafts((prev) => {
      if (!(actionId in prev)) return prev;
      const next = { ...prev };
      delete next[actionId];
      return next;
    });
  }, []);

  const stageEditDraft = useCallback(
    (currentForm: ActionFormState | null) => {
      if (!currentForm?.id) return;
      const saved = actionsById.get(currentForm.id);
      if (!saved) return;
      const dirty = isActionDraftDirty(
        currentForm,
        saved,
        periodsById,
        activeTimeBoundIdSet,
      );
      setPendingActionDrafts((prev) => {
        if (!dirty) {
          if (!(saved.id in prev)) return prev;
          const next = { ...prev };
          delete next[saved.id];
          return next;
        }
        return { ...prev, [saved.id]: currentForm };
      });
    },
    [actionsById, activeTimeBoundIdSet, periodsById],
  );

  const stageRenameDraft = useCallback(
    (target: Action | null, titleText: string) => {
      if (!target) return;
      const saved = actionsById.get(target.id);
      if (!saved) return;
      setPendingActionDrafts((prev) => {
        const base =
          prev[saved.id] ??
          buildFormStateFromAction(
            saved,
            effectiveToday,
            logsByKey.get(makeCellKey(saved.id, effectiveToday)),
          );
        const merged: ActionFormState = { ...base, title: titleText };
        const dirty = isActionDraftDirty(
          merged,
          saved,
          periodsById,
          activeTimeBoundIdSet,
        );
        if (!dirty) {
          if (!(saved.id in prev)) return prev;
          const next = { ...prev };
          delete next[saved.id];
          return next;
        }
        return { ...prev, [saved.id]: merged };
      });
    },
    [actionsById, activeTimeBoundIdSet, effectiveToday, logsByKey, periodsById],
  );

  const openCreateDialog = () => {
    const defaultPeriodId =
      sortedPeriods.find((p) => p.archived_at === null)?.id ??
      sortedPeriods[0]?.id ??
      '';
    setFeedback(null);
    setForm({
      id: null,
      title: '',
      period_id: defaultPeriodId,
      bound_time_period_ids: [],
      default_disabled_days: [],
      disabled_days_effective_from: effectiveToday,
      apply_disabled_days_from_start: false,
      disabled_days_touched: false,
      include_in_normal_day_preset: false,
      is_mosque_action: false,
      is_qadaa_eligible: false,
      supports_percentage: false,
      analytics_role: 'standard',
      initial_target_label: '',
      original_is_qadaa_eligible: false,
    });
    setEditDialogOpen(true);
  };

  const openEditDialog = (action: Action) => {
    setFeedback(null);
    const staged = pendingActionDrafts[action.id];
    setForm(
      staged ??
        buildFormStateFromAction(
          action,
          effectiveToday,
          logsByKey.get(makeCellKey(action.id, effectiveToday)),
        ),
    );
    setEditDialogOpen(true);
  };

  const closeEditDialog = useCallback(() => {
    if (createBusy) return;
    stageEditDraft(form);
    setEditDialogOpen(false);
    setForm(null);
  }, [createBusy, form, stageEditDraft]);

  const openRenameDialog = (action: Action) => {
    setFeedback(null);
    setRenameTarget(action);
    setRenameTitle(pendingActionDrafts[action.id]?.title ?? action.title);
  };

  const closeRenameDialog = useCallback(() => {
    if (createBusy) return;
    stageRenameDraft(renameTarget, renameTitle);
    setRenameTarget(null);
    setRenameTitle('');
  }, [createBusy, renameTarget, renameTitle, stageRenameDraft]);

  const editNavIndex = useMemo(() => {
    if (!editDialogOpen || !form?.id) return -1;
    return dndActions.findIndex((a) => a.id === form.id);
  }, [dndActions, editDialogOpen, form]);

  const renameNavIndex = useMemo(() => {
    if (!renameTarget) return -1;
    return dndActions.findIndex((a) => a.id === renameTarget.id);
  }, [dndActions, renameTarget]);

  const evolveNavIndex = useMemo(() => {
    if (!evolveAction) return -1;
    return dndActions.findIndex((a) => a.id === evolveAction.id);
  }, [dndActions, evolveAction]);

  const navigateEditBy = useCallback(
    (delta: -1 | 1) => {
      if (createBusy || !form?.id) return;
      const idx = dndActions.findIndex((a) => a.id === form.id);
      if (idx < 0) return;
      const nextAction = dndActions[idx + delta];
      if (!nextAction) return;
      stageEditDraft(form);
      const nextStaged = pendingActionDrafts[nextAction.id];
      setForm(
        nextStaged ??
          buildFormStateFromAction(
            nextAction,
            effectiveToday,
            logsByKey.get(makeCellKey(nextAction.id, effectiveToday)),
          ),
      );
    },
    [
      createBusy,
      dndActions,
      effectiveToday,
      form,
      logsByKey,
      pendingActionDrafts,
      stageEditDraft,
    ],
  );

  const navigateRenameBy = useCallback(
    (delta: -1 | 1) => {
      if (createBusy || !renameTarget) return;
      const idx = dndActions.findIndex((a) => a.id === renameTarget.id);
      if (idx < 0) return;
      const nextAction = dndActions[idx + delta];
      if (!nextAction) return;
      stageRenameDraft(renameTarget, renameTitle);
      setRenameTarget(nextAction);
      setRenameTitle(
        pendingActionDrafts[nextAction.id]?.title ?? nextAction.title,
      );
    },
    [
      createBusy,
      dndActions,
      pendingActionDrafts,
      renameTarget,
      renameTitle,
      stageRenameDraft,
    ],
  );

  const navigateEvolveBy = useCallback(
    (delta: -1 | 1) => {
      if (!evolveAction) return;
      const idx = dndActions.findIndex((a) => a.id === evolveAction.id);
      if (idx < 0) return;
      const nextAction = dndActions[idx + delta];
      if (!nextAction) return;
      setEvolveAction(nextAction);
    },
    [dndActions, evolveAction],
  );

  useEffect(() => {
    const isEditNavActive = Boolean(editDialogOpen && form?.id);
    const isRenameNavActive = Boolean(renameTarget);
    if ((!isEditNavActive && !isRenameNavActive) || deleteConfirmOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!e.altKey && isEditableTarget(e.target)) return;

      e.preventDefault();
      const delta: -1 | 1 = e.key === 'ArrowLeft' ? 1 : -1;
      if (isEditNavActive) {
        navigateEditBy(delta);
      } else if (isRenameNavActive) {
        navigateRenameBy(delta);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    deleteConfirmOpen,
    editDialogOpen,
    form?.id,
    navigateEditBy,
    navigateRenameBy,
    renameTarget,
  ]);

  const toggleDisabledDay = (day: number) => {
    setForm((prev) => {
      if (!prev) return prev;
      const exists = prev.default_disabled_days.includes(day);
      const next = exists
        ? prev.default_disabled_days.filter((d) => d !== day)
        : [...prev.default_disabled_days, day];
      return {
        ...prev,
        default_disabled_days: normalizeDisabledDaysList(next),
        disabled_days_touched: true,
      };
    });
  };

  const toggleBoundPeriod = (periodId: string) => {
    setForm((prev) => {
      if (!prev) return prev;
      const exists = prev.bound_time_period_ids.includes(periodId);
      return {
        ...prev,
        bound_time_period_ids: exists
          ? prev.bound_time_period_ids.filter((id) => id !== periodId)
          : [...prev.bound_time_period_ids, periodId],
      };
    });
  };

  const handleSaveAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !form ||
      !isOnline ||
      saveAllBusy ||
      !form.title.trim() ||
      !form.period_id
    ) {
      return;
    }

    setFeedback(null);
    const selectedPeriod = periodsById.get(form.period_id);
    const boundIds =
      selectedPeriod?.side === 'DAILY_GROUP'
        ? form.bound_time_period_ids.filter((id) => activeTimeBoundIdSet.has(id))
        : [];

    if (form.id) {
      if (savingEntityIds.has(form.id)) return;
      const saved = actionsById.get(form.id);
      const normDraftDays = normalizeDisabledDaysList(
        form.default_disabled_days,
      );
      const normSavedDays = saved
        ? normalizeDisabledDaysList(saved.default_disabled_days)
        : [];
      const needsDisabledEffectiveDate =
        (form.disabled_days_touched ||
          !areNumberArraysEqual(normDraftDays, normSavedDays)) &&
        !form.apply_disabled_days_from_start;
      if (
        needsDisabledEffectiveDate &&
        !isValidCalendarIsoDate(form.disabled_days_effective_from)
      ) {
        setFeedback({
          text: 'يرجى تحديد تاريخ سريان صحيح لأيام التعطيل قبل الحفظ.',
          isError: true,
        });
        return;
      }

      const patch = saved
        ? buildActionPatchFromDraft(
            form,
            saved,
            periodsById,
            activeTimeBoundIdSet,
          )
        : {
            title: form.title.trim(),
            period_id: form.period_id,
            bound_time_period_ids: boundIds,
            bound_time_period_id: boundIds[0] ?? null,
            default_disabled_days: normDraftDays,
            include_in_normal_day_preset: form.include_in_normal_day_preset,
            is_mosque_action: form.is_mosque_action,
            is_qadaa_eligible: form.is_qadaa_eligible,
            supports_percentage: form.supports_percentage,
            analytics_role: form.analytics_role,
          };

      const submittedForm: ActionFormState = { ...form };
      const savedTitle = submittedForm.title.trim();
      const savedId = submittedForm.id!;

      // QF-021: Close modal immediately after sync validation & save in background
      setFailedEditRecovery(null);
      setEditDialogOpen(false);
      setForm(null);
      setSavingEntityIds((prev) => {
        const next = new Set(prev);
        next.add(savedId);
        return next;
      });
      try {
        const res = await updateAction(savedId, patch, { optimistic: false });
        if (res.ok) {
          clearDraftForActionId(savedId);
          setFeedback({ text: `تم تحديث العمل: ${savedTitle}`, isError: false });
        } else {
          const msg = res.errorMessage ?? 'تعذر تحديث العمل.';
          setFailedEditRecovery({ form: submittedForm, message: msg });
          setFeedback({ text: msg, isError: true });
        }
      } catch (err) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : 'تعذر تحديث العمل.';
        setFailedEditRecovery({ form: submittedForm, message: msg });
        setFeedback({ text: msg, isError: true });
      } finally {
        setSavingEntityIds((prev) => {
          const next = new Set(prev);
          next.delete(savedId);
          return next;
        });
      }
      return;
    }

    if (createBusy) return;
    const submittedCreateForm: ActionFormState = { ...form };
    const createTitle = submittedCreateForm.title.trim();
    const createPeriodId = submittedCreateForm.period_id;
    const initialTargetLabel = submittedCreateForm.initial_target_label.trim();
    const normDisabled = normalizeDisabledDaysList(
      submittedCreateForm.default_disabled_days,
    );
    if (
      normDisabled.length > 0 &&
      !submittedCreateForm.apply_disabled_days_from_start &&
      !isValidCalendarIsoDate(submittedCreateForm.disabled_days_effective_from)
    ) {
      setFeedback({
        text: 'يرجى تحديد تاريخ سريان صحيح لأيام التعطيل قبل الإضافة.',
        isError: true,
      });
      return;
    }

    // QF-021: Close modal immediately after sync validation & create in background
    setFailedEditRecovery(null);
    setEditDialogOpen(false);
    setForm(null);
    setCreateBusy(true);
    try {
      const siblings = actions.filter((a) => a.period_id === createPeriodId);
      const maxSort = siblings.reduce(
        (acc, a) => Math.max(acc, a.sort_order),
        0,
      );
      const res = await createAction({
        title: createTitle,
        period_id: createPeriodId,
        bound_time_period_ids: boundIds,
        bound_time_period_id: boundIds[0] ?? null,
        sort_order: maxSort + 1,
        default_disabled_days: normDisabled,
        ...(normDisabled.length > 0
          ? submittedCreateForm.apply_disabled_days_from_start
            ? { apply_disabled_days_from_start: true }
            : {
                disabled_days_effective_from:
                  submittedCreateForm.disabled_days_effective_from,
              }
          : {}),
        include_in_normal_day_preset:
          submittedCreateForm.include_in_normal_day_preset,
        is_mosque_action: submittedCreateForm.is_mosque_action,
        is_qadaa_eligible: submittedCreateForm.is_qadaa_eligible,
        supports_percentage: submittedCreateForm.supports_percentage,
        analytics_role: submittedCreateForm.analytics_role,
        ...(initialTargetLabel
          ? {
              initial_target: {
                target_label: initialTargetLabel,
                direction: 'level_up',
              },
            }
          : {}),
      });
      if (res.ok) {
        setExpandedPeriodIds((prev) => {
          const next = new Set(prev);
          next.add(createPeriodId);
          return next;
        });
        setFeedback({
          text: `تمت إضافة العمل: ${createTitle}`,
          isError: false,
        });
      } else {
        const msg = res.errorMessage ?? 'تعذر إنشاء العمل.';
        setFailedEditRecovery({ form: submittedCreateForm, message: msg });
        setFeedback({ text: msg, isError: true });
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message ? err.message : 'تعذر إنشاء العمل.';
      setFailedEditRecovery({ form: submittedCreateForm, message: msg });
      setFeedback({ text: msg, isError: true });
    } finally {
      setCreateBusy(false);
    }
  };

  const handleSimpleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !renameTarget ||
      !isOnline ||
      saveAllBusy ||
      !renameTitle.trim()
    ) {
      return;
    }
    if (savingEntityIds.has(renameTarget.id)) return;
    setFeedback(null);
    const trimmed = renameTitle.trim();
    const targetId = renameTarget.id;

    // QF-021: Close rename modal immediately after sync validation & save in background
    setRenameTarget(null);
    setRenameTitle('');
    setSavingEntityIds((prev) => {
      const next = new Set(prev);
      next.add(targetId);
      return next;
    });
    try {
      const res = await updateAction(
        targetId,
        { title: trimmed },
        { optimistic: false },
      );
      if (res.ok) {
        setPendingActionDrafts((prev) => {
          const existingDraft = prev[targetId];
          if (!existingDraft) return prev;
          const saved = actionsById.get(targetId);
          if (!saved) return prev;
          const updatedSaved = { ...saved, title: trimmed };
          const updatedDraft = { ...existingDraft, title: trimmed };
          if (
            isActionDraftDirty(
              updatedDraft,
              updatedSaved,
              periodsById,
              activeTimeBoundIdSet,
            )
          ) {
            return { ...prev, [targetId]: updatedDraft };
          }
          const next = { ...prev };
          delete next[targetId];
          return next;
        });
        setFeedback({ text: `تم تعديل الاسم إلى: ${trimmed}`, isError: false });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر تعديل الاسم.',
          isError: true,
        });
      }
    } catch (err) {
      setFeedback({
        text:
          err instanceof Error && err.message
            ? err.message
            : 'تعذر تعديل الاسم.',
        isError: true,
      });
    } finally {
      setSavingEntityIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
    }
  };

  const reopenFailedEdit = useCallback(() => {
    if (!failedEditRecovery) return;
    setForm(failedEditRecovery.form);
    setEditDialogOpen(true);
    setFailedEditRecovery(null);
    setFeedback(null);
  }, [failedEditRecovery, setFeedback]);

  const handleSaveAllDrafts = async () => {
    if (!isOnline || saveAllBusy || createBusy || savingEntityIds.size > 0) {
      return;
    }
    const entries = Object.entries(effectiveDrafts);
    if (entries.length === 0) return;

    const invalid = entries.find(([, draft]) => !draft.title.trim());
    if (invalid) {
      setFeedback({
        text: 'تعذر حفظ الكل: يوجد عمل باسم فارغ، يرجى كتابة الاسم أولاً.',
        isError: true,
      });
      return;
    }

    const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    for (const [id, draft] of entries) {
      const saved = actionsById.get(id);
      if (!saved) continue;
      const normDraftDays = normalizeDisabledDaysList(
        draft.default_disabled_days,
      );
      const normSavedDays = normalizeDisabledDaysList(
        saved.default_disabled_days,
      );
      const needsDisabledEffectiveDate =
        (draft.disabled_days_touched ||
          !areNumberArraysEqual(normDraftDays, normSavedDays)) &&
        !draft.apply_disabled_days_from_start;
      if (
        needsDisabledEffectiveDate &&
        !isValidCalendarIsoDate(draft.disabled_days_effective_from)
      ) {
        setFeedback({
          text: `يرجى تحديد تاريخ سريان صحيح لأيام تعطيل العمل «${saved.title}» قبل حفظ الكل.`,
          isError: true,
        });
        return;
      }
      updates.push({
        id,
        patch: buildActionPatchFromDraft(
          draft,
          saved,
          periodsById,
          activeTimeBoundIdSet,
        ),
      });
    }

    if (updates.length === 0) {
      setPendingActionDrafts({});
      return;
    }

    setSaveAllBusy(true);
    try {
      const res = await batchUpdateActions(updates);
      if (res.ok) {
        setPendingActionDrafts({});
        setEditDialogOpen(false);
        setForm(null);
        setRenameTarget(null);
        setRenameTitle('');
        setFeedback({
          text: `تم حفظ تعديلات ${updates.length} أعمال بنجاح.`,
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر حفظ بعض التعديلات.',
          isError: true,
        });
      }
    } catch (err) {
      setFeedback({
        text:
          err instanceof Error && err.message
            ? err.message
            : 'تعذر حفظ بعض التعديلات.',
        isError: true,
      });
    } finally {
      setSaveAllBusy(false);
    }
  };

  const handleDiscardAllDrafts = () => {
    if (saveAllBusy || createBusy || savingEntityIds.size > 0) return;
    setPendingActionDrafts({});
    setEditDialogOpen(false);
    setForm(null);
    setRenameTarget(null);
    setRenameTitle('');
    setFeedback({ text: 'تم تجاهل التعديلات غير المحفوظة.', isError: false });
  };

  const selectedFormPeriod = form
    ? (periodsById.get(form.period_id) ?? null)
    : null;
  const currentEditedSavedAction = form?.id
    ? (actionsById.get(form.id) ?? null)
    : null;

  const showEditDisabledEffectivePanel = useMemo(() => {
    if (!form) return false;
    const normFormDays = normalizeDisabledDaysList(form.default_disabled_days);
    if (!currentEditedSavedAction) {
      return normFormDays.length > 0;
    }
    if (form.disabled_days_touched) return true;
    const normSavedDays = normalizeDisabledDaysList(
      currentEditedSavedAction.default_disabled_days,
    );
    return !areNumberArraysEqual(normFormDays, normSavedDays);
  }, [currentEditedSavedAction, form]);

  return {
    createBusy,
    saveAllBusy,
    failedEditRecovery,
    reopenFailedEdit,
    editDialogOpen,
    form,
    setForm,
    renameTarget,
    renameTitle,
    setRenameTitle,
    evolveAction,
    setEvolveAction,
    effectiveDrafts,
    unsavedCount,
    otherUnsavedCount,
    isEditOrRenameOpen,
    liveQadaaWarningCount,
    selectedFormPeriod,
    currentEditedSavedAction,
    showEditDisabledEffectivePanel,
    editNavIndex,
    renameNavIndex,
    evolveNavIndex,
    clearDraftForActionId,
    openCreateDialog,
    openEditDialog,
    closeEditDialog,
    openRenameDialog,
    closeRenameDialog,
    navigateEditBy,
    navigateRenameBy,
    navigateEvolveBy,
    toggleDisabledDay,
    toggleBoundPeriod,
    handleSaveAction,
    handleSimpleRenameSubmit,
    handleSaveAllDrafts,
    handleDiscardAllDrafts,
  };
}
