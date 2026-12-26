'use client';

import React, { useState } from 'react';
import type { Action, ExportLayoutMode, Period } from '@/domain';

export interface SavedExportPreset {
  id: string;
  name: string;
  hiddenPeriodIds: string[];
  hiddenActionIds: string[];
  includeNotes: boolean;
  includeDailyTable: boolean;
  includeQadaa: boolean;
  includeUserName: boolean;
  layoutMode?: ExportLayoutMode;
  includeWeeklyReflection?: boolean;
}

interface ExportControlsPanelProps {
  fromIso: string;
  toIso: string;
  todayIslamicDate: string;
  activePresetTag: 'week' | '4w' | '30d' | 'custom';
  onApplyDatePreset: (preset: 'week' | '4w' | '30d') => void;
  onChangeFromIso: (val: string) => void;
  onChangeToIso: (val: string) => void;
  layoutMode: ExportLayoutMode;
  onChangeLayoutMode: (mode: ExportLayoutMode) => void;
  includeUserName: boolean;
  onToggleUserName: () => void;
  includeQadaa: boolean;
  onToggleQadaa: () => void;
  includeDailyTable: boolean;
  onToggleDailyTable: () => void;
  includeNotes: boolean;
  onToggleNotes: () => void;
  includeWeeklyReflection: boolean;
  onToggleWeeklyReflection: () => void;
  rangePeriods: readonly Period[];
  rangeActions: readonly Action[];
  hiddenPeriods: ReadonlySet<string>;
  hiddenActions: ReadonlySet<string>;
  onTogglePeriod: (periodId: string) => void;
  onToggleAction: (actionId: string) => void;
  onShowAll: () => void;
  onHideAll: () => void;
  presets: readonly SavedExportPreset[];
  presetNameDraft: string;
  onChangePresetNameDraft: (val: string) => void;
  onSavePreset: () => void;
  onApplyPreset: (preset: SavedExportPreset) => void;
  onDeletePreset: (id: string) => void;
  exportDisabled: boolean;
  printing: boolean;
  onPrintPdf: () => void;
  onExportCsv: () => void;
  statusMessage: string | null;
}

function SwitchRow({
  label,
  checked,
  onToggle,
  testId,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="export-switch-row"
      data-testid={testId}
      onClick={onToggle}
    >
      <span className="text-xs font-medium">{label}</span>
      <span className="export-switch-track" aria-hidden="true">
        <span className="export-switch-thumb" />
      </span>
    </button>
  );
}

