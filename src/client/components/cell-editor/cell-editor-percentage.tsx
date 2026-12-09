'use client';

import React from 'react';
import { PERCENT_STEPS, type EditorChoice } from './cell-editor-types';

interface CellEditorPercentageSectionProps {
  choice: EditorChoice;
  percentVal: number;
  percentInputText: string;
  activePctTabIndex: number;
  initialChoice: EditorChoice;
  initialPercentVal: number;
  saving: boolean;
  initialFocusRef: React.MutableRefObject<HTMLElement | null>;
  pctSliderRef: React.MutableRefObject<HTMLInputElement | null>;
  pctButtonsRef: React.MutableRefObject<Array<HTMLButtonElement | null>>;
  onPercentInputTextChange: (raw: string) => void;
  onPercentInputBlur: () => void;
  onRangeChange: (nextVal: number) => void;
  onSelectChip: (nextChoice: EditorChoice, nextPercentVal?: number) => void;
  onQuickCommitChip: (nextChoice: EditorChoice, nextPercentVal?: number) => void;
  onPctChipKeyDown: (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => void;
  onFieldEnter: (e: React.KeyboardEvent<HTMLElement>) => void;
}

export function CellEditorPercentageSection({
  choice,
  percentVal,
  percentInputText,
  activePctTabIndex,
  initialChoice,
  initialPercentVal,
  saving,
  initialFocusRef,
  pctSliderRef,
  pctButtonsRef,
  onPercentInputTextChange,
  onPercentInputBlur,
  onRangeChange,
  onSelectChip,
  onQuickCommitChip,
  onPctChipKeyDown,
  onFieldEnter,
}: CellEditorPercentageSectionProps) {
  return (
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
            onChange={(e) => onPercentInputTextChange(e.target.value)}
            onBlur={onPercentInputBlur}
            onKeyDown={onFieldEnter}
          />
          <strong className="nums">%</strong>
        </div>
      </div>

      <input
        ref={(el) => {
          pctSliderRef.current = el;
          if (
            initialChoice === 'PERCENT' &&
            (PERCENT_STEPS as readonly number[]).indexOf(initialPercentVal) < 0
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
        onChange={(e) => onRangeChange(Number(e.target.value))}
        onKeyDown={onFieldEnter}
        style={{ accentColor: 'var(--accent-live)' }}
      />

      <div className="pct-steps-grid">
        {PERCENT_STEPS.map((step, stepIdx) => {
          const isSelected = choice === 'PERCENT' && percentVal === step;
          return (
            <button
              key={step}
              ref={(el) => {
                pctButtonsRef.current[stepIdx] = el;
                if (initialChoice === 'PERCENT' && initialPercentVal === step) {
                  initialFocusRef.current = el;
                }
              }}
              type="button"
              tabIndex={activePctTabIndex === stepIdx ? 0 : -1}
              className={`pct-chip nums ${isSelected ? 'selected-pct' : ''}`}
              aria-pressed={isSelected}
              disabled={saving}
              onClick={() => onSelectChip('PERCENT', step)}
              onDoubleClick={() => onQuickCommitChip('PERCENT', step)}
              onKeyDown={(e) => onPctChipKeyDown(e, stepIdx)}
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
          tabIndex={activePctTabIndex === PERCENT_STEPS.length ? 0 : -1}
          className={`pct-chip nums ${choice === 'DONE' ? 'selected-done' : ''}`}
          aria-pressed={choice === 'DONE'}
          disabled={saving}
          onClick={() => onSelectChip('DONE')}
          onDoubleClick={() => onQuickCommitChip('DONE')}
          onKeyDown={(e) => onPctChipKeyDown(e, PERCENT_STEPS.length)}
        >
          100%
        </button>
      </div>
    </div>
  );
}
