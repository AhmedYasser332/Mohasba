'use client';

import React from 'react';
import {
  DEFAULT_DESKTOP_PREFS,
  type DesktopPrefs,
} from '../../runtime/tauri/tauri-desktop-prefs';
import {
  getDesktopWindowState,
  setDesktopZoom,
  type DesktopWindowState,
} from '../../runtime/tauri/tauri-window-controls';
import { DesktopUpdatesCard } from './desktop-updates-card';

const CONTROL_FIELD_CLASS =
  'w-full min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] text-sm';

interface DesktopAdvancedCardProps {
  isTauri: boolean;
  saving: boolean;
  prefs: DesktopPrefs;
  idleDraft: string;
  onChangeIdleDraft: (val: string) => void;
  onCommitIdleDraft: () => void;
  onChangeFadeInLive: (val: number) => void;
  onCommitFadeIn: (val: number) => void;
  onPersistPrefs: (
    patch: Partial<DesktopPrefs>,
    successMsg?: string,
  ) => Promise<void>;
  onPickCustomSound: () => void;
  onClearCustomSound: () => void;
  onStatusMessage?: (msg: string) => void;
}

export function countDesktopAdvancedModified(prefs: DesktopPrefs): number {
  let count = 0;
  if (prefs.autostartHidden !== DEFAULT_DESKTOP_PREFS.autostartHidden) count += 1;
  if (prefs.escHidesToTray !== DEFAULT_DESKTOP_PREFS.escHidesToTray) count += 1;
  if (prefs.idleThresholdMin !== DEFAULT_DESKTOP_PREFS.idleThresholdMin) {
    count += 1;
  }
  if (
    prefs.downgradeAlarmToGentle !==
    DEFAULT_DESKTOP_PREFS.downgradeAlarmToGentle
  ) {
    count += 1;
  }
  if (prefs.fadeInSec !== DEFAULT_DESKTOP_PREFS.fadeInSec) count += 1;
  if (Boolean(prefs.customSoundFile)) count += 1;
  if (prefs.autoDownloadUpdates !== DEFAULT_DESKTOP_PREFS.autoDownloadUpdates) {
    count += 1;
  }
  if (prefs.autoInstallOnQuit !== DEFAULT_DESKTOP_PREFS.autoInstallOnQuit) {
    count += 1;
  }
  if (prefs.zoomPercent !== DEFAULT_DESKTOP_PREFS.zoomPercent) {
    count += 1;
  }
  return count;
}

