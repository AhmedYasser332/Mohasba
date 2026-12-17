'use client';

import React, { useState } from 'react';
import {
  DEFAULT_DESKTOP_PREFS,
  type DesktopHotkeysConfig,
  type HotkeysStatusResponse,
  type QuickAlarmEntry,
} from '../../runtime/tauri/tauri-desktop-prefs';

type HotkeySlotKey = keyof DesktopHotkeysConfig;

const HOTKEY_SLOT_META: ReadonlyArray<{
  key: HotkeySlotKey;
  label: string;
  hint: string;
}> = [
  {
    key: 'toggleWindow',
    label: 'إظهار / إخفاء نافذة التطبيق',
    hint: 'يفتح النافذة بآخر حالة محفوظة أو يخفيها لصينية النظام من أي مكان',
  },
  {
    key: 'openNow',
    label: 'فتح / إخفاء شاشة «الآن» مباشرة',
    hint: 'يفتح الفترة الحالية فوراً، والضغط مجدداً يخفي النافذة للصينية',
  },
  {
    key: 'openOneGlance',
    label: 'فتح / إخفاء «نظرة واحدة» بملء الشاشة',
    hint: 'يفتح الجدول الأسبوعي بملء الشاشة دائماً، والضغط مجدداً يخفيه دون التأثير على حالة النافذة العادية',
  },
  {
    key: 'openQadaa',
    label: 'فتح / إخفاء شاشة «القضاء» مباشرة',
    hint: 'يفتح القضاء والاستدراك (يعمل بنفس المفتاح الفيزيائي مع الكيبورد العربي «و» أو الإنجليزي «,»)',
  },
];

const QUICK_ALARM_PRESETS = [10, 15, 20, 30, 45, 60] as const;

const PHYSICAL_PUNCTUATION_MAP: Record<string, string> = {
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Backslash: '\\',
};

export function buildGlobalShortcutFromEvent(
  e: Pick<
    React.KeyboardEvent,
    'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey' | 'code'
  >,
): string | null {
  const modifiers: string[] = [];
  if (e.ctrlKey) modifiers.push('Ctrl');
  if (e.altKey) modifiers.push('Alt');
  if (e.shiftKey) modifiers.push('Shift');
  if (e.metaKey) modifiers.push('Super');
  if (modifiers.length === 0) return null;

  const code = e.code;
  let keyToken: string | null = null;
  if (code.startsWith('Key') && code.length === 4) {
    keyToken = code.slice(3).toUpperCase();
  } else if (code.startsWith('Digit') && code.length === 6) {
    keyToken = code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(code)) {
    keyToken = code;
  } else if (code === 'Space') {
    keyToken = 'Space';
  } else if (code in PHYSICAL_PUNCTUATION_MAP) {
    keyToken = PHYSICAL_PUNCTUATION_MAP[code] ?? null;
  }
  if (!keyToken) return null;
  return [...modifiers, keyToken].join('+');
}

interface DesktopHotkeysQuickCardsProps {
  isTauri: boolean;
  saving: boolean;
  hotkeys: DesktopHotkeysConfig;
  hotkeysStatus: HotkeysStatusResponse | null;
  quickAlarms: QuickAlarmEntry[];
  onRebindHotkeys: (nextConfig: DesktopHotkeysConfig) => Promise<void>;
  onAddQuickAlarm: (minutes: number, label: string) => Promise<void>;
  onCancelQuickAlarm: (quickId: string) => Promise<void>;
}

