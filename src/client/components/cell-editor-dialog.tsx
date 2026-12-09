'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  getIsoDayOfWeek,
  makeCellKey,
  resolveActiveTargetVersion,
  resolveCellAvailability,
  resolveDisabledDaysForDate,
  type Action,
  type AvailabilityOverride,
  type CellStatus,
  type Period,
  type TargetVersion,
} from '@/domain';
import type { LocalDailyLog } from '../db/idb';
import { useMohasba } from '../store/mohasba-provider';
import { formatArabicDateFull } from './cell-display';
import { AppDialog } from './app-dialog';
import { IconCheck, IconCross, IconDash, IconQadaa } from './icons';
import { Tooltip } from './tooltip';

export interface CellEditorTarget {
  action: Action;
  logDate: string;
}

interface CellEditorDialogProps {
  target: CellEditorTarget | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

type EditorChoice =
  | 'DONE'
  | 'MISSED'
  | 'QADAA_DONE'
  | 'PERCENT'
  | 'DISABLED'
  | 'EMPTY';

const PERCENT_STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90] as const;

interface CellEditorContentProps {
  target: CellEditorTarget;
  parentPeriod: Period | null;
  existingLog: LocalDailyLog | undefined;
  historicalTarget: TargetVersion | null;
  initialFocusRef: React.MutableRefObject<HTMLElement | null>;
  requestCloseRef: React.MutableRefObject<() => void>;
  onClose: () => void;
  onSaved: (message: string) => void;
}

