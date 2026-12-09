'use client';

import React from 'react';
import {
  AR_STRINGS,
  type Action,
  type AnalyticsRole,
  type Period,
  type TargetVersion,
} from '@/domain';
import { IconExpiredAlert, IconTarget } from '../icons';
import { Tooltip } from '../tooltip';
import {
  DisabledDaysSchedulePanel,
  MultiPeriodBindingField,
  WEEKDAY_OPTIONS,
} from './quick-edit-shared';

export interface ActionEditFormState {
  title: string;
  period_id: string;
  bound_time_period_ids: string[];
  default_disabled_days: number[];
  disabled_days_effective_from: string;
  apply_disabled_days_from_start: boolean;
  include_in_normal_day_preset: boolean;
  is_mosque_action: boolean;
  is_qadaa_eligible: boolean;
  supports_percentage: boolean;
  analytics_role: AnalyticsRole;
}

interface QuickActionEditFieldsProps {
  action: Action;
  form: ActionEditFormState;
  setForm: React.Dispatch<React.SetStateAction<ActionEditFormState>>;
  sortedPeriods: readonly Period[];
  timeBoundPeriods: readonly Period[];
  selectedPeriod: Period | null;
  activeTarget: TargetVersion | null;
  liveQadaaWarningCount: number;
  disabledDaysChanged: boolean;
  disabled: boolean;
  onToggleBoundPeriod: (periodId: string) => void;
  onToggleDisabledDay: (day: number) => void;
  onMarkDisabledDaysTouched: () => void;
  onOpenEvolveTarget: () => void;
}