export function DesktopAdvancedCard({
  isTauri,
  saving,
  prefs,
  idleDraft,
  onChangeIdleDraft,
  onCommitIdleDraft,
  onChangeFadeInLive,
  onCommitFadeIn,
  onPersistPrefs,
  onPickCustomSound,
  onClearCustomSound,
  onStatusMessage,
}: DesktopAdvancedCardProps) {
  const [zoomOverride, setZoomOverride] = React.useState<number | null>(null);
  const liveZoom = zoomOverride ?? prefs.zoomPercent;

  React.useEffect(() => {
    if (!isTauri) return;
    let active = true;
    void getDesktopWindowState()
      .then((st) => {
        if (active && st) setZoomOverride(st.zoomPercent);
      })
      .catch(() => {});
    const onWinState = (ev: Event) => {
      const detail = (ev as CustomEvent<DesktopWindowState>).detail;
      if (detail) setZoomOverride(detail.zoomPercent);
    };
    window.addEventListener('mohasba:desktop-window-state', onWinState);
    return () => {
      active = false;
      window.removeEventListener('mohasba:desktop-window-state', onWinState);
    };
  }, [isTauri]);

  const applyZoom = (nextZoom: number) => {
    const clamped = Math.max(70, Math.min(175, Math.round(nextZoom)));
    setZoomOverride(clamped);
    if (!isTauri) return;
    void setDesktopZoom(clamped)
      .then((st) => setZoomOverride(st.zoomPercent))
      .catch(() => {});
  };

  return (
    <div data-setting-id="desktop-advanced">
      <section className="settings-group" aria-label="ضبط النافذة والخمول">
        <div className="settings-group-body">
          <div className="settings-row" data-setting-id="desktop-zoom">
            <div className="settings-row-info">
              <span className="settings-row-title">
                مستوى التكبير (<bdi dir="ltr">Zoom</bdi>)
              </span>
              <span className="settings-row-desc">
                التحكم بحجم واجهة التطبيق (<bdi dir="ltr">70%–175%</bdi>) أو عبر{' '}
                <bdi dir="ltr">Ctrl + / - / 0</bdi> وعجلة الفأرة.
              </span>
            </div>
            <div className="settings-row-control">
              <div className="desktop-zoom-stepper">
                <button
                  type="button"
                  className="btn btn-sm min-h-[44px] min-w-[44px]"
                  data-testid="desktop-zoom-out-btn"
                  aria-label="تصغير العرض"
                  disabled={!isTauri || liveZoom <= 70}
                  onClick={() => applyZoom(liveZoom - 10)}
                >
                  −
                </button>
                <span
                  className="desktop-zoom-readout nums"
                  data-testid="desktop-zoom-readout"
                  dir="ltr"
                >
                  {liveZoom}%
                </span>
                <button
                  type="button"
                  className="btn btn-sm min-h-[44px] min-w-[44px]"
                  data-testid="desktop-zoom-in-btn"
                  aria-label="تكبير العرض"
                  disabled={!isTauri || liveZoom >= 175}
                  onClick={() => applyZoom(liveZoom + 10)}
                >
                  +
                </button>
                <button
                  type="button"
                  className="btn btn-sm min-h-[44px]"
                  data-testid="desktop-zoom-reset-btn"
                  disabled={!isTauri || liveZoom === 100}
                  onClick={() => applyZoom(100)}
                >
                  إعادة 100%
                </button>
              </div>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-autostart-hidden-input"
                className="settings-row-title"
              >
                البدء مخفياً في صينية النظام عند التشغيل التلقائي
              </label>
              <span className="settings-row-desc">
                لا يفتح نافذة فوق عملك عند تشغيل الحاسوب.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="desktop-autostart-hidden-input"
                  type="checkbox"
                  className="settings-switch"
                  checked={prefs.autostartHidden}
                  disabled={saving || !prefs.autostartEnabled}
                  onChange={(e) =>
                    void onPersistPrefs({ autostartHidden: e.target.checked })
                  }
                />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-esc-tray-input"
                className="settings-row-title"
              >
                مفتاح <bdi dir="ltr">Esc</bdi> يخفي النافذة إلى الصينية
              </label>
              <span className="settings-row-desc">
                اختياري: يعمل فقط عندما لا تكون هناك نافذة منبثقة أو حقل كتابة
                مفتوح.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="desktop-esc-tray-input"
                  type="checkbox"
                  className="settings-switch"
                  checked={prefs.escHidesToTray}
                  disabled={saving}
                  onChange={(e) =>
                    void onPersistPrefs({ escHidesToTray: e.target.checked })
                  }
                />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-idle-threshold-input"
                className="settings-row-title"
              >
                عتبة الخمول (بالدقائق — من 1 إلى 60)
              </label>
              <span className="settings-row-desc">
                المدة قبل اعتبار الحاسوب خاملاً عند اختيار «عندما أكون نشطاً فقط».
              </span>
            </div>
            <div className="settings-row-control">
              <input
                id="desktop-idle-threshold-input"
                type="number"
                dir="ltr"
                className={`${CONTROL_FIELD_CLASS} nums max-w-[110px] text-center`}
                min={1}
                max={60}
                value={idleDraft}
                disabled={prefs.presenceMode !== 'active_only'}
                onChange={(e) => onChangeIdleDraft(e.target.value)}
                onBlur={onCommitIdleDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
              />
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-downgrade-gentle-input"
                className="settings-row-title"
              >
                تحويل المنبّه الكامل إلى تذكير هادئ على هذا الجهاز
              </label>
              <span className="settings-row-desc">
                مناسب لجهاز العمل أو الاجتماعات: يعرض إشعاراً لطيفاً بنبرة قصيرة
                بدلاً من النافذة المستمرة.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="desktop-downgrade-gentle-input"
                  type="checkbox"
                  className="settings-switch"
                  checked={prefs.downgradeAlarmToGentle}
                  disabled={saving}
                  onChange={(e) =>
                    void onPersistPrefs({
                      downgradeAlarmToGentle: e.target.checked,
                    })
                  }
                />
              </label>
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="desktop-fade-in-range"
                className="settings-row-title"
              >
                تدرّج الصوت (<bdi dir="ltr">Fade-in</bdi>):{' '}
                <span className="nums">{prefs.fadeInSec} ث</span>
              </label>
              <span className="settings-row-desc">
                رفع صوت المنبه تدريجياً خلال الثواني الأولى (0 = فوري).
              </span>
            </div>
            <div className="settings-row-control min-w-[180px]">
              <input
                id="desktop-fade-in-range"
                type="range"
                className="w-full accent-[var(--accent-live)]"
                min={0}
                max={30}
                step={1}
                value={prefs.fadeInSec}
                onChange={(e) => onChangeFadeInLive(Number(e.target.value))}
                onPointerUp={(e) => onCommitFadeIn(Number(e.currentTarget.value))}
                onKeyUp={(e) => {
                  if (
                    e.key === 'ArrowLeft' ||
                    e.key === 'ArrowRight' ||
                    e.key === 'ArrowUp' ||
                    e.key === 'ArrowDown' ||
                    e.key === 'Home' ||
                    e.key === 'End'
                  ) {
                    onCommitFadeIn(Number(e.currentTarget.value));
                  }
                }}
                onBlur={(e) => onCommitFadeIn(Number(e.currentTarget.value))}
              />
            </div>
          </div>

          <div className="settings-row">
            <div className="settings-row-info">
              <span className="settings-row-title">ملف صوت محلي مخصص</span>
              <span className="settings-row-desc">
                اختر ملف صوت طبيعي محلي (<bdi dir="ltr">WAV / OGG / MP3</bdi> حتى
                5 ميجابايت).
              </span>
            </div>
            <div className="settings-row-control flex flex-wrap gap-2">
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                disabled={saving || !isTauri}
                onClick={onPickCustomSound}
              >
                {prefs.customSoundFile ? (
                  <>
                    تغيير الصوت (<bdi dir="ltr">{prefs.customSoundFile}</bdi>)
                  </>
                ) : (
                  'اختيار ملف صوت محلي'
                )}
              </button>
              {prefs.customSoundFile && (
                <button
                  type="button"
                  className="btn btn-sm min-h-[44px]"
                  disabled={saving || !isTauri}
                  onClick={onClearCustomSound}
                >
                  حذف الصوت المحلي
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <DesktopUpdatesCard
        isTauri={isTauri}
        saving={saving}
        autoDownloadUpdates={prefs.autoDownloadUpdates}
        autoInstallOnQuit={prefs.autoInstallOnQuit}
        onPersistPrefs={onPersistPrefs}
        onStatusMessage={onStatusMessage}
      />
    </div>
  );
}
