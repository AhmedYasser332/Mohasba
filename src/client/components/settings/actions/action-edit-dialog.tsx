'use client';

import React from 'react';
import {
  AR_STRINGS,
  type Action,
  type AnalyticsRole,
  type Period,
} from '@/domain';
import { AppDialog } from '../../app-dialog';
import {
  IconChevronLeft,
  IconChevronRight,
  IconCross,
  IconExpiredAlert,
} from '../../icons';
import {
  DisabledDaysSchedulePanel,
  MultiPeriodBindingField,
  WEEKDAY_OPTIONS,
} from '../../quick-edit-dialogs';
import { Tooltip } from '../../tooltip';
import {
  formatUnsavedCountLabel,
  type ActionFormState,
} from './actions-form-utils';

interface ActionEditDialogProps {
  open: boolean;
  form: ActionFormState | null;
  setForm: React.Dispatch<React.SetStateAction<ActionFormState | null>>;
  sortedPeriods: Period[];
  timeBoundPeriods: Period[];
  selectedFormPeriod: Period | null;
  currentEditedSavedAction: Action | null;
  showEditDisabledEffectivePanel: boolean;
  liveQadaaWarningCount: number;
  editNavIndex: number;
  totalNavCount: number;
  isOnline: boolean;
  createBusy: boolean;
  saveAllBusy?: boolean;
  unsavedCount: number;
  otherUnsavedCount: number;
  onClose: () => void;
  onNavigateBy: (delta: -1 | 1) => void;
  onToggleDisabledDay: (day: number) => void;
  onToggleBoundPeriod: (periodId: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onDiscardAllDrafts: () => void;
  onSaveAllDrafts: () => void;
}

export function ActionEditDialog({
  open,
  form,
  setForm,
  sortedPeriods,
  timeBoundPeriods,
  selectedFormPeriod,
  currentEditedSavedAction,
  showEditDisabledEffectivePanel,
  liveQadaaWarningCount,
  editNavIndex,
  totalNavCount,
  isOnline,
  createBusy,
  saveAllBusy = false,
  unsavedCount,
  otherUnsavedCount,
  onClose,
  onNavigateBy,
  onToggleDisabledDay,
  onToggleBoundPeriod,
  onSubmit,
  onDiscardAllDrafts,
  onSaveAllDrafts,
}: ActionEditDialogProps) {
  return (
    <AppDialog
      open={open && Boolean(form)}
      onRequestClose={onClose}
      canDismiss={!createBusy}
      className="app-dialog dialog-wide"
      aria-labelledby="action-dialog-title"
    >
      {open && form && (
        <form onSubmit={onSubmit}>
          <div className="dialog-head">
            <div className="dialog-head-main">
              <h2 className="dialog-title" id="action-dialog-title">
                {form.id ? `تعديل خصائص: ${form.title}` : 'إضافة عمل جديد'}
              </h2>
              {form.id && editNavIndex >= 0 && (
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
                      disabled={editNavIndex <= 0}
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
                      {editNavIndex + 1} / {totalNavCount}
                    </bdi>
                  </span>
                  <Tooltip content="العمل التالي" shortcut={['Alt', '←']}>
                    <button
                      type="button"
                      className="btn btn-icon dialog-nav-btn"
                      data-testid="dialog-nav-next"
                      aria-label="العمل التالي"
                      disabled={editNavIndex >= totalNavCount - 1}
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
                disabled={createBusy}
                onClick={onClose}
              >
                <IconCross size="sm" />
              </button>
            </Tooltip>
          </div>

          <div className="dialog-body dialog-body-scroll">
            <div className="field-grid">
              <label className="field-label">
                <span>اسم العمل</span>
                <input
                  type="text"
                  className="field-input"
                  required
                  maxLength={120}
                  value={form.title}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev ? { ...prev, title: e.target.value } : prev,
                    )
                  }
                />
              </label>

              <label className="field-label">
                <span>الفترة / المجموعة</span>
                <select
                  className="field-select"
                  value={form.period_id}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev ? { ...prev, period_id: e.target.value } : prev,
                    )
                  }
                >
                  {sortedPeriods.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="field-grid">
              <label className="field-label">
                <span>الدور التحليلي</span>
                <select
                  className="field-select"
                  value={form.analytics_role}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev
                        ? {
                            ...prev,
                            analytics_role: e.target.value as AnalyticsRole,
                          }
                        : prev,
                    )
                  }
                >
                  <option value="standard">عادي / سنن وأذكار</option>
                  <option value="core_jamaah">
                    {AR_STRINGS.analytics.coreJamaahLabel}
                  </option>
                  <option value="core_habit">عادة أساسية</option>
                </select>
              </label>

              {!form.id && (
                <label className="field-label">
                  <span>الهدف الابتدائي (اختياري)</span>
                  <input
                    type="text"
                    className="field-input"
                    maxLength={80}
                    placeholder="مثال: 10 صفحات"
                    value={form.initial_target_label}
                    onChange={(e) =>
                      setForm((prev) =>
                        prev
                          ? { ...prev, initial_target_label: e.target.value }
                          : prev,
                      )
                    }
                  />
                </label>
              )}
            </div>

            {selectedFormPeriod?.side === 'DAILY_GROUP' && (
              <MultiPeriodBindingField
                timeBoundPeriods={timeBoundPeriods}
                selectedPeriodIds={form.bound_time_period_ids}
                onToggle={onToggleBoundPeriod}
                onClear={() =>
                  setForm((prev) =>
                    prev ? { ...prev, bound_time_period_ids: [] } : prev,
                  )
                }
              />
            )}

            <div className="field-grid">
              <label className="check-row">
                <input
                  type="checkbox"
                  data-testid="action-qadaa-checkbox"
                  checked={form.is_qadaa_eligible}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev
                        ? { ...prev, is_qadaa_eligible: e.target.checked }
                        : prev,
                    )
                  }
                />
                <span>قابل للقضاء عند الفوات</span>
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={form.supports_percentage}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev
                        ? { ...prev, supports_percentage: e.target.checked }
                        : prev,
                    )
                  }
                />
                <span>يدعم تسجيل نسبة مئوية</span>
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={form.is_mosque_action}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev
                        ? { ...prev, is_mosque_action: e.target.checked }
                        : prev,
                    )
                  }
                />
                <span>ضمن زر تم ما في المسجد</span>
              </label>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={form.include_in_normal_day_preset}
                  onChange={(e) =>
                    setForm((prev) =>
                      prev
                        ? {
                            ...prev,
                            include_in_normal_day_preset: e.target.checked,
                          }
                        : prev,
                    )
                  }
                />
                <span>ضمن زر يوم اعتيادي</span>
              </label>
            </div>

            {liveQadaaWarningCount > 0 && (
              <div
                className="confirm-banner"
                data-testid="qadaa-disable-warning"
                role="alert"
              >
                <div className="flex items-center gap-2">
                  <IconExpiredAlert size="sm" />
                  <span className="nums">
                    {AR_STRINGS.settings.qadaaDisableWarning}{' '}
                    <strong>{liveQadaaWarningCount}</strong>
                  </span>
                </div>
              </div>
            )}

            <div className="field-label">
              <span>أيام التعطيل الافتراضية (غير مطلوبة عادةً)</span>
              <div className="weekday-chips">
                {WEEKDAY_OPTIONS.map((opt) => {
                  const active = form.default_disabled_days.includes(opt.day);
                  return (
                    <button
                      key={opt.day}
                      type="button"
                      className={`btn ${active ? 'btn-primary' : ''}`}
                      aria-pressed={active}
                      onClick={() => onToggleDisabledDay(opt.day)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <DisabledDaysSchedulePanel
                showEffectivePanel={showEditDisabledEffectivePanel}
                effectiveFrom={form.disabled_days_effective_from}
                onEffectiveFromChange={(date) =>
                  setForm((prev) =>
                    prev
                      ? {
                          ...prev,
                          disabled_days_effective_from: date,
                          disabled_days_touched: true,
                        }
                      : prev,
                  )
                }
                applyFromStart={form.apply_disabled_days_from_start}
                onApplyFromStartChange={(checked) =>
                  setForm((prev) =>
                    prev
                      ? {
                          ...prev,
                          apply_disabled_days_from_start: checked,
                          disabled_days_touched: true,
                        }
                      : prev,
                  )
                }
                schedule={currentEditedSavedAction?.disabled_days_schedule}
              />
            </div>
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
                onClick={onClose}
                disabled={createBusy}
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="btn btn-live"
                data-testid="action-edit-save"
                aria-busy={createBusy}
                disabled={!isOnline || createBusy}
              >
                {createBusy && (
                  <span className="btn-spinner" aria-hidden="true" />
                )}
                <span>
                  {createBusy
                    ? form.id
                      ? 'جاري الحفظ...'
                      : 'جاري الإنشاء...'
                    : 'حفظ العمل'}
                </span>
              </button>
            </div>
          </div>
        </form>
      )}
    </AppDialog>
  );
}
