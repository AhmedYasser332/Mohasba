'use client';

import React, { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AR_STRINGS,
  type AuditLogCategory,
  type AuditLogEntry,
  type AuditLogLevel,
  type ExportSnapshot,
} from '@/domain';
import {
  clearDebugEvents,
  computeDebugLatencyStats,
  formatDebugReportText,
  getDebugEvents,
  getEmptyDebugEvents,
  subscribeDebugEvents,
} from '../../observability/debug-log';
import {
  useMohasba,
  type MergeTemplatePayload,
} from '../../store/mohasba-provider';
import {
  IconCopy,
  IconDownload,
  IconExpiredAlert,
  IconLogOut,
  IconPlus,
  IconRefresh,
  IconTrash,
  IconUpload,
} from '../icons';
import { Tooltip } from '../tooltip';
import { TemplateMergeDialog } from './template-merge-dialog';
import { WorkspaceResetDialog } from './workspace-reset-dialog';

interface BackupAuditSectionProps {
  onStatusMessage?: (msg: string) => void;
}

const AUDIT_CATEGORIES: ReadonlyArray<AuditLogCategory> = [
  'SYNC',
  'CRUD',
  'TARGET',
  'CRON',
  'AUTH',
  'EXPORT_IMPORT',
  'SYSTEM',
];