export function DesktopHotkeysQuickCards({
  isTauri,
  saving,
  hotkeys,
  hotkeysStatus,
  quickAlarms,
  onRebindHotkeys,
  onAddQuickAlarm,
  onCancelQuickAlarm,
}: DesktopHotkeysQuickCardsProps) {
  const [recordingSlot, setRecordingSlot] = useState<HotkeySlotKey | null>(
    null,
  );
  const [quickLabel, setQuickLabel] = useState('');

  return (
    <>
      <section
        className="settings-group"
        aria-labelledby="desktop-hotkeys-title"
        data-setting-id="desktop-hotkeys"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="desktop-hotkeys-title" className="settings-group-title">
              الاختصارات العالمية (<bdi dir="ltr">Global Hotkeys</bdi>)
            </h3>
            <p className="settings-group-desc">
              تعمل من أي تطبيق على النظام لاستدعاء «جدول المحاسبة» أو شاشة
              «الآن» بضغطة واحدة.
            </p>
          </div>
        </div>

        <div className="settings-group-body">
          {hotkeysStatus?.waylandWarning && (
            <div className="offline-banner mb-3" role="status">
              <span>
                ملاحظة <bdi dir="ltr">Linux / Wayland</bdi>: قد يقيّد مدير
                النوافذ تسجيل الاختصارات العالمية من التطبيقات — يمكنك ضبطها من
                إعدادات النظام عند الحاجة.
              </span>
            </div>
          )}

          {HOTKEY_SLOT_META.map((slot) => {
            const currentVal = hotkeys[slot.key];
            const slotStatus = hotkeysStatus?.slots.find(
              (s) => s.slot === slot.key,
            );
            const isRecording = recordingSlot === slot.key;

            return (
              <div key={slot.key} className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-title">{slot.label}</span>
                  <span className="settings-row-desc">{slot.hint}</span>
                  {slotStatus?.error && (
                    <span
                      className="settings-row-desc"
                      style={{ color: 'var(--missed-ink)' }}
                    >
                      {slotStatus.error}
                    </span>
                  )}
                </div>
                <div className="settings-row-control flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={`btn btn-sm min-h-[44px] ${isRecording ? 'btn-live' : ''}`}
                    data-testid={`desktop-hotkey-${slot.key}`}
                    disabled={saving}
                    onClick={() =>
                      setRecordingSlot(isRecording ? null : slot.key)
                    }
                    onKeyDown={(e) => {
                      if (!isRecording) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.key === 'Escape') {
                        setRecordingSlot(null);
                        return;
                      }
                      const chord = buildGlobalShortcutFromEvent(e);
                      if (chord) {
                        setRecordingSlot(null);
                        void onRebindHotkeys({
                          ...hotkeys,
                          [slot.key]: chord,
                        });
                      }
                    }}
                  >
                    {isRecording ? (
                      'اضغط الاختصار الجديد...'
                    ) : (
                      <bdi dir="ltr" style={{ unicodeBidi: 'isolate' }}>
                        {currentVal ?? 'مُعطّل'}
                      </bdi>
                    )}
                  </button>
                  {currentVal && (
                    <button
                      type="button"
                      className="btn btn-sm min-h-[44px]"
                      disabled={saving}
                      onClick={() =>
                        void onRebindHotkeys({
                          ...hotkeys,
                          [slot.key]: null,
                        })
                      }
                    >
                      تعطيل
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          <div className="px-4 py-3">
            <button
              type="button"
              className="btn btn-sm min-h-[44px]"
              disabled={saving}
              onClick={() => void onRebindHotkeys(DEFAULT_DESKTOP_PREFS.hotkeys)}
            >
              استعادة الاختصارات الافتراضية
            </button>
          </div>
        </div>
      </section>

      <section
        className="settings-group"
        aria-labelledby="desktop-quick-title"
        data-setting-id="desktop-quick-timer"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="desktop-quick-title" className="settings-group-title">
              منبّه سريع محلي
            </h3>
            <p className="settings-group-desc">
              مؤقّت فوري على هذا الجهاز (متاح أيضاً بنقرة يمين على أيقونة
              الصينية).
            </p>
          </div>
        </div>

        <div className="settings-group-body flex flex-col gap-3 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              className="flex-1 min-w-[200px] min-h-[44px] px-3 rounded-[var(--r-control)] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-primary)] text-sm"
              placeholder="عنوان اختياري (مثلاً: مراجعة ورد القرآن)"
              value={quickLabel}
              maxLength={60}
              onChange={(e) => setQuickLabel(e.target.value)}
            />
            <div className="flex flex-wrap items-center gap-2">
              {QUICK_ALARM_PRESETS.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  className="btn btn-sm min-h-[44px] nums"
                  disabled={!isTauri}
                  onClick={() => {
                    const label = quickLabel;
                    setQuickLabel('');
                    void onAddQuickAlarm(mins, label);
                  }}
                >
                  <bdi dir="ltr">+{mins}</bdi> د
                </button>
              ))}
            </div>
          </div>

          {quickAlarms.length > 0 && (
            <div className="flex flex-col gap-2">
              {quickAlarms.map((qa) => (
                <div
                  key={qa.quickId}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-[var(--r-control)] bg-[var(--bg-subtle)] border border-[var(--border-hairline)]"
                >
                  <span className="text-sm">{qa.label}</span>
                  <button
                    type="button"
                    className="btn btn-sm min-h-[44px]"
                    onClick={() => void onCancelQuickAlarm(qa.quickId)}
                  >
                    إلغاء
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
