'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  isTargetVersionReferenced,
  makeCellKey,
  suggestEvolutionEffectiveDate,
  type Action,
  type TargetDirection,
  type TargetVersion,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { AppDialog } from '../app-dialog';
import {
  IconChevronLeft,
  IconChevronRight,
  IconCross,
  IconEdit,
  IconTrash,
} from '../icons';
import { Tooltip } from '../tooltip';

interface TargetEvolutionDraft {
  editingVersionId?: string | null;
  targetLabel: string;
  effectiveFrom: string;
  direction: TargetDirection;
  targetValue: string;
  targetUnit: string;
}

interface TargetEvolutionDialogProps {
  action: Action | null;
  onClose: () => void;
  onChanged?: (message: string) => void;
  onNavigateNext?: () => void;
  onNavigatePrev?: () => void;
  canNavigateNext?: boolean;
  canNavigatePrev?: boolean;
  navCounter?: string | null;
}

const DIRECTION_LABELS: Record<TargetDirection, string> = {
  level_up: AR_STRINGS.settings.directionLevelUp,
  step_down: AR_STRINGS.settings.directionStepDown,
  adjustment: AR_STRINGS.settings.directionAdjustment,
};

function isEditableTarget(target: EventTarget | null): boolean {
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

function localizeTargetError(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  if (raw.includes('TARGET_VERSION_REFERENCED')) {
    return 'لا يمكن تعديل أو حذف هذه النسخة لأنها مرتبطة بسجلات يومية سابقة؛ يمكنك إضافة نسخة هدف جديدة بتاريخ سريان جديد.';
  }
  return raw;
}

function TargetEvolutionContent({
  action,
  initialDraft,
  otherDraftCount,
  onDraftChange,
  onClearDraft,
  onClose,
  requestCloseRef,
  onChanged,
  onNavigateNext,
  onNavigatePrev,
  canNavigateNext = false,
  canNavigatePrev = false,
  navCounter,
}: {
  action: Action;
  initialDraft: TargetEvolutionDraft | undefined;
  otherDraftCount: number;
  onDraftChange: (actionId: string, draft: TargetEvolutionDraft | null) => void;
  onClearDraft: (actionId: string) => void;
  onClose: () => void;
  requestCloseRef: React.MutableRefObject<() => void>;
  onChanged?: (message: string) => void;
  onNavigateNext?: () => void;
  onNavigatePrev?: () => void;
  canNavigateNext?: boolean;
  canNavigatePrev?: boolean;
  navCounter?: string | null;
}) {
  const {
    isOnline,
    todayIslamicDate,
    logs,
    logsByKey,
    targetVersions,
    createTargetVersion,
    updateTargetVersion,
    deleteTargetVersion,
  } = useMohasba();

  const effectiveToday =
    todayIslamicDate ?? new Date().toISOString().slice(0, 10);

  const todayLog = logsByKey.get(makeCellKey(action.id, effectiveToday));
  const suggestedDate = useMemo(
    () => suggestEvolutionEffectiveDate(todayLog, effectiveToday),
    [effectiveToday, todayLog],
  );
  const isDeferredToTomorrow = suggestedDate !== effectiveToday;

  const versions = useMemo(() => {
    return targetVersions
      .filter((v) => v.action_id === action.id)
      .sort((a, b) => a.effective_from.localeCompare(b.effective_from));
  }, [action.id, targetVersions]);

  const latestVersion =
    versions.length > 0 ? versions[versions.length - 1]! : null;

  // On Day-1 (no logs referencing today's initial target), auto-enter in-place edit so the user
  // never hits a confusing duplicate-date rejection when customizing their first target (NEW-P2-03).
  const day1EditableVersion = useMemo(() => {
    if (initialDraft) return null;
    const todayVer = versions.find((v) => v.effective_from === effectiveToday);
    if (!todayVer) return null;
    if (isTargetVersionReferenced(todayVer.id, logs)) return null;
    return todayVer;
  }, [effectiveToday, initialDraft, logs, versions]);

  const [effectiveFrom, setEffectiveFrom] = useState(
    () =>
      initialDraft?.effectiveFrom ??
      day1EditableVersion?.effective_from ??
      suggestedDate,
  );
  const [targetLabel, setTargetLabel] = useState(
    () =>
      initialDraft?.targetLabel ?? day1EditableVersion?.target_label ?? '',
  );
  const [direction, setDirection] = useState<TargetDirection>(
    () =>
      initialDraft?.direction ?? day1EditableVersion?.direction ?? 'level_up',
  );
  const [targetValue, setTargetValue] = useState(
    () =>
      initialDraft?.targetValue ??
      (day1EditableVersion && day1EditableVersion.target_value !== null
        ? String(day1EditableVersion.target_value)
        : ''),
  );
  const [targetUnit, setTargetUnit] = useState(
    () => initialDraft?.targetUnit ?? day1EditableVersion?.target_unit ?? '',
  );

  const [editingVersionId, setEditingVersionId] = useState<string | null>(() =>
    initialDraft && initialDraft.editingVersionId !== undefined
      ? initialDraft.editingVersionId
      : (day1EditableVersion?.id ?? null),
  );
  const [busy, setBusy] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const syncDraft = (next: Partial<TargetEvolutionDraft>) => {
    const activeEditingId =
      next.editingVersionId !== undefined
        ? next.editingVersionId
        : editingVersionId;
    const merged: TargetEvolutionDraft = {
      editingVersionId: activeEditingId,
      targetLabel: next.targetLabel ?? targetLabel,
      effectiveFrom: next.effectiveFrom ?? effectiveFrom,
      direction: next.direction ?? direction,
      targetValue: next.targetValue ?? targetValue,
      targetUnit: next.targetUnit ?? targetUnit,
    };
    if (activeEditingId) {
      const baseVer = versions.find((v) => v.id === activeEditingId) ?? null;
      const dirty = Boolean(
        baseVer &&
          (merged.targetLabel.trim() !== baseVer.target_label ||
            merged.effectiveFrom !== baseVer.effective_from ||
            merged.direction !== baseVer.direction ||
            merged.targetValue.trim() !==
              (baseVer.target_value !== null
                ? String(baseVer.target_value)
                : '') ||
            merged.targetUnit.trim() !== (baseVer.target_unit ?? '')),
      );
      onDraftChange(action.id, dirty ? merged : null);
      return;
    }
    if (merged.targetLabel.trim().length > 0) {
      onDraftChange(action.id, merged);
    } else {
      onDraftChange(action.id, null);
    }
  };

  const startEditVersion = (ver: TargetVersion) => {
    setEditingVersionId(ver.id);
    setEffectiveFrom(ver.effective_from);
    setTargetLabel(ver.target_label);
    setDirection(ver.direction);
    setTargetValue(ver.target_value !== null ? String(ver.target_value) : '');
    setTargetUnit(ver.target_unit ?? '');
    onClearDraft(action.id);
    setFeedback(null);
  };

  const resetToCreate = () => {
    setEditingVersionId(null);
    setEffectiveFrom(suggestedDate);
    setTargetLabel('');
    setDirection('level_up');
    setTargetValue('');
    setTargetUnit('');
    onClearDraft(action.id);
    setFeedback(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy || !targetLabel.trim()) return;

    const parsedVal = targetValue.trim() ? Number(targetValue.trim()) : null;
    if (parsedVal !== null && (!Number.isFinite(parsedVal) || parsedVal <= 0)) {
      setFeedback({
        text: 'القيمة الرقمية للهدف يجب أن تكون موجبة.',
        isError: true,
      });
      return;
    }

    // Prevent duplicate effective_from conflict before closing optimistically
    const duplicateDateVersion = versions.find(
      (v) => v.effective_from === effectiveFrom && v.id !== editingVersionId,
    );
    if (duplicateDateVersion) {
      setFeedback({
        text: `توجد بالفعل نسخة هدف بتاريخ ${effectiveFrom} («${duplicateDateVersion.target_label}»). عدّلها أو اختر تاريخاً آخر.`,
        isError: true,
      });
      return;
    }

    setFeedback(null);

    const payload = {
      effective_from: effectiveFrom,
      target_label: targetLabel.trim(),
      direction,
      target_value: parsedVal,
      target_unit: targetUnit.trim() ? targetUnit.trim() : null,
    };

    setBusy(true);
    try {
      const res = editingVersionId
        ? await updateTargetVersion(editingVersionId, payload, {
            optimistic: false,
          })
        : await createTargetVersion({
            action_id: action.id,
            ...payload,
          });

      if (res.ok) {
        onClearDraft(action.id);
        const msg = editingVersionId
          ? `تم تعديل نسخة الهدف: ${payload.target_label}`
          : `تم تطوير الهدف إلى: ${payload.target_label}`;
        onChanged?.(msg);
        if (otherDraftCount > 0) {
          resetToCreate();
          setFeedback({
            text: `${msg} — ما زال لديك مسودات أهداف أخرى مفتوحة.`,
            isError: false,
          });
        } else {
          onClose();
        }
      } else {
        setFeedback({
          text: localizeTargetError(res.errorMessage, 'تعذر حفظ نسخة الهدف.'),
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (ver: TargetVersion) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await deleteTargetVersion(ver.id, { optimistic: false });
      if (res.ok) {
        if (editingVersionId === ver.id) {
          resetToCreate();
        }
        setFeedback({
          text: `تم حذف النسخة: ${ver.target_label}`,
          isError: false,
        });
      } else {
        setFeedback({
          text: localizeTargetError(res.errorMessage, 'تعذر حذف النسخة.'),
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const showNav = Boolean(onNavigateNext || onNavigatePrev || navCounter);
  const editingVersion = editingVersionId
    ? versions.find((v) => v.id === editingVersionId) ?? null
    : null;
  const isEditingDirty = Boolean(
    editingVersion &&
      (targetLabel.trim() !== editingVersion.target_label ||
        effectiveFrom !== editingVersion.effective_from ||
        direction !== editingVersion.direction ||
        targetValue.trim() !==
          (editingVersion.target_value !== null
            ? String(editingVersion.target_value)
            : '') ||
        targetUnit.trim() !== (editingVersion.target_unit ?? '')),
  );
  const hasUnsavedDraft = editingVersionId
    ? isEditingDirty
    : targetLabel.trim().length > 0;
  const hasAnyUnsavedDrafts = hasUnsavedDraft || otherDraftCount > 0;

  const handleRequestCloseClick = useCallback(() => {
    if (hasAnyUnsavedDrafts && !confirmDiscardOpen) {
      setConfirmDiscardOpen(true);
      return;
    }
    setConfirmDiscardOpen(false);
    onClose();
  }, [confirmDiscardOpen, hasAnyUnsavedDrafts, onClose]);

  useEffect(() => {
    requestCloseRef.current = handleRequestCloseClick;
  }, [handleRequestCloseClick, requestCloseRef]);

  return (
    <form
      onSubmit={(e) => {
        void handleSubmit(e);
      }}
    >
      <div className="dialog-head">
        <div className="dialog-head-main">
          <h2 className="dialog-title" id="evolve-target-title">
            {AR_STRINGS.settings.evolveTargetModalTitle}: {action.title}
          </h2>
          {showNav && (
            <div
              className="dialog-nav-group"
              role="group"
              aria-label="التنقل بين الأعمال"
            >
              <Tooltip content="العمل السابق" shortcut={['Alt', '→']}>
                <button
                  type="button"
                  className="btn btn-icon dialog-nav-btn"
                  data-testid="dialog-nav-prev"
                  aria-label="العمل السابق"
                  disabled={!canNavigatePrev}
                  onClick={onNavigatePrev}
                >
                  <IconChevronRight size="sm" />
                </button>
              </Tooltip>
              {navCounter && (
                <span
                  className="dialog-nav-counter nums"
                  data-testid="dialog-nav-counter"
                >
                  <bdi dir="ltr">{navCounter}</bdi>
                </span>
              )}
              <Tooltip content="العمل التالي" shortcut={['Alt', '←']}>
                <button
                  type="button"
                  className="btn btn-icon dialog-nav-btn"
                  data-testid="dialog-nav-next"
                  aria-label="العمل التالي"
                  disabled={!canNavigateNext}
                  onClick={onNavigateNext}
                >
                  <IconChevronLeft size="sm" />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
        <Tooltip content="إغلاق" shortcut={['Esc']}>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            onClick={handleRequestCloseClick}
          >
            <IconCross size="sm" />
          </button>
        </Tooltip>
      </div>

      <div className="dialog-body dialog-body-scroll">
        {confirmDiscardOpen && hasAnyUnsavedDrafts && (
          <div className="confirm-banner" role="alert" data-testid="evolve-discard-guard">
            <span>توجد مسودات أهداف غير محفوظة. هل تريد تجاهلها وإغلاق النافذة؟</span>
            <div className="flex flex-wrap gap-2 mt-2">
              <button
                type="button"
                className="btn btn-danger"
                onClick={onClose}
              >
                تجاهل وإغلاق
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmDiscardOpen(false)}
              >
                متابعة التعديل
              </button>
            </div>
          </div>
        )}
        {latestVersion && (
          <div className="panel-meta nums">
            الهدف الحالي: <strong>{latestVersion.target_label}</strong> (من{' '}
            {latestVersion.effective_from})
          </div>
        )}

        {(hasUnsavedDraft || otherDraftCount > 0) && (
          <div
            className="confirm-banner nums"
            data-testid="evolve-unsaved-notice"
            role="status"
          >
            {hasUnsavedDraft
              ? 'يوجد نص هدف غير محفوظ في المسودة — اضغط «حفظ الهدف الجديد» للاعتماد.'
              : `توجد مسودات أهداف غير محفوظة مؤقتاً لـ ${otherDraftCount} أعمال أخرى أثناء التنقل.`}
          </div>
        )}

        <div className="notice-bar">
          <span className="nums">
            {isDeferredToTomorrow
              ? `خلية اليوم (${effectiveToday}) مسجّلة بالفعل، لذا يبدأ الهدف الجديد افتراضياً من الغد (${suggestedDate}) لحماية سجل اليوم.`
              : `خلية اليوم (${effectiveToday}) فارغة، لذا يبدأ الهدف الجديد افتراضياً من اليوم (${suggestedDate}).`}
          </span>
        </div>

        {feedback && (
          <div className={`status-note ${feedback.isError ? 'is-error' : ''}`}>
            {feedback.text}
          </div>
        )}

        <div className="field-grid">
          <label className="field-label">
            <span>الهدف الجديد</span>
            <input
              type="text"
              className="field-input"
              data-testid="evolve-target-label-input"
              required
              maxLength={80}
              placeholder="مثال: 20 صفحة"
              value={targetLabel}
              onChange={(e) => {
                const val = e.target.value;
                setTargetLabel(val);
                syncDraft({ targetLabel: val });
              }}
            />
          </label>

          <label className="field-label">
            <span>{AR_STRINGS.settings.effectiveFromLabel}</span>
            <input
              type="date"
              className="field-input nums"
              data-testid="evolve-effective-from-input"
              required
              value={effectiveFrom}
              onChange={(e) => {
                const val = e.target.value;
                setEffectiveFrom(val);
                syncDraft({ effectiveFrom: val });
              }}
            />
          </label>
        </div>

        <div className="field-grid-3">
          <label className="field-label">
            <span>نوع التغيير</span>
            <select
              className="field-select"
              data-testid="evolve-direction-select"
              value={direction}
              onChange={(e) => {
                const val = e.target.value as TargetDirection;
                setDirection(val);
                syncDraft({ direction: val });
              }}
            >
              <option value="level_up">
                {AR_STRINGS.settings.directionLevelUp}
              </option>
              <option value="step_down">
                {AR_STRINGS.settings.directionStepDown}
              </option>
              <option value="adjustment">
                {AR_STRINGS.settings.directionAdjustment}
              </option>
            </select>
          </label>

          <label className="field-label">
            <span>قيمة رقمية (اختياري)</span>
            <input
              type="number"
              className="field-input nums"
              step="any"
              min="0.01"
              value={targetValue}
              onChange={(e) => {
                const val = e.target.value;
                setTargetValue(val);
                syncDraft({ targetValue: val });
              }}
            />
          </label>

          <label className="field-label">
            <span>الوحدة (اختياري)</span>
            <input
              type="text"
              className="field-input"
              maxLength={32}
              placeholder="صفحة"
              value={targetUnit}
              onChange={(e) => {
                const val = e.target.value;
                setTargetUnit(val);
                syncDraft({ targetUnit: val });
              }}
            />
          </label>
        </div>

        {editingVersionId && (
          <div>
            <button type="button" className="btn" onClick={resetToCreate}>
              إلغاء تعديل النسخة والعودة لإضافة نسخة جديدة
            </button>
          </div>
        )}

        {/* Version History */}
        <div className="panel">
          <div className="panel-header">
            <strong className="text-xs">سجل نسخ الهدف</strong>
            <span className="panel-meta nums">{versions.length}</span>
          </div>
          {versions.length === 0 ? (
            <div className="p-3 panel-meta">
              لا توجد نسخ أهداف مسجّلة لهذا العمل بعد.
            </div>
          ) : (
            <div className="action-list">
              {versions.map((ver) => {
                const referenced = isTargetVersionReferenced(ver.id, logs);
                return (
                  <div
                    key={ver.id}
                    className="schema-item-row"
                    data-testid={`target-version-row-${ver.id}`}
                  >
                    <div className="schema-item-main">
                      <div className="action-title-line">
                        <strong>{ver.target_label}</strong>
                        <span className="target-tag">
                          {DIRECTION_LABELS[ver.direction]}
                        </span>
                        {referenced && (
                          <span className="target-tag">مرتبط بسجلات</span>
                        )}
                      </div>
                      <div className="schema-item-meta nums">
                        <span>من {ver.effective_from}</span>
                      </div>
                    </div>

                    {!referenced && (
                      <div className="schema-item-actions">
                        <Tooltip
                          content="تعديل نسخة الهدف"
                          description="تعديل بيانات هذه النسخة لأنها غير مرتبطة بسجلات يومية بعد."
                        >
                          <button
                            type="button"
                            className="btn"
                            disabled={!isOnline}
                            onClick={() => startEditVersion(ver)}
                          >
                            <IconEdit size="sm" />
                            <span>تعديل</span>
                          </button>
                        </Tooltip>
                        <Tooltip
                          content="حذف نسخة الهدف"
                          description="حذف هذه النسخة لأنها غير مرتبطة بسجلات يومية."
                        >
                          <button
                            type="button"
                            className="btn btn-danger"
                            disabled={!isOnline}
                            onClick={() => {
                              void handleDelete(ver);
                            }}
                          >
                            <IconTrash size="sm" />
                            <span>حذف</span>
                          </button>
                        </Tooltip>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="dialog-foot">
        <Tooltip content="إلغاء وإغلاق النافذة" shortcut={['Esc']}>
          <button type="button" className="btn" onClick={handleRequestCloseClick}>
            إلغاء
          </button>
        </Tooltip>
        <Tooltip
          content={editingVersionId ? 'حفظ تعديل النسخة' : 'حفظ الهدف الجديد'}
          description="يحفظ نسخة الهدف بتاريخ السريان المحدد دون تعديل السجلات السابقة."
        >
          <button
            type="submit"
            className="btn btn-live"
            data-testid="evolve-target-save"
            disabled={!isOnline}
          >
            {editingVersionId ? 'حفظ تعديل النسخة' : 'حفظ الهدف الجديد'}
          </button>
        </Tooltip>
      </div>
    </form>
  );
}

export function TargetEvolutionDialog({
  action,
  onClose,
  onChanged,
  onNavigateNext,
  onNavigatePrev,
  canNavigateNext = false,
  canNavigatePrev = false,
  navCounter,
}: TargetEvolutionDialogProps) {
  const [draftsByActionId, setDraftsByActionId] = useState<
    Record<string, TargetEvolutionDraft>
  >({});

  const handleClose = useCallback(() => {
    setDraftsByActionId({});
    onClose();
  }, [onClose]);

  const requestCloseRef = useRef<() => void>(handleClose);
  useEffect(() => {
    if (!action) {
      requestCloseRef.current = handleClose;
    }
  }, [action, handleClose]);

  useEffect(() => {
    if (!action || (!onNavigateNext && !onNavigatePrev)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (!e.altKey && isEditableTarget(e.target)) return;
      e.preventDefault();
      if (e.key === 'ArrowLeft') {
        if (canNavigateNext) onNavigateNext?.();
      } else if (canNavigatePrev) {
        onNavigatePrev?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    action,
    canNavigateNext,
    canNavigatePrev,
    onNavigateNext,
    onNavigatePrev,
  ]);

  const handleDraftChange = (
    actionId: string,
    draft: TargetEvolutionDraft | null,
  ) => {
    setDraftsByActionId((prev) => {
      if (!draft) {
        if (!(actionId in prev)) return prev;
        const next = { ...prev };
        delete next[actionId];
        return next;
      }
      return { ...prev, [actionId]: draft };
    });
  };

  const handleClearDraft = (actionId: string) => {
    handleDraftChange(actionId, null);
  };

  const otherDraftCount = action
    ? Object.keys(draftsByActionId).filter((id) => id !== action.id).length
    : 0;

  return (
    <AppDialog
      open={Boolean(action)}
      onRequestClose={() => requestCloseRef.current()}
      className="app-dialog dialog-wide"
      aria-labelledby="evolve-target-title"
    >
      {action && (
        <TargetEvolutionContent
          key={action.id}
          action={action}
          initialDraft={draftsByActionId[action.id]}
          otherDraftCount={otherDraftCount}
          onDraftChange={handleDraftChange}
          onClearDraft={handleClearDraft}
          onClose={handleClose}
          requestCloseRef={requestCloseRef}
          onChanged={onChanged}
          onNavigateNext={onNavigateNext}
          onNavigatePrev={onNavigatePrev}
          canNavigateNext={canNavigateNext}
          canNavigatePrev={canNavigatePrev}
          navCounter={navCounter}
        />
      )}
    </AppDialog>
  );
}