function triggerJsonDownload(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function BackupAuditSection({
  onStatusMessage,
}: BackupAuditSectionProps) {
  const {
    currentUser,
    isOnline,
    isIosA2hsPromptVisible,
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
    changePassword,
    signOut,
  } = useMohasba();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [exportBusy, setExportBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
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

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLevel, setAuditLevel] = useState<'' | AuditLogLevel>('');
  const [auditCategory, setAuditCategory] = useState<'' | AuditLogCategory>('');
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const [pwFormOpen, setPwFormOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwFeedback, setPwFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const [diagOpen, setDiagOpen] = useState(false);
  const diagEvents = useSyncExternalStore(
    subscribeDebugEvents,
    getDebugEvents,
    getEmptyDebugEvents,
  );
  const [diagCopyFeedback, setDiagCopyFeedback] = useState<string | null>(null);

  const diagStats = useMemo(
    () => computeDebugLatencyStats(diagEvents),
    [diagEvents],
  );

  const handleCopyDebugReport = async () => {
    const report = formatDebugReportText(diagEvents);
    try {
      if (
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === 'function'
      ) {
        await navigator.clipboard.writeText(report);
        setDiagCopyFeedback('تم نسخ تقرير التشخيص والأداء للحافظة.');
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = report;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setDiagCopyFeedback('تم نسخ تقرير التشخيص والأداء للحافظة.');
    } catch {
      setDiagCopyFeedback('تعذر النسخ التلقائي — حاول مرة أخرى.');
    }
  };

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
      const res = await fetch('/api/export', {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        setBackupFeedback({
          text: `تعذر تصدير النسخة الكاملة (HTTP ${res.status}).`,
          isError: true,
        });
        return false;
      }
      const snapshot = (await res.json()) as ExportSnapshot;
      const stamp =
        snapshot.exported_at?.slice(0, 10) ??
        new Date().toISOString().slice(0, 10);
      triggerJsonDownload(`mohasba-backup-${stamp}.json`, snapshot);
      setBackupFeedback({
        text: `تم تصدير النسخة الكاملة (${snapshot.daily_logs.length} سجل).`,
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

    setImportBusy(true);
    setBackupFeedback(null);
    setImportProgress('جاري قراءة الملف...');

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

      const logsToImport = Array.isArray(parsed.daily_logs)
        ? parsed.daily_logs
        : [];
      const firstBatch = logsToImport.slice(0, 200);
      setImportProgress(
        `جاري استيراد البيانات الأساسية (${firstBatch.length} من ${logsToImport.length} سجل)...`,
      );

      const firstRes = await importBackupChunk({
        schema_version: 1,
        settings: {
          ...parsed.settings,
          onboarding_completed: true,
        },
        periods: parsed.periods ?? [],
        actions: parsed.actions ?? [],
        target_versions: parsed.target_versions ?? [],
        daily_logs: firstBatch,
      });

      if (!firstRes.ok) {
        setBackupFeedback({
          text: firstRes.errorMessage ?? 'تعذر استيراد الدفعة الأولى.',
          isError: true,
        });
        return;
      }

      const remapMode = (firstRes.data as { remap_mode?: string } | undefined)
        ?.remap_mode;

      for (let i = 200; i < logsToImport.length; i += 200) {
        const chunk = logsToImport.slice(i, i + 200);
        setImportProgress(
          `جاري استيراد السجلات (${Math.min(i + chunk.length, logsToImport.length)} من ${logsToImport.length})...`,
        );
        const chunkRes = await importBackupChunk({
          schema_version: 1,
          ...(remapMode ? { remap_mode: remapMode } : {}),
          daily_logs: chunk,
        });
        if (!chunkRes.ok) {
          setBackupFeedback({
            text:
              chunkRes.errorMessage ?? 'توقف الاستيراد أثناء معالجة الدفعات.',
            isError: true,
          });
          return;
        }
      }

      await refreshBootstrap({ full: true });
      setBackupFeedback({
        text: `تم الاستيراد بنجاح (${logsToImport.length} سجل).`,
        isError: false,
      });
    } catch {
      setBackupFeedback({
        text: 'تعذر قراءة أو تحليل ملف JSON.',
        isError: true,
      });
    } finally {
      setImportBusy(false);
      setImportProgress(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const fetchAuditLogs = async (
    nextLevel: '' | AuditLogLevel = auditLevel,
    nextCategory: '' | AuditLogCategory = auditCategory,
  ) => {
    if (!isOnline || auditBusy) return;
    setAuditBusy(true);
    setAuditError(null);
    try {
      const params = new URLSearchParams();
      if (nextLevel) params.set('level', nextLevel);
      if (nextCategory) params.set('category', nextCategory);
      params.set('limit', '50');
      const res = await fetch(`/api/audit-logs?${params.toString()}`, {
        method: 'GET',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        setAuditError(`تعذر تحميل سجل الأحداث (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as { audit_logs?: AuditLogEntry[] };
      setAuditLogs(json.audit_logs ?? []);
    } catch {
      setAuditError('تعذر الاتصال بالخادم لقراءة سجل الأحداث.');
    } finally {
      setAuditBusy(false);
    }
  };

  const handleToggleAuditPanel = () => {
    const nextOpen = !auditOpen;
    setAuditOpen(nextOpen);
    if (nextOpen && isOnline) {
      void fetchAuditLogs();
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || pwBusy) return;

    setPwFeedback(null);
    if (!currentPassword) {
      setPwFeedback({ text: 'أدخل كلمة المرور الحالية.', isError: true });
      return;
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      setPwFeedback({
        text: 'كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.',
        isError: true,
      });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwFeedback({
        text: 'كلمتا المرور الجديدتان غير متطابقتين.',
        isError: true,
      });
      return;
    }

    setPwBusy(true);
    try {
      const res = await changePassword(currentPassword, newPassword);
      if (res.ok) {
        setCurrentPassword('');
        setNewPassword('');
        setConfirmNewPassword('');
        const msg =
          'تم تحديث كلمة المرور بنجاح وإنهاء جميع الجلسات على الأجهزة الأخرى.';
        setPwFeedback({ text: msg, isError: false });
        onStatusMessage?.(msg);
      } else if (res.errorCode === 'INVALID_CURRENT_PASSWORD') {
        setPwFeedback({
          text: 'كلمة المرور الحالية غير صحيحة.',
          isError: true,
        });
      } else if (res.errorCode === 'RATE_LIMITED') {
        setPwFeedback({
          text: res.retryAfterSec
            ? `محاولات متكررة — انتظر ${res.retryAfterSec} ثانية.`
            : AR_STRINGS.errors.rateLimited,
          isError: true,
        });
      } else {
        setPwFeedback({
          text: res.errorMessage ?? 'تعذر تحديث كلمة المرور.',
          isError: true,
        });
      }
    } finally {
      setPwBusy(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      const res = await signOut();
      if (res.ok) {
        setConfirmSignOut(false);
        onStatusMessage?.('تم تسجيل الخروج بنجاح ومسح البيانات المحلية.');
      } else {
        onStatusMessage?.(res.errorMessage ?? 'تعذر تسجيل الخروج.');
      }
    } finally {
      setSigningOut(false);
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
              النسخة الكاملة أثناء الاتصال ونسخة الطوارئ تعمل دون إنترنت (لا تتضمن أسرار قناة ntfy).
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

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">
                تصدير نسخة احتياطية كاملة
              </span>
              <span className="settings-row-desc">
                يُصدّر الفترات والأعمال ونسخ الأهداف وجميع السجلات اليومية من الخادم بصيغة JSON.
              </span>
            </div>
            <div className="settings-row-control">
              <Tooltip
                content="تصدير نسخة كاملة (JSON)"
                description={
                  isOnline
                    ? 'يُزامن أي تعديلات معلقة أولاً ثم ينزّل ملفاً كاملاً من الخادم.'
                    : 'التصدير الكامل متاح عند الاتصال بالإنترنت فقط.'
                }
              >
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
              </Tooltip>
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
              <Tooltip
                content="تصدير نسخة الطوارئ المحلية"
                description="يعمل حتى بدون اتصال بالإنترنت لحفظ السجلات والطابور المحلي على جهازك."
              >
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
              </Tooltip>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">
                استيراد نسخة احتياطية JSON
              </span>
              <span className="settings-row-desc">
                يدمج ملف نسخة احتياطية صالحة (الإصدار 1) على دفعات آمنة مع تحديث العرض تلقائياً.
              </span>
            </div>
            <div className="settings-row-control">
              <Tooltip
                content="استيراد ملف JSON"
                description={
                  isOnline
                    ? 'اختر ملف نسخة احتياطية لاستيراد الفترات والأعمال والسجلات إلى حسابك.'
                    : 'الاستيراد متاح عند الاتصال بالإنترنت فقط.'
                }
              >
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
              </Tooltip>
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
                      <Tooltip
                        content="إعادة محاولة المزامنة"
                        description="يعيد إرسال هذا التعديل إلى الخادم الآن."
                      >
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            void retryAttentionItem(item.mutation_id);
                          }}
                        >
                          {AR_STRINGS.sync.retryItem}
                        </button>
                      </Tooltip>
                      <Tooltip
                        content="تصدير التعديل ثم تجاهله"
                        description="يحفظ نسخة JSON من هذا التعديل المعلق قبل إزالته من الطابور."
                      >
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            void handleExportAndDiscard(item.mutation_id);
                          }}
                        >
                          {AR_STRINGS.sync.exportAndDiscardItem}
                        </button>
                      </Tooltip>
                      <Tooltip
                        content="تجاهل التعديل المعلق"
                        description="يزيل هذا التعديل المحلي من الطابور نهائياً دون إرساله."
                      >
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => {
                            void discardAttentionItem(item.mutation_id);
                          }}
                        >
                          {AR_STRINGS.sync.discardItem}
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Group 2: Templates & Safe Workspace Reset */}
      <section
        className="settings-group"
        data-testid="settings-templates-lifecycle-section"
        aria-labelledby="templates-lifecycle-group"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="templates-lifecycle-group" className="settings-group-title">
              القوالب وإعادة التهيئة
            </h3>
            <p className="settings-group-desc">
              الترقية من القوالب الـ 3 دون المساس بسجلاتك، أو تصفير الجدول للبدء من الصفر.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">
                ترقية أو إضافة أعمال من القوالب الـ 3 (آمن)
              </span>
              <span className="settings-row-desc">
                تقدر تترقّى لمستوى أعلى أو تختار أعمال إضافية من أي مستوى — يُضاف الجديد فقط داخل فتراتك الحالية بدون مسح أو تكرار أي عمل أو سجل سابق.
              </span>
            </div>
            <div className="settings-row-control">
              <Tooltip
                content="ترقية أو إضافة أعمال من القوالب"
                description="يعرض مقارنة تفصيلية قبل الدمج ويُضيف العناصر غير الموجودة فقط."
              >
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
              </Tooltip>
            </div>
          </div>

          <div className="settings-row is-danger">
            <div className="settings-row-info">
              <span className="settings-row-title">
                تصفير الجدول والعودة لاختيار المستوى من الصفر
              </span>
              <span className="settings-row-desc">
                يمسح الفترات والأعمال والسجلات الحالية ويفتح لك شاشة اختيار المستويات الـ 3 للتخصيص من البداية، مع الاحتفاظ بإعدادات المدينة و ntfy والاختصارات.
              </span>
            </div>
            <div className="settings-row-control">
              <Tooltip
                content="تصفير الجدول والعودة لاختيار القالب"
                description="إجراء نهائي محمي بخطوة تنزيل نسخة احتياطية وتأكيد كتابي."
              >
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
              </Tooltip>
            </div>
          </div>
        </div>
      </section>

      {/* Group 3: Audit Logs & Client Diagnostics */}
      <section className="settings-group" aria-labelledby="audit-diag-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="audit-diag-group" className="settings-group-title">
              سجل الأحداث والتشخيص
            </h3>
            <p className="settings-group-desc">
              سجلات قراءة فقط لتتبع المزامنة والأخطاء وزمن الاستجابة دون نصوص الملاحظات الخاصة.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          {/* Server Audit Logs */}
          <div
            className="settings-row is-vertical"
            data-testid="settings-audit-section"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="settings-row-info">
                <span className="settings-row-title">
                  {AR_STRINGS.settings.auditLogsTitle}
                </span>
                <span className="settings-row-desc">
                  سجل تشخيصي على الخادم للقراءة فقط دون نصوص الملاحظات الخاصة.
                </span>
              </div>
              <Tooltip
                content={auditOpen ? 'إغلاق سجل الأحداث' : 'عرض سجل الأحداث'}
                description="يعرض آخر 50 حدثاً من الخادم مع تصفية حسب المستوى والفئة."
              >
                <button
                  type="button"
                  className="btn"
                  data-testid="toggle-audit-logs-btn"
                  aria-expanded={auditOpen}
                  onClick={handleToggleAuditPanel}
                >
                  <span>{auditOpen ? 'إغلاق السجل' : 'عرض آخر الأحداث'}</span>
                </button>
              </Tooltip>
            </div>

            {auditOpen && (
              <div className="flex flex-col gap-3">
                <div className="field-grid-3">
                  <label className="field-label">
                    <span>المستوى</span>
                    <Tooltip content="تصفية حسب مستوى الحدث">
                      <select
                        className="field-select"
                        data-testid="audit-level-filter"
                        value={auditLevel}
                        onChange={(e) => {
                          const next = e.target.value as '' | AuditLogLevel;
                          setAuditLevel(next);
                          void fetchAuditLogs(next, auditCategory);
                        }}
                      >
                        <option value="">الكل</option>
                        <option value="INFO">INFO</option>
                        <option value="WARN">WARN</option>
                        <option value="ERROR">ERROR</option>
                      </select>
                    </Tooltip>
                  </label>

                  <label className="field-label">
                    <span>الفئة</span>
                    <Tooltip content="تصفية حسب فئة الحدث">
                      <select
                        className="field-select"
                        data-testid="audit-category-filter"
                        value={auditCategory}
                        onChange={(e) => {
                          const next = e.target.value as '' | AuditLogCategory;
                          setAuditCategory(next);
                          void fetchAuditLogs(auditLevel, next);
                        }}
                      >
                        <option value="">الكل</option>
                        {AUDIT_CATEGORIES.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                    </Tooltip>
                  </label>

                  <div className="flex items-end">
                    <Tooltip content="تحديث سجل الأحداث">
                      <button
                        type="button"
                        className="btn"
                        disabled={!isOnline || auditBusy}
                        onClick={() => {
                          void fetchAuditLogs();
                        }}
                      >
                        <IconRefresh size="sm" />
                        <span>تحديث</span>
                      </button>
                    </Tooltip>
                  </div>
                </div>

                {auditError && (
                  <div className="status-note is-error">{auditError}</div>
                )}

                {auditLogs.length === 0 ? (
                  <div className="empty-state" data-testid="audit-logs-empty">
                    <span>
                      {auditBusy
                        ? 'جاري تحميل الأحداث...'
                        : 'لا توجد أحداث مطابقة للتصفية الحالية.'}
                    </span>
                  </div>
                ) : (
                  <div
                    data-testid="audit-logs-list"
                    className="border border-[var(--border-hairline)] rounded-[var(--r-control)] overflow-hidden"
                  >
                    {auditLogs.map((entry) => (
                      <div key={entry.id} className="audit-log-row">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="target-tag nums">{entry.level}</span>
                            <span className="target-tag nums">
                              {entry.category}
                            </span>
                            <strong className="nums">{entry.event_name}</strong>
                          </div>
                          <span className="panel-meta nums" dir="ltr">
                            {entry.created_at.slice(0, 19).replace('T', ' ')}
                          </span>
                        </div>
                        <span>{entry.summary}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Local Client Diagnostics & Latency Log */}
          <div
            className="settings-row is-vertical"
            data-testid="settings-diagnostics-section"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="settings-row-info">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="settings-row-title">
                    سجل التشخيص والأداء (محلي)
                  </span>
                  <span className="target-tag nums">
                    {diagStats.totalEvents} حدث
                    {diagStats.errorCount > 0
                      ? ` · ${diagStats.errorCount} خطأ`
                      : ''}
                  </span>
                </div>
                <span className="settings-row-desc">
                  يسجل أزمنة الشبكة والخادم وقاعدة البيانات والأخطاء محلياً على جهازك فقط (بدون أي بيانات شخصية أو كلمات سر).
                </span>
              </div>
              <Tooltip
                content={diagOpen ? 'إخفاء سجل التشخيص' : 'عرض سجل التشخيص'}
                description="يعرض مؤشرات الأداء وتفاصيل الطلبات لهذه الجلسة."
              >
                <button
                  type="button"
                  className="btn"
                  data-testid="toggle-diagnostics-btn"
                  onClick={() => setDiagOpen((prev) => !prev)}
                >
                  <span>{diagOpen ? 'إخفاء' : 'عرض السجل'}</span>
                </button>
              </Tooltip>
            </div>

            {diagOpen && (
              <div className="flex flex-col gap-3">
                <div className="diag-metrics-grid nums">
                  <div className="diag-metric-cell">
                    <span className="panel-meta">متوسط الشبكة</span>
                    <strong>
                      {diagStats.avgNetMs !== null
                        ? `${diagStats.avgNetMs} ms`
                        : '—'}
                    </strong>
                  </div>
                  <div className="diag-metric-cell">
                    <span className="panel-meta">أقصى استجابة</span>
                    <strong>
                      {diagStats.maxNetMs !== null
                        ? `${diagStats.maxNetMs} ms`
                        : '—'}
                    </strong>
                  </div>
                  <div className="diag-metric-cell">
                    <span className="panel-meta">متوسط DB</span>
                    <strong>
                      {diagStats.avgDbMs !== null
                        ? `${diagStats.avgDbMs} ms`
                        : '—'}
                    </strong>
                  </div>
                  <div className="diag-metric-cell">
                    <span className="panel-meta">التخزين المحلي</span>
                    <strong>
                      {diagStats.avgIdbMs !== null
                        ? `${diagStats.avgIdbMs} ms`
                        : '—'}
                    </strong>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Tooltip
                    content="نسخ تقرير التشخيص"
                    description="ينسخ سجل الأزمنة والأحداث المحلية بصيغة نصية واضحة للمطور."
                  >
                    <button
                      type="button"
                      className="btn btn-live"
                      data-testid="copy-diagnostics-btn"
                      disabled={diagEvents.length === 0}
                      onClick={() => {
                        void handleCopyDebugReport();
                      }}
                    >
                      <IconCopy size="sm" />
                      <span>نسخ التقرير للمطور</span>
                    </button>
                  </Tooltip>
                  <Tooltip
                    content="مسح سجل التشخيص المحلي"
                    description="يحذف أحداث الأداء المسجلة في هذه الجلسة فقط."
                  >
                    <button
                      type="button"
                      className="btn"
                      data-testid="clear-diagnostics-btn"
                      disabled={diagEvents.length === 0}
                      onClick={() => {
                        clearDebugEvents();
                        setDiagCopyFeedback('تم مسح السجل المحلي.');
                      }}
                    >
                      <IconTrash size="sm" />
                      <span>مسح السجل</span>
                    </button>
                  </Tooltip>
                  {diagCopyFeedback && (
                    <span className="panel-meta" role="status">
                      {diagCopyFeedback}
                    </span>
                  )}
                </div>

                {diagEvents.length === 0 ? (
                  <span className="panel-meta">
                    لا توجد أحداث مسجلة بعد في هذه الجلسة.
                  </span>
                ) : (
                  <div className="diag-events-list" dir="ltr">
                    {[...diagEvents]
                      .reverse()
                      .slice(0, 40)
                      .map((ev) => (
                        <div
                          key={ev.id}
                          className={`diag-event-row is-${ev.level}`}
                        >
                          <span className="diag-ev-time nums">
                            {ev.ts.slice(11, 19)}
                          </span>
                          <span className={`diag-ev-level is-${ev.level}`}>
                            {ev.level.toUpperCase()}
                          </span>
                          <span className="diag-ev-name">{ev.name}</span>
                          {ev.status !== undefined && (
                            <span className="diag-ev-chip nums">
                              HTTP {ev.status}
                            </span>
                          )}
                          {ev.netMs !== undefined && (
                            <span className="diag-ev-chip nums">
                              net {ev.netMs}ms
                            </span>
                          )}
                          {ev.serverMs !== undefined && (
                            <span className="diag-ev-chip nums">
                              srv {ev.serverMs}ms
                            </span>
                          )}
                          {ev.dbMs !== undefined && (
                            <span className="diag-ev-chip nums">
                              db {ev.dbMs}ms
                            </span>
                          )}
                          {ev.idbMs !== undefined && (
                            <span className="diag-ev-chip nums">
                              idb {ev.idbMs}ms
                            </span>
                          )}
                          {ev.detail && (
                            <span className="diag-ev-detail">{ev.detail}</span>
                          )}
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Group 4: Account & Security */}
      <section
        className="settings-group"
        data-testid="settings-account-section"
        aria-labelledby="account-security-group"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="account-security-group" className="settings-group-title">
              الحساب والأمان
            </h3>
            <p className="settings-group-desc">
              إدارة كلمة المرور وجلسة الدخول على هذا المتصفح.
            </p>
          </div>
          {currentUser && (
            <div className="settings-group-actions">
              <span
                className="target-tag nums"
                data-testid="settings-user-badge"
              >
                <bdi dir="ltr">@{currentUser.username}</bdi>
              </span>
            </div>
          )}
        </div>

        <div className="settings-group-body">
          <div className="settings-row is-vertical">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="settings-row-info">
                <span className="settings-row-title">كلمة المرور والجلسات</span>
                <span className="settings-row-desc">
                  تغيير كلمة المرور يبقي جلستك الحالية مفتوحة وينهى جميع الجلسات على الأجهزة الأخرى فوراً.
                </span>
              </div>
              <Tooltip
                content={pwFormOpen ? 'إخفاء نموذج كلمة المرور' : 'تغيير كلمة المرور'}
                description="يسمح بتحديث كلمة المرور وإلغاء الجلسات القديمة على بقية الأجهزة."
              >
                <button
                  type="button"
                  className="btn"
                  data-testid="change-password-toggle-btn"
                  aria-expanded={pwFormOpen}
                  disabled={!isOnline}
                  onClick={() => {
                    setPwFormOpen((prev) => !prev);
                    setPwFeedback(null);
                  }}
                >
                  <span>{pwFormOpen ? 'إخفاء' : 'تغيير كلمة المرور'}</span>
                </button>
              </Tooltip>
            </div>

            {pwFormOpen && (
              <form
                className="password-change-form"
                data-testid="change-password-form"
                onSubmit={(e) => {
                  void handleChangePassword(e);
                }}
                noValidate
              >
                <div className="field-grid">
                  <label className="field-label">
                    <span>كلمة المرور الحالية</span>
                    <input
                      type="password"
                      className="field-input"
                      autoComplete="current-password"
                      data-testid="current-password-input"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                    />
                  </label>
                  <label className="field-label">
                    <span>كلمة المرور الجديدة (6 أحرف على الأقل)</span>
                    <input
                      type="password"
                      className="field-input"
                      autoComplete="new-password"
                      data-testid="new-password-input"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                  </label>
                  <label className="field-label">
                    <span>تأكيد كلمة المرور الجديدة</span>
                    <input
                      type="password"
                      className="field-input"
                      autoComplete="new-password"
                      data-testid="confirm-new-password-input"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                    />
                  </label>
                </div>
                {pwFeedback && (
                  <div
                    className={`status-note ${pwFeedback.isError ? 'is-error' : ''}`}
                    data-testid="change-password-feedback"
                    role="status"
                  >
                    {pwFeedback.text}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Tooltip
                    content="حفظ كلمة المرور الجديدة"
                    description="يعتمد كلمة المرور الجديدة ويُبطل جلسات الأجهزة الأخرى."
                  >
                    <button
                      type="submit"
                      className="btn btn-live"
                      data-testid="change-password-submit-btn"
                      disabled={!isOnline || pwBusy}
                      aria-busy={pwBusy}
                    >
                      {pwBusy && (
                        <span className="btn-spinner" aria-hidden="true" />
                      )}
                      <span>
                        {pwBusy ? 'جاري التحديث...' : 'حفظ كلمة المرور الجديدة'}
                      </span>
                    </button>
                  </Tooltip>
                </div>
              </form>
            )}
          </div>

          {isIosA2hsPromptVisible && (
            <div className="settings-row is-vertical">
              <div className="confirm-banner" role="note">
                <strong>{AR_STRINGS.sync.iosAddToHomeTitle}</strong>
                <span>{AR_STRINGS.sync.iosAddToHomeBody}</span>
              </div>
            </div>
          )}

          {syncBadge.activeCount > 0 && (
            <div className="settings-row is-vertical">
              <div
                className="confirm-banner"
                data-testid="signout-unsynced-warning"
                role="alert"
              >
                <div className="flex items-center gap-2">
                  <IconExpiredAlert size="sm" />
                  <span>{AR_STRINGS.settings.signOutUnsyncedWarning}</span>
                </div>
                <div>
                  <Tooltip content="تنزيل نسخة الطوارئ قبل الخروج">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void handleEmergencyExport();
                      }}
                    >
                      <IconDownload size="sm" />
                      <span>{AR_STRINGS.settings.exportEmergencyButton}</span>
                    </button>
                  </Tooltip>
                </div>
              </div>
            </div>
          )}

          <div className="settings-row is-vertical">
            {confirmSignOut ? (
              <div
                className="confirm-banner"
                data-testid="signout-confirm-banner"
                role="alert"
              >
                <span>
                  هل تريد تأكيد تسجيل الخروج؟ سيتم إنهاء الجلسة ومسح البيانات المخزنة محلياً على هذا المتصفح.
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <Tooltip
                    content="تأكيد تسجيل الخروج"
                    description="ينهي الجلسة ويمسح نسخة IndexedDB المحلية من هذا الجهاز."
                  >
                    <button
                      type="button"
                      className="btn btn-danger"
                      data-testid="signout-confirm-btn"
                      disabled={signingOut}
                      onClick={() => {
                        void handleSignOut();
                      }}
                    >
                      <IconLogOut size="sm" />
                      <span>
                        {signingOut
                          ? 'جاري تسجيل الخروج...'
                          : 'تأكيد تسجيل الخروج'}
                      </span>
                    </button>
                  </Tooltip>
                  <Tooltip content="إلغاء تسجيل الخروج">
                    <button
                      type="button"
                      className="btn"
                      disabled={signingOut}
                      onClick={() => setConfirmSignOut(false)}
                    >
                      إلغاء
                    </button>
                  </Tooltip>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="settings-row-info">
                  <span className="settings-row-title">
                    {AR_STRINGS.settings.signOutButton}
                  </span>
                  <span className="settings-row-desc">
                    تسجيل الخروج يمسح البيانات المخزنة محلياً على هذا المتصفح بعد إنهاء الجلسة.
                  </span>
                </div>

                <Tooltip
                  content="تسجيل الخروج"
                  description="يفتح خطوة التأكيد لإنهاء الجلسة ومسح البيانات المحلية من المتصفح."
                >
                  <button
                    type="button"
                    className="btn btn-danger"
                    data-testid="signout-btn"
                    disabled={signingOut}
                    onClick={() => setConfirmSignOut(true)}
                  >
                    <IconLogOut size="sm" />
                    <span>{AR_STRINGS.settings.signOutButton}</span>
                  </button>
                </Tooltip>
              </div>
            )}
          </div>
        </div>
      </section>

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
    </div>
  );
}
