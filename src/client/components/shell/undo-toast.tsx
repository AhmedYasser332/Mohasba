'use client';

import React from 'react';
import { AR_STRINGS } from '@/domain';
import { IconX } from '../icons';
import { Tooltip } from '../tooltip';

interface FloatingStatusToastProps {
  message: string;
  isError: boolean;
  signedOutNotice: boolean;
  onDismiss: () => void;
}

export function FloatingStatusToast({
  message,
  isError,
  signedOutNotice,
  onDismiss,
}: FloatingStatusToastProps) {
  return (
    <div
      className={`floating-status-toast ${isError ? 'is-error' : ''}`}
      data-testid="status-message"
      role={isError ? 'alert' : 'status'}
      aria-live={isError ? 'assertive' : 'polite'}
    >
      <span className="floating-status-toast-text">
        {message}
        {signedOutNotice && <span className="sr-only"> signed_out</span>}
      </span>
      <Tooltip content="إغلاق التنبيه" description="إخفاء رسالة الحالة الحالية">
        <button
          type="button"
          className="btn btn-icon notice-dismiss-btn"
          aria-label="إغلاق التنبيه"
          onClick={onDismiss}
        >
          <IconX size="sm" />
        </button>
      </Tooltip>
    </div>
  );
}

interface UndoToastProps {
  toastId: string;
  label: string;
  onUndo: () => void;
  onDismiss: () => void;
}

export function UndoToast({
  toastId,
  label,
  onUndo,
  onDismiss,
}: UndoToastProps) {
  return (
    <div
      key={toastId}
      className="undo-toast"
      data-testid="undo-toast"
      role="status"
      aria-live="polite"
    >
      <div className="undo-toast-body">
        <span>{label}</span>
        <div className="undo-toast-actions">
          <Tooltip
            content="تراجع عن آخر تعديل"
            description="إرجاع الحالة السابقة قبل هذا التعديل"
            shortcutId="undo"
          >
            <button
              type="button"
              className="undo-btn"
              data-testid="undo-toast-btn"
              onClick={onUndo}
            >
              {AR_STRINGS.street.undoAction}
            </button>
          </Tooltip>
          <Tooltip
            content="إغلاق إشعار التراجع"
            description="إخفاء الإشعار دون التراجع عن التعديل"
          >
            <button
              type="button"
              className="undo-dismiss-btn"
              aria-label="إغلاق إشعار التراجع"
              onClick={onDismiss}
            >
              <IconX size="sm" />
            </button>
          </Tooltip>
        </div>
      </div>
      <div className="undo-progress" />
    </div>
  );
}
