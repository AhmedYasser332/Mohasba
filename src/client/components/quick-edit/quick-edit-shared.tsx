'use client';

import React from 'react';
import type { DisabledDaysScheduleEntry, Period } from '@/domain';
import { IconCheck } from '../icons';

export const WEEKDAY_OPTIONS: ReadonlyArray<{ day: number; label: string }> = [
  { day: 6, label: 'السبت' },
  { day: 0, label: 'الأحد' },
  { day: 1, label: 'الاثنين' },
  { day: 2, label: 'الثلاثاء' },
  { day: 3, label: 'الأربعاء' },
  { day: 4, label: 'الخميس' },
  { day: 5, label: 'الجمعة' },
];

const WEEKDAY_LABEL_BY_DAY = new Map<number, string>(
  WEEKDAY_OPTIONS.map((opt) => [opt.day, opt.label]),
);

export function areNumberArraysEqual(
  a: readonly number[],
  b: readonly number[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function areStringSetsEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  const sa = Array.from(new Set(a)).sort();
  const sb = Array.from(new Set(b)).sort();
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

export function formatDisabledDaysScheduleSummary(
  schedule: readonly DisabledDaysScheduleEntry[],
): string {
  return [...schedule]
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from))
    .map((entry) => {
      const dateLabel =
        entry.effective_from === '1970-01-01'
          ? 'من البداية'
          : `من ${entry.effective_from}`;
      const dayLabels =
        entry.disabled_days.length === 0
          ? 'بدون تعطيل'
          : entry.disabled_days
              .map((d) => WEEKDAY_LABEL_BY_DAY.get(d) ?? String(d))
              .join('، ');
      return `${dateLabel}: ${dayLabels}`;
    })
    .join(' · ');
}

export function MultiPeriodBindingField({
  timeBoundPeriods,
  selectedPeriodIds,
  onToggle,
  onClear,
  disabled = false,
}: {
  timeBoundPeriods: readonly Period[];
  selectedPeriodIds: readonly string[];
  onToggle: (periodId: string) => void;
  onClear: () => void;
  disabled?: boolean;
}) {
  const selectedSet = new Set(selectedPeriodIds);
  return (
    <div className="field-label multi-period-field">
      <div className="multi-period-header">
        <span>ربط بفترات صلاة (اختياري)</span>
        {selectedPeriodIds.length > 0 && (
          <button
            type="button"
            className="btn multi-period-clear-btn"
            data-testid="bound-periods-clear-btn"
            disabled={disabled}
            onClick={onClear}
          >
            بدون ربط
          </button>
        )}
      </div>
      <div
        className="multi-period-chips"
        role="group"
        aria-label="ربط بفترات صلاة (اختياري)"
      >
        {timeBoundPeriods.map((tp) => {
          const active = selectedSet.has(tp.id);
          return (
            <button
              key={tp.id}
              type="button"
              className={`btn multi-period-chip ${active ? 'btn-primary is-selected' : ''}`}
              aria-pressed={active}
              data-testid={`bound-period-chip-${tp.id}`}
              disabled={disabled}
              onClick={() => onToggle(tp.id)}
            >
              {active && <IconCheck size="sm" />}
              <span>{tp.title}</span>
            </button>
          );
        })}
      </div>
      <p className="field-help">
        عند اختيار فترة أو أكثر، ينتقل العمل تلقائياً عبر الفترات المحددة خلال اليوم في شاشة «الآن».
      </p>
    </div>
  );
}

export function DisabledDaysSchedulePanel({
  showEffectivePanel,
  effectiveFrom,
  onEffectiveFromChange,
  applyFromStart,
  onApplyFromStartChange,
  schedule,
  disabled = false,
}: {
  showEffectivePanel: boolean;
  effectiveFrom: string;
  onEffectiveFromChange: (date: string) => void;
  applyFromStart: boolean;
  onApplyFromStartChange: (checked: boolean) => void;
  schedule?: readonly DisabledDaysScheduleEntry[];
  disabled?: boolean;
}) {
  return (
    <>
      {showEffectivePanel && (
        <div className="disabled-days-panel">
          <div className="disabled-days-panel-row">
            <label className="field-label">
              <span>يسري تعديل التعطيل من تاريخ</span>
              <input
                type="date"
                className="field-input nums"
                data-testid="disabled-days-effective-from-input"
                required={!applyFromStart}
                disabled={disabled || applyFromStart}
                value={effectiveFrom}
                onChange={(e) => onEffectiveFromChange(e.target.value)}
              />
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                data-testid="disabled-days-from-start-checkbox"
                disabled={disabled}
                checked={applyFromStart}
                onChange={(e) => onApplyFromStartChange(e.target.checked)}
              />
              <span>تطبيق من بداية الاستخدام (أثر رجعي)</span>
            </label>
          </div>
        </div>
      )}
      {schedule && schedule.length > 0 && (
        <div
          className="disabled-days-schedule-summary nums"
          data-testid="disabled-days-schedule-summary"
        >
          <strong>جدول التعطيل:</strong>
          <span>{formatDisabledDaysScheduleSummary(schedule)}</span>
        </div>
      )}
    </>
  );
}
