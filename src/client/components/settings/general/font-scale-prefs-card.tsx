'use client';

import React from 'react';
import {
  APP_FONT_SCALE_MAX,
  APP_FONT_SCALE_MIN,
  DEFAULT_FONT_SCALE_PREFS,
  FONT_SCALE_STEP,
  WEEK_FONT_SCALE_MAX,
  WEEK_FONT_SCALE_MIN,
  resetFontScalePrefs,
  updateFontScalePrefs,
  useFontScalePrefs,
} from '../../../utils/font-scale-prefs';
import { APP_FONT_PRESETS, WEEK_FONT_PRESETS } from './general-options';

export function FontScalePrefsCard() {
  const fontScalePrefs = useFontScalePrefs();

  const isDefaultFontScale =
    fontScalePrefs.appScale === DEFAULT_FONT_SCALE_PREFS.appScale &&
    fontScalePrefs.weekScale === DEFAULT_FONT_SCALE_PREFS.weekScale;

  return (
    <section
      className="settings-group"
      data-testid="pref-font-scale-section"
      aria-labelledby="group-font-scale"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="group-font-scale" className="settings-group-title">
            حجم الخط والقراءة (على هذا الجهاز)
          </h3>
          <p className="settings-group-desc">
            اضبط حجم الخط العام للتطبيق، أو كبّر خط الجدول الأسبوعي بشكل مستقل ليبقى مقروءاً عند تصغير الصفحة للسكرين شوت.
          </p>
        </div>
        {!isDefaultFontScale && (
          <button
            type="button"
            className="btn"
            data-testid="pref-font-scale-reset"
            onClick={() => {
              resetFontScalePrefs();
            }}
          >
            إرجاع الافتراضي
          </button>
        )}
      </div>

      <div className="settings-group-body">
        <div className="settings-row">
          <div className="settings-row-info">
            <label
              htmlFor="app-font-scale-range"
              className="settings-row-title"
            >
              حجم الخط العام للتطبيق
            </label>
            <span className="settings-row-desc">
              يُطبَّق على جميع الشاشات والقوائم في هذا الجهاز (
              {fontScalePrefs.appScale}%).
            </span>
          </div>
          <div className="settings-row-control font-scale-control-col">
            <div
              className="font-scale-presets"
              role="group"
              aria-label="مقاسات الخط العام"
            >
              {APP_FONT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`pref-seg-btn nums ${fontScalePrefs.appScale === preset ? 'is-selected' : ''}`}
                  aria-pressed={fontScalePrefs.appScale === preset}
                  data-testid={`pref-app-font-preset-${preset}`}
                  onClick={() => updateFontScalePrefs({ appScale: preset })}
                >
                  {preset}%
                </button>
              ))}
            </div>
            <div className="font-scale-slider-wrap">
              <input
                id="app-font-scale-range"
                type="range"
                min={APP_FONT_SCALE_MIN}
                max={APP_FONT_SCALE_MAX}
                step={FONT_SCALE_STEP}
                value={fontScalePrefs.appScale}
                data-testid="pref-app-font-range"
                className="crosshair-range-input"
                onChange={(e) =>
                  updateFontScalePrefs({ appScale: Number(e.target.value) })
                }
              />
              <span
                className="panel-meta nums"
                data-testid="pref-app-font-value"
              >
                {fontScalePrefs.appScale}%
              </span>
            </div>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <span className="settings-row-title" id="week-font-mode-label">
              حجم خط الجدول الأسبوعي
            </span>
            <span className="settings-row-desc">
              افتراضياً يتبع الخط العام؛ ويمكنك تخصيصه وتكبيره للجدول فقط وقت تصغير المتصفح.
            </span>
          </div>
          <div className="settings-row-control font-scale-control-col">
            <div
              className="pref-seg-group"
              role="radiogroup"
              aria-labelledby="week-font-mode-label"
            >
              <button
                type="button"
                role="radio"
                aria-checked={fontScalePrefs.weekScale === null}
                className="pref-seg-btn"
                data-testid="pref-week-font-inherit"
                onClick={() => updateFontScalePrefs({ weekScale: null })}
              >
                يتبع الخط العام
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={fontScalePrefs.weekScale !== null}
                className="pref-seg-btn"
                data-testid="pref-week-font-custom"
                onClick={() =>
                  updateFontScalePrefs({
                    weekScale:
                      fontScalePrefs.weekScale ??
                      Math.min(
                        WEEK_FONT_SCALE_MAX,
                        Math.max(125, fontScalePrefs.appScale + 15),
                      ),
                  })
                }
              >
                تخصيص للجدول فقط
              </button>
            </div>

            {fontScalePrefs.weekScale !== null && (
              <>
                <div
                  className="font-scale-presets"
                  role="group"
                  aria-label="مقاسات خط الجدول الأسبوعي"
                >
                  {WEEK_FONT_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`pref-seg-btn nums ${fontScalePrefs.weekScale === preset ? 'is-selected' : ''}`}
                      aria-pressed={fontScalePrefs.weekScale === preset}
                      data-testid={`pref-week-font-preset-${preset}`}
                      onClick={() => updateFontScalePrefs({ weekScale: preset })}
                    >
                      {preset}%
                    </button>
                  ))}
                </div>
                <div className="font-scale-slider-wrap">
                  <input
                    id="week-font-scale-range"
                    type="range"
                    min={WEEK_FONT_SCALE_MIN}
                    max={WEEK_FONT_SCALE_MAX}
                    step={FONT_SCALE_STEP}
                    value={fontScalePrefs.weekScale}
                    data-testid="pref-week-font-range"
                    className="crosshair-range-input"
                    aria-label="نسبة حجم خط الجدول الأسبوعي"
                    onChange={(e) =>
                      updateFontScalePrefs({
                        weekScale: Number(e.target.value),
                      })
                    }
                  />
                  <span
                    className="panel-meta nums"
                    data-testid="pref-week-font-value"
                  >
                    {fontScalePrefs.weekScale}%
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
