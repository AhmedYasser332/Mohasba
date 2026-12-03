'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  getIsoDayOfWeek,
  makeCellKey,
  resolveActiveTargetVersion,
  resolveCellAvailability,
  type Action,
  type AvailabilityOverride,
  type CellStatus,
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
  existingLog: LocalDailyLog | undefined;
  historicalTarget: TargetVersion | null;
  initialFocusRef: React.MutableRefObject<HTMLElement | null>;
  requestCloseRef: React.MutableRefObject<() => void>;
  onClose: () => void;
  onSaved: (message: string) => void;
}

function CellEditorContent({
  target,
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
    return target.action.default_disabled_days.includes(dow);
  }, [target]);

  const initialChoice = useMemo<EditorChoice>(() => {
    const availability = resolveCellAvailability(
      target.action,
      existingLog,
      target.logDate,
    );
    if (!availability.isEnabled) return 'DISABLED';
    if (existingLog?.status) return existingLog.status;
    return 'EMPTY';
  }, [existingLog, target]);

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
    handleSelectChoice(next);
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

  const handleQuickCommitChip = (
    nextChoice: EditorChoice,
    nextPercentVal?: number,
  ) => {
    if (saving) return;
    setChoice(nextChoice);
    if (nextPercentVal !== undefined) {
      setPercentVal(nextPercentVal);
    }
    setConfirmDiscardOpen(false);
    if (nextChoice !== 'DISABLED') {
      setConfirmDisableOpen(false);
    }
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
          handleSelectChoice('DONE');
          void commitSave({ choice: 'DONE' });
        } else {
          setPercentVal(focusedVal);
          handleSelectChoice('PERCENT');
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
          handleSelectChoice('DONE');
        } else {
          setPercentVal(val);
          handleSelectChoice('PERCENT');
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
          <Tooltip
            content={AR_STRINGS.statuses.DONE}
            description="تسجيل إنجاز العمل بالكامل في وقته"
            shortcut="1"
          >
            <button
              ref={assignStateButtonRef(0, 'DONE')}
              type="button"
              tabIndex={activeStateTabChoice === 'DONE' ? 0 : -1}
              className={`btn ${choice === 'DONE' ? 'btn-live' : ''}`}
              aria-pressed={choice === 'DONE'}
              disabled={saving}
              onClick={() => handleQuickCommitChip('DONE')}
              onKeyDown={(e) => handleStateButtonKeyDown(e, 0)}
            >
              <IconCheck size="sm" />
              <span>{AR_STRINGS.statuses.DONE}</span>
            </button>
          </Tooltip>

          <Tooltip
            content={AR_STRINGS.statuses.MISSED}
            description="تسجيل فوات العمل (يدخل في القضاء إن كان قابلاً للقضاء)"
            shortcut="2"
          >
            <button
              ref={assignStateButtonRef(1, 'MISSED')}
              type="button"
              tabIndex={activeStateTabChoice === 'MISSED' ? 0 : -1}
              className={`btn ${choice === 'MISSED' ? 'btn-danger' : ''}`}
              aria-pressed={choice === 'MISSED'}
              disabled={saving}
              onClick={() => handleQuickCommitChip('MISSED')}
              onKeyDown={(e) => handleStateButtonKeyDown(e, 1)}
            >
              <IconCross size="sm" />
              <span>{AR_STRINGS.statuses.MISSED}</span>
            </button>
          </Tooltip>

          {target.action.is_qadaa_eligible && (
            <Tooltip
              content={AR_STRINGS.statuses.QADAA_DONE}
              description="تسجيل قضاء العمل بعد فوات وقته الأصلي"
              shortcut="3"
            >
              <button
                ref={assignStateButtonRef(2, 'QADAA_DONE')}
                type="button"
                tabIndex={activeStateTabChoice === 'QADAA_DONE' ? 0 : -1}
                className={`btn ${choice === 'QADAA_DONE' ? 'btn-live' : ''}`}
                aria-pressed={choice === 'QADAA_DONE'}
                disabled={saving}
                onClick={() => handleQuickCommitChip('QADAA_DONE')}
                onKeyDown={(e) => handleStateButtonKeyDown(e, 2)}
              >
                <IconQadaa size="sm" />
                <span>{AR_STRINGS.statuses.QADAA_DONE}</span>
              </button>
            </Tooltip>
          )}

          <Tooltip
            content="معذور / تعطيل اليوم"
            description="استبعاد هذا اليوم من المحاسبة والإحصائيات لعذر شرعي أو طارئ"
            shortcut="X"
          >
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
              onClick={() => handleQuickCommitChip('DISABLED')}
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
          </Tooltip>

          <Tooltip
            content={
              isDefaultOff ? 'تفعيل هذا اليوم (فارغ)' : 'مسح الحالة (فارغ)'
            }
            description={
              isDefaultOff
                ? 'تفعيل العمل في يوم معطّل افتراضياً دون تسجيل حالة بعد'
                : 'مسح الحالة المسجلة وإرجاع الخانة فارغة'
            }
            shortcut="0"
          >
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
              onClick={() => handleQuickCommitChip('EMPTY')}
              onKeyDown={(e) =>
                handleStateButtonKeyDown(
                  e,
                  target.action.is_qadaa_eligible ? 4 : 3,
                )
              }
            >
              <span>
                {isDefaultOff
                  ? 'تفعيل هذا اليوم (فارغ)'
                  : 'مسح الحالة (فارغ)'}
              </span>
            </button>
          </Tooltip>
        </div>

        {choice === 'MISSED' && target.action.is_qadaa_eligible && (
          <Tooltip
            content="تجاوز القضاء هذه المرة"
            description="يبقى محسوباً فائتاً في الجدول والتحليلات ولا يظهر في قائمة القضاء"
          >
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
          </Tooltip>
        )}

        {target.action.supports_percentage && (
          <div className="flex flex-col gap-2 pt-1">
            <div className="flex items-center justify-between gap-2">
              <span>تحديد نسبة مئوية (خطوات 10%)</span>
              <strong className="nums">
                {choice === 'PERCENT'
                  ? `${percentVal}%`
                  : choice === 'DONE'
                    ? '100%'
                    : choice === 'MISSED'
                      ? '0%'
                      : 'غير محدد'}
              </strong>
            </div>

            <Tooltip
              content="شريط تحديد النسبة"
              description="اسحب لاختيار نسبة إنجاز مئوية من 0% إلى 100% بخطوات 10%"
            >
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
                step={10}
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
            </Tooltip>

            <div className="pct-steps-grid">
              {PERCENT_STEPS.map((step, stepIdx) => {
                const isSelected =
                  choice === 'PERCENT' && percentVal === step;
                return (
                  <Tooltip
                    key={step}
                    content={`تسجيل ${step}%`}
                    description={`حفظ نسبة إنجاز ${step}% من الهدف اليومي`}
                    shortcut="Enter"
                  >
                    <button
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
                      onClick={() => handleQuickCommitChip('PERCENT', step)}
                      onKeyDown={(e) => handlePctChipKeyDown(e, stepIdx)}
                    >
                      {step}%
                    </button>
                  </Tooltip>
                );
              })}
              <Tooltip
                content="إكمال 100% (تم)"
                description="تسجيل إنجاز العمل بالكامل لهذه الخانة"
                shortcut="Enter"
              >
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
                  onClick={() => handleQuickCommitChip('DONE')}
                  onKeyDown={(e) =>
                    handlePctChipKeyDown(e, PERCENT_STEPS.length)
                  }
                >
                  100%
                </button>
              </Tooltip>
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
              <Tooltip
                content="تأكيد تعطيل اليوم"
                description="مسح الحالة السابقة وتعطيل هذا اليوم"
              >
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
              </Tooltip>
              <Tooltip
                content="تراجع عن التعطيل"
                description="الرجوع دون تعطيل الخانة"
              >
                <button
                  type="button"
                  className="btn"
                  onClick={() => setConfirmDisableOpen(false)}
                >
                  تراجع عن التعطيل
                </button>
              </Tooltip>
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
              <Tooltip
                content="حفظ وإغلاق"
                description="حفظ التغييرات الحالية وإغلاق المحرر"
              >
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
              </Tooltip>
              <Tooltip
                content="تجاهل التغييرات"
                description="إغلاق المحرر دون حفظ التعديلات"
              >
                <button
                  type="button"
                  className="btn btn-danger"
                  data-testid="cell-editor-discard"
                  disabled={saving}
                  onClick={onClose}
                >
                  تجاهل التغييرات
                </button>
              </Tooltip>
              <Tooltip
                content="متابعة التعديل"
                description="البقاء في المحرر لاستكمال التعديل"
              >
                <button
                  type="button"
                  className="btn"
                  data-testid="cell-editor-continue"
                  disabled={saving}
                  onClick={() => setConfirmDiscardOpen(false)}
                >
                  متابعة التعديل
                </button>
              </Tooltip>
            </div>
          </div>
        )}
      </div>

      <div className="dialog-foot">
        <Tooltip
          content="إلغاء وإغلاق"
          description="إلغاء التعديلات والعودة للشاشة السابقة"
          shortcut="Esc"
        >
          <button
            type="button"
            className="btn"
            onClick={handleRequestClose}
            disabled={saving}
          >
            {AR_STRINGS.week.cancel}
          </button>
        </Tooltip>
        <Tooltip
          content="حفظ التغييرات"
          description="اعتماد الحالة والنسبة والملاحظة في السجل"
          shortcut="Enter"
        >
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
        </Tooltip>
      </div>
    </>
  );
}

