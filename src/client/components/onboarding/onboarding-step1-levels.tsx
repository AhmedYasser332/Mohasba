'use client';

import React, { useRef } from 'react';
import {
  AR_STRINGS,
  TEMPLATE_CATALOG,
  type TemplateLevelId,
} from '@/domain';
import {
  ARABIC_NOUN_FORMS,
  formatArabicCount,
} from '../../utils/arabic-plural';
import { IconUpload } from '../icons';

interface OnboardingStep1LevelSelectorProps {
  selectedLevel: TemplateLevelId;
  isBlankMode: boolean;
  busy: boolean;
  onSelectLevel: (level: TemplateLevelId) => void;
  onSelectBlank: () => void;
  onImportFile: (e: React.ChangeEvent<HTMLInputElement>) => Promise<void>;
}

export function OnboardingStep1LevelSelector({
  selectedLevel,
  isBlankMode,
  busy,
  onSelectLevel,
  onSelectBlank,
  onImportFile,
}: OnboardingStep1LevelSelectorProps) {
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const handleLevelCardKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    // RTL visual flow: ArrowLeft moves to next card, ArrowRight moves to previous
    let nextIdx = -1;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % TEMPLATE_CATALOG.length;
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + TEMPLATE_CATALOG.length) % TEMPLATE_CATALOG.length;
    }
    if (nextIdx >= 0) {
      e.preventDefault();
      const nextMeta = TEMPLATE_CATALOG[nextIdx]!;
      onSelectLevel(nextMeta.id);
      const nextBtn =
        e.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
          `[data-testid="onboarding-level-${nextMeta.id}"]`,
        );
      nextBtn?.focus();
    }
  };

  return (
    <>
      <div
        className="onboarding-level-grid"
        role="radiogroup"
        aria-label="مستويات جدول المحاسبة"
      >
        {TEMPLATE_CATALOG.map((meta, idx) => {
          const active = !isBlankMode && selectedLevel === meta.id;
          const isTabStop = active || (isBlankMode && idx === 0);
          return (
            <button
              key={meta.id}
              type="button"
              role="radio"
              tabIndex={isTabStop ? 0 : -1}
              aria-checked={active}
              className={`onboarding-level-card ${active ? 'is-selected' : ''}`}
              data-testid={`onboarding-level-${meta.id}`}
              disabled={busy}
              onKeyDown={(e) => handleLevelCardKeyDown(e, idx)}
              onClick={() => onSelectLevel(meta.id)}
            >
              <div className="onboarding-level-head">
                <span className="onboarding-level-title">{meta.title}</span>
                <span className="onboarding-level-badge">{meta.badge}</span>
              </div>
              <div className="onboarding-level-subtitle">{meta.subtitle}</div>
              <p className="onboarding-level-desc">{meta.description}</p>
              <div className="onboarding-level-counts nums">
                <span>
                  {formatArabicCount(
                    meta.periodCount,
                    ARABIC_NOUN_FORMS.section,
                  )}
                </span>
                <span>
                  {formatArabicCount(meta.actionCount, ARABIC_NOUN_FORMS.action)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="onboarding-alt-bar">
        <button
          type="button"
          className={`btn ${isBlankMode ? 'btn-live' : ''}`}
          data-testid="onboarding-blank"
          disabled={busy}
          onClick={onSelectBlank}
        >
          <span>{AR_STRINGS.authAndOnboarding.onboardingBlank}</span>
        </button>

        <button
          type="button"
          className="btn"
          data-testid="onboarding-import"
          disabled={busy}
          onClick={() => importInputRef.current?.click()}
        >
          <IconUpload size="sm" />
          <span>
            استيراد نسخة احتياطية <bdi>JSON</bdi>
          </span>
        </button>
        <input
          ref={importInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            void onImportFile(e);
          }}
        />
      </div>
    </>
  );
}
