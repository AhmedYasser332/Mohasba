'use client';

import React from 'react';
import {
  TEMPLATE_CATALOG,
  type Action,
  type Period,
  type TargetVersion,
  type TemplateLevelId,
} from '@/domain';
import {
  ARABIC_NOUN_FORMS,
  formatArabicCount,
} from '../../utils/arabic-plural';
import { buildActionMetaBadges } from '../../utils/template-badges';
import {
  IconCheck,
  IconChevronDown,
  IconPlus,
  IconRefresh,
  IconX,
} from '../icons';
import {
  formatPeriodWindowBrief,
  type QuickCustomAction,
} from './onboarding-helpers';

interface OnboardingPreviewPanelProps {
  selectedLevel: TemplateLevelId;
  periods: readonly Period[];
  actionsByPeriodId: ReadonlyMap<string, Action[]>;
  customActionsByPeriodId: ReadonlyMap<string, QuickCustomAction[]>;
  targetByActionId: ReadonlyMap<string, TargetVersion>;
  excludedPeriodSet: ReadonlySet<string>;
  excludedActionSet: ReadonlySet<string>;
  selectionSummary: { keptPeriods: number; keptActions: number };
  previewExpanded: boolean;
  hasCustomizations: boolean;
  allExpanded: boolean;
  expandedPeriodIds: Readonly<Record<string, boolean>>;
  quickAddDrafts: Readonly<Record<string, string>>;
  previewSearch: string;
  busy: boolean;
  onTogglePreviewExpanded: () => void;
  onResetCustomizations: () => void;
  onToggleAllExpanded: () => void;
  onPreviewSearchChange: (val: string) => void;
  onTogglePeriodIncluded: (periodId: string) => void;
  onTogglePeriodExpanded: (periodId: string) => void;
  onToggleActionIncluded: (periodId: string, actionId: string) => void;
  onRemoveCustomAction: (localId: string) => void;
  onQuickAddDraftChange: (periodId: string, val: string) => void;
  onQuickAddAction: (periodId: string) => void;
}

