'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  getIsoDayOfWeek,
  resolveCellAvailability,
  resolveDisabledDaysForDate,
  type AvailabilityOverride,
  type CellStatus,
} from '@/domain';
import { useMohasba } from '../../store/mohasba-provider';
import { formatArabicDateFull } from '../cell-display';
import { IconCross } from '../icons';
import { Tooltip } from '../tooltip';
import { CellEditorNoteAndBanners } from './cell-editor-banners';
import { CellEditorPercentageSection } from './cell-editor-percentage';
import { CellEditorStateGrid } from './cell-editor-state-grid';
import {
  PERCENT_STEPS,
  type CellEditorContentProps,
  type EditorChoice,
} from './cell-editor-types';

export function CellEditorContent({
  target,
  parentPeriod,
  existingLog,
  historicalTarget,
  initialFocusRef,
  requestCloseRef,
  onClose,
  onSaved,
}: CellEditorContentProps) {
  const { logCellTap } = useMohasba();

  const isDefaultOff = useMemo(() => {
    const dow = getIsoDayOfWeek(target.logDate);
    return resolveDisabledDaysForDate(target.action, target.logDate).includes(dow);
  }, [target]);

  const initialChoice = useMemo<EditorChoice>(() => {
    const availability = resolveCellAvailability(
      target.action,
      existingLog,
      target.logDate,
      parentPeriod,
    );
    if (!availability.isEnabled) return 'DISABLED';
    if (existingLog?.status) return existingLog.status;
    return 'EMPTY';
  }, [existingLog, parentPeriod, target]);

  const [initialState] = useState(() => ({
    choice: initialChoice,
    percentVal:
      existingLog?.status === 'PERCENT' && existingLog.percent_value
        ? existingLog.percent_value
        : 50,
    dismissQadaa: Boolean(
      existingLog?.status === 'MISSED' && existingLog.qadaa_dismissed_at,
    ),
    note: existingLog?.note ?? '',
  }));

  const [choice, setChoice] = useState<EditorChoice>(initialState.choice);
  const [percentVal, setPercentVal] = useState<number>(initialState.percentVal);
  const [percentInputText, setPercentInputText] = useState<string>(() => {
    if (initialState.choice === 'PERCENT') return String(initialState.percentVal);
    if (initialState.choice === 'DONE') return '100';
    if (initialState.choice === 'MISSED') return '0';
    return '';
  });
  const [dismissQadaa, setDismissQadaa] = useState<boolean>(
    initialState.dismissQadaa,
  );
  const [note, setNote] = useState<string>(initialState.note);
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const stateChoices = useMemo<EditorChoice[]>(
    () =>
      target.action.is_qadaa_eligible
        ? ['DONE', 'MISSED', 'QADAA_DONE', 'DISABLED', 'EMPTY']
        : ['DONE', 'MISSED', 'DISABLED', 'EMPTY'],
    [target.action.is_qadaa_eligible],
  );
  const stateButtonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const pctButtonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const pctSliderRef = useRef<HTMLInputElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [activeStateTabChoice, setActiveStateTabChoice] = useState<EditorChoice>(
    () =>
      initialState.choice === 'EMPTY' || initialState.choice === 'PERCENT'
        ? 'DONE'
        : initialState.choice,
  );

  const activePctTabIndex = useMemo(() => {
    if (choice === 'DONE') return PERCENT_STEPS.length;
    if (choice === 'PERCENT') {
      const idx = (PERCENT_STEPS as readonly number[]).indexOf(percentVal);
      return idx >= 0 ? idx : 0;
    }
    return 0;
  }, [choice, percentVal]);

  const assignStateButtonRef = useCallback(
    (index: number, buttonChoice: EditorChoice) =>
      (el: HTMLButtonElement | null) => {
        stateButtonsRef.current[index] = el;
        if (initialState.choice === 'PERCENT' && target.action.supports_percentage) {
          return;
        }
        const initialFocusChoice =
          initialState.choice === 'EMPTY' || initialState.choice === 'PERCENT'
            ? 'DONE'
            : initialState.choice;
        if (buttonChoice === initialFocusChoice) {
          initialFocusRef.current = el;
        }
      },
    [initialFocusRef, initialState.choice, target.action.supports_percentage],
  );

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (initialState.choice === 'PERCENT' && target.action.supports_percentage) {
        const stepIdx = (PERCENT_STEPS as readonly number[]).indexOf(
          initialState.percentVal,
        );
        if (stepIdx >= 0 && pctButtonsRef.current[stepIdx]) {
          pctButtonsRef.current[stepIdx]?.focus();
        } else if (pctSliderRef.current) {
          pctSliderRef.current.focus();
        } else {
          stateButtonsRef.current[0]?.focus();
        }
        return;
      }
      const targetChoice =
        choice === 'EMPTY' || choice === 'PERCENT' ? 'DONE' : choice;
      const idx = Math.max(0, stateChoices.indexOf(targetChoice));
      stateButtonsRef.current[idx]?.focus();
    });
    return () => cancelAnimationFrame(raf);
    // Focus active option cleanly when opening a cell target
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.action.id, target.logDate]);

  const hasExistingLoggedStatus = existingLog?.status != null;

  const isDirty =
    choice !== initialState.choice ||
    (choice === 'PERCENT' && percentVal !== initialState.percentVal) ||
    (choice === 'MISSED' && dismissQadaa !== initialState.dismissQadaa) ||
    note.trim() !== initialState.note.trim();

  const handleSelectChoice = (next: EditorChoice) => {
    setChoice(next);
    setConfirmDiscardOpen(false);
    if (next !== 'MISSED') {
      setDismissQadaa(false);
    }
    if (next !== 'DISABLED') {
      setConfirmDisableOpen(false);
    }
  };

  const handleRequestClose = useCallback(() => {
    if (saving) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  }, [isDirty, onClose, saving]);

  useEffect(() => {
    requestCloseRef.current = handleRequestClose;
  }, [handleRequestClose, requestCloseRef]);

  const commitSave = async (override?: {
    choice?: EditorChoice;
    percentVal?: number;
    dismissQadaa?: boolean;
    confirmedDisable?: boolean;
  }) => {
    if (saving) return;
    if (
      !resolveCellAvailability(
        target.action,
        existingLog,
        target.logDate,
        parentPeriod,
      ).isActive
    ) {
      onClose();
      return;
    }
    setConfirmDiscardOpen(false);

    const nextChoice = override?.choice ?? choice;
    const nextPercentVal = override?.percentVal ?? percentVal;
    const nextDismissQadaa = override?.dismissQadaa ?? dismissQadaa;
    const disableConfirmed = override?.confirmedDisable || confirmDisableOpen;

    if (
      nextChoice === 'DISABLED' &&
      hasExistingLoggedStatus &&
      !disableConfirmed
    ) {
      setChoice('DISABLED');
      setConfirmDisableOpen(true);
      return;
    }

    setSaving(true);
    try {
      let availabilityOverride: AvailabilityOverride | null = null;
      let status: CellStatus | null = null;
      let pct: number | null = null;

      if (nextChoice === 'DISABLED') {
        availabilityOverride = 'DISABLED';
        status = null;
      } else if (nextChoice === 'EMPTY') {
        availabilityOverride = isDefaultOff ? 'ENABLED' : null;
        status = null;
      } else if (nextChoice === 'PERCENT') {
        availabilityOverride = isDefaultOff ? 'ENABLED' : null;
        if (nextPercentVal >= 100) {
          status = 'DONE';
          pct = null;
        } else if (nextPercentVal <= 0) {
          status = 'MISSED';
          pct = null;
        } else {
          status = 'PERCENT';
          pct = nextPercentVal;
        }
      } else {
        availabilityOverride = isDefaultOff ? 'ENABLED' : null;
        status = nextChoice;
      }

      const trimmedNote = note.trim();
      const nextNote = trimmedNote.length > 0 ? trimmedNote : null;
      const prevNote = existingLog?.note ?? null;
      const noteUpdatedAt =
        nextNote !== prevNote
          ? new Date().toISOString()
          : (existingLog?.note_updated_at ?? null);

      const qadaaDismissedAt =
        status === 'MISSED' && target.action.is_qadaa_eligible && nextDismissQadaa
          ? (existingLog?.qadaa_dismissed_at ?? new Date().toISOString())
          : null;

      await logCellTap({
        action: target.action,
        logDate: target.logDate,
        availability_override: availabilityOverride,
        status,
        percent_value: pct,
        qadaa_dismissed_at: qadaaDismissedAt,
        clientTargetVersionId: historicalTarget?.id ?? null,
        note: nextNote,
        note_updated_at: noteUpdatedAt,
      });

      onSaved(`تم حفظ تعديل ${target.action.title}`);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleSelectChip = (
    nextChoice: EditorChoice,
    nextPercentVal?: number,
  ) => {
    if (saving) return;
    handleSelectChoice(nextChoice);
    if (nextPercentVal !== undefined) {
      setPercentVal(nextPercentVal);
      setPercentInputText(String(nextPercentVal));
    } else if (nextChoice === 'DONE') {
      setPercentInputText('100');
    } else if (nextChoice === 'MISSED') {
      setPercentInputText('0');
    } else if (nextChoice !== 'PERCENT') {
      setPercentInputText('');
    }
    setConfirmDiscardOpen(false);
    if (nextChoice !== 'DISABLED') {
      setConfirmDisableOpen(false);
    }
  };

  const selectChoiceWithTab = (next: EditorChoice) => {
    handleSelectChip(next);
    if (next !== 'PERCENT') {
      setActiveStateTabChoice(next);
    }
  };

  const handleQuickCommitChip = (
    nextChoice: EditorChoice,
    nextPercentVal?: number,
  ) => {
    if (saving) return;
    handleSelectChip(nextChoice, nextPercentVal);
    void commitSave({ choice: nextChoice, percentVal: nextPercentVal });
  };

  const handleStateButtonKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const focusedChoice = stateChoices[idx];
      if (focusedChoice) {
        handleSelectChoice(focusedChoice);
        void commitSave({ choice: focusedChoice });
      } else {
        void commitSave();
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;

    const count = stateChoices.length;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowLeft') {
      nextIdx = Math.min(count - 1, idx + 1);
    } else if (e.key === 'ArrowRight') {
      nextIdx = Math.max(0, idx - 1);
    } else if (e.key === 'ArrowDown') {
      nextIdx = idx + 2 < count ? idx + 2 : idx;
    } else if (e.key === 'ArrowUp') {
      nextIdx = idx - 2 >= 0 ? idx - 2 : idx;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const nextChoice = stateChoices[nextIdx];
      if (nextChoice) {
        selectChoiceWithTab(nextChoice);
        stateButtonsRef.current[nextIdx]?.focus();
      }
    }
  };

  const pctChipValues = useMemo<readonly number[]>(
    () => [...PERCENT_STEPS, 100],
    [],
  );

  const handlePctChipKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const focusedVal = pctChipValues[idx];
      if (focusedVal !== undefined) {
        if (focusedVal >= 100) {
          handleSelectChip('DONE');
          void commitSave({ choice: 'DONE' });
        } else {
          handleSelectChip('PERCENT', focusedVal);
          void commitSave({ choice: 'PERCENT', percentVal: focusedVal });
        }
      } else {
        void commitSave();
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;

    const count = pctChipValues.length;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowLeft') {
      nextIdx = Math.min(count - 1, idx + 1);
    } else if (e.key === 'ArrowRight') {
      nextIdx = Math.max(0, idx - 1);
    } else if (e.key === 'ArrowDown') {
      nextIdx = idx + 5 < count ? idx + 5 : idx;
    } else if (e.key === 'ArrowUp') {
      nextIdx = idx - 5 >= 0 ? idx - 5 : idx;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const val = pctChipValues[nextIdx];
      if (val !== undefined) {
        if (val >= 100) {
          handleSelectChip('DONE');
        } else {
          handleSelectChip('PERCENT', val);
        }
        pctButtonsRef.current[nextIdx]?.focus();
      }
    }
  };

  const handleFieldEnter = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      void commitSave();
    }
  };

  const handlePercentInputTextChange = (raw: string) => {
    setPercentInputText(raw);
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parsed = Math.max(0, Math.min(100, Math.round(Number(trimmed))));
    if (!Number.isFinite(parsed)) return;
    if (parsed >= 100) {
      handleSelectChoice('DONE');
    } else if (parsed <= 0) {
      handleSelectChoice('MISSED');
    } else {
      handleSelectChoice('PERCENT');
      setPercentVal(parsed);
    }
  };

  const handlePercentInputBlur = () => {
    if (choice === 'PERCENT') {
      setPercentInputText(String(percentVal));
    } else if (choice === 'DONE') {
      setPercentInputText('100');
    } else if (choice === 'MISSED') {
      setPercentInputText('0');
    } else {
      setPercentInputText('');
    }
  };

  const handleRangeChange = (next: number) => {
    setPercentInputText(String(next));
    if (next >= 100) {
      handleSelectChoice('DONE');
    } else if (next <= 0) {
      handleSelectChoice('MISSED');
    } else {
      setPercentVal(next);
      handleSelectChoice('PERCENT');
    }
  };

  return (
    <>
      <div className="dialog-head">
        <h2 className="dialog-title" id="cell-editor-title">
          {target.action.title} ({formatArabicDateFull(target.logDate)})
        </h2>
        <Tooltip
          content="إغلاق النافذة"
          description="إغلاق المحرر (ينبّهك إذا كانت هناك تعديلات غير محفوظة)"
          shortcut="Esc"
        >
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            onClick={handleRequestClose}
          >
            <IconCross size="sm" />
          </button>
        </Tooltip>
      </div>

      <div className="dialog-body">
        {historicalTarget && (
          <div className="panel-meta nums">
            الهدف الفعال لهذا اليوم:{' '}
            <strong>{historicalTarget.target_label}</strong>
          </div>
        )}

        <CellEditorStateGrid
          isQadaaEligible={target.action.is_qadaa_eligible}
          isDefaultOff={isDefaultOff}
          choice={choice}
          activeStateTabChoice={activeStateTabChoice}
          dismissQadaa={dismissQadaa}
          saving={saving}
          assignStateButtonRef={assignStateButtonRef}
          onSelectChip={handleSelectChip}
          onQuickCommitChip={handleQuickCommitChip}
          onStateButtonKeyDown={handleStateButtonKeyDown}
          onDismissQadaaChange={(checked) => {
            setDismissQadaa(checked);
            setConfirmDiscardOpen(false);
          }}
          onFieldEnter={handleFieldEnter}
        />

        {target.action.supports_percentage && (
          <CellEditorPercentageSection
            choice={choice}
            percentVal={percentVal}
            percentInputText={percentInputText}
            activePctTabIndex={activePctTabIndex}
            initialChoice={initialState.choice}
            initialPercentVal={initialState.percentVal}
            saving={saving}
            initialFocusRef={initialFocusRef}
            pctSliderRef={pctSliderRef}
            pctButtonsRef={pctButtonsRef}
            onPercentInputTextChange={handlePercentInputTextChange}
            onPercentInputBlur={handlePercentInputBlur}
            onRangeChange={handleRangeChange}
            onSelectChip={handleSelectChip}
            onQuickCommitChip={handleQuickCommitChip}
            onPctChipKeyDown={handlePctChipKeyDown}
            onFieldEnter={handleFieldEnter}
          />
        )}

        <CellEditorNoteAndBanners
          note={note}
          noteTextareaRef={noteTextareaRef}
          confirmDisableOpen={confirmDisableOpen}
          confirmDiscardOpen={confirmDiscardOpen}
          saving={saving}
          onNoteChange={(val) => {
            setNote(val);
            setConfirmDiscardOpen(false);
          }}
          onConfirmDisable={() => {
            void commitSave({ choice: 'DISABLED', confirmedDisable: true });
          }}
          onCancelDisable={() => setConfirmDisableOpen(false)}
          onSave={() => {
            void commitSave();
          }}
          onDiscardAndClose={onClose}
          onContinueEditing={() => setConfirmDiscardOpen(false)}
        />
      </div>

      <div className="dialog-foot">
        <button
          type="button"
          className="btn"
          onClick={handleRequestClose}
          disabled={saving}
        >
          {AR_STRINGS.week.cancel}
        </button>
        <button
          type="button"
          className="btn btn-live"
          data-testid="cell-editor-save"
          onClick={() => {
            void commitSave();
          }}
          disabled={saving}
        >
          {AR_STRINGS.week.saveChanges}
        </button>
      </div>
    </>
  );
}
