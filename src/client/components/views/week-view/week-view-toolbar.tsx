'use client';

import React from 'react';
import {
  AR_STRINGS,
  addDaysIso,
  formatHijriDateAr,
  parseIsoDateParts,
  type HijriDateParts,
  type Period,
} from '@/domain';
import { formatArabicDateFull, formatArabicDateRange } from '../../cell-display';
import { IconChevronLeft, IconChevronRight } from '../../icons';
import { Tooltip } from '../../tooltip';

interface WeekViewToolbarProps {
  weekDates: readonly string[];
  todayIslamicDate: string;
  showHijriDate: boolean;
  effectiveAnchor: string | null;
  oneGlanceMode: boolean;
  onSetOneGlanceMode: (enabled: boolean) => void;
  activeGroups: { right: readonly Period[]; left: readonly Period[] };
  collapsedGroups: Record<string, boolean>;
  onToggleCollapseAll: (allIds: readonly string[], nextCollapsed: boolean) => void;
  loadingWeekRange: boolean;
  whiteDaysByIso: ReadonlyMap<string, HijriDateParts>;
  effectiveBulkDate: string;
  bulkBusy: boolean;
  deferQadaaEligibleCount: number;
  excuseDayEmptyCount: number;
  excuseDayMissedCount: number;
  excuseDayWithMissedCount: number;
  periodsCount: number;
  onNavigateWeek: (iso: string) => void;
  onJumpToday: () => void;
  onSelectBulkDate: (nextDate: string) => void;
  onOpenNormalDialog: () => void;
  onDeferToQadaa: () => void;
  onOpenExcuseDialog: () => void;
  onNavigateToSettings?: (section: 'periods' | 'backup') => void;
}