export function OnboardingPreviewPanel({
  selectedLevel,
  periods,
  actionsByPeriodId,
  customActionsByPeriodId,
  targetByActionId,
  excludedPeriodSet,
  excludedActionSet,
  selectionSummary,
  previewExpanded,
  hasCustomizations,
  allExpanded,
  expandedPeriodIds,
  quickAddDrafts,
  previewSearch,
  busy,
  onTogglePreviewExpanded,
  onResetCustomizations,
  onToggleAllExpanded,
  onPreviewSearchChange,
  onTogglePeriodIncluded,
  onTogglePeriodExpanded,
  onToggleActionIncluded,
  onRemoveCustomAction,
  onQuickAddDraftChange,
  onQuickAddAction,
}: OnboardingPreviewPanelProps) {
  const normalizedSearch = previewSearch.trim().toLowerCase();

  const renderPeriodGroup = (
    side: 'TIME_BOUND' | 'DAILY_GROUP',
    heading: string,
  ) => {
    const groupPeriods = periods.filter((p) => {
      if (p.side !== side) return false;
      if (!normalizedSearch) return true;
      if (p.title.toLowerCase().includes(normalizedSearch)) return true;
      const base = actionsByPeriodId.get(p.id) ?? [];
      const custom = customActionsByPeriodId.get(p.id) ?? [];
      return (
        base.some((a) => a.title.toLowerCase().includes(normalizedSearch)) ||
        custom.some((c) => c.title.toLowerCase().includes(normalizedSearch))
      );
    });
    if (groupPeriods.length === 0) return null;

    return (
      <div className="onboarding-preview-group">
        <div className="schema-side-heading">{heading}</div>
        <div className="onboarding-period-list">
          {groupPeriods.map((period) => {
            const baseActions = actionsByPeriodId.get(period.id) ?? [];
            const customInPeriod = customActionsByPeriodId.get(period.id) ?? [];
            const periodMatchesSearch =
              !normalizedSearch ||
              period.title.toLowerCase().includes(normalizedSearch);
            const visibleBaseActions = periodMatchesSearch
              ? baseActions
              : baseActions.filter((a) =>
                  a.title.toLowerCase().includes(normalizedSearch),
                );
            const visibleCustomActions = periodMatchesSearch
              ? customInPeriod
              : customInPeriod.filter((c) =>
                  c.title.toLowerCase().includes(normalizedSearch),
                );

            const isPeriodExcluded = excludedPeriodSet.has(period.id);
            const totalCount = baseActions.length + customInPeriod.length;
            const keptCount = isPeriodExcluded
              ? 0
              : baseActions.filter((a) => !excludedActionSet.has(a.id)).length +
                customInPeriod.length;
            const isChecked = keptCount > 0 && keptCount === totalCount;
            const isIndeterminate = keptCount > 0 && keptCount < totalCount;
            const isExpanded =
              Boolean(normalizedSearch) || Boolean(expandedPeriodIds[period.id]);

            return (
              <div
                key={period.id}
                className={`onboarding-period-card ${keptCount === 0 ? 'is-excluded' : ''}`}
                data-testid={`preview-period-card-${period.id}`}
              >
                <div className="onboarding-period-head">
                  <label className="onboarding-period-check-wrap">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      ref={(el) => {
                        if (el) el.indeterminate = isIndeterminate;
                      }}
                      data-testid={`preview-period-toggle-${period.id}`}
                      aria-label={`تضمين ${period.title}`}
                      disabled={busy}
                      onChange={() => onTogglePeriodIncluded(period.id)}
                    />
                  </label>

                  <button
                    type="button"
                    className="onboarding-period-disclosure"
                    aria-expanded={isExpanded}
                    data-testid={`preview-period-expand-${period.id}`}
                    onClick={() => onTogglePeriodExpanded(period.id)}
                  >
                    <span className="onboarding-period-title-block">
                      <span className="onboarding-period-title">
                        {period.title}
                      </span>
                      <span className="onboarding-period-sub">
                        {formatPeriodWindowBrief(period)}
                      </span>
                    </span>
                    <span className="onboarding-period-right">
                      <span className="onboarding-period-count nums" dir="ltr">
                        {keptCount} / {totalCount}
                      </span>
                      <IconChevronDown
                        size="sm"
                        className={`accordion-chevron ${isExpanded ? '' : 'is-closed'}`}
                      />
                    </span>
                  </button>
                </div>

                {isExpanded && (
                  <div className="onboarding-period-body">
                    <div className="onboarding-actions-list">
                      {visibleBaseActions.map((action) => {
                        const checked =
                          !isPeriodExcluded && !excludedActionSet.has(action.id);
                        const badges = buildActionMetaBadges(
                          action,
                          targetByActionId,
                        );
                        return (
                          <label
                            key={action.id}
                            className={`onboarding-action-row ${checked ? '' : 'is-unchecked'}`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              data-testid={`preview-action-toggle-${action.id}`}
                              disabled={busy}
                              onChange={() =>
                                onToggleActionIncluded(period.id, action.id)
                              }
                            />
                            <span className="onboarding-action-title">
                              {action.title}
                            </span>
                            {badges.length > 0 && (
                              <span className="onboarding-action-badges">
                                {badges.map((badge) => (
                                  <span
                                    key={badge}
                                    className="onboarding-meta-pill nums"
                                  >
                                    {badge}
                                  </span>
                                ))}
                              </span>
                            )}
                          </label>
                        );
                      })}

                      {visibleCustomActions.map((custom) => (
                        <div
                          key={custom.localId}
                          className="onboarding-action-row is-custom"
                          data-testid="preview-custom-action-row"
                        >
                          <span
                            className="onboarding-custom-dot"
                            aria-hidden="true"
                          >
                            <IconCheck size="sm" />
                          </span>
                          <span className="onboarding-action-title">
                            <bdi>{custom.title}</bdi>
                          </span>
                          <span className="onboarding-action-badges">
                            <span className="onboarding-meta-pill">عمل مضاف</span>
                          </span>
                          <button
                            type="button"
                            className="btn btn-icon onboarding-remove-custom-btn"
                            aria-label={`حذف ${custom.title}`}
                            disabled={busy}
                            onClick={() => onRemoveCustomAction(custom.localId)}
                          >
                            <IconX size="sm" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="onboarding-quick-add">
                      <input
                        type="text"
                        className="field-input"
                        maxLength={120}
                        aria-label={`إضافة عمل سريع داخل ${period.title}`}
                        placeholder="إضافة عمل سريع..."
                        value={quickAddDrafts[period.id] ?? ''}
                        data-testid={`preview-quick-add-input-${period.id}`}
                        disabled={busy}
                        onChange={(e) =>
                          onQuickAddDraftChange(period.id, e.target.value)
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            onQuickAddAction(period.id);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn"
                        data-testid={`preview-quick-add-btn-${period.id}`}
                        disabled={
                          busy || !(quickAddDrafts[period.id] ?? '').trim()
                        }
                        onClick={() => onQuickAddAction(period.id)}
                      >
                        <IconPlus size="sm" />
                        <span>إضافة</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const timeGroupEl = renderPeriodGroup(
    'TIME_BOUND',
    'الفترات الموقوتة (المرتبطة بالصلاة)',
  );
  const dailyGroupEl = renderPeriodGroup(
    'DAILY_GROUP',
    'المجموعات اليومية والأسبوعية',
  );
  const hasSearchMatches = Boolean(timeGroupEl || dailyGroupEl);

  return (
    <div className="onboarding-preview" data-testid="onboarding-preview">
      <div className="onboarding-preview-bar">
        <div className="flex flex-col gap-0.5">
          <strong className="text-[0.875rem]">
            معاينة وتخصيص «
            {TEMPLATE_CATALOG.find((m) => m.id === selectedLevel)?.title}»
          </strong>
          <span
            className="panel-meta nums"
            data-testid="onboarding-selected-count"
          >
            المختار حالياً:{' '}
            {formatArabicCount(
              selectionSummary.keptActions,
              ARABIC_NOUN_FORMS.action,
            )}{' '}
            في{' '}
            {formatArabicCount(
              selectionSummary.keptPeriods,
              ARABIC_NOUN_FORMS.section,
            )}
          </span>
        </div>

        <div className="onboarding-preview-tools">
          <button
            type="button"
            className="btn"
            data-testid="onboarding-toggle-preview-panel"
            aria-expanded={previewExpanded}
            disabled={busy}
            onClick={onTogglePreviewExpanded}
          >
            <span>
              {previewExpanded
                ? 'إخفاء المعاينة'
                : 'معاينة وتخصيص الأعمال (اختياري)'}
            </span>
          </button>
          {previewExpanded && hasCustomizations && (
            <button
              type="button"
              className="btn"
              data-testid="onboarding-reset-preview"
              disabled={busy}
              onClick={onResetCustomizations}
            >
              <IconRefresh size="sm" />
              <span>استعادة الكل</span>
            </button>
          )}
          {previewExpanded && (
            <button
              type="button"
              className="btn"
              data-testid="onboarding-toggle-expand-all"
              aria-expanded={allExpanded}
              disabled={busy}
              onClick={onToggleAllExpanded}
            >
              <span>{allExpanded ? 'طي الكل' : 'توسيع الكل'}</span>
            </button>
          )}
        </div>
      </div>

      {previewExpanded && (
        <>
          <input
            type="search"
            className="field-input onboarding-search-input"
            aria-label="بحث داخل أعمال المستوى"
            placeholder="ابحث عن عمل أو فترة..."
            value={previewSearch}
            data-testid="onboarding-preview-search"
            disabled={busy}
            onChange={(e) => onPreviewSearchChange(e.target.value)}
          />
          {hasSearchMatches ? (
            <div className="onboarding-preview-columns">
              {timeGroupEl}
              {dailyGroupEl}
            </div>
          ) : (
            <div className="empty-state">
              <span>
                لا توجد نتائج مطابقة للبحث «{previewSearch.trim()}».
              </span>
            </div>
          )}
        </>
      )}

      <p className="panel-meta onboarding-preview-footnote m-0">
        يمكنك البدء مباشرة الآن وتعديل أو إضافة أي عمل بسهولة لاحقاً من الإعدادات.
      </p>
    </div>
  );
}
