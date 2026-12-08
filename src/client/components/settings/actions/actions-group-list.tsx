'use client';

import React from 'react';
import {
  resolveActiveTargetVersion,
  type Action,
  type Period,
  type TargetVersion,
} from '@/domain';
import type {
  PointerDndGroupDropProps,
  PointerDndHandleProps,
  PointerDndItemProps,
} from '../../../hooks/use-pointer-dnd';
import {
  IconArchive,
  IconChevronDown,
  IconEdit,
  IconGripVertical,
  IconPlus,
  IconRefresh,
  IconSettings,
  IconTarget,
  IconTrash,
} from '../../icons';
import { Tooltip } from '../../tooltip';
import { ROLE_LABELS, type ActionFormState } from './actions-form-utils';

interface ActionsGroupListProps {
  periodsCount: number;
  visiblePeriods: Period[];
  visibleActionsByPeriod: ReadonlyMap<string, Action[]>;
  targetVersions: TargetVersion[];
  effectiveToday: string;
  effectiveDrafts: Record<string, ActionFormState>;
  expandedPeriodIds: ReadonlySet<string>;
  allPeriodsExpanded: boolean;
  showArchived: boolean;
  archivedCount: number;
  isOnline: boolean;
  deleteBusy: boolean;
  onNavigateToPeriods?: () => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onToggleShowArchived: () => void;
  onOpenCreate: () => void;
  onTogglePeriodExpanded: (periodId: string) => void;
  onOpenRename: (action: Action) => void;
  onOpenEvolve: (action: Action) => void;
  onOpenEdit: (action: Action) => void;
  onToggleArchive: (action: Action) => void;
  onRequestDelete: (action: Action) => void;
  getHandleProps: (id: string) => PointerDndHandleProps;
  getItemProps: (id: string) => PointerDndItemProps;
  getGroupDropProps: (groupId: string) => PointerDndGroupDropProps;
}

