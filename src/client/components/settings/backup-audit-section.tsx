'use client';

import React, { useMemo, useRef, useState } from 'react';
import { AR_STRINGS, type ExportSnapshot } from '@/domain';
import {
  useMohasba,
  type MergeTemplatePayload,
} from '../../store/mohasba-provider';
import { runChunkedBackupImport } from '../../sync/import-runner';
import { apiFetch } from '../../api/api-client';
import { downloadBlobFile, downloadJsonBlob } from '../../utils/download';
import { IconDownload, IconPlus, IconTrash, IconUpload } from '../icons';
import { AiSheetImportModal } from '../import/ai-sheet-import-modal';
import { SettingsAdvancedDrawer } from './settings-advanced-drawer';
import { BackupAuditLogsPanel } from './backup/backup-audit-logs-panel';
import { BackupDiagnosticsPanel } from './backup/backup-diagnostics-panel';
import {
  BackupImportPreviewDialog,
  type PendingImportPreview,
} from './backup/backup-import-preview-dialog';
import { TemplateMergeDialog } from './template-merge-dialog';
import { WorkspaceResetDialog } from './workspace-reset-dialog';

interface BackupAuditSectionProps {
  onStatusMessage?: (msg: string) => void;
}

function triggerJsonDownload(filename: string, data: unknown): void {
  downloadJsonBlob(data, filename);
}

