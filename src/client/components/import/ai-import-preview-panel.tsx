'use client';

import React from 'react';
import {
  buildAiImportRepairPrompt,
  type AiImportAction,
  type AiImportDiagnostic,
  type AiImportPeriod,
} from '@/domain';

export interface AiImportPreviewPanelProps {
  todayIso: string;
  periods: readonly AiImportPeriod[];
  actions: readonly AiImportAction[];
  logsCount: number;
  errors: readonly AiImportDiagnostic[];
  warnings: readonly AiImportDiagnostic[];
  excludedPeriodKeys: ReadonlySet<string>;
  excludedActionKeys: ReadonlySet<string>;
  onTogglePeriod: (key: string) => void;
  onToggleAction: (key: string) => void;
  onCopyRepairPrompt: (text: string) => void;
  repairCopied: boolean;
}

export function AiImportPreviewPanel({
  todayIso,
  periods,
  actions,
  logsCount,
  errors,
  warnings,
  excludedPeriodKeys,
  excludedActionKeys,
  onTogglePeriod,
  onToggleAction,
  onCopyRepairPrompt,
  repairCopied,
}: AiImportPreviewPanelProps) {
  return (
    <div className="flex flex-col gap-3" data-testid="ai-import-preview-panel">
      {/* Blocking Errors + One-Click AI Repair Prompt */}
      {errors.length > 0 && (
        <div
          className="p-3 rounded border border-[var(--missed-border)] bg-[var(--missed-fill)] flex flex-col gap-2"
          role="alert"
          data-testid="ai-import-errors-box"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-xs text-[var(--missed-ink)]">
              تم رصد {errors.length} أخطاء تمنع الاستيراد:
            </strong>
            <button
              type="button"
              className="btn btn-sm min-h-[36px]"
              data-testid="ai-import-copy-repair-btn"
              onClick={() =>
                onCopyRepairPrompt(buildAiImportRepairPrompt(errors, todayIso))
              }
            >
              {repairCopied
                ? 'تم نسخ رسالة التصحيح ✓'
                : 'نسخ رسالة التصحيح للـ AI'}
            </button>
          </div>
          <ul className="m-0 ps-4 text-xs text-[var(--missed-ink)] flex flex-col gap-1">
            {errors.slice(0, 12).map((err, idx) => (
              <li key={`${err.path}-${idx}`}>{err.messageAr}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Non-Blocking Amber Warnings */}
      {warnings.length > 0 && (
        <div
          className="p-3 rounded border border-[var(--percent-border)] bg-[var(--percent-fill)] flex flex-col gap-1.5"
          role="status"
          data-testid="ai-import-warnings-box"
        >
          <strong className="text-xs text-[var(--percent-ink)]">
            تنبيهات وتصحيحات تلقائية ({warnings.length}):
          </strong>
          <ul className="m-0 ps-4 text-xs text-[var(--percent-ink)] flex flex-col gap-1 max-h-[120px] overflow-y-auto">
            {warnings.slice(0, 10).map((w, idx) => (
              <li key={`${w.path}-${idx}`}>{w.messageAr}</li>
            ))}
            {warnings.length > 10 && (
              <li>... و {warnings.length - 10} تنبيهات إضافية.</li>
            )}
          </ul>
        </div>
      )}

      {/* Interactive Periods & Actions Selection Tree */}
      {periods.length > 0 && (
        <div className="border border-[var(--border-hairline)] rounded p-3 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <strong>معاينة الفترات والأعمال قبل الاستيراد</strong>
            <span className="panel-meta nums">
              {periods.length} فترة · {actions.length} عمل · {logsCount} سجل تاريخي
            </span>
          </div>

          <div className="flex flex-col gap-2 max-h-[240px] overflow-y-auto">
            {periods.map((p) => {
              const pExcluded = excludedPeriodKeys.has(p.client_key);
              const pActs = actions.filter((a) => a.period_key === p.client_key);
              return (
                <div
                  key={p.client_key}
                  className="p-2 rounded bg-[var(--bg-subtle)] border border-[var(--border-hairline)] flex flex-col gap-1.5"
                >
                  <label className="flex items-center justify-between gap-2 text-xs font-bold cursor-pointer">
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={!pExcluded}
                        onChange={() => onTogglePeriod(p.client_key)}
                      />
                      <span>{p.title}</span>
                    </span>
                    <span className="count-chip text-[10px]">
                      {p.side === 'TIME_BOUND' ? 'فترة موقوتة' : 'مجموعة يومية'}
                    </span>
                  </label>

                  {!pExcluded && pActs.length > 0 && (
                    <div className="ps-5 flex flex-col gap-1">
                      {pActs.map((a) => (
                        <label
                          key={a.client_key}
                          className="flex flex-wrap items-center justify-between gap-1.5 text-xs cursor-pointer"
                        >
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={!excludedActionKeys.has(a.client_key)}
                              onChange={() => onToggleAction(a.client_key)}
                            />
                            <span>{a.title}</span>
                          </span>
                          <span className="flex flex-wrap gap-1 text-[10px] panel-meta">
                            {a.supports_percentage && (
                              <span className="count-chip">نسبة %</span>
                            )}
                            {a.is_mosque_action && (
                              <span className="count-chip">مسجد</span>
                            )}
                            {a.target_label && (
                              <span className="target-tag">{a.target_label}</span>
                            )}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