export function ExportControlsPanel({
  fromIso,
  toIso,
  todayIslamicDate,
  activePresetTag,
  onApplyDatePreset,
  onChangeFromIso,
  onChangeToIso,
  layoutMode,
  onChangeLayoutMode,
  includeUserName,
  onToggleUserName,
  includeQadaa,
  onToggleQadaa,
  includeDailyTable,
  onToggleDailyTable,
  includeNotes,
  onToggleNotes,
  includeWeeklyReflection,
  onToggleWeeklyReflection,
  rangePeriods,
  rangeActions,
  hiddenPeriods,
  hiddenActions,
  onTogglePeriod,
  onToggleAction,
  onShowAll,
  onHideAll,
  presets,
  presetNameDraft,
  onChangePresetNameDraft,
  onSavePreset,
  onApplyPreset,
  onDeletePreset,
  exportDisabled,
  printing,
  onPrintPdf,
  onExportCsv,
  statusMessage,
}: ExportControlsPanelProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const hiddenCount =
    rangeActions.filter(
      (a) => hiddenPeriods.has(a.period_id) || hiddenActions.has(a.id),
    ).length;

  return (
    <div className="flex flex-col gap-3">
      {/* 1. Primary Export Actions */}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn btn-live min-h-[44px] flex-1"
          data-testid="export-print-pdf-btn"
          disabled={exportDisabled || printing}
          onClick={onPrintPdf}
        >
          {printing ? 'جاري فتح الطباعة...' : 'طباعة / حفظ PDF'}
        </button>
        <button
          type="button"
          className="btn min-h-[44px] flex-1"
          data-testid="export-csv-btn"
          disabled={exportDisabled}
          onClick={onExportCsv}
        >
          تصدير CSV
        </button>
      </div>

      {statusMessage && (
        <div className="text-xs text-[var(--accent-live)] font-medium">
          {statusMessage}
        </div>
      )}

      {/* 2. Quick Date Presets */}
      <div className="flex flex-col gap-2 p-3 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
        <span className="text-xs font-bold">الفترة الزمنية</span>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className={`btn btn-sm min-h-[38px] ${activePresetTag === 'week' ? 'btn-live' : ''}`}
            data-testid="export-preset-week"
            onClick={() => onApplyDatePreset('week')}
          >
            الأسبوع الحالي
          </button>
          <button
            type="button"
            className={`btn btn-sm min-h-[38px] ${activePresetTag === '4w' ? 'btn-live' : ''}`}
            data-testid="export-preset-4w"
            onClick={() => onApplyDatePreset('4w')}
          >
            آخر 4 أسابيع
          </button>
          <button
            type="button"
            className={`btn btn-sm min-h-[38px] ${activePresetTag === '30d' ? 'btn-live' : ''}`}
            data-testid="export-preset-30d"
            onClick={() => onApplyDatePreset('30d')}
          >
            آخر 30 يوماً
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="field-label">
            <span>من تاريخ</span>
            <input
              type="date"
              dir="ltr"
              max={toIso}
              className="field-input nums min-h-[40px]"
              value={fromIso}
              onChange={(e) => onChangeFromIso(e.target.value)}
            />
          </label>
          <label className="field-label">
            <span>إلى تاريخ</span>
            <input
              type="date"
              dir="ltr"
              min={fromIso}
              max={todayIslamicDate}
              className="field-input nums min-h-[40px]"
              value={toIso}
              onChange={(e) => onChangeToIso(e.target.value)}
            />
          </label>
        </div>
      </div>

      {/* 3. Direct Privacy Tip & Hidden Counter */}
      <div className="p-3 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold">التحكم بالخصوصية</span>
          {hiddenCount > 0 && (
            <button
              type="button"
              className="btn btn-sm min-h-[32px]"
              data-testid="export-restore-all-btn"
              onClick={onShowAll}
            >
              إظهار الكل ({hiddenCount} مخفي)
            </button>
          )}
        </div>
        <p className="text-xs text-[var(--ink-secondary)] m-0 leading-relaxed">
          اضغط على أيقونة العين بجوار أي عمل أو فترة داخل المعاينة لإخفائها
          فوراً من التقرير وإعادة حساب النسب دون أي أثر لها.
        </p>
      </div>

      {/* 4. Collapsible Advanced Options */}
      <div className="border border-[var(--border-hairline)] rounded-md overflow-hidden">
        <button
          type="button"
          className="w-full min-h-[44px] px-3 py-2 bg-[var(--bg-subtle)] flex items-center justify-between gap-2 text-xs font-bold cursor-pointer border-0 text-[var(--ink-primary)]"
          data-testid="export-advanced-toggle"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((prev) => !prev)}
        >
          <span>خيارات متقدمة (شكل التقرير، الأقسام، القوالب)</span>
          <span className="panel-meta">{advancedOpen ? 'إخفاء ▲' : 'عرض ▼'}</span>
        </button>

        {advancedOpen && (
          <div className="p-3 flex flex-col gap-3 border-t border-[var(--border-hairline)]">
            {/* Layout Mode */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-bold">شكل ملف الـ PDF</span>
              <div
                className="flex flex-col gap-1.5"
                role="radiogroup"
                aria-label="شكل ملف الـ PDF"
              >
                {(
                  [
                    {
                      id: 'one_glance_plus_summary',
                      label: 'جداول «نظرة واحدة» لكل أسبوع + الملخص (افتراضي)',
                    },
                    {
                      id: 'one_glance_only',
                      label: 'جداول «نظرة واحدة» فقط (أسبوع لكل صفحة)',
                    },
                    {
                      id: 'summary_only',
                      label: 'ملخص تفصيلي ونسب وأرقام فقط',
                    },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={layoutMode === opt.id}
                    data-testid={`export-layout-${opt.id}`}
                    className={`btn btn-sm min-h-[40px] justify-start text-start ${
                      layoutMode === opt.id ? 'btn-live' : ''
                    }`}
                    onClick={() => onChangeLayoutMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Section Switches */}
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-bold">محتويات التقرير</span>
              <SwitchRow
                label="إظهار اسمي في ترويسة التقرير"
                checked={includeUserName}
                onToggle={onToggleUserName}
                testId="export-switch-username"
              />
              <SwitchRow
                label="إظهار رصيد القضاء للأعمال الظاهرة"
                checked={includeQadaa}
                onToggle={onToggleQadaa}
                testId="export-switch-qadaa"
              />
              <SwitchRow
                label="تضمين التأملات الأسبوعية"
                checked={includeWeeklyReflection}
                onToggle={onToggleWeeklyReflection}
                testId="export-switch-reflections"
              />
              <SwitchRow
                label="تضمين جدول الملخص اليومي"
                checked={includeDailyTable}
                onToggle={onToggleDailyTable}
                testId="export-switch-daily"
              />
              <SwitchRow
                label="تضمين الملاحظات اليومية"
                checked={includeNotes}
                onToggle={onToggleNotes}
                testId="export-switch-notes"
              />
            </div>

            {/* Saved Presets */}
            <div className="p-2.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex flex-col gap-2">
              <span className="text-xs font-bold">
                قوالب التصدير المحفوظة (مثل: ملخص للشيخ)
              </span>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  className="field-input flex-1 min-h-[38px]"
                  maxLength={40}
                  placeholder="اسم القالب..."
                  value={presetNameDraft}
                  onChange={(e) => onChangePresetNameDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm min-h-[38px]"
                  disabled={!presetNameDraft.trim()}
                  onClick={onSavePreset}
                >
                  حفظ
                </button>
              </div>
              {presets.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((p) => (
                    <div
                      key={p.id}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-xs"
                    >
                      <button
                        type="button"
                        className="border-0 bg-transparent p-0 text-xs font-semibold cursor-pointer text-[var(--ink-primary)]"
                        onClick={() => onApplyPreset(p)}
                      >
                        {p.name}
                      </button>
                      <button
                        type="button"
                        className="border-0 bg-transparent p-0 text-xs cursor-pointer text-[var(--ink-muted)]"
                        aria-label={`حذف قالب ${p.name}`}
                        onClick={() => onDeletePreset(p.id)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Bulk Period/Action Visibility Chips */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold">
                  إدارة إظهار/إخفاء الأعمال ({rangeActions.length})
                </span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    className="btn btn-sm min-h-[30px]"
                    onClick={onShowAll}
                  >
                    إظهار الكل
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[30px]"
                    onClick={onHideAll}
                  >
                    إخفاء الكل
                  </button>
                </div>
              </div>
              <div className="max-h-[220px] overflow-y-auto flex flex-col gap-2 p-2 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
                {rangePeriods.map((period) => {
                  const pActions = rangeActions.filter(
                    (a) => a.period_id === period.id,
                  );
                  const periodVisible = !hiddenPeriods.has(period.id);
                  return (
                    <div key={period.id} className="flex flex-col gap-1">
                      <button
                        type="button"
                        className={`btn btn-sm min-h-[34px] justify-between ${
                          periodVisible ? 'btn-live' : ''
                        }`}
                        data-testid={`export-advanced-toggle-period-${period.id}`}
                        onClick={() => onTogglePeriod(period.id)}
                      >
                        <span className="truncate">{period.title}</span>
                        <span className="text-[11px]">
                          {periodVisible ? 'ظاهرة' : 'مخفية'}
                        </span>
                      </button>
                      <div className="flex flex-wrap gap-1 ps-2">
                        {pActions.map((a) => {
                          const visible =
                            periodVisible && !hiddenActions.has(a.id);
                          return (
                            <button
                              key={a.id}
                              type="button"
                              className={`px-2 py-1 rounded text-[11px] border cursor-pointer transition-colors ${
                                visible
                                  ? 'bg-[var(--accent-live-soft)] border-[var(--accent-live)] text-[var(--accent-live)] font-semibold'
                                  : 'bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--ink-muted)] line-through'
                              }`}
                              data-testid={`export-advanced-toggle-action-${a.id}`}
                              onClick={() => onToggleAction(a.id)}
                            >
                              {a.title}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