export function CellEditorDialog({
  target,
  onClose,
  onSaved,
}: CellEditorDialogProps) {
  const { logsByKey, targetVersions } = useMohasba();
  const requestCloseRef = useRef<() => void>(onClose);
  const initialFocusRef = useRef<HTMLElement | null>(null);

  const existingLog: LocalDailyLog | undefined = useMemo(() => {
    if (!target) return undefined;
    return logsByKey.get(makeCellKey(target.action.id, target.logDate));
  }, [logsByKey, target]);

  const historicalTarget: TargetVersion | null = useMemo(() => {
    if (!target) return null;
    if (existingLog?.target_version_id) {
      const exact = targetVersions.find(
        (v) =>
          v.id === existingLog.target_version_id &&
          v.action_id === target.action.id,
      );
      if (exact) return exact;
    }
    return resolveActiveTargetVersion(
      targetVersions,
      target.action.id,
      target.logDate,
    );
  }, [existingLog, target, targetVersions]);

  useEffect(() => {
    if (!target) {
      requestCloseRef.current = onClose;
    }
  }, [onClose, target]);

  return (
    <AppDialog
      open={Boolean(target)}
      initialFocusRef={initialFocusRef}
      onRequestClose={() => requestCloseRef.current()}
      onNativeClose={onClose}
      className="app-dialog"
      aria-labelledby="cell-editor-title"
    >
      {target && (
        <CellEditorContent
          key={`${target.action.id}::${target.logDate}`}
          target={target}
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