export function BackupAuditSection({
  onStatusMessage,
}: BackupAuditSectionProps) {
  const {
    isOnline,
    periods,
    actions,
    targetVersions,
    logs,
    todayIslamicDate,
    outbox,
    syncBadge,
    buildOfflineExport,
    importBackupChunk,
    mergeTemplate,
    resetWorkspace,
    refreshBootstrap,
    drainBeforeCrud,
    retryAttentionItem,
    discardAttentionItem,
    exportAndDiscardAttentionItem,
  } = useMohasba();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [exportBusy, setExportBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [pendingImportPreview, setPendingImportPreview] =
    useState<PendingImportPreview | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  const [mergeBusy, setMergeBusy] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);

  const [resetDialogOpen, setResetDialogOpen] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [aiImportOpen, setAiImportOpen] = useState(false);

  const attentionItems = useMemo(
    () => outbox.filter((item) => item.state === 'attention_needed'),
    [outbox],
  );
  const actionsById = useMemo(
    () => new Map(actions.map((a) => [a.id, a])),
    [actions],
  );

  const handleFullOnlineExport = async (): Promise<boolean> => {
    if (!isOnline || exportBusy) return false;
    setExportBusy(true);
    setBackupFeedback(null);
    try {
      await drainBeforeCrud();
      const res = await apiFetch('/api/export', { method: 'GET' }, 60_000);
      if (!res.ok) {
        setBackupFeedback({
          text: `تعذر تصدير النسخة الكاملة (HTTP ${res.status}).`,
          isError: true,
        });
        return false;
      }
      // Download streamed JSON directly as a Blob (avoids parsing & re-stringifying multi-MB backups in browser RAM)
      const blob = await res.blob();
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBlobFile(blob, `mohasba-backup-${stamp}.json`);
      const sizeKb = Math.max(1, Math.round(blob.size / 1024));
      setBackupFeedback({
        text: `تم تصدير النسخة الاحتياطية الكاملة بنجاح (${sizeKb} KB).`,
        isError: false,
      });
      return true;
    } catch {
      setBackupFeedback({
        text: 'تعذر الاتصال بالخادم لتصدير النسخة الكاملة.',
        isError: true,
      });
      return false;
    } finally {
      setExportBusy(false);
    }
  };

  const handleConfirmTemplateMerge = async (payload: MergeTemplatePayload) => {
    setMergeBusy(true);
    setMergeError(null);
    try {
      const res = await mergeTemplate(payload);
      if (!res.ok) {
        setMergeError(res.errorMessage ?? 'تعذر دمج أعمال القالب.');
        return;
      }
      const data = res.data as {
        added_actions?: number;
        added_periods?: number;
        skipped_existing_actions?: number;
      };
      const addedActions = data?.added_actions ?? 0;
      const addedPeriods = data?.added_periods ?? 0;
      const skipped = data?.skipped_existing_actions ?? 0;
      const msg =
        addedActions > 0
          ? `تمت إضافة ${addedActions} عملاً جديداً${addedPeriods > 0 ? ` و ${addedPeriods} فترة جديدة` : ''} مع الحفاظ على جميع سجلاتك (تجاهل ${skipped} موجود بالفعل).`
          : 'جميع أعمال هذا القالب موجودة بالفعل في جدولك.';
      setBackupFeedback({ text: msg, isError: false });
      onStatusMessage?.(msg);
      setMergeDialogOpen(false);
    } finally {
      setMergeBusy(false);
    }
  };

  const handleConfirmWorkspaceReset = async () => {
    setResetBusy(true);
    setResetError(null);
    try {
      const res = await resetWorkspace();
      if (!res.ok) {
        setResetError(res.errorMessage ?? 'تعذر تصفير الجدول.');
        return;
      }
      setResetDialogOpen(false);
      onStatusMessage?.('تم تصفير الجدول — اختر المستوى المناسب للبدء من جديد.');
    } finally {
      setResetBusy(false);
    }
  };

  const handleEmergencyExport = async () => {
    const data = await buildOfflineExport();
    triggerJsonDownload(
      `mohasba-emergency-${new Date().toISOString().slice(0, 10)}.json`,
      data,
    );
    setBackupFeedback({
      text: `تم تنزيل نسخة الطوارئ المحلية (${data.daily_logs.length} سجل / ${data.pending_outbox.length} معلق).`,
      isError: false,
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !isOnline || importBusy) return;

    setBackupFeedback(null);
    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText) as Partial<ExportSnapshot>;
      if (parsed.schema_version !== 1 || !parsed.settings) {
        setBackupFeedback({
          text: 'ملف النسخة الاحتياطية غير صالح (schema_version !== 1).',
          isError: true,
        });
        return;
      }

      setPendingImportPreview({
        fileName: file.name,
        parsed,
        periodsCount: Array.isArray(parsed.periods) ? parsed.periods.length : 0,
        actionsCount: Array.isArray(parsed.actions) ? parsed.actions.length : 0,
        targetsCount: Array.isArray(parsed.target_versions)
          ? parsed.target_versions.length
          : 0,
        alarmRulesCount: Array.isArray(parsed.alarm_rules)
          ? parsed.alarm_rules.length
          : 0,
        logsCount: Array.isArray(parsed.daily_logs)
          ? parsed.daily_logs.length
          : 0,
      });
    } catch {
      setBackupFeedback({
        text: 'تعذر قراءة أو تحليل ملف JSON.',
        isError: true,
      });
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const runConfirmedImport = async () => {
    if (!pendingImportPreview || !isOnline || importBusy) return;
    const { parsed } = pendingImportPreview;
    setPendingImportPreview(null);
    setImportBusy(true);
    setBackupFeedback(null);

    let anyChunkCommitted = false;
    try {
      const importOutcome = await runChunkedBackupImport({
        snapshot: parsed,
        importBackupChunk,
        onProgress: (text) => setImportProgress(text),
      });
      anyChunkCommitted = importOutcome.anyChunkCommitted;

      if (!importOutcome.ok) {
        setBackupFeedback({
          text: importOutcome.errorMessage,
          isError: true,
        });
        return;
      }

      setBackupFeedback({
        text: `تم الاستيراد بنجاح (${importOutcome.totalLogs} سجل).`,
        isError: false,
      });
    } catch {
      setBackupFeedback({
        text: 'حدث خطأ غير متوقع أثناء استيراد النسخة الاحتياطية.',
        isError: true,
      });
    } finally {
      if (anyChunkCommitted) {
        await refreshBootstrap({ full: true });
      }
      setImportBusy(false);
      setImportProgress(null);
    }
  };

  const handleExportAndDiscard = async (mutationId: string) => {
    const res = await exportAndDiscardAttentionItem(mutationId);
    triggerJsonDownload(
      `mohasba-attention-${mutationId.slice(0, 8)}.json`,
      res.emergencySnapshot,
    );
  };

  return (
    <div className="settings-sections-stack">
      {/* Group 1: Backup & Restore */}
      <section className="settings-group" aria-labelledby="backup-restore-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="backup-restore-group" className="settings-group-title">
              النسخ الاحتياطي والاستعادة
            </h3>
            <p className="settings-group-desc">
              النسخة الكاملة أثناء الاتصال ونسخة الطوارئ تعمل دون إنترنت.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          {(backupFeedback || importProgress) && (
            <div className="settings-row is-vertical">
              {backupFeedback && (
                <div
                  className={`status-note ${backupFeedback.isError ? 'is-error' : ''}`}
                  data-testid="backup-feedback"
                  role="status"
                >
                  {backupFeedback.text}
                </div>
              )}
              {importProgress && (
                <div className="notice-bar nums" data-testid="import-progress">
                  <span>{importProgress}</span>
                </div>
              )}
            </div>
          )}

          <div className="settings-row" data-setting-id="backup-export">
            <div className="settings-row-info">
              <span className="settings-row-title">
                تصدير نسخة احتياطية كاملة
              </span>
              <span className="settings-row-desc">
                يُصدّر الفترات والأعمال ونسخ الأهداف وجميع السجلات اليومية من الخادم بصيغة JSON.
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn btn-live"
                data-testid="export-full-btn"
                disabled={!isOnline || exportBusy}
                onClick={() => {
                  void handleFullOnlineExport();
                }}
              >
                <IconDownload size="sm" />
                <span>{AR_STRINGS.settings.exportFullButton}</span>
              </button>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">
                نسخة الطوارئ المحلية (بدون إنترنت)
              </span>
              <span className="settings-row-desc">
                يستخرج البيانات المخزّنة حالياً على هذا المتصفح بما فيها التعديلات المعلّقة التي لم تُزامَن بعد.
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn"
                data-testid="export-emergency-btn"
                onClick={() => {
                  void handleEmergencyExport();
                }}
              >
                <IconDownload size="sm" />
                <span>{AR_STRINGS.settings.exportEmergencyButton}</span>
              </button>
            </div>
          </div>

          <div className="settings-row" data-setting-id="backup-ai-import">
            <div className="settings-row-info">
              <span className="settings-row-title">
                استيراد ذكي من Excel / Google Sheets (عبر AI)
              </span>
              <span className="settings-row-desc">
                انسخ برومبت تفاعلي لـ ChatGPT / Gemini لتحويل جدولك القديم إلى ملف JSON آمن مع معاينة كاملة قبل الدمج.
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn btn-live min-h-[44px]"
                data-testid="open-ai-sheet-import-btn"
                disabled={!isOnline}
                onClick={() => setAiImportOpen(true)}
              >
                <IconUpload size="sm" />
                <span>بدء الاستيراد الذكي</span>
              </button>
            </div>
          </div>

          <div className="settings-row" data-setting-id="backup-import">
            <div className="settings-row-info">
              <span className="settings-row-title">
                استيراد نسخة احتياطية JSON
              </span>
              <span className="settings-row-desc">
                يدمج ملف نسخة احتياطية صالحة (الإصدار 1) على دفعات آمنة مع تحديث العرض تلقائياً.
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn"
                data-testid="import-json-btn"
                disabled={!isOnline || importBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <IconUpload size="sm" />
                <span>{AR_STRINGS.settings.importJsonButton}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                data-testid="import-json-input"
                onChange={(e) => {
                  void handleImportFile(e);
                }}
              />
            </div>
          </div>

          {attentionItems.length > 0 && (
            <div
              className="settings-row is-vertical"
              data-testid="settings-attention-panel"
            >
              <strong>
                عناصر مزامنة تحتاج إلى انتباه ({attentionItems.length})
              </strong>
              {attentionItems.map((item) => {
                const act = actionsById.get(item.action_id);
                return (
                  <div key={item.mutation_id} className="attention-card">
                    <div className="flex items-center justify-between gap-2">
                      <strong>{act?.title ?? item.action_id}</strong>
                      <span className="nums">{item.log_date}</span>
                    </div>
                    {item.last_error && (
                      <span className="text-xs">{item.last_error}</span>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void retryAttentionItem(item.mutation_id);
                        }}
                      >
                        {AR_STRINGS.sync.retryItem}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handleExportAndDiscard(item.mutation_id);
                        }}
                      >
                        {AR_STRINGS.sync.exportAndDiscardItem}
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => {
                          void discardAttentionItem(item.mutation_id);
                        }}
                      >
                        {AR_STRINGS.sync.discardItem}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Contextual Advanced Drawer 1: Templates, Audit Logs & Diagnostics */}
      <SettingsAdvancedDrawer
        id="backup-diagnostics"
        title="القوالب وسجل الأحداث والتشخيص"
        subtitle="ترقية أو دمج أعمال من القوالب الـ 3 بأمان، سجل العمليات، وتقرير التشخيص للدعم الفني."
      >
        <section
          className="settings-group"
          data-testid="settings-templates-lifecycle-section"
          aria-labelledby="templates-lifecycle-group"
        >
          <div className="settings-group-body">
            <div className="settings-row" data-setting-id="backup-templates">
              <div className="settings-row-info">
                <span
                  id="templates-lifecycle-group"
                  className="settings-row-title"
                >
                  ترقية أو إضافة أعمال من القوالب الـ 3 (آمن)
                </span>
                <span className="settings-row-desc">
                  تقدر تترقّى لمستوى أعلى أو تختار أعمال إضافية من أي مستوى — يُضاف الجديد فقط داخل فتراتك الحالية بدون مسح أو تكرار أي عمل أو سجل سابق.
                </span>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="btn btn-live"
                  data-testid="open-template-merge-btn"
                  disabled={!isOnline}
                  onClick={() => {
                    setMergeError(null);
                    setMergeDialogOpen(true);
                  }}
                >
                  <IconPlus size="sm" />
                  <span>ترقية / إضافة من القوالب</span>
                </button>
              </div>
            </div>

            <BackupAuditLogsPanel isOnline={isOnline} />
            <BackupDiagnosticsPanel />
          </div>
        </section>
      </SettingsAdvancedDrawer>

      {/* Contextual Advanced Drawer 2 (Danger): Safe Workspace Reset */}
      <SettingsAdvancedDrawer
        id="backup-danger"
        variant="danger"
        title="منطقة الخطر — تصفير الجدول والعودة للبداية"
        subtitle="يمسح الفترات والأعمال والسجلات الحالية ويفتح معالج اختيار القالب من جديد."
      >
        <section className="settings-group" aria-label="تصفير الجدول">
          <div className="settings-group-body">
            <div
              className="settings-row is-danger"
              data-setting-id="backup-workspace-reset"
            >
              <div className="settings-row-info">
                <span className="settings-row-title">
                  تصفير الجدول والعودة لاختيار المستوى من الصفر
                </span>
                <span className="settings-row-desc">
                  يمسح الفترات والأعمال والسجلات الحالية ويفتح لك شاشة اختيار المستويات الـ 3 للتخصيص من البداية، مع الاحتفاظ بإعدادات المدينة والتنبيهات والاختصارات.
                </span>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="btn btn-danger"
                  data-testid="open-workspace-reset-btn"
                  disabled={!isOnline}
                  onClick={() => {
                    setResetError(null);
                    setResetDialogOpen(true);
                  }}
                >
                  <IconTrash size="sm" />
                  <span>تصفير وإعادة اختيار القالب</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </SettingsAdvancedDrawer>

      <BackupImportPreviewDialog
        preview={pendingImportPreview}
        importBusy={importBusy}
        isOnline={isOnline}
        onClose={() => setPendingImportPreview(null)}
        onConfirmImport={() => {
          void runConfirmedImport();
        }}
      />

      <TemplateMergeDialog
        open={mergeDialogOpen}
        busy={mergeBusy}
        error={mergeError}
        activeFromIso={todayIslamicDate ?? new Date().toISOString().slice(0, 10)}
        existingPeriods={periods}
        existingActions={actions}
        existingTargetVersionIds={targetVersions.map((tv) => tv.id)}
        onClose={() => setMergeDialogOpen(false)}
        onConfirmMerge={handleConfirmTemplateMerge}
      />

      <WorkspaceResetDialog
        open={resetDialogOpen}
        busy={resetBusy}
        exportBusy={exportBusy}
        error={resetError}
        periodsCount={periods.length}
        actionsCount={actions.length}
        logsCount={logs.length}
        unsyncedCount={syncBadge.activeCount}
        onClose={() => setResetDialogOpen(false)}
        onDownloadBackup={handleFullOnlineExport}
        onConfirmReset={handleConfirmWorkspaceReset}
      />

      {aiImportOpen && (
        <AiSheetImportModal
          open
          onClose={() => setAiImportOpen(false)}
          onImportedSuccess={(msg) => {
            setBackupFeedback({ text: msg, isError: false });
            onStatusMessage?.(msg);
          }}
        />
      )}
    </div>
  );
}
