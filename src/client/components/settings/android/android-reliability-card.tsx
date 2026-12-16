'use client';

import React from 'react';
import type {
  AndroidReliabilitySettingTarget,
  NativeAndroidReliabilityStatus,
} from '../../../runtime/capacitor/capacitor-plugins';

interface AndroidReliabilityCardProps {
  status: NativeAndroidReliabilityStatus | null;
  onOpenSetting: (target: AndroidReliabilitySettingTarget) => void;
  onRefresh: () => void;
}

const OEM_GUIDANCE_AR: Record<
  string,
  { brand: string; instructions: string }
> = {
  samsung: {
    brand: 'Samsung',
    instructions:
      'افتح العناية بالجهاز › البطارية › حدود الاستخدام بالخلفية › أضف «جدول المحاسبة» إلى «التطبيقات التي لا تدخل في السكون أبداً».',
  },
  xiaomi: {
    brand: 'Xiaomi / Redmi / POCO',
    instructions:
      'من معلومات التطبيق: فعّل «التشغيل التلقائي» (Autostart)، واضبط موفّر البطارية على «بدون قيود».',
  },
  huawei: {
    brand: 'Huawei / Honor',
    instructions:
      'افتح البطارية › تشغيل التطبيقات › أوقف «الإدارة التلقائية» لـ«جدول المحاسبة» وفعّل التشغيل التلقائي والعمل في الخلفية.',
  },
  oppo: {
    brand: 'OPPO / realme',
    instructions:
      'من معلومات التطبيق › استخدام البطارية › فعّل «السماح بالنشاط في الخلفية» و«السماح بالتشغيل التلقائي».',
  },
  vivo: {
    brand: 'vivo',
    instructions:
      'من معلومات التطبيق › البطارية › اختر «استهلاك مرتفع في الخلفية» أو «بدون قيود».',
  },
  oneplus: {
    brand: 'OnePlus',
    instructions:
      'من معلومات التطبيق › استخدام البطارية › فعّل «السماح بالنشاط في الخلفية» و«التشغيل التلقائي».',
  },
};

export function AndroidReliabilityCard({
  status,
  onOpenSetting,
  onRefresh,
}: AndroidReliabilityCardProps) {
  const showFullScreenRow = !status || status.sdkInt >= 34;
  const oemInfo = status?.oemVendorHint
    ? OEM_GUIDANCE_AR[status.oemVendorHint] ?? null
    : null;

  const allHealthy = Boolean(
    status &&
      status.exactAlarmGranted &&
      status.batteryOptimizationIgnored &&
      status.notificationsGranted &&
      (!showFullScreenRow || status.fullScreenIntentGranted),
  );

  return (
    <section
      className="settings-group"
      aria-labelledby="android-reliability-title"
      data-setting-id="android-reliability"
      data-testid="android-reliability-card"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="android-reliability-title" className="settings-group-title">
            فحص موثوقية المنبهات
          </h3>
          <p className="settings-group-desc">
            تأكد من تفعيل هذه الأذونات حتى تعمل منبهاتك بدقة في وضع توفير الطاقة
            وبعد إعادة التشغيل.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`rate-pill ${allHealthy ? 'good' : 'warn'}`}>
            {allHealthy ? 'جاهز بالكامل' : 'يحتاج ضبطاً'}
          </span>
          <button
            type="button"
            className="btn btn-sm !min-h-[44px]"
            data-testid="android-reliability-refresh"
            onClick={onRefresh}
          >
            تحديث الفحص
          </button>
        </div>
      </div>

      <div className="settings-group-body">
        <ReliabilityRow
          title="المنبهات الدقيقة في موعدها"
          description="يسمح بضرب المنبهات في وقت الصلاة تماماً حتى أثناء السكون العميق (Doze)."
          granted={Boolean(status?.exactAlarmGranted)}
          actionLabel="تفعيل الإذن"
          testId="android-rel-exact-alarm"
          onAction={() => onOpenSetting('exact_alarm')}
        />

        <ReliabilityRow
          title="استثناء تحسين البطارية"
          description="يمنع النظام من إيقاف التذكيرات أو تأخير تحديث الويدجت في الخلفية."
          granted={Boolean(status?.batteryOptimizationIgnored)}
          actionLabel="إعدادات البطارية"
          testId="android-rel-battery"
          onAction={() => onOpenSetting('battery')}
        />

        <ReliabilityRow
          title="إذن الإشعارات"
          description="ضروري لعرض التذكيرات الهادئة وأزرار «تم» و«غفوة» السريعة."
          granted={Boolean(status?.notificationsGranted)}
          actionLabel="فتح الإشعارات"
          testId="android-rel-notifications"
          onAction={() => onOpenSetting('notifications')}
        />

        {showFullScreenRow && (
          <ReliabilityRow
            title="إظهار المنبه بملء الشاشة"
            description="يعرض شاشة المنبه فوق القفل على أندرويد 14 فأحدث مع أزرار واضحة للإيقاف والغفوة."
            granted={Boolean(status?.fullScreenIntentGranted)}
            actionLabel="تفعيل ملء الشاشة"
            testId="android-rel-fullscreen"
            onAction={() => onOpenSetting('full_screen_intent')}
          />
        )}

        {oemInfo && (
          <div
            className="px-4 py-3 border-t border-[var(--border-hairline)] flex flex-col gap-2"
            data-testid="android-oem-guidance"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <strong className="text-sm text-[var(--ink-primary)]">
                تنبيه خاص بأجهزة <bdi dir="ltr">{oemInfo.brand}</bdi>
              </strong>
              <button
                type="button"
                className="btn btn-sm !min-h-[44px]"
                onClick={() => onOpenSetting('app_details')}
              >
                فتح معلومات التطبيق
              </button>
            </div>
            <p className="text-xs text-[var(--ink-secondary)] leading-relaxed m-0">
              {oemInfo.instructions}
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

function ReliabilityRow({
  title,
  description,
  granted,
  actionLabel,
  testId,
  onAction,
}: {
  title: string;
  description: string;
  granted: boolean;
  actionLabel: string;
  testId: string;
  onAction: () => void;
}) {
  return (
    <div className="settings-row" data-testid={testId}>
      <div className="settings-row-info">
        <span className="settings-row-title">{title}</span>
        <span className="settings-row-desc">{description}</span>
      </div>
      <div className="settings-row-control flex items-center gap-2 flex-wrap justify-end">
        <span className={`rate-pill ${granted ? 'good' : 'warn'}`}>
          {granted ? 'مُفعّل' : 'غير مُفعّل'}
        </span>
        {!granted && (
          <button
            type="button"
            className="btn btn-sm btn-live !min-h-[44px]"
            onClick={onAction}
          >
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  );
}