function CellEditorContent({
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

  const selectChoiceWithTab = (next: EditorChoice) => {
    handleSelectChip(next);
    if (next !== 'PERCENT') {
      setActiveStateTabChoice(next);
    }
  };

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

        <div className="state-grid" role="group" aria-label="حالة الخلية">
          <button
            ref={assignStateButtonRef(0, 'DONE')}
            type="button"
            tabIndex={activeStateTabChoice === 'DONE' ? 0 : -1}
            className={`btn ${choice === 'DONE' ? 'btn-live' : ''}`}
            aria-pressed={choice === 'DONE'}
            disabled={saving}
            onClick={() => handleSelectChip('DONE')}
            onDoubleClick={() => handleQuickCommitChip('DONE')}
            onKeyDown={(e) => handleStateButtonKeyDown(e, 0)}
          >
            <IconCheck size="sm" />
            <span>{AR_STRINGS.statuses.DONE}</span>
          </button>

          <button
            ref={assignStateButtonRef(1, 'MISSED')}
            type="button"
            tabIndex={activeStateTabChoice === 'MISSED' ? 0 : -1}
            className={`btn ${choice === 'MISSED' ? 'btn-danger' : ''}`}
            aria-pressed={choice === 'MISSED'}
            disabled={saving}
            onClick={() => handleSelectChip('MISSED')}
            onDoubleClick={() => handleQuickCommitChip('MISSED')}
            onKeyDown={(e) => handleStateButtonKeyDown(e, 1)}
          >
            <IconCross size="sm" />
            <span>{AR_STRINGS.statuses.MISSED}</span>
          </button>

          {target.action.is_qadaa_eligible && (
            <button
              ref={assignStateButtonRef(2, 'QADAA_DONE')}
              type="button"
              tabIndex={activeStateTabChoice === 'QADAA_DONE' ? 0 : -1}
              className={`btn ${choice === 'QADAA_DONE' ? 'btn-live' : ''}`}
              aria-pressed={choice === 'QADAA_DONE'}
              disabled={saving}
              onClick={() => handleSelectChip('QADAA_DONE')}
              onDoubleClick={() => handleQuickCommitChip('QADAA_DONE')}
              onKeyDown={(e) => handleStateButtonKeyDown(e, 2)}
            >
              <IconQadaa size="sm" />
              <span>{AR_STRINGS.statuses.QADAA_DONE}</span>
            </button>
          )}

          <button
            ref={assignStateButtonRef(
              target.action.is_qadaa_eligible ? 3 : 2,
              'DISABLED',
            )}
            type="button"
            tabIndex={activeStateTabChoice === 'DISABLED' ? 0 : -1}
            className={`btn ${choice === 'DISABLED' ? 'btn-primary' : ''}`}
            aria-pressed={choice === 'DISABLED'}
            disabled={saving}
            onClick={() => handleSelectChip('DISABLED')}
            onDoubleClick={() => handleQuickCommitChip('DISABLED')}
            onKeyDown={(e) =>
              handleStateButtonKeyDown(
                e,
                target.action.is_qadaa_eligible ? 3 : 2,
              )
            }
          >
            <IconDash size="sm" />
            <span>معذور / تعطيل اليوم</span>
          </button>

          <button
            ref={assignStateButtonRef(
              target.action.is_qadaa_eligible ? 4 : 3,
              'EMPTY',
            )}
            type="button"
            tabIndex={activeStateTabChoice === 'EMPTY' ? 0 : -1}
            className={`btn ${choice === 'EMPTY' ? 'btn-primary' : ''}`}
            aria-pressed={choice === 'EMPTY'}
            disabled={saving}
            onClick={() => handleSelectChip('EMPTY')}
            onDoubleClick={() => handleQuickCommitChip('EMPTY')}
            onKeyDown={(e) =>
              handleStateButtonKeyDown(
                e,
                target.action.is_qadaa_eligible ? 4 : 3,
              )
            }
          >
            <span>
              {isDefaultOff ? 'تفعيل هذا اليوم (فارغ)' : 'مسح الحالة (فارغ)'}
            </span>
          </button>
        </div>

        <p className="panel-meta m-0 text-xs">
          «معذور» يستبعد اليوم من الإحصائيات دون فوات، و«مسح» يعيد الخلية فارغة
          {target.action.is_qadaa_eligible
            ? '، و«فات» يضيف العمل لقائمة القضاء.'
            : '.'}
        </p>

        {choice === 'MISSED' && target.action.is_qadaa_eligible && (
          <label
            className="pref-toggle-card"
            data-testid="cell-editor-dismiss-qadaa-wrap"
          >
            <input
              type="checkbox"
              data-testid="cell-editor-dismiss-qadaa"
              checked={dismissQadaa}
              disabled={saving}
              onChange={(e) => {
                setDismissQadaa(e.target.checked);
                setConfirmDiscardOpen(false);
              }}
              onKeyDown={handleFieldEnter}
            />
            <span className="pref-toggle-text">
              <span className="pref-heading">
                تجاوز القضاء هذه المرة (فائت بدون قضاء)
              </span>
              <span className="pref-helper">
                يبقى محسوباً فائتاً في الجدول والتحليلات، ولا يظهر في قائمة
                القضاء.
              </span>
            </span>
          </label>
        )}

        {target.action.supports_percentage && (
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span>تحديد نسبة مئوية (خطوات 5% أو قيمة مخصصة)</span>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  aria-label="إدخال نسبة مئوية مخصصة"
                  className="field-input nums"
                  dir="ltr"
                  style={{ width: 68, textAlign: 'center', paddingBlock: 4 }}
                  value={percentInputText}
                  placeholder="%"
                  onChange={(e) => {
                    const raw = e.target.value;
                    setPercentInputText(raw);
                    const trimmed = raw.trim();
                    if (!trimmed) return;
                    const parsed = Math.max(
                      0,
                      Math.min(100, Math.round(Number(trimmed))),
                    );
                    if (!Number.isFinite(parsed)) return;
                    if (parsed >= 100) {
                      handleSelectChoice('DONE');
                    } else if (parsed <= 0) {
                      handleSelectChoice('MISSED');
                    } else {
                      handleSelectChoice('PERCENT');
                      setPercentVal(parsed);
                    }
                  }}
                  onBlur={() => {
                    if (choice === 'PERCENT') {
                      setPercentInputText(String(percentVal));
                    } else if (choice === 'DONE') {
                      setPercentInputText('100');
                    } else if (choice === 'MISSED') {
                      setPercentInputText('0');
                    } else {
                      setPercentInputText('');
                    }
                  }}
                  onKeyDown={handleFieldEnter}
                />
                <strong className="nums">%</strong>
              </div>
            </div>

            <input
              ref={(el) => {
                pctSliderRef.current = el;
                if (
                  initialState.choice === 'PERCENT' &&
                  target.action.supports_percentage &&
                  (PERCENT_STEPS as readonly number[]).indexOf(
                    initialState.percentVal,
                  ) < 0
                ) {
                  initialFocusRef.current = el;
                }
              }}
              type="range"
              min={0}
              max={100}
              step={5}
              aria-label="نسبة الإنجاز"
              value={
                choice === 'DONE'
                  ? 100
                  : choice === 'MISSED'
                    ? 0
                    : choice === 'PERCENT'
                      ? percentVal
                      : 50
              }
              onChange={(e) => {
                const next = Number(e.target.value);
                setPercentInputText(String(next));
                if (next >= 100) {
                  handleSelectChoice('DONE');
                } else if (next <= 0) {
                  handleSelectChoice('MISSED');
                } else {
                  setPercentVal(next);
                  handleSelectChoice('PERCENT');
                }
              }}
              onKeyDown={handleFieldEnter}
              style={{ accentColor: 'var(--accent-live)' }}
            />

            <div className="pct-steps-grid">
              {PERCENT_STEPS.map((step, stepIdx) => {
                const isSelected =
                  choice === 'PERCENT' && percentVal === step;
                return (
                  <button
                    key={step}
                    ref={(el) => {
                      pctButtonsRef.current[stepIdx] = el;
                      if (
                        initialState.choice === 'PERCENT' &&
                        target.action.supports_percentage &&
                        initialState.percentVal === step
                      ) {
                        initialFocusRef.current = el;
                      }
                    }}
                    type="button"
                    tabIndex={activePctTabIndex === stepIdx ? 0 : -1}
                    className={`pct-chip nums ${isSelected ? 'selected-pct' : ''}`}
                    aria-pressed={isSelected}
                    disabled={saving}
                    onClick={() => handleSelectChip('PERCENT', step)}
                    onDoubleClick={() => handleQuickCommitChip('PERCENT', step)}
                    onKeyDown={(e) => handlePctChipKeyDown(e, stepIdx)}
                  >
                    {step}%
                  </button>
                );
              })}
              <button
                ref={(el) => {
                  pctButtonsRef.current[PERCENT_STEPS.length] = el;
                }}
                type="button"
                tabIndex={
                  activePctTabIndex === PERCENT_STEPS.length ? 0 : -1
                }
                className={`pct-chip nums ${choice === 'DONE' ? 'selected-done' : ''}`}
                aria-pressed={choice === 'DONE'}
                disabled={saving}
                onClick={() => handleSelectChip('DONE')}
                onDoubleClick={() => handleQuickCommitChip('DONE')}
                onKeyDown={(e) =>
                  handlePctChipKeyDown(e, PERCENT_STEPS.length)
                }
              >
                100%
              </button>
            </div>
          </div>
        )}

        {confirmDisableOpen && (
          <div className="confirm-banner" role="alert">
            <span>
              هذا اليوم مسجّل بالفعل. تعطيل اليوم سيمسح الحالة المسجلة
              ويستبعد الخلية من الإحصائيات.
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void commitSave({
                    choice: 'DISABLED',
                    confirmedDisable: true,
                  });
                }}
                disabled={saving}
              >
                تأكيد التعطيل
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setConfirmDisableOpen(false)}
              >
                تراجع عن التعطيل
              </button>
            </div>
          </div>
        )}

        <label className="flex flex-col gap-1">
          <span>ملاحظة اختيارية</span>
          <textarea
            ref={noteTextareaRef}
            className="field-textarea"
            maxLength={2000}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              setConfirmDiscardOpen(false);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.altKey
              ) {
                e.preventDefault();
                e.stopPropagation();
                void commitSave();
              }
            }}
            placeholder={AR_STRINGS.street.notePlaceholder}
          />
        </label>

        {confirmDiscardOpen && (
          <div
            className="confirm-banner"
            data-testid="cell-editor-unsaved-banner"
            role="alert"
          >
            <span>لديك تعديلات غير محفوظة</span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-live"
                data-testid="cell-editor-save-and-close"
                disabled={saving}
                onClick={() => {
                  void commitSave();
                }}
              >
                حفظ وإغلاق
              </button>
              <button
                type="button"
                className="btn btn-danger"
                data-testid="cell-editor-discard"
                disabled={saving}
                onClick={onClose}
              >
                تجاهل التغييرات
              </button>
              <button
                type="button"
                className="btn"
                data-testid="cell-editor-continue"
                disabled={saving}
                onClick={() => setConfirmDiscardOpen(false)}
              >
                متابعة التعديل
              </button>
            </div>
          </div>
        )}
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

