'use client';

import React from 'react';
import type { ExportSnapshot } from '@/domain';
import { AppDialog } from '../../app-dialog';

export interface PendingImportPreview {
  fileName: string;
  parsed: Partial<ExportSnapshot>;
  periodsCount: number;
  actionsCount: number;
  targetsCount: number;
  alarmRulesCount: number;
  logsCount: number;
}

export function BackupImportPreviewDialog({
  preview,
  importBusy,
  isOnline,
  onClose,
  onConfirmImport,
}: {
  preview: PendingImportPreview | null;
  importBusy: boolean;
  isOnline: boolean;
  onClose: () => void;
  onConfirmImport: () => void;
}) {
  return (
    <AppDialog
      open={preview !== null}
      canDismiss={!importBusy}
      onRequestClose={onClose}
      aria-labelledby="import-preview-title"
    >
      <div className="dialog-header">
        <h3 id="import-preview-title" className="dialog-title">
          تأكيد استيراد النسخة الاحتياطية
        </h3>
      </div>
      <div className="dialog-body space-y-3 text-sm">
        {preview && (
          <>
            <p className="m-0 text-[var(--ink-secondary)]">
              الملف: <strong dir="ltr">{preview.fileName}</strong>
            </p>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded border border-[var(--border-hairline)] p-2">
                الفترات: <strong className="nums">{preview.periodsCount}</strong>
              </div>
              <div className="rounded border border-[var(--border-hairline)] p-2">
                الأعمال: <strong className="nums">{preview.actionsCount}</strong>
              </div>
              <div className="rounded border border-[var(--border-hairline)] p-2">
                نسخ الأهداف:{' '}
                <strong className="nums">{preview.targetsCount}</strong>
              </div>
              <div className="rounded border border-[var(--border-hairline)] p-2">
                السجلات اليومية:{' '}
                <strong className="nums">{preview.logsCount}</strong>
              </div>
              {preview.alarmRulesCount > 0 && (
                <div className="rounded border border-[var(--border-hairline)] p-2 col-span-2">
                  المنبهات المخصصة:{' '}
                  <strong className="nums">{preview.alarmRulesCount}</strong>
                </div>
              )}
            </div>
            <p className="m-0 text-xs text-[var(--ink-secondary)] leading-relaxed">
              سيتم دمج السجلات والأعمال مع جدولك الحالي، وتحديث إعدادات الموقع
              والمواقيت، ومزامنة الأجهزة الأخرى المرتبطة بحسابك.
            </p>
          </>
        )}
      </div>
      <div className="dialog-footer">
        <button
          type="button"
          className="btn"
          disabled={importBusy}
          onClick={onClose}
        >
          إلغاء
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={importBusy || !isOnline}
          onClick={onConfirmImport}
        >
          بدء الاستيراد
        </button>
      </div>
    </AppDialog>
  );
}
