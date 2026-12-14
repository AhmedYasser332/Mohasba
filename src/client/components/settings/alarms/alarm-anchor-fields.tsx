'use client';

import React from 'react';
import type {
  AlarmAnchorType,
  AlarmPeriodEdge,
  AlarmPrayerAnchor,
  Period,
} from '@/domain';
import { ALARM_PRAYER_ANCHOR_OPTIONS } from './alarms-ui-constants';

interface AlarmAnchorFieldsProps {
  anchorType: AlarmAnchorType;
  prayerAnchor: AlarmPrayerAnchor;
  periodId: string;
  periodEdge: AlarmPeriodEdge;
  offsetStr: string;
  fixedHhmm: string;
  timeBoundPeriods: readonly Period[];
  archivedSelectedPeriod?: Period | null;
  onAnchorTypeChange: (next: AlarmAnchorType) => void;
  onPrayerAnchorChange: (next: AlarmPrayerAnchor) => void;
  onPeriodIdChange: (next: string) => void;
  onPeriodEdgeChange: (next: AlarmPeriodEdge) => void;
  onOffsetStrChange: (next: string) => void;
  onOffsetBlur: () => void;
  onFixedHhmmChange: (next: string) => void;
}

export function AlarmAnchorFields({
  anchorType,
  prayerAnchor,
  periodId,
  periodEdge,
  offsetStr,
  fixedHhmm,
  timeBoundPeriods,
  archivedSelectedPeriod,
  onAnchorTypeChange,
  onPrayerAnchorChange,
  onPeriodIdChange,
  onPeriodEdgeChange,
  onOffsetStrChange,
  onOffsetBlur,
  onFixedHhmmChange,
}: AlarmAnchorFieldsProps) {
  return (
    <>
      <div className="flex flex-col gap-1.5 text-xs">
        <span className="text-[var(--ink-secondary)]">موعد المنبه</span>
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              { value: 'prayer', label: 'مرتبط بصلاة' },
              { value: 'period', label: 'مرتبط بفترة' },
              { value: 'fixed_time', label: 'وقت ثابت' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={anchorType === opt.value}
              data-testid={`alarm-anchor-${opt.value}`}
              className={`btn btn-sm min-h-[44px] ${anchorType === opt.value ? 'btn-primary' : ''}`}
              onClick={() => onAnchorTypeChange(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {anchorType === 'prayer' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 items-end gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">الصلاة</span>
            <select
              value={prayerAnchor}
              data-testid="alarm-prayer-select"
              className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              onChange={(e) =>
                onPrayerAnchorChange(e.target.value as AlarmPrayerAnchor)
              }
            >
              {ALARM_PRAYER_ANCHOR_OPTIONS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">
              الإزاحة بالدقائق (سالب = قبل، موجب = بعد)
            </span>
            <input
              type="number"
              min={-360}
              max={360}
              value={offsetStr}
              data-testid="alarm-offset-input"
              className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] nums"
              dir="ltr"
              onChange={(e) => onOffsetStrChange(e.target.value)}
              onBlur={onOffsetBlur}
            />
          </label>
        </div>
      )}

      {anchorType === 'period' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">الفترة</span>
            <select
              value={periodId}
              data-testid="alarm-period-select"
              className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              onChange={(e) => onPeriodIdChange(e.target.value)}
            >
              {archivedSelectedPeriod && (
                <option value={archivedSelectedPeriod.id}>
                  {archivedSelectedPeriod.title} (فترة مؤرشفة)
                </option>
              )}
              {timeBoundPeriods.length === 0 && !archivedSelectedPeriod ? (
                <option value="">لا توجد فترات موقوتة</option>
              ) : (
                timeBoundPeriods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))
              )}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">عند</span>
            <select
              value={periodEdge}
              className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)]"
              onChange={(e) =>
                onPeriodEdgeChange(e.target.value as AlarmPeriodEdge)
              }
            >
              <option value="start">بداية الفترة</option>
              <option value="end">نهاية الفترة</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span className="text-[var(--ink-secondary)]">الإزاحة (دقيقة)</span>
            <input
              type="number"
              min={-360}
              max={360}
              value={offsetStr}
              className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] nums"
              dir="ltr"
              onChange={(e) => onOffsetStrChange(e.target.value)}
              onBlur={onOffsetBlur}
            />
          </label>
        </div>
      )}

      {anchorType === 'fixed_time' && (
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-[var(--ink-secondary)]">الساعة</span>
          <input
            type="time"
            required
            value={fixedHhmm}
            data-testid="alarm-fixed-time-input"
            className="min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] nums"
            dir="ltr"
            onChange={(e) => onFixedHhmmChange(e.target.value)}
          />
        </label>
      )}
    </>
  );
}
