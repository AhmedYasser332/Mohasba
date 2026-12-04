'use client';

import React, { useState } from 'react';
import { useMohasba } from '../store/mohasba-provider';
import { AppDialog } from './app-dialog';
import { IconAlertTriangle, IconDownload, IconRefresh } from './icons';

export function EpochMismatchDialog() {
  const { epochMismatch, resolveEpochMismatch } = useMohasba();
  const [busyAction, setBusyAction] = useState<'export' | 'discard' | null>(
    null,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const open = epochMismatch !== null;

  const handleResolve = async (exportFirst: boolean) => {
    if (busyAction !== null) return;
    setErrorMessage(null);
    setBusyAction(exportFirst ? 'export' : 'discard');
    try {
      const res = await resolveEpochMismatch(exportFirst);
      if (res.ok) {
        setErrorMessage(null);
      } else {
        setErrorMessage(
          res.error ?? 'تعذر تحديث الجدول حالياً — أعد المحاولة.',
        );
      }
    } catch {
      setErrorMessage('تعذر إتمام العملية — أعد المحاولة.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <AppDialog
      open={open}
      onRequestClose={() => {}}
      canDismiss={false}
      className="app-dialog dialog-wide"
      aria-labelledby="epoch-mismatch-title"
      aria-describedby="epoch-mismatch-desc"
      data-testid="epoch-mismatch-dialog"
    >
      <div className="dialog-head">
        <h2
          className="dialog-title flex items-center gap-2"
          id="epoch-mismatch-title"
        >
          <IconAlertTriangle size="sm" />
          <span>تم تحديث أو إعادة تعيين الجدول على جهاز آخر</span>
        </h2>
      </div>

      <div className="dialog-body" id="epoch-mismatch-desc">
        {errorMessage && (
          <div
            className="status-note is-error"
            role="alert"
            data-testid="epoch-mismatch-error"
          >
            {errorMessage}
          </div>
        )}
        <p className="m-0 leading-relaxed">
          تمت إعادة تعيين الجدول أو استيراد نسخة احتياطية جديدة لحسابك من جهاز
          آخر، بينما ما تزال على هذا الجهاز تعديلات محلية معلّقة لم تُزامَن بعد.
        </p>
        <div className="confirm-banner" role="note">
          <span>
            حفاظاً على بياناتك، لن يتم مسح تعديلاتك المحلية تلقائياً. اختر
            تصدير التعديلات المعلّقة كملف JSON أولاً ثم تحديث الجدول، أو تجاهل
            التعديلات القديمة والمزامنة فوراً.
          </span>
        </div>
      </div>

      <div className="dialog-foot epoch-dialog-actions">
        <button
          type="button"
          className="btn"
          data-testid="epoch-discard-btn"
          disabled={busyAction !== null}
          aria-busy={busyAction === 'discard'}
          onClick={() => {
            void handleResolve(false);
          }}
        >
          {busyAction === 'discard' ? (
            <span className="btn-spinner" aria-hidden="true" />
          ) : (
            <IconRefresh size="sm" />
          )}
          <span>تجاهل التعديلات القديمة وتحديث الجدول الآن</span>
        </button>
        <button
          type="button"
          className="btn btn-live"
          data-testid="epoch-export-btn"
          disabled={busyAction !== null}
          aria-busy={busyAction === 'export'}
          onClick={() => {
            void handleResolve(true);
          }}
        >
          {busyAction === 'export' ? (
            <span className="btn-spinner" aria-hidden="true" />
          ) : (
            <IconDownload size="sm" />
          )}
          <span>تصدير التعديلات المعلّقة (JSON) ثم تحديث الجدول</span>
        </button>
      </div>
    </AppDialog>
  );
}
