'use client';

import React from 'react';

export interface AndroidWidgetStatusSnapshot {
  sessionEpoch: number;
  authRequired: boolean;
  clientUpdateRequired: boolean;
  pendingCount: number;
  attentionCount: number;
  widgetPrivacyDefault: boolean;
  compactWidgetPrivacyDefault: boolean;
}

export interface AndroidPushStatusSnapshot {
  fcmCompiled: boolean;
  fcmToken: string | null;
  announcementsEnabled: boolean;
}

interface AndroidWidgetsCardProps {
  status: AndroidWidgetStatusSnapshot | null;
  pushStatus?: AndroidPushStatusSnapshot | null;
  busy: boolean;
  onUpdatePrivacy: (patch: {
    widgetPrivacyDefault?: boolean;
    compactWidgetPrivacyDefault?: boolean;
  }) => void;
  onToggleAnnouncementsPush?: (enabled: boolean) => void;
  onForceRefresh: () => void;
}

export function AndroidWidgetsCard({
  status,
  pushStatus,
  busy,
  onUpdatePrivacy,
  onToggleAnnouncementsPush,
  onForceRefresh,
}: AndroidWidgetsCardProps) {
  return (
    <section
      className="settings-group"
      aria-labelledby="android-widgets-title"
      data-setting-id="android-widgets"
      data-testid="android-widgets-card"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="android-widgets-title" className="settings-group-title">
            ويدجت الشاشة الرئيسية
          </h3>
          <p className="settings-group-desc">
            التحكم في خصوصية ويدجت التسجيل السريع (<bdi dir="ltr">4×2</bdi>)
            والويدجت المصغّر (<bdi dir="ltr">2×2</bdi>) وتحديثهما فوراً.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm !min-h-[44px]"
          data-testid="android-widgets-refresh-btn"
          disabled={busy}
          onClick={onForceRefresh}
        >
          تحديث الويدجت الآن
        </button>
      </div>

      <div className="settings-group-body">
        {status && (status.pendingCount > 0 || status.attentionCount > 0) && (
          <div className="px-4 py-2.5 border-b border-[var(--border-hairline)] flex flex-wrap items-center gap-2 text-xs">
            {status.pendingCount > 0 && (
              <span className="count-chip nums">
                {status.pendingCount} تعديل بانتظار المزامنة
              </span>
            )}
            {status.attentionCount > 0 && (
              <span className="count-chip alert nums">
                {status.attentionCount} تعديل يحتاج مراجعة
              </span>
            )}
          </div>
        )}

        <div className="settings-row">
          <div className="settings-row-info">
            <label
              htmlFor="android-quick-widget-privacy"
              className="settings-row-title"
            >
              إخفاء أسماء الأعمال افتراضياً في ويدجت التسجيل السريع (4×2)
            </label>
            <span className="settings-row-desc">
              يعرض عدّاداً محايداً فقط بدلاً من قائمة الأعمال اليومية على
              الشاشة الرئيسية.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="android-quick-widget-privacy"
                type="checkbox"
                className="settings-switch"
                data-testid="android-quick-widget-privacy-input"
                checked={Boolean(status?.widgetPrivacyDefault)}
                disabled={busy || !status}
                onChange={(e) =>
                  onUpdatePrivacy({ widgetPrivacyDefault: e.target.checked })
                }
              />
            </label>
          </div>
        </div>

        <div className="settings-row">
          <div className="settings-row-info">
            <label
              htmlFor="android-compact-widget-privacy"
              className="settings-row-title"
            >
              الوضع المحايد في الويدجت المصغّر (2×2)
            </label>
            <span className="settings-row-desc">
              مُفعّل افتراضياً لحماية خصوصية عباداتك على الشاشة الرئيسية مع
              إظهار الوقت المتبقي فقط.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="android-compact-widget-privacy"
                type="checkbox"
                className="settings-switch"
                data-testid="android-compact-widget-privacy-input"
                checked={status ? status.compactWidgetPrivacyDefault : true}
                disabled={busy || !status}
                onChange={(e) =>
                  onUpdatePrivacy({
                    compactWidgetPrivacyDefault: e.target.checked,
                  })
                }
              />
            </label>
          </div>
        </div>

        {pushStatus?.fcmCompiled && onToggleAnnouncementsPush && (
          <div className="settings-row">
            <div className="settings-row-info">
              <label
                htmlFor="android-fcm-announcements"
                className="settings-row-title"
              >
                إشعارات الإعلانات الهادئة (بدون صوت)
              </label>
              <span className="settings-row-desc">
                استلام إعلانات التحديثات المهمة بصمت تام عبر إشعارات أندرويد
                اللحظية حتى عند إغلاق التطبيق.
              </span>
            </div>
            <div className="settings-row-control">
              <label className="settings-switch-wrap">
                <input
                  id="android-fcm-announcements"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="android-fcm-announcements-input"
                  checked={pushStatus.announcementsEnabled}
                  disabled={busy}
                  onChange={(e) =>
                    onToggleAnnouncementsPush(e.target.checked)
                  }
                />
              </label>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
