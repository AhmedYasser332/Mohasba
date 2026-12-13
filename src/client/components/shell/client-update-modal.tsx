'use client';

import React, { useEffect, useState } from 'react';
import { APP_VERSION } from '@/domain/changelog';
import { exportLocalEmergencyBackupFromIdb } from '../../db/emergency-export';
import {
  clearClientUpdateRequired,
  getClientUpdateRequiredState,
  subscribeClientUpdateRequired,
  type ClientUpdateRequiredInfo,
} from '../../runtime/client-update-bus';
import { downloadJsonBlob } from '../../utils/download';
import { AppDialog } from '../app-dialog';
import { IconDownload, IconExpiredAlert } from '../icons';

export function ClientUpdateModal() {
  const [info, setInfo] = useState<ClientUpdateRequiredInfo | null>(() =>
    getClientUpdateRequiredState(),
  );
  const [exportBusy, setExportBusy] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  useEffect(() => {
    return subscribeClientUpdateRequired((next) => {
      setInfo(next);
      if (next) {
        setExportFeedback(null);
      }
    });
  }, []);

  const handleEmergencyBackup = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      const backup = await exportLocalEmergencyBackupFromIdb();
      const stamp = new Date().toISOString().slice(0, 10);
      downloadJsonBlob(backup, `mohasba-emergency-backup-${stamp}.json`);
      const logsCount =
        backup.counts?.daily_logs ?? backup.daily_logs?.length ?? 0;
      setExportFeedback({
        text: `تم حفظ نسخة احتياطية قابلة للاستعادة بالكامل (${logsCount} سجل، متضمنة التعديلات غير المتزامنة).`,
        isError: false,
      });
    } catch {
      setExportFeedback({
        text: 'تعذر تجهيز النسخة الاحتياطية المحلية — أعد المحاولة.',
        isError: true,
      });
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <AppDialog
      open={Boolean(info)}
      onRequestClose={() => clearClientUpdateRequired()}
      canDismiss={true}
      className="app-dialog"
      aria-labelledby="client-update-modal-title"
    >
      {info && (
        <div data-testid="client-update-modal">
          <div className="dialog-head">
            <div className="dialog-head-main flex items-center gap-2">
              <IconExpiredAlert size="sm" />
              <h2 id="client-update-modal-title" className="dialog-title">
                يلزم تحديث التطبيق للمتابعة
              </h2>
            </div>
          </div>

          <div className="dialog-body flex flex-col gap-3 text-sm leading-relaxed">
            <p className="m-0">
              إصدار التطبيق المثبت (<bdi dir="ltr">v{APP_VERSION}</bdi>) أقدم
              من الحد الأدنى المطلوب للخادم (
              <bdi dir="ltr">v{info.minClientVersion}</bdi>).
            </p>
            <p className="m-0 text-xs text-[var(--ink-secondary)]">
              تم إيقاف المزامنة مؤقتاً لحماية بياناتك؛ جميع تعديلاتك المحلية
              محفوظة بأمان على جهازك ولم يُفقد أي سجل. حدّث التطبيق ثم أعد
              الفتح لتكتمل المزامنة تلقائياً.
            </p>

            {exportFeedback && (
              <p
                role={exportFeedback.isError ? 'alert' : 'status'}
                className="m-0 text-xs p-2.5 rounded-[var(--r-control)]"
                style={{
                  background: exportFeedback.isError
                    ? 'var(--missed-fill)'
                    : 'var(--done-fill)',
                  color: exportFeedback.isError
                    ? 'var(--missed-ink)'
                    : 'var(--done-ink)',
                  border: `1px solid ${exportFeedback.isError ? 'var(--missed-border)' : 'var(--done-border)'}`,
                }}
              >
                {exportFeedback.text}
              </p>
            )}
          </div>

          <div className="dialog-actions flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-primary min-h-[44px] inline-flex items-center gap-2"
              disabled={exportBusy}
              data-testid="client-update-export-btn"
              onClick={() => {
                void handleEmergencyBackup();
              }}
            >
              <IconDownload size="sm" />
              <span>
                {exportBusy
                  ? 'جاري تجهيز النسخة...'
                  : 'تنزيل نسخة احتياطية كاملة (بدون إنترنت)'}
              </span>
            </button>

            <button
              type="button"
              className="btn min-h-[44px]"
              data-testid="client-update-dismiss-btn"
              onClick={() => clearClientUpdateRequired()}
            >
              تصفح بوضع القراءة فقط
            </button>
          </div>
        </div>
      )}
    </AppDialog>
  );
}
