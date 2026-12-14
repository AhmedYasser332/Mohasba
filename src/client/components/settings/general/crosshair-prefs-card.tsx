'use client';

import React from 'react';
import {
  DEFAULT_CROSSHAIR_PREFS,
  resetCrosshairPrefs,
  updateCrosshairPrefs,
  useCrosshairPrefs,
} from '../../../utils/crosshair-prefs';
import {
  CROSSHAIR_MODE_OPTIONS,
  CROSSHAIR_MOTION_OPTIONS,
} from './general-options';

export function isCrosshairCustomized(
  crosshairPrefs: ReturnType<typeof useCrosshairPrefs>,
): boolean {
  return (
    crosshairPrefs.mode !== DEFAULT_CROSSHAIR_PREFS.mode ||
    crosshairPrefs.opacity !== DEFAULT_CROSSHAIR_PREFS.opacity ||
    crosshairPrefs.motion !== DEFAULT_CROSSHAIR_PREFS.motion ||
    crosshairPrefs.showHeaderIndicator !==
      DEFAULT_CROSSHAIR_PREFS.showHeaderIndicator ||
    crosshairPrefs.showFocusFallback !==
      DEFAULT_CROSSHAIR_PREFS.showFocusFallback ||
    crosshairPrefs.coverPeriodColumn !==
      DEFAULT_CROSSHAIR_PREFS.coverPeriodColumn
  );
}

