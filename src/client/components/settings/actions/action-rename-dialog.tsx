'use client';

import React from 'react';
import { AR_STRINGS, type Action } from '@/domain';
import { AppDialog } from '../../app-dialog';
import { IconChevronLeft, IconChevronRight, IconCross } from '../../icons';
import { Tooltip } from '../../tooltip';
import { formatUnsavedCountLabel } from './actions-form-utils';

interface ActionRenameDialogProps {
  renameTarget: Action | null;
  renameTitle: string;
  onRenameTitleChange: (value: string) => void;
  renameNavIndex: number;
  totalNavCount: number;
  isOnline: boolean;
  busy: boolean;
  saveAllBusy?: boolean;
  unsavedCount: number;
  otherUnsavedCount: number;
  onClose: () => void;
  onNavigateBy: (delta: -1 | 1) => void;
  onSubmit: (e: React.FormEvent) => void;
  onDiscardAllDrafts: () => void;
  onSaveAllDrafts: () => void;
}

export function ActionRenameDialog({
  renameTarget,
  renameTitle,
  onRenameTitleChange,
  renameNavIndex,
  totalNavCount,
  isOnline,
  busy,
  saveAllBusy = false,
  unsavedCount,
  otherUnsavedCount,
  onClose,
  onNavigateBy,
  onSubmit,
  onDiscardAllDrafts,
  onSaveAllDrafts,
}: ActionRenameDialogProps) {
  return (
    <AppDialog
      open={Boolean(renameTarget)}
      canDismiss={!busy}
      onRequestClose={onClose}
      className="app-dialog"
      aria-labelledby="simple-rename-title"
    >
      {renameTarget && (
        <form onSubmit={onSubmit}>
          <div className="dialog-head">
            <div className="dialog-head-main">
              <h2 className="dialog-title" id="simple-rename-title">
                {AR_STRINGS.settings.simpleRenameAction}
              </h2>
              {renameNavIndex >= 0 && (
                <div
                  className="dialog-nav-group"
                  role="group"
                  aria-label="التنقل بين الأعمال"
                >
                  <Tooltip content="العمل السابق" shortcut={['Alt', '→']}>
                    <button
                      type="button"
                      className="btn btn-icon dialog-nav-btn"
                      data-testid="dialog-nav-prev"
                      aria-label="العمل السابق"
                      disabled={busy || renameNavIndex <= 0}
                      onClick={() => onNavigateBy(-1)}
                    >
                      <IconChevronRight size="sm" />
                    </button>
                  </Tooltip>
                  <span
                    className="dialog-nav-counter nums"
                    data-testid="dialog-nav-counter"
                  >
                    <bdi dir="ltr">
                      {renameNavIndex + 1} / {totalNavCount}
                    </bdi>
                  </span>
                  <Tooltip content="العمل التالي" shortcut={['Alt', '←']}>
                    <button
                      type="button"
                      className="btn btn-icon dialog-nav-btn"
                      data-testid="dialog-nav-next"
                      aria-label="العمل التالي"
                      disabled={busy || renameNavIndex >= totalNavCount - 1}
                      onClick={() => onNavigateBy(1)}
                    >
                      <IconChevronLeft size="sm" />
                    </button>
                  </Tooltip>
                </div>
              )}
            </div>
            <Tooltip content="إغلاق" shortcut={['Esc']}>
              <button
                type="button"
                className="btn btn-icon"
                aria-label="إغلاق"
                disabled={busy}
                onClick={onClose}
              >
                <IconCross size="sm" />
              </button>
            </Tooltip>
          </div>
          <div className="dialog-body">
            <span className="panel-meta">
              يغيّر الاسم الظاهر فقط دون إنشاء نسخة هدف جديدة أو فترة تكيّف.
            </span>
            <label className="field-label">
              <span>الاسم الجديد</span>
              <input
                type="text"
                className="field-input"
                data-testid="action-rename-input"
                required
                maxLength={120}
                disabled={!isOnline || busy}
                value={renameTitle}
                onChange={(e) => onRenameTitleChange(e.target.value)}
              />
            </label>
          </div>
          <div
            className={`dialog-foot ${otherUnsavedCount > 0 ? 'has-unsaved-bar' : ''}`}
          >
            {otherUnsavedCount > 0 && (
              <div className="dialog-unsaved-footer-bar">
                <span className="actions-unsaved-bar-text nums">
                  {formatUnsavedCountLabel(unsavedCount)}
                </span>
                <div className="actions-unsaved-bar-actions">
                  <button
                    type="button"
                    className="btn"
                    data-testid="actions-discard-all-btn"
                    disabled={saveAllBusy}
                    onClick={onDiscardAllDrafts}
                  >
                    تجاهل التعديلات
                  </button>
                  <button
                    type="button"
                    className="btn btn-live nums"
                    data-testid="actions-save-all-btn"
                    aria-busy={saveAllBusy}
                    disabled={!isOnline || saveAllBusy}
                    onClick={onSaveAllDrafts}
                  >
                    {saveAllBusy && (
                      <span className="btn-spinner" aria-hidden="true" />
                    )}
                    <span>
                      {saveAllBusy
                        ? 'جاري الحفظ...'
                        : `حفظ الكل (${unsavedCount})`}
                    </span>
                  </button>
                </div>
              </div>
            )}
            <div className="dialog-foot-actions-row">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={onClose}
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="btn btn-live"
                data-testid="action-rename-save"
                aria-busy={busy}
                disabled={!isOnline || busy}
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ الاسم'}</span>
              </button>
            </div>
          </div>
        </form>
      )}
    </AppDialog>
  );
}
