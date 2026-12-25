'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_IMPORT_SAMPLE_JSON,
  buildTwoStepAiImportPrompt,
  parseAiSmartImportJson,
  type AiImportMode,
} from '@/domain';
import { apiFetchJson } from '../../api/api-client';
import { exportTextFileCrossPlatform } from '../../runtime/external-url';
import { useMohasba } from '../../store/mohasba-provider';
import { IconCross } from '../icons';
import { AiImportPreviewPanel } from './ai-import-preview-panel';

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export interface AiSheetImportModalProps {
  open: boolean;
  onClose: () => void;
  onImportedSuccess?: (summaryText: string) => void;
}

interface AiImportCommitResponse {
  ok: true;
  workspace_epoch: number;
  created_periods: number;
  matched_periods: number;
  created_actions: number;
  matched_actions: number;
  inserted_logs: number;
  updated_logs: number;
  skipped_logs: number;
}

export function AiSheetImportModal({
  open,
  onClose,
  onImportedSuccess,
}: AiSheetImportModalProps) {
  const {
    isOnline,
    settings,
    periods: existingPeriods,
    todayIslamicDate,
    drainBeforeCrud,
    buildOfflineExport,
    refreshBootstrap,
  } = useMohasba();

  const todayIso = todayIslamicDate ?? new Date().toISOString().slice(0, 10);
  const hasExistingActivePeriods = existingPeriods.some((p) => !p.archived_at);

  const [step, setStep] = useState<1 | 2>(1);
  const [promptCopied, setPromptCopied] = useState(false);
  const [showSample, setShowSample] = useState(false);
  const [rawJson, setRawJson] = useState('');
  const [excludedPeriodKeys, setExcludedPeriodKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [excludedActionKeys, setExcludedActionKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [mode, setMode] = useState<AiImportMode>('merge');
  const [overwriteConflicts, setOverwriteConflicts] = useState(false);
  const [destructiveConfirmed, setDestructiveConfirmed] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [repairCopied, setRepairCopied] = useState(false);
  const [clientRequestId, setClientRequestId] = useState<string>(() => makeUuid());
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [commitResult, setCommitResult] =
    useState<AiImportCommitResponse | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose, open]);

  const parsed = useMemo(() => {
    if (!rawJson.trim()) return null;
    return parseAiSmartImportJson(rawJson, todayIso);
  }, [rawJson, todayIso]);

  const filteredSelection = useMemo(() => {
    if (!parsed) return { periods: [], actions: [], logs: [] };
    const candidatePeriods = parsed.periods.filter(
      (p) => !excludedPeriodKeys.has(p.client_key),
    );
    const candidatePeriodSet = new Set(
      candidatePeriods.map((p) => p.client_key),
    );
    const keptActions = parsed.actions.filter(
      (a) =>
        candidatePeriodSet.has(a.period_key) &&
        !excludedActionKeys.has(a.client_key),
    );
    // Prune periods that have zero remaining checked actions so we never create orphan empty periods
    const nonEmptyPeriodKeys = new Set(keptActions.map((a) => a.period_key));
    const keptPeriods = candidatePeriods.filter((p) =>
      nonEmptyPeriodKeys.has(p.client_key),
    );
    const keptActionSet = new Set(keptActions.map((a) => a.client_key));
    const keptLogs = parsed.logs.filter((l) => keptActionSet.has(l.action_key));
    return { periods: keptPeriods, actions: keptActions, logs: keptLogs };
  }, [excludedActionKeys, excludedPeriodKeys, parsed]);

  if (!open) return null;

  const isDestructiveMode =
    hasExistingActivePeriods &&
    (mode === 'replace_archive' || overwriteConflicts);
  const replaceBlockedByLogs =
    mode === 'replace_archive' &&
    hasExistingActivePeriods &&
    filteredSelection.logs.length > 0;

  const canCommit =
    !busy &&
    isOnline &&
    Boolean(parsed?.ok) &&
    filteredSelection.periods.length > 0 &&
    filteredSelection.actions.length > 0 &&
    !replaceBlockedByLogs &&
    (!isDestructiveMode || destructiveConfirmed);

  const handleCopyPrompt = async () => {
    const prompt = buildTwoStepAiImportPrompt(todayIso);
    try {
      await navigator.clipboard.writeText(prompt);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2_500);
    } catch {
      setSubmitError('تعذر النسخ التلقائي — انسخ النص يدوياً.');
    }
  };

  const handleCopyRepair = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setRepairCopied(true);
      window.setTimeout(() => setRepairCopied(false), 2_500);
    } catch {
      setSubmitError('تعذر نسخ رسالة التصحيح تلقائياً.');
    }
  };

  const handleDownloadPreBackup = async () => {
    setBackupNotice(null);
    try {
      const snap = await buildOfflineExport();
      const res = await exportTextFileCrossPlatform({
        filename: `mohasba-pre-ai-import-${todayIso}.json`,
        mimeType: 'application/json',
        content: JSON.stringify(snap, null, 2),
      });
      setBackupNotice(
        res.ok
          ? res.via === 'native_share'
            ? 'تم فتح نافذة حفظ/مشاركة النسخة الاحتياطية.'
            : 'تم تنزيل نسخة احتياطية محلية قبل الاستيراد.'
          : 'تعذر حفظ النسخة الاحتياطية.',
      );
    } catch {
      setBackupNotice('تعذر إنشاء النسخة الاحتياطية المحلية.');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 600 * 1024) {
      setSubmitError('حجم الملف أكبر من 600 كيلوبايت — قسّم السجلات التاريخية أولاً.');
      return;
    }
    const text = await file.text();
    setRawJson(text);
    setExcludedPeriodKeys(new Set());
    setExcludedActionKeys(new Set());
    setClientRequestId(makeUuid());
    setSubmitError(null);
  };

  const handleCommit = async () => {
    if (!canCommit) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const drain = await drainBeforeCrud();
      if (!drain.ok) {
        setSubmitError(
          'لديك تعديلات محلية لم تُزامَن بعد — أعد الاتصال وأكمل المزامنة قبل الاستيراد.',
        );
        return;
      }

      const res = await apiFetchJson<AiImportCommitResponse>(
        '/api/import/ai-sheet',
        {
          method: 'POST',
          body: JSON.stringify({
            client_request_id: clientRequestId,
            expected_workspace_epoch: settings?.workspace_epoch ?? 1,
            mode,
            overwrite_conflicts: mode === 'merge' ? overwriteConflicts : false,
            today_iso: todayIso,
            periods: filteredSelection.periods,
            actions: filteredSelection.actions,
            logs: filteredSelection.logs,
          }),
        },
        45_000,
      );

      if (!res.ok) {
        setSubmitError(
          res.errorMessage ?? 'تعذر تنفيذ الاستيراد الذكي — لم يتغير أي شيء في جدولك.',
        );
        return;
      }

      await refreshBootstrap({ full: true });
      setCommitResult(res.data);
      const summaryText = `تم الاستيراد بنجاح: ${res.data.created_periods} فترة جديدة، ${res.data.created_actions} عمل جديد، و ${res.data.inserted_logs + res.data.updated_logs} سجل تاريخي.`;
      onImportedSuccess?.(summaryText);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="modal-card w-full max-w-[680px] max-h-[92dvh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-import-title"
        data-testid="ai-sheet-import-modal"
      >
        <div className="panel-header flex items-center justify-between gap-2">
          <div>
            <h2 id="ai-import-title" className="panel-title m-0">
              استيراد ذكي من Excel / Google Sheets عبر AI
            </h2>
            <span className="panel-meta text-xs">
              استورد جدولك القديم بأمان تام مع فحص مسبق ومعاينة قبل أي تعديل
            </span>
          </div>
          <button
            type="button"
            className="btn btn-icon min-h-[44px] min-w-[44px]"
            aria-label="إغلاق نافذة الاستيراد الذكي"
            disabled={busy}
            onClick={onClose}
          >
            <IconCross size="sm" />
          </button>
        </div>

        {commitResult ? (
          <div
            className="p-4 flex flex-col gap-4"
            data-testid="ai-import-success"
          >
            <div className="confirm-banner" role="status">
              <span>
                تم الاستيراد الذكي بنجاح في معاملة ذرية واحدة وتم تحديث جدولك!
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs nums">
              <div className="p-2.5 rounded border border-[var(--border-hairline)]">
                <span className="panel-meta">فترات جديدة / مدمجة</span>
                <div className="font-bold text-base">
                  {commitResult.created_periods} / {commitResult.matched_periods}
                </div>
              </div>
              <div className="p-2.5 rounded border border-[var(--border-hairline)]">
                <span className="panel-meta">أعمال جديدة / مدمجة</span>
                <div className="font-bold text-base">
                  {commitResult.created_actions} / {commitResult.matched_actions}
                </div>
              </div>
              <div className="p-2.5 rounded border border-[var(--border-hairline)]">
                <span className="panel-meta">سجلات مضافة / محدثة / متخطاة</span>
                <div className="font-bold text-base">
                  {commitResult.inserted_logs} / {commitResult.updated_logs} /{' '}
                  {commitResult.skipped_logs}
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                className="btn btn-live min-h-[44px]"
                onClick={onClose}
              >
                فتح الجدول
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="auth-gate-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={step === 1}
                className={`auth-tab-btn min-h-[44px] ${step === 1 ? 'is-active' : ''}`}
                disabled={busy}
                onClick={() => setStep(1)}
              >
                1. نسخ البرومبت للـ AI
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={step === 2}
                className={`auth-tab-btn min-h-[44px] ${step === 2 ? 'is-active' : ''}`}
                data-testid="ai-import-step2-tab"
                disabled={busy}
                onClick={() => setStep(2)}
              >
                2. لصق الـ JSON والمعاينة الآمنة
              </button>
            </div>

            {step === 1 ? (
              <div className="p-4 flex flex-col gap-3">
                <ol className="m-0 ps-5 text-xs leading-relaxed flex flex-col gap-1.5 text-[var(--ink-secondary)]">
                  <li>
                    اضغط <strong>«نسخ البرومبت التفاعلي»</strong> بالأسفل، ثم
                    افتح ChatGPT أو Gemini أو Claude وأرفق ملف جدولك القديم
                    (Excel / Google Sheets / CSV).
                  </li>
                  <li>
                    سيعرض لك الـ AI أولاً{' '}
                    <strong>جدولاً عربياً مقروءاً</strong> لتراجع معه الفترات
                    والأعمال قبل توليد أي كود.
                  </li>
                  <li>
                    بعد موافقتك سيخرج لك بلوك <code>JSON</code> واحد نظيف —
                    انسخه وانتقل للخطوة 2 هنا لفحصه واستيراده بأمان.
                  </li>
                </ol>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-live min-h-[44px]"
                    data-testid="ai-import-copy-prompt-btn"
                    onClick={() => void handleCopyPrompt()}
                  >
                    {promptCopied
                      ? 'تم نسخ البرومبت التفاعلي ✓'
                      : 'نسخ البرومبت التفاعلي (خطوتان)'}
                  </button>
                  <button
                    type="button"
                    className="btn min-h-[44px]"
                    onClick={() => setShowSample((s) => !s)}
                  >
                    {showSample ? 'إخفاء المثال' : 'عرض مثال JSON صالح'}
                  </button>
                </div>

                {showSample && (
                  <pre
                    dir="ltr"
                    className="p-3 rounded bg-[var(--bg-subtle)] border border-[var(--border-hairline)] text-[11px] overflow-x-auto max-h-[200px] m-0"
                  >
                    {AI_IMPORT_SAMPLE_JSON}
                  </pre>
                )}

                <div className="flex justify-end pt-2 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    className="btn btn-live min-h-[44px]"
                    onClick={() => setStep(2)}
                  >
                    لدي كود JSON — الانتقال للمعاينة ←
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold">
                    ألصق رد الـ AI هنا أو ارفع ملف JSON:
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[36px]"
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    رفع ملف .json
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,application/json,text/plain"
                    className="sr-only"
                    onChange={(e) => void handleFileUpload(e)}
                  />
                </div>

                <textarea
                  dir="ltr"
                  className="field-input min-h-[120px] font-mono text-xs resize-y"
                  data-testid="ai-import-json-input"
                  placeholder='{"format":"mohasba-ai-import-v1","periods":[...],"logs":[...]}'
                  disabled={busy}
                  value={rawJson}
                  onChange={(e) => {
                    setRawJson(e.target.value);
                    setExcludedPeriodKeys(new Set());
                    setExcludedActionKeys(new Set());
                    setClientRequestId(makeUuid());
                    setSubmitError(null);
                  }}
                />

                {parsed && (
                  <AiImportPreviewPanel
                    todayIso={todayIso}
                    periods={parsed.periods}
                    actions={parsed.actions}
                    logsCount={filteredSelection.logs.length}
                    errors={parsed.errors}
                    warnings={parsed.warnings}
                    excludedPeriodKeys={excludedPeriodKeys}
                    excludedActionKeys={excludedActionKeys}
                    onTogglePeriod={(key) => {
                      setExcludedPeriodKeys((prev) => {
                        const next = new Set(prev);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      });
                      setClientRequestId(makeUuid());
                    }}
                    onToggleAction={(key) => {
                      setExcludedActionKeys((prev) => {
                        const next = new Set(prev);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      });
                      setClientRequestId(makeUuid());
                    }}
                    onCopyRepairPrompt={(t) => void handleCopyRepair(t)}
                    repairCopied={repairCopied}
                  />
                )}

                {/* Safe Merge vs Replace-Archive + Backup Gate */}
                {parsed?.ok && (
                  <div className="p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex flex-col gap-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>طريقة الدمج والأمان</strong>
                      {hasExistingActivePeriods && (
                        <button
                          type="button"
                          className="btn btn-sm min-h-[36px]"
                          onClick={() => void handleDownloadPreBackup()}
                        >
                          حفظ نسخة احتياطية قبل الاستيراد
                        </button>
                      )}
                    </div>

                    {backupNotice && (
                      <div className="status-note">{backupNotice}</div>
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={`btn btn-sm min-h-[40px] flex-1 ${mode === 'merge' ? 'btn-live' : ''}`}
                        onClick={() => {
                          setMode('merge');
                          setDestructiveConfirmed(false);
                          setClientRequestId(makeUuid());
                        }}
                      >
                        دمج آمن مع جدولي الحالي (موصى به)
                      </button>
                      {hasExistingActivePeriods && (
                        <button
                          type="button"
                          className={`btn btn-sm min-h-[40px] flex-1 ${mode === 'replace_archive' ? 'btn-live' : ''}`}
                          onClick={() => {
                            setMode('replace_archive');
                            setDestructiveConfirmed(false);
                            setClientRequestId(makeUuid());
                          }}
                        >
                          أرشفة الجدول الحالي والبدء بالمستورد
                        </button>
                      )}
                    </div>

                    {mode === 'merge' && filteredSelection.logs.length > 0 && (
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={overwriteConflicts}
                          onChange={(e) => {
                            setOverwriteConflicts(e.target.checked);
                            setDestructiveConfirmed(false);
                            setClientRequestId(makeUuid());
                          }}
                        />
                        <span>
                          استبدال السجلات التاريخية المتعارضة في نفس اليوم (الافتراضي:
                          عدم المساس بسجلاتك الحالية)
                        </span>
                      </label>
                    )}

                    {replaceBlockedByLogs && (
                      <div className="status-note is-error" role="alert">
                        لا يمكن استيراد سجلات تاريخية مع خيار «أرشفة الجدول الحالي»
                        لمنع تداخل التواريخ — اختر «دمج آمن» أو استورد الهيكل فقط بدون
                        سجلات.
                      </div>
                    )}

                    {isDestructiveMode && !replaceBlockedByLogs && (
                      <label className="flex items-center gap-2 cursor-pointer text-[var(--missed-ink)] font-semibold">
                        <input
                          type="checkbox"
                          checked={destructiveConfirmed}
                          onChange={(e) =>
                            setDestructiveConfirmed(e.target.checked)
                          }
                        />
                        <span>
                          أؤكد رغبتي في تطبيق هذا الوضع وتأكدي من حفظ نسخة احتياطية إن
                          لزم.
                        </span>
                      </label>
                    )}
                  </div>
                )}

                {submitError && (
                  <div className="status-note is-error" role="alert">
                    {submitError}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
                  <button
                    type="button"
                    className="btn min-h-[44px]"
                    disabled={busy}
                    onClick={onClose}
                  >
                    إلغاء
                  </button>
                  <button
                    type="button"
                    className="btn btn-live min-h-[44px]"
                    data-testid="ai-import-commit-btn"
                    disabled={!canCommit}
                    aria-busy={busy}
                    onClick={() => void handleCommit()}
                  >
                    {busy
                      ? 'جاري الاستيراد الذري...'
                      : `تنفيذ الاستيراد الآمن (${filteredSelection.actions.length} عمل)`}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