export function CrosshairPrefsCard() {
  const crosshairPrefs = useCrosshairPrefs();

  const isDefaultCrosshair = !isCrosshairCustomized(crosshairPrefs);

  return (
    <section
      className="settings-group"
      data-testid="pref-crosshair-section"
      data-setting-id="pref-crosshair"
      aria-labelledby="group-crosshair"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="group-crosshair" className="settings-group-title">
            تظليل الصف والعمود في الجدول (الحاسوب)
          </h3>
          <p className="settings-group-desc">
            تحكم كامل في وضع التظليل، شدة الشفافية، ونعومة الانزلاق — يُحفظ فورياً على هذا الجهاز دون الحاجة للاتصال.
          </p>
        </div>
        <div className="settings-group-actions">
          <button
            type="button"
            className="btn btn-sm"
            data-testid="pref-crosshair-reset"
            disabled={isDefaultCrosshair}
            onClick={() => {
              resetCrosshairPrefs();
            }}
          >
            استعادة الافتراضي
          </button>
        </div>
      </div>

      <div className="settings-group-body is-padded">
        <div className="crosshair-prefs-grid">
          <div className="crosshair-prefs-controls">
            <div className="pref-block">
              <span className="pref-heading" id="crosshair-mode-label">
                وضع التظليل
              </span>
              <div
                className="pref-seg-group"
                role="radiogroup"
                aria-labelledby="crosshair-mode-label"
              >
                {CROSSHAIR_MODE_OPTIONS.map((opt) => {
                  const checked = crosshairPrefs.mode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      className="pref-seg-btn"
                      data-testid={`pref-crosshair-mode-${opt.value}`}
                      onClick={() => updateCrosshairPrefs({ mode: opt.value })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {crosshairPrefs.mode !== 'off' && (
              <>
                <div className="pref-block">
                  <div className="crosshair-slider-row">
                    <label
                      htmlFor="crosshair-opacity-range"
                      className="pref-heading"
                    >
                      شدة الشفافية
                    </label>
                    <span
                      className="count-chip nums"
                      data-testid="pref-crosshair-opacity-value"
                    >
                      {crosshairPrefs.opacity}%
                    </span>
                  </div>
                  <input
                    id="crosshair-opacity-range"
                    type="range"
                    min={20}
                    max={220}
                    step={10}
                    value={crosshairPrefs.opacity}
                    data-testid="pref-crosshair-opacity"
                    className="crosshair-range-input"
                    aria-label="شدة شفافية تظليل الصف والعمود"
                    onChange={(e) =>
                      updateCrosshairPrefs({
                        opacity: Number(e.target.value),
                      })
                    }
                  />
                  <div className="crosshair-range-labels nums">
                    <span>خفيف جداً (20%)</span>
                    <span>متوازن (100%)</span>
                    <span>واضح (220%)</span>
                  </div>
                </div>

                <div className="pref-block">
                  <span className="pref-heading" id="crosshair-motion-label">
                    نعومة الحركة
                  </span>
                  <div
                    className="pref-seg-group"
                    role="radiogroup"
                    aria-labelledby="crosshair-motion-label"
                  >
                    {CROSSHAIR_MOTION_OPTIONS.map((opt) => {
                      const checked = crosshairPrefs.motion === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          className="pref-seg-btn"
                          data-testid={`pref-crosshair-motion-${opt.value}`}
                          onClick={() =>
                            updateCrosshairPrefs({ motion: opt.value })
                          }
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="crosshair-toggles-list">
                  {(crosshairPrefs.mode === 'both' ||
                    crosshairPrefs.mode === 'col') && (
                    <label className="crosshair-mini-toggle">
                      <input
                        type="checkbox"
                        data-testid="pref-crosshair-header-indicator"
                        checked={crosshairPrefs.showHeaderIndicator}
                        onChange={(e) =>
                          updateCrosshairPrefs({
                            showHeaderIndicator: e.target.checked,
                          })
                        }
                      />
                      <span>
                        إظهار شريط وخط التظليل على عنوان اليوم بالأعلى
                      </span>
                    </label>
                  )}

                  <label className="crosshair-mini-toggle">
                    <input
                      type="checkbox"
                      data-testid="pref-crosshair-focus-fallback"
                      checked={crosshairPrefs.showFocusFallback}
                      onChange={(e) =>
                        updateCrosshairPrefs({
                          showFocusFallback: e.target.checked,
                        })
                      }
                    />
                    <span>
                      إبقاء التظليل على الخانة المحددة بعد إبعاد الماوس
                    </span>
                  </label>

                  {(crosshairPrefs.mode === 'both' ||
                    crosshairPrefs.mode === 'row') && (
                    <label className="crosshair-mini-toggle">
                      <input
                        type="checkbox"
                        data-testid="pref-crosshair-cover-period"
                        checked={crosshairPrefs.coverPeriodColumn}
                        onChange={(e) =>
                          updateCrosshairPrefs({
                            coverPeriodColumn: e.target.checked,
                          })
                        }
                      />
                      <span>
                        تمديد تظليل الصف فوق عمود «الفترة» في وضع نظرة واحدة
                      </span>
                    </label>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Live Mini Preview */}
          <div
            className="crosshair-preview-box"
            aria-label="معاينة حية للتظليل"
            style={
              {
                '--crosshair-strength': String(crosshairPrefs.opacity / 100),
              } as React.CSSProperties
            }
          >
            <span className="crosshair-preview-caption">معاينة حية</span>
            <div className="crosshair-preview-table" aria-hidden="true">
              <div className="crosshair-preview-row is-head">
                <span className="cp-cell cp-period">الفترة</span>
                <span className="cp-cell cp-title">العمل</span>
                <span className="cp-cell">سبت</span>
                <span
                  className={`cp-cell ${
                    (crosshairPrefs.mode === 'both' ||
                      crosshairPrefs.mode === 'col') &&
                    crosshairPrefs.showHeaderIndicator
                      ? 'is-head-lit'
                      : ''
                  }`}
                >
                  أحد
                </span>
                <span className="cp-cell">اثنين</span>
              </div>
              {[0, 1, 2].map((rIdx) => {
                const rowLit =
                  rIdx === 1 &&
                  (crosshairPrefs.mode === 'both' ||
                    crosshairPrefs.mode === 'row');
                const colLit =
                  crosshairPrefs.mode === 'both' ||
                  crosshairPrefs.mode === 'col';
                return (
                  <div key={rIdx} className="crosshair-preview-row">
                    <span
                      className={`cp-cell cp-period ${
                        rowLit && crosshairPrefs.coverPeriodColumn
                          ? 'is-row-lit'
                          : ''
                      }`}
                    >
                      {rIdx === 1 ? 'الفجر' : ''}
                    </span>
                    <span
                      className={`cp-cell cp-title ${rowLit ? 'is-row-lit' : ''}`}
                    >
                      {rIdx === 0
                        ? 'السنة'
                        : rIdx === 1
                          ? 'الجماعة'
                          : 'الأذكار'}
                    </span>
                    <span className={`cp-cell ${rowLit ? 'is-row-lit' : ''}`}>
                      <span className="cp-box" />
                    </span>
                    <span
                      className={`cp-cell ${rowLit ? 'is-row-lit' : ''} ${
                        colLit ? 'is-col-lit' : ''
                      }`}
                    >
                      <span className="cp-box is-done">✓</span>
                    </span>
                    <span className={`cp-cell ${rowLit ? 'is-row-lit' : ''}`}>
                      <span className="cp-box" />
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