export function QuickActionEditFields({
  action,
  form,
  setForm,
  sortedPeriods,
  timeBoundPeriods,
  selectedPeriod,
  activeTarget,
  liveQadaaWarningCount,
  disabledDaysChanged,
  disabled,
  onToggleBoundPeriod,
  onToggleDisabledDay,
  onMarkDisabledDaysTouched,
  onOpenEvolveTarget,
}: QuickActionEditFieldsProps) {
  return (
    <>
      <div className="field-grid">
        <label className="field-label">
          <span>اسم العمل</span>
          <input
            type="text"
            className="field-input"
            required
            maxLength={120}
            disabled={disabled}
            value={form.title}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, title: e.target.value }))
            }
          />
        </label>

        <label className="field-label">
          <span>الفترة / المجموعة</span>
          <select
            className="field-select"
            disabled={disabled}
            value={form.period_id}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, period_id: e.target.value }))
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
          <Tooltip
            content="تصنيف العمل في التحليلات"
            description="«الجماعة الأولى» للصلوات المفروضة في وقتها، و«عادة أساسية» لأهم الأوراد اليومية، و«عادي» لبقية السنن والأذكار."
          >
            <select
              className="field-select"
              disabled={disabled}
              value={form.analytics_role}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  analytics_role: e.target.value as AnalyticsRole,
                }))
              }
            >
              <option value="standard">عادي / سنن وأذكار</option>
              <option value="core_jamaah">
                {AR_STRINGS.analytics.coreJamaahLabel}
              </option>
              <option value="core_habit">عادة أساسية</option>
            </select>
          </Tooltip>
        </label>
      </div>

      {selectedPeriod?.side === 'DAILY_GROUP' && (
        <MultiPeriodBindingField
          timeBoundPeriods={timeBoundPeriods}
          selectedPeriodIds={form.bound_time_period_ids}
          disabled={disabled}
          onToggle={onToggleBoundPeriod}
          onClear={() =>
            setForm((prev) => ({ ...prev, bound_time_period_ids: [] }))
          }
        />
      )}

      <div className="field-grid">
        <Tooltip
          content="تفعيل القضاء عند الفوات"
          description="عند فوات العمل أو انتهاء وقته يظهر في تبويب «القضاء» لمتابعته حتى تقضيه."
        >
          <label className="check-row">
            <input
              type="checkbox"
              disabled={disabled}
              checked={form.is_qadaa_eligible}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  is_qadaa_eligible: e.target.checked,
                }))
              }
            />
            <span>قابل للقضاء عند الفوات</span>
          </label>
        </Tooltip>

        <Tooltip
          content="دعم تسجيل النسبة المئوية"
          description="يتيح تسجيل إنجاز جزئي مثل 50% أو 75% بدل الإتمام الكامل فقط."
        >
          <label className="check-row">
            <input
              type="checkbox"
              disabled={disabled}
              checked={form.supports_percentage}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  supports_percentage: e.target.checked,
                }))
              }
            />
            <span>يدعم تسجيل نسبة مئوية</span>
          </label>
        </Tooltip>

        <Tooltip
          content="إدراجه في زر «تم ما في المسجد»"
          description="يُعلَّم «تم» بضغطة واحدة مع أعمال المسجد أثناء نافذة الصلاة."
        >
          <label className="check-row">
            <input
              type="checkbox"
              disabled={disabled}
              checked={form.is_mosque_action}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  is_mosque_action: e.target.checked,
                }))
              }
            />
            <span>ضمن زر تم ما في المسجد</span>
          </label>
        </Tooltip>

        <Tooltip
          content="إدراجه في زر «يوم اعتيادي»"
          description="يُعلَّم «تم» تلقائياً عند استخدام اختصار «يوم اعتيادي» من الجدول الأسبوعي."
        >
          <label className="check-row">
            <input
              type="checkbox"
              disabled={disabled}
              checked={form.include_in_normal_day_preset}
              onChange={(e) =>
                setForm((prev) => ({
                  ...prev,
                  include_in_normal_day_preset: e.target.checked,
                }))
              }
            />
            <span>ضمن زر يوم اعتيادي</span>
          </label>
        </Tooltip>
      </div>

      {liveQadaaWarningCount > 0 && (
        <div className="confirm-banner" role="alert">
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
              <Tooltip
                key={opt.day}
                content={
                  active
                    ? `مفعّل التعطيل يوم ${opt.label}`
                    : `تعطيل افتراضي يوم ${opt.label}`
                }
                description="الأيام المعطّلة تظهر كمعذورة ولا تدخل في نسبة الالتزام أو القضاء ما لم تفعّلها يدوياً."
              >
                <button
                  type="button"
                  className={`btn ${active ? 'btn-primary' : ''}`}
                  aria-pressed={active}
                  disabled={disabled}
                  onClick={() => onToggleDisabledDay(opt.day)}
                >
                  {opt.label}
                </button>
              </Tooltip>
            );
          })}
        </div>
        <DisabledDaysSchedulePanel
          showEffectivePanel={disabledDaysChanged}
          effectiveFrom={form.disabled_days_effective_from}
          onEffectiveFromChange={(date) => {
            onMarkDisabledDaysTouched();
            setForm((prev) => ({
              ...prev,
              disabled_days_effective_from: date,
            }));
          }}
          applyFromStart={form.apply_disabled_days_from_start}
          onApplyFromStartChange={(checked) => {
            onMarkDisabledDaysTouched();
            setForm((prev) => ({
              ...prev,
              apply_disabled_days_from_start: checked,
            }));
          }}
          schedule={action.disabled_days_schedule}
          disabled={disabled}
        />
      </div>

      <div className="quick-edit-target-row">
        <div className="quick-edit-target-info">
          <span className="panel-meta">الهدف الحالي:</span>{' '}
          <strong className="nums">
            {activeTarget ? activeTarget.target_label : 'غير محدد'}
          </strong>
        </div>
        <Tooltip
          content="تطوير أو تعديل الهدف"
          description="ينشئ إصداراً جديداً للهدف بدءاً من تاريخ محدد دون تغيير أرقام الأيام السابقة."
        >
          <button
            type="button"
            className="btn"
            disabled={disabled}
            onClick={onOpenEvolveTarget}
          >
            <IconTarget size="sm" />
            <span>{AR_STRINGS.settings.evolveTargetAction}</span>
          </button>
        </Tooltip>
      </div>
    </>
  );
}