export function WeekViewToolbar({
  weekDates,
  todayIslamicDate,
  showHijriDate,
  effectiveAnchor,
  oneGlanceMode,
  onSetOneGlanceMode,
  activeGroups,
  collapsedGroups,
  onToggleCollapseAll,
  loadingWeekRange,
  whiteDaysByIso,
  effectiveBulkDate,
  bulkBusy,
  deferQadaaEligibleCount,
  excuseDayEmptyCount,
  excuseDayMissedCount,
  excuseDayWithMissedCount,
  periodsCount,
  onNavigateWeek,
  onJumpToday,
  onSelectBulkDate,
  onOpenNormalDialog,
  onDeferToQadaa,
  onOpenExcuseDialog,
  onNavigateToSettings,
}: WeekViewToolbarProps) {
  const hijriStart = showHijriDate ? formatHijriDateAr(weekDates[0]!) : null;
  const allGroupIds = !oneGlanceMode
    ? [...activeGroups.right, ...activeGroups.left].map((g) => g.id)
    : [];
  const allCollapsed =
    allGroupIds.length > 0 &&
    allGroupIds.every((id) => Boolean(collapsedGroups[id]));

  return (
    <>
      <div className="matrix-toolbar" data-tour="week-toolbar">
        <div className="matrix-toolbar-group">
          <button
            type="button"
            className="btn"
            aria-label={AR_STRINGS.week.previousWeek}
            onClick={() => onNavigateWeek(addDaysIso(weekDates[0]!, -7))}
          >
            <IconChevronRight size="sm" />
            <span>{AR_STRINGS.week.previousWeek}</span>
          </button>

          <Tooltip
            content={AR_STRINGS.week.todayButton}
            description="الانتقال إلى الأسبوع الحالي وتحديد عمود اليوم"
            shortcutId="jump_today"
          >
            <button type="button" className="btn" onClick={onJumpToday}>
              {AR_STRINGS.week.todayButton}
            </button>
          </Tooltip>

          <button
            type="button"
            className="btn"
            aria-label={AR_STRINGS.week.nextWeek}
            onClick={() => onNavigateWeek(addDaysIso(weekDates[0]!, 7))}
          >
            <span>{AR_STRINGS.week.nextWeek}</span>
            <IconChevronLeft size="sm" />
          </button>

          <div className="week-range-stack">
            <strong className="text-sm nums">
              أسبوع{' '}
              {formatArabicDateRange(
                weekDates[0]!,
                weekDates[6]!,
                parseIsoDateParts(todayIslamicDate).year,
              )}
            </strong>
            {hijriStart && (
              <span
                className="week-hijri-sub nums"
                data-testid="week-hijri-date"
              >
                <span>{hijriStart}</span>
                {whiteDaysByIso.size > 0 && (
                  <span
                    className="white-day-badge is-inline"
                    data-testid="week-white-days-badge"
                  >
                    الأيام البيض
                  </span>
                )}
              </span>
            )}
          </div>

          <input
            type="date"
            className="field-input week-date-jump-input nums"
            data-testid="week-date-jump"
            aria-label="الانتقال إلى تاريخ محدد"
            value={effectiveAnchor ?? ''}
            onChange={(e) => {
              if (e.target.value) {
                onNavigateWeek(e.target.value);
              }
            }}
          />

          {!oneGlanceMode && allGroupIds.length > 0 && (
            <button
              type="button"
              className="btn"
              data-testid="week-toggle-collapse-all"
              onClick={() => onToggleCollapseAll(allGroupIds, !allCollapsed)}
            >
              {allCollapsed ? 'توسيع الكل' : 'طي الكل'}
            </button>
          )}

          {loadingWeekRange && (
            <span className="panel-meta">جاري تحميل السجلات...</span>
          )}
        </div>

        <div className="matrix-toolbar-group">
          <div
            className="seg-tabs desktop-only"
            role="tablist"
            aria-label="وضع عرض الجدول"
          >
            <Tooltip
              content={AR_STRINGS.week.standardMode}
              description="عرض الجدول المريح مع إمكانية طي الفترات وسحب الصفوف"
              shortcutId="toggle_one_glance"
            >
              <button
                type="button"
                role="tab"
                className="seg-tab"
                aria-selected={!oneGlanceMode}
                onClick={() => onSetOneGlanceMode(false)}
              >
                {AR_STRINGS.week.standardMode}
              </button>
            </Tooltip>
            <Tooltip
              content="وضع نظرة واحدة"
              description="عرض الفترات الموقوتة والمجموعات اليومية جنباً إلى جنب"
              shortcutId="toggle_one_glance"
            >
              <button
                type="button"
                role="tab"
                className="seg-tab"
                data-tour="week-one-glance-btn"
                aria-selected={oneGlanceMode}
                onClick={() => onSetOneGlanceMode(true)}
              >
                نظرة واحدة
              </button>
            </Tooltip>
          </div>

          <div
            className="toolbar-bulk-group"
            role="group"
            aria-label="إجراءات جماعية ليوم محدد"
          >
            <select
              className="field-select"
              aria-label="اليوم المستهدف للإجراءات الجماعية"
              value={effectiveBulkDate}
              disabled={bulkBusy}
              onChange={(e) => onSelectBulkDate(e.target.value)}
            >
              {weekDates.map((d) => (
                <option key={d} value={d}>
                  {formatArabicDateFull(d)}
                </option>
              ))}
            </select>

            <Tooltip
              content={AR_STRINGS.week.normalDayButton}
              description="تعبئة الأعمال الفارغة المُحدّدة ضمن «يوم اعتيادي» بحالة «تم» (لا يمسّ الأعمال الجوهرية)"
            >
              <button
                type="button"
                className="btn"
                data-testid="btn-normal-day"
                data-tour="week-normal-day-btn"
                aria-busy={bulkBusy}
                disabled={bulkBusy}
                onClick={onOpenNormalDialog}
              >
                {bulkBusy && (
                  <span className="btn-spinner" aria-hidden="true" />
                )}
                <span>{AR_STRINGS.week.normalDayButton}</span>
              </button>
            </Tooltip>

            <Tooltip
              content={AR_STRINGS.week.deferToQadaaButton}
              description="تسجيل الخانات الفارغة المنتهية في اليوم المحدد كفائتة ونقلها لقائمة القضاء"
            >
              <button
                type="button"
                className="btn"
                data-testid="btn-defer-qadaa"
                aria-busy={bulkBusy}
                disabled={bulkBusy || deferQadaaEligibleCount === 0}
                onClick={onDeferToQadaa}
              >
                {bulkBusy && (
                  <span className="btn-spinner" aria-hidden="true" />
                )}
                <span>
                  {AR_STRINGS.week.deferToQadaaButton}
                  {deferQadaaEligibleCount > 0
                    ? ` (${deferQadaaEligibleCount})`
                    : ''}
                </span>
              </button>
            </Tooltip>

            <Tooltip
              content="إعذار اليوم (سفر / مرض)"
              description="تحديد الخانات الفارغة (أو الفائتة اختيارياً) في اليوم المحدد كمعذورة دون التأثير على الإحصائيات"
            >
              <button
                type="button"
                className="btn"
                data-testid="btn-excuse-day"
                aria-busy={bulkBusy}
                disabled={bulkBusy || excuseDayWithMissedCount === 0}
                onClick={onOpenExcuseDialog}
              >
                <span>
                  إعذار اليوم
                  {excuseDayEmptyCount > 0
                    ? ` (${excuseDayEmptyCount})`
                    : excuseDayMissedCount > 0
                      ? ` (${excuseDayMissedCount})`
                      : ''}
                </span>
              </button>
            </Tooltip>
          </div>
        </div>
      </div>

      {periodsCount === 0 && (
        <section className="panel">
          <div className="empty-state" data-testid="week-blank-slate">
            <span>
              جدولك فارغ حالياً — أضف أول فترة أو استورد قالباً جاهزاً ليظهر
              جدول الأسبوع.
            </span>
            {onNavigateToSettings && (
              <div className="flex flex-wrap justify-center gap-2 mt-3">
                <button
                  type="button"
                  className="btn btn-live"
                  onClick={() => onNavigateToSettings('periods')}
                >
                  إضافة أول فترة
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => onNavigateToSettings('backup')}
                >
                  استيراد قالب جاهز
                </button>
              </div>
            )}
          </div>
        </section>
      )}
    </>
  );
}

