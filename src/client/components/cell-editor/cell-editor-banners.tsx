'use client';

import React from 'react';
import { AR_STRINGS } from '@/domain';

interface CellEditorNoteAndBannersProps {
  note: string;
  noteTextareaRef: React.MutableRefObject<HTMLTextAreaElement | null>;
  confirmDisableOpen: boolean;
  confirmDiscardOpen: boolean;
  saving: boolean;
  onNoteChange: (val: string) => void;
  onConfirmDisable: () => void;
  onCancelDisable: () => void;
  onSave: () => void;
  onDiscardAndClose: () => void;
  onContinueEditing: () => void;
}

export function CellEditorNoteAndBanners({
  note,
  noteTextareaRef,
  confirmDisableOpen,
  confirmDiscardOpen,
  saving,
  onNoteChange,
  onConfirmDisable,
  onCancelDisable,
  onSave,
  onDiscardAndClose,
  onContinueEditing,
}: CellEditorNoteAndBannersProps) {
  return (
    <>
      {confirmDisableOpen && (
        <div className="confirm-banner" role="alert">
          <span>
            هذا اليوم مسجّل بالفعل. تعطيل اليوم سيمسح الحالة المسجلة
            ويستبعد الخلية من الإحصائيات.
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              className="btn btn-primary"
              onClick={onConfirmDisable}
              disabled={saving}
            >
              تأكيد التعطيل
            </button>
            <button
              type="button"
              className="btn"
              onClick={onCancelDisable}
            >
              تراجع عن التعطيل
            </button>
          </div>
        </div>
      )}

      <label className="flex flex-col gap-1">
        <span>ملاحظة اختيارية</span>
        <textarea
          ref={noteTextareaRef}
          className="field-textarea"
          maxLength={2000}
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.ctrlKey &&
              !e.metaKey &&
              !e.altKey
            ) {
              e.preventDefault();
              e.stopPropagation();
              onSave();
            }
          }}
          placeholder={AR_STRINGS.street.notePlaceholder}
        />
      </label>

      {confirmDiscardOpen && (
        <div
          className="confirm-banner"
          data-testid="cell-editor-unsaved-banner"
          role="alert"
        >
          <span>لديك تعديلات غير محفوظة</span>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-live"
              data-testid="cell-editor-save-and-close"
              disabled={saving}
              onClick={onSave}
            >
              حفظ وإغلاق
            </button>
            <button
              type="button"
              className="btn btn-danger"
              data-testid="cell-editor-discard"
              disabled={saving}
              onClick={onDiscardAndClose}
            >
              تجاهل التغييرات
            </button>
            <button
              type="button"
              className="btn"
              data-testid="cell-editor-continue"
              disabled={saving}
              onClick={onContinueEditing}
            >
              متابعة التعديل
            </button>
          </div>
        </div>
      )}
    </>
  );
}
