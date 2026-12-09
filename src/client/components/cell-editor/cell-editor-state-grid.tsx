'use client';

import React from 'react';
import { AR_STRINGS } from '@/domain';
import { IconCheck, IconCross, IconDash, IconQadaa } from '../icons';
import type { EditorChoice } from './cell-editor-types';

interface CellEditorStateGridProps {
  isQadaaEligible: boolean;
  isDefaultOff: boolean;
  choice: EditorChoice;
  activeStateTabChoice: EditorChoice;
  dismissQadaa: boolean;
  saving: boolean;
  assignStateButtonRef: (
    index: number,
    buttonChoice: EditorChoice,
  ) => (el: HTMLButtonElement | null) => void;
  onSelectChip: (nextChoice: EditorChoice) => void;
  onQuickCommitChip: (nextChoice: EditorChoice) => void;
  onStateButtonKeyDown: (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => void;
  onDismissQadaaChange: (checked: boolean) => void;
  onFieldEnter: (e: React.KeyboardEvent<HTMLElement>) => void;
}

export function CellEditorStateGrid({
  isQadaaEligible,
  isDefaultOff,
  choice,
  activeStateTabChoice,
  dismissQadaa,
  saving,
  assignStateButtonRef,
  onSelectChip,
  onQuickCommitChip,
  onStateButtonKeyDown,
  onDismissQadaaChange,
  onFieldEnter,
}: CellEditorStateGridProps) {
  return (
    <>
      <div className="state-grid" role="group" aria-label="حالة الخلية">
        <button
          ref={assignStateButtonRef(0, 'DONE')}
          type="button"
          tabIndex={activeStateTabChoice === 'DONE' ? 0 : -1}
          className={`btn ${choice === 'DONE' ? 'btn-live' : ''}`}
          aria-pressed={choice === 'DONE'}
          disabled={saving}
          onClick={() => onSelectChip('DONE')}
          onDoubleClick={() => onQuickCommitChip('DONE')}
          onKeyDown={(e) => onStateButtonKeyDown(e, 0)}
        >
          <IconCheck size="sm" />
          <span>{AR_STRINGS.statuses.DONE}</span>
        </button>

        <button
          ref={assignStateButtonRef(1, 'MISSED')}
          type="button"
          tabIndex={activeStateTabChoice === 'MISSED' ? 0 : -1}
          className={`btn ${choice === 'MISSED' ? 'btn-danger' : ''}`}
          aria-pressed={choice === 'MISSED'}
          disabled={saving}
          onClick={() => onSelectChip('MISSED')}
          onDoubleClick={() => onQuickCommitChip('MISSED')}
          onKeyDown={(e) => onStateButtonKeyDown(e, 1)}
        >
          <IconCross size="sm" />
          <span>{AR_STRINGS.statuses.MISSED}</span>
        </button>

        {isQadaaEligible && (
          <button
            ref={assignStateButtonRef(2, 'QADAA_DONE')}
            type="button"
            tabIndex={activeStateTabChoice === 'QADAA_DONE' ? 0 : -1}
            className={`btn ${choice === 'QADAA_DONE' ? 'btn-live' : ''}`}
            aria-pressed={choice === 'QADAA_DONE'}
            disabled={saving}
            onClick={() => onSelectChip('QADAA_DONE')}
            onDoubleClick={() => onQuickCommitChip('QADAA_DONE')}
            onKeyDown={(e) => onStateButtonKeyDown(e, 2)}
          >
            <IconQadaa size="sm" />
            <span>{AR_STRINGS.statuses.QADAA_DONE}</span>
          </button>
        )}

        <button
          ref={assignStateButtonRef(isQadaaEligible ? 3 : 2, 'DISABLED')}
          type="button"
          tabIndex={activeStateTabChoice === 'DISABLED' ? 0 : -1}
          className={`btn ${choice === 'DISABLED' ? 'btn-primary' : ''}`}
          aria-pressed={choice === 'DISABLED'}
          disabled={saving}
          onClick={() => onSelectChip('DISABLED')}
          onDoubleClick={() => onQuickCommitChip('DISABLED')}
          onKeyDown={(e) => onStateButtonKeyDown(e, isQadaaEligible ? 3 : 2)}
        >
          <IconDash size="sm" />
          <span>معذور / تعطيل اليوم</span>
        </button>

        <button
          ref={assignStateButtonRef(isQadaaEligible ? 4 : 3, 'EMPTY')}
          type="button"
          tabIndex={activeStateTabChoice === 'EMPTY' ? 0 : -1}
          className={`btn ${choice === 'EMPTY' ? 'btn-primary' : ''}`}
          aria-pressed={choice === 'EMPTY'}
          disabled={saving}
          onClick={() => onSelectChip('EMPTY')}
          onDoubleClick={() => onQuickCommitChip('EMPTY')}
          onKeyDown={(e) => onStateButtonKeyDown(e, isQadaaEligible ? 4 : 3)}
        >
          <span>
            {isDefaultOff ? 'تفعيل هذا اليوم (فارغ)' : 'مسح الحالة (فارغ)'}
          </span>
        </button>
      </div>

      <p className="panel-meta m-0 text-xs">
        «معذور» يستبعد اليوم من الإحصائيات دون فوات، و«مسح» يعيد الخلية فارغة
        {isQadaaEligible ? '، و«فات» يضيف العمل لقائمة القضاء.' : '.'}
      </p>

      {choice === 'MISSED' && isQadaaEligible && (
        <label
          className="pref-toggle-card"
          data-testid="cell-editor-dismiss-qadaa-wrap"
        >
          <input
            type="checkbox"
            data-testid="cell-editor-dismiss-qadaa"
            checked={dismissQadaa}
            disabled={saving}
            onChange={(e) => onDismissQadaaChange(e.target.checked)}
            onKeyDown={onFieldEnter}
          />
          <span className="pref-toggle-text">
            <span className="pref-heading">
              تجاوز القضاء هذه المرة (فائت بدون قضاء)
            </span>
            <span className="pref-helper">
              يبقى محسوباً فائتاً في الجدول والتحليلات، ولا يظهر في قائمة القضاء.
            </span>
          </span>
        </label>
      )}
    </>
  );
}
