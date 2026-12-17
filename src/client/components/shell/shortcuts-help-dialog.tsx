'use client';

import React, { useEffect, useState } from 'react';
import {
  MATRIX_GRID_SHORTCUTS,
  SHORTCUT_DEFINITIONS,
  formatShortcutKeycaps,
  isShortcutCustomized,
  type KeyboardShortcutBinding,
  type KeyboardShortcutsMap,
  type KnownShortcutActionId,
} from '@/domain';
import {
  DEFAULT_DESKTOP_PREFS,
  getHotkeysStatus,
  type DesktopHotkeysConfig,
} from '../../runtime/tauri/tauri-desktop-prefs';
import { isTauriDesktopRuntime } from '../../runtime/tauri/tauri-invoke';
import { AppDialog } from '../app-dialog';
import { IconCross, IconKeyboard } from '../icons';
import { Tooltip } from '../tooltip';

interface ShortcutsHelpDialogProps {
  open: boolean;
  onClose: () => void;
  effectiveShortcuts: Record<KnownShortcutActionId, KeyboardShortcutBinding>;
  savedShortcuts: KeyboardShortcutsMap | null | undefined;
  isCtrlCommaBoundElsewhere: boolean;
  onNavigateSettings: () => void;
}

export function ShortcutsHelpDialog({
  open,
  onClose,
  effectiveShortcuts,
  savedShortcuts,
  isCtrlCommaBoundElsewhere,
  onNavigateSettings,
}: ShortcutsHelpDialogProps) {
  const isDesktop = isTauriDesktopRuntime();
  const [desktopHotkeys, setDesktopHotkeys] = useState<DesktopHotkeysConfig>(
    DEFAULT_DESKTOP_PREFS.hotkeys,
  );

  useEffect(() => {
    if (!open || !isDesktop) return;
    let active = true;
    void getHotkeysStatus()
      .then((res) => {
        if (active && res?.config) {
          setDesktopHotkeys(res.config);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isDesktop, open]);

  const renderBindingCaps = (shortcut: string | null) => {
    if (!shortcut) {
      return <span className="panel-meta">غير معيّن</span>;
    }
    return shortcut.split('+').map((cap, idx) => (
      <kbd key={`${shortcut}-${idx}`} className="kbd-cap nums">
        {cap.trim()}
      </kbd>
    ));
  };

  return (
    <AppDialog
      open={open}
      onRequestClose={onClose}
      className="app-dialog dialog-wide"
      aria-labelledby="shortcuts-help-title"
    >
      <div className="dialog-head">
        <h2
          className="dialog-title flex items-center gap-2"
          id="shortcuts-help-title"
        >
          <IconKeyboard size="sm" />
          <span>خريطة اختصارات لوحة المفاتيح</span>
        </h2>
        <Tooltip
          content="إغلاق"
          description="إغلاق نافذة خريطة الاختصارات"
          shortcut="Esc"
          placement="top"
        >
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            onClick={onClose}
          >
            <IconCross size="sm" />
          </button>
        </Tooltip>
      </div>
      <div className="dialog-body dialog-body-scroll">
        <div className="shortcuts-help-list">
          {SHORTCUT_DEFINITIONS.map((def) => {
            const binding = effectiveShortcuts[def.id];
            const caps = formatShortcutKeycaps(binding);
            const customized = isShortcutCustomized(def.id, savedShortcuts);
            const showSettingsCtrlComma =
              def.id === 'nav_settings' && !isCtrlCommaBoundElsewhere;
            return (
              <div key={def.id} className="shortcut-help-row">
                <div className="flex flex-col gap-0.5">
                  <span className="flex items-center gap-1.5">
                    <span>{def.labelAr}</span>
                    {customized && <span className="target-tag">مخصص</span>}
                  </span>
                  <span className="panel-meta">{def.descriptionAr}</span>
                </div>
                <span className="kbd-group" dir="ltr">
                  {caps.map((cap, idx) => (
                    <kbd key={`${def.id}-${idx}`} className="kbd-cap nums">
                      {cap}
                    </kbd>
                  ))}
                  {showSettingsCtrlComma && (
                    <>
                      <span className="panel-meta">/</span>
                      <kbd className="kbd-cap nums">Ctrl</kbd>
                      <kbd className="kbd-cap nums">, / و</kbd>
                    </>
                  )}
                </span>
              </div>
            );
          })}
          <div className="shortcut-help-row">
            <span>الانتقال بين الفترات (شاشة «الآن»)</span>
            <span className="kbd-group" dir="ltr">
              <kbd className="kbd-cap nums">←</kbd>
              <span className="panel-meta">/</span>
              <kbd className="kbd-cap nums">→</kbd>
            </span>
          </div>
          <div className="shortcut-help-row">
            <div className="flex flex-col gap-0.5">
              <span>التنقل والتسجيل السريع لأعمال «الآن»</span>
              <span className="panel-meta">
                ↑ / ↓ للتنقل بين الأعمال · 1 / Space: تم · 2: فات · 3: قضاء · 4: نسبة · X: تعطيل · Enter: المحرر
              </span>
            </div>
            <span className="kbd-group" dir="ltr">
              <kbd className="kbd-cap nums">↑</kbd>
              <kbd className="kbd-cap nums">↓</kbd>
              <kbd className="kbd-cap nums">1–4</kbd>
              <kbd className="kbd-cap nums">Space</kbd>
            </span>
          </div>
          <div className="shortcut-help-row">
            <span>الانتقال بين أيام الأسبوع (شاشة «الآن»)</span>
            <span className="kbd-group" dir="ltr">
              <kbd className="kbd-cap nums">Ctrl</kbd>
              <kbd className="kbd-cap nums">←</kbd>
              <span className="panel-meta">/</span>
              <kbd className="kbd-cap nums">→</kbd>
            </span>
          </div>
          <div className="shortcut-help-row">
            <span>إلغاء التحديد وإغلاق القوائم (دون مسح أي خانة)</span>
            <span className="kbd-group" dir="ltr">
              <kbd className="kbd-cap nums">Esc</kbd>
            </span>
          </div>
          <div
            className="shortcut-help-section-heading"
            style={{
              marginTop: 12,
              fontWeight: 600,
              fontSize: '0.82rem',
              color: 'var(--ink-secondary)',
            }}
          >
            اختصارات خلايا الجدول الأسبوعي
          </div>
          {MATRIX_GRID_SHORTCUTS.map((item) => (
            <div key={item.id} className="shortcut-help-row">
              <div className="flex flex-col gap-0.5">
                <span>{item.labelAr}</span>
                <span className="panel-meta">{item.descriptionAr}</span>
              </div>
              <span className="kbd-group" dir="ltr">
                {item.keycaps.map((cap, idx) => (
                  <kbd key={`${item.id}-${idx}`} className="kbd-cap nums">
                    {cap}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
          <div className="shortcut-help-row">
            <span>إعادة ترتيب صف العمل لأعلى أو لأسفل (الجدول الأسبوعي)</span>
            <span className="kbd-group" dir="ltr">
              <kbd className="kbd-cap nums">Alt</kbd>
              <kbd className="kbd-cap nums">↑</kbd>
              <span className="panel-meta">/</span>
              <kbd className="kbd-cap nums">↓</kbd>
            </span>
          </div>
          <div className="shortcut-help-row">
            <span>إعادة تسمية العمل أو الفترة (الجدول الأسبوعي)</span>
            <span className="panel-meta">نقرتان على الاسم</span>
          </div>
          <div className="shortcut-help-row">
            <span>التعديل السريع للخانة أو العمل أو الفترة</span>
            <span className="panel-meta">كليك يمين</span>
          </div>
          {isDesktop && (
            <>
              <div
                className="shortcut-help-section-heading"
                style={{
                  marginTop: 12,
                  fontWeight: 600,
                  fontSize: '0.82rem',
                  color: 'var(--ink-secondary)',
                }}
                data-testid="shortcuts-desktop-section"
              >
                اختصارات تطبيق سطح المكتب
              </div>
              <div className="shortcut-help-row">
                <div className="flex flex-col gap-0.5">
                  <span>فتح «الآن» السريع (عائم أو كامل حسب آخر وضع)</span>
                  <span className="panel-meta">يعمل من أي تطبيق آخر على الحاسوب</span>
                </div>
                <span className="kbd-group" dir="ltr">
                  {renderBindingCaps(desktopHotkeys.openNow)}
                </span>
              </div>
              <div className="shortcut-help-row">
                <div className="flex flex-col gap-0.5">
                  <span>إظهار / إخفاء / توسيع نافذة التطبيق الكاملة</span>
                  <span className="panel-meta">يوسّع النافذة العائمة أو يبدّل الإظهار</span>
                </div>
                <span className="kbd-group" dir="ltr">
                  {renderBindingCaps(desktopHotkeys.toggleWindow)}
                </span>
              </div>
              <div className="shortcut-help-row">
                <div className="flex flex-col gap-0.5">
                  <span>فتح / إخفاء «نظرة واحدة» بملء الشاشة</span>
                  <span className="panel-meta">يفتح الجدول الأسبوعي بملء الشاشة دائماً</span>
                </div>
                <span
                  className="kbd-group"
                  dir="ltr"
                  style={{ unicodeBidi: 'isolate' }}
                >
                  {renderBindingCaps(desktopHotkeys.openOneGlance)}
                </span>
              </div>
              <div className="shortcut-help-row">
                <div className="flex flex-col gap-0.5">
                  <span>فتح / إخفاء شاشة «القضاء» والاستدراك</span>
                  <span className="panel-meta">يعمل بالكيبورد العربي والإنجليزي معاً</span>
                </div>
                <span
                  className="kbd-group"
                  dir="ltr"
                  style={{ unicodeBidi: 'isolate' }}
                >
                  {renderBindingCaps(desktopHotkeys.openQadaa)}
                </span>
              </div>
              <div className="shortcut-help-row">
                <span>تبديل وضع ملء الشاشة</span>
                <span className="kbd-group" dir="ltr">
                  <kbd className="kbd-cap nums">F11</kbd>
                </span>
              </div>
              <div className="shortcut-help-row">
                <span>تكبير / تصغير / إعادة تعيين حجم العرض</span>
                <span className="kbd-group" dir="ltr">
                  <kbd className="kbd-cap nums">Ctrl</kbd>
                  <kbd className="kbd-cap nums">+</kbd>
                  <span className="panel-meta">/</span>
                  <kbd className="kbd-cap nums">-</kbd>
                  <span className="panel-meta">/</span>
                  <kbd className="kbd-cap nums">0</kbd>
                </span>
              </div>
              <div className="shortcut-help-row">
                <span>الخروج من ملء الشاشة أو إخفاء النافذة العائمة للصينية</span>
                <span className="kbd-group" dir="ltr">
                  <kbd className="kbd-cap nums">Esc</kbd>
                </span>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="dialog-foot shortcuts-dialog-foot">
        <button
          type="button"
          className="btn"
          data-testid="shortcuts-replay-tutorial-btn"
          onClick={() => {
            onClose();
            window.dispatchEvent(new CustomEvent('mohasba:start-tutorial'));
          }}
        >
          إعادة الجولة التعريفية
        </button>
        <div className="shortcuts-dialog-foot-end">
          <button
            type="button"
            className="btn"
            onClick={() => {
              onClose();
              try {
                window.localStorage.setItem(
                  'mohasba.ui.settings-active-section',
                  'shortcuts',
                );
              } catch {
                // ignore storage errors
              }
              onNavigateSettings();
              window.dispatchEvent(
                new CustomEvent('mohasba:open-settings-section', {
                  detail: 'shortcuts',
                }),
              );
            }}
          >
            تخصيص الاختصارات
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            إغلاق
          </button>
        </div>
      </div>
    </AppDialog>
  );
}