interface WeekViewHintStripProps {
  isOnline: boolean;
  oneGlanceMode: boolean;
  dndSaving: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

export function WeekViewHintStrip({
  isOnline,
  oneGlanceMode,
  dndSaving,
  onUndo,
  onRedo,
}: WeekViewHintStripProps) {
  return (
    <div
      className="matrix-hint-strip mb-2"
      data-testid="week-hint-strip"
      aria-label="تلميحات استخدام الجدول"
    >
      <span className="matrix-hint-item">نقرة: تحديد</span>
      <span className="matrix-hint-item">نقرتان: تم، ثلاث: فائت</span>
      <span className="matrix-hint-item">كليك يمين: تعديل وملاحظة</span>
      <span className="matrix-hint-item">سحب أو Shift: تحديد متعدد</span>
      <span className="matrix-hint-item">مقبض الزاوية: تعبئة سريعة</span>
      <span className="matrix-hint-item">Ctrl+C / Ctrl+V: نسخ ولصق</span>
      <Tooltip
        content="التراجع عن آخر تعديل"
        description="يتراجع عن آخر تعديل سُجّل في الخلايا (حتى 30 خطوة)"
        shortcutId="undo"
      >
        <button
          type="button"
          className="matrix-hint-item matrix-hint-btn"
          data-testid="week-hint-undo-btn"
          onClick={onUndo}
        >
          تراجع
        </button>
      </Tooltip>
      <Tooltip
        content="إعادة آخر تعديل"
        description="يعيد تنفيذ آخر تعديل تم التراجع عنه في الجدول"
        shortcutId="redo"
      >
        <button
          type="button"
          className="matrix-hint-item matrix-hint-btn"
          data-testid="week-hint-redo-btn"
          onClick={onRedo}
        >
          إعادة
        </button>
      </Tooltip>
      {isOnline && (
        <span className="matrix-hint-item">
          {oneGlanceMode
            ? 'Alt+↑/↓ من أي خلية: إعادة ترتيب الصف'
            : 'مقبض السحب (⋮⋮) أو Alt+↑/↓ من أي خلية: إعادة الترتيب'}
        </span>
      )}
      {dndSaving && (
        <span className="matrix-hint-item is-saving" role="status">
          <span className="btn-spinner" aria-hidden="true" />
          <span>جاري حفظ الترتيب...</span>
        </span>
      )}
    </div>
  );
}