export function ActionsGroupList({
  periodsCount,
  visiblePeriods,
  visibleActionsByPeriod,
  targetVersions,
  effectiveToday,
  effectiveDrafts,
  expandedPeriodIds,
  allPeriodsExpanded,
  showArchived,
  archivedCount,
  isOnline,
  deleteBusy,
  onNavigateToPeriods,
  onExpandAll,
  onCollapseAll,
  onToggleShowArchived,
  onOpenCreate,
  onTogglePeriodExpanded,
  onOpenRename,
  onOpenEvolve,
  onOpenEdit,
  onToggleArchive,
  onRequestDelete,
  getHandleProps,
  getItemProps,
  getGroupDropProps,
}: ActionsGroupListProps) {
  return (
    <section className="settings-group" aria-labelledby="actions-group-title">
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="actions-group-title" className="settings-group-title">
            قائمة الأعمال حسب الفترات
          </h3>
          <p className="settings-group-desc">
            اسحب من مقبض الترتيب لنقل العمل داخل الفترة أو بين الفترات؛ الأرشفة
            تحفظ السجل التاريخي بالكامل.
          </p>
        </div>
        <div className="settings-group-actions">
          <Tooltip
            content="توسيع كل الفترات"
            description="يفتح جميع مجموعات الفترات لعرض الأعمال بداخلها."
          >
            <button
              type="button"
              className="btn"
              data-testid="actions-expand-all-btn"
              disabled={visiblePeriods.length === 0 || allPeriodsExpanded}
              onClick={onExpandAll}
            >
              توسيع الفترات
            </button>
          </Tooltip>
          <Tooltip
            content="طيّ كل الفترات"
            description="يغلق جميع مجموعات الفترات للاختصار."
          >
            <button
              type="button"
              className="btn"
              data-testid="actions-collapse-all-btn"
              disabled={expandedPeriodIds.size === 0}
              onClick={onCollapseAll}
            >
              طيّ الفترات
            </button>
          </Tooltip>
          {archivedCount > 0 && (
            <Tooltip
              content={
                showArchived
                  ? 'إخفاء الأعمال المؤرشفة'
                  : 'عرض الأعمال المؤرشفة'
              }
              description="يُظهر أو يخفي الأعمال المؤرشفة لإمكانية استعادتها أو حذفها نهائياً."
            >
              <button
                type="button"
                className="btn"
                onClick={onToggleShowArchived}
              >
                {showArchived
                  ? 'إخفاء المؤرشف'
                  : `عرض المؤرشف (${archivedCount})`}
              </button>
            </Tooltip>
          )}
          <Tooltip
            content="إضافة عمل جديد"
            description={
              isOnline
                ? 'ينشئ عملاً جديداً ضمن الفترة المختارة مع تحديد خصائص القضاء والنسبة والمسجد.'
                : 'إضافة الأعمال متاحة أثناء الاتصال بالإنترنت فقط.'
            }
          >
            <button
              type="button"
              className="btn btn-live"
              data-testid="add-action-btn"
              disabled={!isOnline || periodsCount === 0}
              onClick={onOpenCreate}
            >
              <IconPlus size="sm" />
              <span>إضافة عمل</span>
            </button>
          </Tooltip>
        </div>
      </div>

      <div className="settings-group-body">
        {periodsCount === 0 && (
          <div className="notice-bar" data-testid="actions-blank-slate-guide">
            <span>
              أضف أول فترة أو مجموعة أولاً قبل إضافة الأعمال اليومية.
            </span>
            {onNavigateToPeriods && (
              <button
                type="button"
                className="btn btn-live"
                onClick={onNavigateToPeriods}
              >
                الانتقال لإضافة أول فترة
              </button>
            )}
          </div>
        )}
        {visiblePeriods.map((period) => {
          const visibleInPeriod = visibleActionsByPeriod.get(period.id) ?? [];
          if (visibleInPeriod.length === 0 && period.archived_at !== null) {
            return null;
          }

          const isPeriodOpen = expandedPeriodIds.has(period.id);
          const groupDropProps = getGroupDropProps(period.id);
          const isOverGroup = groupDropProps['data-dnd-group-over'] === 'true';

          return (
            <div
              key={period.id}
              className="nested-period-group"
              {...groupDropProps}
            >
              <h4 className="nested-period-heading">
                <Tooltip
                  content={
                    isPeriodOpen
                      ? `طيّ أعمال ${period.title}`
                      : `عرض أعمال ${period.title}`
                  }
                  description="اضغط لفتح أو إغلاق قائمة الأعمال داخل هذه الفترة."
                >
                  <button
                    type="button"
                    id={`actions-period-trigger-${period.id}`}
                    className={`nested-period-trigger ${isOverGroup ? 'is-drop-target' : ''}`}
                    data-testid={`actions-period-toggle-${period.id}`}
                    aria-expanded={isPeriodOpen}
                    aria-controls={`actions-period-panel-${period.id}`}
                    onClick={() => onTogglePeriodExpanded(period.id)}
                  >
                    <span className="accordion-title-group">
                      <IconChevronDown
                        size="sm"
                        className={`accordion-chevron ${isPeriodOpen ? '' : 'is-closed'}`}
                      />
                      <span>{period.title}</span>
                    </span>
                    <span className="count-chip nums">
                      {visibleInPeriod.length}
                    </span>
                  </button>
                </Tooltip>
              </h4>

              {isPeriodOpen && (
                <div
                  id={`actions-period-panel-${period.id}`}
                  role="region"
                  aria-labelledby={`actions-period-trigger-${period.id}`}
                  className={`nested-period-body ${isOverGroup ? 'is-drop-target' : ''}`}
                >
                  {visibleInPeriod.length === 0 ? (
                    <div className="empty-state">
                      <span>
                        لا توجد أعمال في هذه الفترة؛ اسحب عملاً هنا لإضافته.
                      </span>
                    </div>
                  ) : (
                    visibleInPeriod.map((action) => {
                      const activeTarget = resolveActiveTargetVersion(
                        targetVersions,
                        action.id,
                        effectiveToday,
                      );
                      const isArchived = action.archived_at !== null;
                      const isUnsaved = Boolean(effectiveDrafts[action.id]);
                      const itemProps = getItemProps(action.id);
                      const isDragging =
                        itemProps['data-dnd-dragging'] === 'true';
                      const dropPos = itemProps['data-dnd-drop-position'];

                      return (
                        <div
                          key={action.id}
                          {...itemProps}
                          className={[
                            'schema-item-row',
                            isArchived ? 'is-archived' : '',
                            isUnsaved ? 'is-unsaved' : '',
                            isDragging ? 'is-dragging' : '',
                            dropPos === 'before' ? 'is-drop-before' : '',
                            dropPos === 'after' ? 'is-drop-after' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-testid={`settings-action-${action.id}`}
                        >
                          <div className="schema-row-lead">
                            <Tooltip
                              content="إعادة ترتيب أو نقل العمل"
                              description={
                                isOnline
                                  ? 'اسحب لإعادة الترتيب أو النقل لفترة أخرى.'
                                  : 'إعادة الترتيب متاحة عند الاتصال بالإنترنت فقط.'
                              }
                              shortcut={['Alt', '↑ / ↓']}
                            >
                              <button
                                type="button"
                                className="drag-handle"
                                data-testid={`action-drag-handle-${action.id}`}
                                aria-label={`إعادة ترتيب ${action.title}`}
                                {...getHandleProps(action.id)}
                              >
                                <IconGripVertical size="sm" />
                              </button>
                            </Tooltip>

                            <div className="schema-item-main">
                              <div className="action-title-line">
                                <span className="action-title">
                                  {action.title}
                                </span>
                                {activeTarget && (
                                  <span className="target-tag">
                                    {activeTarget.target_label}
                                  </span>
                                )}
                                {isArchived && (
                                  <span className="target-tag">مؤرشف</span>
                                )}
                                {isUnsaved && (
                                  <span
                                    className="action-unsaved-badge"
                                    data-testid={`action-unsaved-badge-${action.id}`}
                                  >
                                    تعديل غير محفوظ
                                  </span>
                                )}
                              </div>
                              <div className="schema-item-meta">
                                {action.include_in_normal_day_preset && (
                                  <span className="action-normal-day-badge">
                                    يوم اعتيادي
                                  </span>
                                )}
                                {action.is_qadaa_eligible && <span>يُقضى</span>}
                                {action.supports_percentage && (
                                  <span>نسبة مئوية</span>
                                )}
                                {action.is_mosque_action && <span>مسجد</span>}
                                {action.analytics_role !== 'standard' && (
                                  <span>
                                    {ROLE_LABELS[action.analytics_role]}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="schema-item-actions">
                            <div className="action-row-actions-bar">
                              <Tooltip
                                content="إعادة تسمية سريعة"
                                description="يغيّر اسم العمل الظاهر دون فتح نسخة هدف جديدة أو التأثير على السجلات السابقة."
                              >
                                <button
                                  type="button"
                                  className="btn btn-icon action-row-icon-btn"
                                  data-testid={`action-rename-${action.id}`}
                                  aria-label={`إعادة تسمية سريعة: ${action.title}`}
                                  disabled={!isOnline}
                                  onClick={() => onOpenRename(action)}
                                >
                                  <IconEdit size="sm" />
                                </button>
                              </Tooltip>

                              <Tooltip
                                content="تطوير الهدف"
                                description="يضيف نسخة هدف جديدة بتاريخ سريان محدد لحفظ تاريخ التدرّج ونتائج القضاء السابقة."
                              >
                                <button
                                  type="button"
                                  className="btn btn-icon action-row-icon-btn"
                                  data-testid={`action-evolve-${action.id}`}
                                  aria-label={`تطوير الهدف: ${action.title}`}
                                  disabled={!isOnline}
                                  onClick={() => onOpenEvolve(action)}
                                >
                                  <IconTarget size="sm" />
                                </button>
                              </Tooltip>

                              <Tooltip
                                content="خصائص العمل"
                                description="ضبط الفترة، القضاء، النسبة المئوية، المسجد، أيام التعطيل، والدور التحليلي."
                              >
                                <button
                                  type="button"
                                  className="btn btn-icon action-row-icon-btn"
                                  data-testid={`action-edit-${action.id}`}
                                  aria-label={`خصائص العمل: ${action.title}`}
                                  disabled={!isOnline}
                                  onClick={() => onOpenEdit(action)}
                                >
                                  <IconSettings size="sm" />
                                </button>
                              </Tooltip>

                              <Tooltip
                                content={isArchived ? 'استعادة' : 'أرشفة'}
                                description={
                                  isArchived
                                    ? 'يُعيد العمل للظهور في الجدول اليومي والأسبوعي.'
                                    : 'يُخفي العمل من الجداول الجديدة مع الحفاظ الكامل على تاريخه وإحصائياته.'
                                }
                              >
                                <button
                                  type="button"
                                  className="btn btn-icon action-row-icon-btn"
                                  data-testid={`action-archive-${action.id}`}
                                  aria-label={
                                    isArchived
                                      ? `استعادة: ${action.title}`
                                      : `أرشفة: ${action.title}`
                                  }
                                  disabled={!isOnline}
                                  onClick={() => onToggleArchive(action)}
                                >
                                  {isArchived ? (
                                    <IconRefresh size="sm" />
                                  ) : (
                                    <IconArchive size="sm" />
                                  )}
                                </button>
                              </Tooltip>

                              <Tooltip
                                content="حذف"
                                description={
                                  isOnline
                                    ? 'يحذف العمل نهائياً (أو يقترح الأرشفة أولاً إذا كان مرتبطاً بسجلات).'
                                    : 'الحذف متاح عند الاتصال بالإنترنت فقط.'
                                }
                              >
                                <button
                                  type="button"
                                  className="btn btn-icon btn-danger action-row-icon-btn"
                                  data-testid={`action-delete-${action.id}`}
                                  aria-label={`حذف: ${action.title}`}
                                  disabled={!isOnline || deleteBusy}
                                  onClick={() => onRequestDelete(action)}
                                >
                                  <IconTrash size="sm" />
                                </button>
                              </Tooltip>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