export function CellEditorDialog({
  target,
  onClose,
  onSaved,
}: CellEditorDialogProps) {
  const { actions, logsByKey, periods, targetVersions } = useMohasba();
  const requestCloseRef = useRef<() => void>(onClose);
  const initialFocusRef = useRef<HTMLElement | null>(null);

  const activeResolution = useMemo<{
    target: CellEditorTarget;
    parentPeriod: Period | null;
  } | null>(() => {
    if (!target) return null;
    const liveAction =
      actions.find((a) => a.id === target.action.id) ?? null;
    if (!liveAction) return null;
    const parentPeriod =
      periods.find((p) => p.id === liveAction.period_id) ?? null;
    const avail = resolveCellAvailability(
      liveAction,
      undefined,
      target.logDate,
      parentPeriod,
    );
    return avail.isActive
      ? { target: { action: liveAction, logDate: target.logDate }, parentPeriod }
      : null;
  }, [actions, periods, target]);
  const activeTarget = activeResolution?.target ?? null;
  const activeParentPeriod = activeResolution?.parentPeriod ?? null;

  useEffect(() => {
    if (target && !activeTarget) {
      onClose();
    }
  }, [activeTarget, onClose, target]);

  const existingLog: LocalDailyLog | undefined = useMemo(() => {
    if (!activeTarget) return undefined;
    return logsByKey.get(makeCellKey(activeTarget.action.id, activeTarget.logDate));
  }, [logsByKey, activeTarget]);

  const historicalTarget: TargetVersion | null = useMemo(() => {
    if (!activeTarget) return null;
    if (existingLog?.target_version_id) {
      const exact = targetVersions.find(
        (v) =>
          v.id === existingLog.target_version_id &&
          v.action_id === activeTarget.action.id,
      );
      if (exact) return exact;
    }
    return resolveActiveTargetVersion(
      targetVersions,
      activeTarget.action.id,
      activeTarget.logDate,
    );
  }, [existingLog, activeTarget, targetVersions]);

  useEffect(() => {
    if (!activeTarget) {
      requestCloseRef.current = onClose;
    }
  }, [onClose, activeTarget]);

  return (
    <AppDialog
      open={Boolean(activeTarget)}
      initialFocusRef={initialFocusRef}
      onRequestClose={() => requestCloseRef.current()}
      onNativeClose={onClose}
      className="app-dialog"
      aria-labelledby="cell-editor-title"
    >
      {activeTarget && (
        <CellEditorContent
          key={`${activeTarget.action.id}::${activeTarget.logDate}`}
          target={activeTarget}
          parentPeriod={activeParentPeriod}
          existingLog={existingLog}
          historicalTarget={historicalTarget}
          initialFocusRef={initialFocusRef}
          requestCloseRef={requestCloseRef}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </AppDialog>
  );
}
