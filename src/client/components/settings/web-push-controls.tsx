'use client';

import React, { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import {
  AR_STRINGS,
  type Period,
  type PushSubscriptionSummary,
} from '@/domain';
import { apiFetch } from '../../api/api-client';
import { isIosNonStandalone } from '../../pwa/register-sw';
import { useMohasba } from '../../store/mohasba-provider';
import { detectFriendlyDeviceLabel } from '../../utils/device-label';
import { IconBell, IconRefresh, IconTrash } from '../icons';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const subscribeNoop = () => () => {};

function useIsIosNonStandalone(): boolean {
  return useSyncExternalStore(
    subscribeNoop,
    isIosNonStandalone,
    () => false,
  );
}

function formatArabicShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ts));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

interface WebPushControlsProps {
  timeBoundPeriods: readonly Period[];
  busy: boolean;
  pushFeedback: { text: string; isError: boolean } | null;
  onPushFeedback: (msg: { text: string; isError: boolean } | null) => void;
  onEnableAllPeriods: () => void;
}

export function WebPushControls({
  timeBoundPeriods,
  busy,
  pushFeedback,
  onPushFeedback,
  onEnableAllPeriods,
}: WebPushControlsProps) {
  const { settings, webPushConfigured, isOnline, updateSettings } =
    useMohasba();

  const [pushSubs, setPushSubs] = useState<PushSubscriptionSummary[]>([]);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushEnableBusy, setPushEnableBusy] = useState(false);
  const [pushTestBusy, setPushTestBusy] = useState(false);
  const [pushDeletingId, setPushDeletingId] = useState<string | null>(null);
  const [currentBrowserEndpoint, setCurrentBrowserEndpoint] = useState<
    string | null
  >(null);
  const iosNonStandalone = useIsIosNonStandalone();
  const webPushEnabled = settings?.web_push_enabled ?? true;

  const fetchPushSubscriptionsSnapshot = useCallback(async () => {
    const [subsRes, browserSub] = await Promise.all([
      apiFetch('/api/push/subscriptions', {
        method: 'GET',
        cache: 'no-store',
      }),
      (async () => {
        if (
          typeof navigator === 'undefined' ||
          !('serviceWorker' in navigator)
        ) {
          return null;
        }
        try {
          const reg =
            (await navigator.serviceWorker.getRegistration('/')) ??
            (await navigator.serviceWorker.getRegistration());
          return reg?.pushManager ? await reg.pushManager.getSubscription() : null;
        } catch {
          return null;
        }
      })(),
    ]);

    const subs = subsRes.ok
      ? (((await subsRes.json()) as {
          subscriptions?: PushSubscriptionSummary[];
        }).subscriptions ?? [])
      : null;

    return {
      endpoint: browserSub?.endpoint ?? null,
      subs: Array.isArray(subs) ? subs : null,
    };
  }, []);

  const refreshPushSubscriptions = useCallback(async () => {
    if (!isOnline) return;
    setPushLoading(true);
    try {
      const snap = await fetchPushSubscriptionsSnapshot();
      setCurrentBrowserEndpoint(snap.endpoint);
      if (snap.subs) {
        setPushSubs(snap.subs);
      }
    } catch {
      // Ignore transient network errors
    } finally {
      setPushLoading(false);
    }
  }, [fetchPushSubscriptionsSnapshot, isOnline]);

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    void fetchPushSubscriptionsSnapshot()
      .then((snap) => {
        if (cancelled) return;
        setCurrentBrowserEndpoint(snap.endpoint);
        if (snap.subs) {
          setPushSubs(snap.subs);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fetchPushSubscriptionsSnapshot, isOnline, webPushEnabled]);

  const handleToggleWebPushMaster = async (next: boolean) => {
    if (!isOnline) return;
    onPushFeedback(null);
    const res = await updateSettings(
      { web_push_enabled: next },
      { optimistic: false },
    );
    if (res.ok) {
      await refreshPushSubscriptions();
      onPushFeedback({
        text: next
          ? pushSubs.length > 0
            ? 'تم استئناف إشعارات الجهاز المباشرة (Web Push).'
            : 'تم تفعيل المفتاح — اضغط «تفعيل الإشعارات على هذا الجهاز» أدناه لربط جهازك.'
          : 'تم إيقاف إشعارات الجهاز المباشرة (Web Push) مؤقتاً دون حذف أجهزتك المسجّلة.',
        isError: false,
      });
    } else {
      onPushFeedback({
        text: res.errorMessage ?? 'تعذر تحديث حالة إشعارات الجهاز.',
        isError: true,
      });
    }
  };

  const handleEnablePushOnThisDevice = async () => {
    if (!isOnline || pushEnableBusy) return;
    onPushFeedback(null);

    if (
      typeof window === 'undefined' ||
      typeof navigator === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      onPushFeedback({
        text: isIosNonStandalone()
          ? 'على أجهزة iPhone: أضف التطبيق للشاشة الرئيسية أولاً عبر زر المشاركة ⬆ ثم فعّل الإشعارات.'
          : 'هذا المتصفح لا يدعم إشعارات الويب المباشرة (Web Push).',
        isError: true,
      });
      return;
    }

    if (Notification.permission === 'denied') {
      onPushFeedback({
        text: 'إذن الإشعارات محظور في إعدادات المتصفح لهذا الموقع — افتح إعدادات الموقع (أيقونة القفل بجانب الرابط) وفعّل الإشعارات ثم أعد المحاولة.',
        isError: true,
      });
      return;
    }

    setPushEnableBusy(true);
    try {
      const permission =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
      if (permission !== 'granted') {
        onPushFeedback({
          text: 'تم رفض إذن الإشعارات — يمكنك تفعيله من إعدادات الموقع في المتصفح ثم إعادة المحاولة.',
          isError: true,
        });
        return;
      }

      const keyRes = await apiFetch('/api/push/vapid-key', {
        method: 'GET',
        cache: 'no-store',
      });
      if (!keyRes.ok) {
        onPushFeedback({
          text: 'تعذر جلب مفتاح الإشعارات من الخادم.',
          isError: true,
        });
        return;
      }
      const keyJson = (await keyRes.json()) as {
        configured?: boolean;
        public_key?: string | null;
      };
      if (!keyJson.configured || !keyJson.public_key) {
        onPushFeedback({
          text: 'إشعارات Web Push غير مهيأة على هذا الخادم (مفاتيح VAPID غير مضبوطة).',
          isError: true,
        });
        return;
      }

      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.ready);
      if (!reg || !reg.pushManager) {
        onPushFeedback({
          text: 'تعذر جاهزية مشغّل الخدمة (Service Worker) على هذا المتصفح.',
          isError: true,
        });
        return;
      }

      const expectedKeyBytes = urlBase64ToUint8Array(keyJson.public_key);
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        const existingKeyBuf = sub.options?.applicationServerKey;
        if (existingKeyBuf) {
          const existingBytes = new Uint8Array(existingKeyBuf);
          const sameKey =
            existingBytes.length === expectedKeyBytes.length &&
            existingBytes.every((b, idx) => b === expectedKeyBytes[idx]);
          if (!sameKey) {
            await sub.unsubscribe().catch(() => {});
            sub = null;
          }
        }
      }
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKeyBytes,
        });
      }

      const json = typeof sub.toJSON === 'function' ? sub.toJSON() : {};
      const endpoint = sub.endpoint || json.endpoint;
      const p256dh = json.keys?.p256dh;
      const auth = json.keys?.auth;

      if (!endpoint || !p256dh || !auth) {
        onPushFeedback({
          text: 'تعذر استخراج مفاتيح اشتراك الإشعارات من المتصفح.',
          isError: true,
        });
        return;
      }

      const subRes = await apiFetch('/api/push/subscribe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({
          endpoint,
          keys: { p256dh, auth },
          device_label: detectFriendlyDeviceLabel(),
        }),
      });

      if (!subRes.ok) {
        let errText = 'تعذر حفظ اشتراك هذا الجهاز على الخادم.';
        try {
          const errJson = (await subRes.json()) as {
            error?: { message?: string };
          };
          if (errJson.error?.message) errText = errJson.error.message;
        } catch {
          // ignore
        }
        onPushFeedback({ text: errText, isError: true });
        return;
      }

      if (!webPushEnabled) {
        await updateSettings({ web_push_enabled: true }, { optimistic: true });
      }

      setCurrentBrowserEndpoint(endpoint);
      await refreshPushSubscriptions();
      onPushFeedback({
        text: 'تم تفعيل إشعارات الجهاز المباشرة على هذا الجهاز بنجاح.',
        isError: false,
      });
    } catch {
      onPushFeedback({
        text: 'تعذر تفعيل إشعارات المتصفح — تأكد من الاتصال الآمن (HTTPS) وصلاحية الإشعارات.',
        isError: true,
      });
    } finally {
      setPushEnableBusy(false);
    }
  };

  const handleDeletePushSubscription = async (sub: PushSubscriptionSummary) => {
    if (!isOnline || pushDeletingId) return;
    setPushDeletingId(sub.id);
    onPushFeedback(null);
    try {
      const res = await apiFetch(
        `/api/push/subscriptions/${encodeURIComponent(sub.id)}`,
        {
          method: 'DELETE',
          headers: { 'X-Requested-With': 'fetch' },
        },
      );
      if (!res.ok) {
        onPushFeedback({
          text: 'تعذر حذف اشتراك الجهاز من الخادم.',
          isError: true,
        });
        return;
      }

      if (
        sub.endpoint === currentBrowserEndpoint &&
        typeof navigator !== 'undefined' &&
        'serviceWorker' in navigator
      ) {
        try {
          const reg =
            (await navigator.serviceWorker.getRegistration('/')) ??
            (await navigator.serviceWorker.getRegistration());
          const browserSub = await reg?.pushManager?.getSubscription();
          if (browserSub && browserSub.endpoint === sub.endpoint) {
            await browserSub.unsubscribe().catch(() => {});
          }
          setCurrentBrowserEndpoint(null);
        } catch {
          // ignore
        }
      }

      setPushSubs((prev) => prev.filter((item) => item.id !== sub.id));
      onPushFeedback({
        text: `تمت إزالة جهاز «${sub.device_label}» من قائمة الإشعارات.`,
        isError: false,
      });
    } catch {
      onPushFeedback({
        text: 'تعذر الاتصال بالخادم أثناء إزالة الجهاز — تحقق من الإنترنت وحاول مجدداً.',
        isError: true,
      });
    } finally {
      setPushDeletingId(null);
    }
  };

  const handleSendTestWebPush = async () => {
    if (!isOnline || pushTestBusy) return;
    setPushTestBusy(true);
    onPushFeedback(null);
    try {
      const res = await apiFetch('/api/push/test', {
        method: 'POST',
        headers: { 'X-Requested-With': 'fetch' },
      });
      if (!res.ok) {
        let code = '';
        let retrySec: number | undefined;
        try {
          const json = (await res.json()) as {
            error?: {
              code?: string;
              details?: { retry_after_sec?: number };
            };
          };
          code = json.error?.code ?? '';
          retrySec = json.error?.details?.retry_after_sec;
        } catch {
          // ignore
        }
        if (code === 'NO_PUSH_SUBSCRIPTIONS') {
          onPushFeedback({
            text: 'لا يوجد جهاز مشترك لهذه الجلسة بعد — اضغط «تفعيل الإشعارات على هذا الجهاز» أولاً.',
            isError: true,
          });
        } else if (code === 'WEB_PUSH_NOT_CONFIGURED') {
          onPushFeedback({
            text: 'خدمة Web Push غير مهيأة على الخادم حالياً.',
            isError: true,
          });
        } else if (code === 'RATE_LIMITED') {
          onPushFeedback({
            text: retrySec
              ? `محاولات اختبار متكررة — انتظر ${retrySec} ثانية.`
              : AR_STRINGS.errors.rateLimited,
            isError: true,
          });
        } else {
          onPushFeedback({
            text: 'تعذر إرسال الإشعار التجريبي.',
            isError: true,
          });
        }
        return;
      }

      const json = (await res.json()) as {
        sent?: number;
        failed?: number;
        pruned?: number;
      };
      const sent = json.sent ?? 0;
      const failed = json.failed ?? 0;
      if (json.pruned && json.pruned > 0) {
        void refreshPushSubscriptions();
      }
      if (sent > 0) {
        onPushFeedback({
          text:
            failed > 0
              ? `تم إرسال الإشعار التجريبي إلى ${sent} جهاز (تعذر التسليم لـ ${failed}).`
              : `تم إرسال الإشعار التجريبي بنجاح إلى ${sent} جهاز.`,
          isError: false,
        });
      } else {
        onPushFeedback({
          text: 'تعذر تسليم الإشعار التجريبي لأي جهاز مشترك.',
          isError: true,
        });
      }
    } catch {
      onPushFeedback({
        text: 'تعذر الاتصال بالخادم لإرسال الإشعار التجريبي — حاول مجدداً.',
        isError: true,
      });
    } finally {
      setPushTestBusy(false);
    }
  };

  return (
    <section
      className="settings-group"
      data-testid="web-push-section"
      aria-labelledby="web-push-group-title"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="web-push-group-title" className="settings-group-title">
            إشعارات الجهاز المباشرة (Web Push)
          </h3>
          <p className="settings-group-desc">
            تصلك التنبيهات مباشرة على هاتفك أو حاسوبك بدون أي تطبيق خارجي عند تفعيل الإذن.
          </p>
        </div>
        <div className="settings-group-actions">
          <span
            className={`rate-pill ${
              !webPushConfigured
                ? 'warn'
                : pushSubs.length > 0 && webPushEnabled
                  ? 'good'
                  : 'warn'
            }`}
            data-testid="web-push-status-pill"
          >
            {!webPushConfigured
              ? 'غير مهيأ على السيرفر'
              : pushSubs.length > 0
                ? `${pushSubs.length} جهاز مشترك`
                : 'لا توجد أجهزة'}
          </span>
        </div>
      </div>

      <div className="settings-group-body">
        {pushFeedback && (
          <div className="settings-row is-vertical">
            <div
              className={`status-note ${pushFeedback.isError ? 'is-error' : ''}`}
              data-testid="web-push-feedback"
              role="status"
            >
              {pushFeedback.text}
            </div>
          </div>
        )}

        {!webPushConfigured && (
          <div className="settings-row is-vertical">
            <div
              className="notice-bar"
              data-testid="web-push-unconfigured-note"
              role="note"
            >
              <span>
                إشعارات Web Push غير مفعّلة بعد على هذا السيرفر (مفاتيح VAPID غير مضبوطة).
              </span>
            </div>
          </div>
        )}

        {iosNonStandalone && (
          <div className="settings-row is-vertical">
            <div
              className="confirm-banner"
              data-testid="ios-push-a2hs-guide"
              role="note"
            >
              <strong>تفعيل إشعارات iPhone / iPad</strong>
              <span>
                اضغط مشاركة ⬆ ثم إضافة إلى الشاشة الرئيسية لتفعيل إشعارات iPhone
              </span>
            </div>
          </div>
        )}

        {webPushConfigured &&
          webPushEnabled &&
          pushSubs.length > 0 &&
          timeBoundPeriods.length > 0 &&
          timeBoundPeriods.every((p) => !p.ntfy_enabled) && (
            <div className="settings-row is-vertical">
              <div
                className="confirm-banner"
                data-testid="web-push-zero-periods-banner"
                role="alert"
              >
                <span>
                  تنبيه: جهازك مشترك في الإشعارات لكن تنبيهات الفترات
                  الموقوتة ({timeBoundPeriods.length}) متوقفة حالياً.
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-live"
                  disabled={!isOnline || busy}
                  onClick={onEnableAllPeriods}
                >
                  تفعيل تنبيهات جميع الفترات ({timeBoundPeriods.length})
                </button>
              </div>
            </div>
          )}

        <div className="settings-row">
          <div className="settings-row-info">
            <label
              htmlFor="web-push-master-input"
              className="settings-row-title"
            >
              تفعيل إشعارات الجهاز المباشرة (Web Push)
            </label>
            <span className="settings-row-desc">
              مفتاح مستقل لإرسال تنبيهات الفترات والملخص الليلي وتذكير النسخ الاحتياطي عبر Web Push.
            </span>
          </div>
          <div className="settings-row-control">
            <label className="settings-switch-wrap">
              <input
                id="web-push-master-input"
                type="checkbox"
                className="settings-switch"
                data-testid="web-push-master-toggle"
                checked={webPushEnabled}
                disabled={!isOnline}
                onChange={(e) => {
                  void handleToggleWebPushMaster(e.target.checked);
                }}
              />
            </label>
          </div>
        </div>

        <div className="settings-row is-vertical">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="settings-row-info">
              <span className="settings-row-title">الاشتراك والاختبار</span>
              <span className="settings-row-desc">
                فعّل الإشعارات على هذا المتصفح بنقرة واحدة ثم اختبر وصول التنبيه فوراً.
              </span>
            </div>
            <div className="settings-row-control">
              <button
                type="button"
                className="btn btn-live"
                data-testid="web-push-enable-btn"
                disabled={!isOnline || pushEnableBusy || !webPushConfigured}
                aria-busy={pushEnableBusy}
                onClick={() => {
                  void handleEnablePushOnThisDevice();
                }}
              >
                {pushEnableBusy ? (
                  <span className="btn-spinner" aria-hidden="true" />
                ) : (
                  <IconBell size="sm" />
                )}
                <span>
                  {pushEnableBusy
                    ? 'جاري التفعيل...'
                    : 'تفعيل الإشعارات على هذا الجهاز'}
                </span>
              </button>
              <button
                type="button"
                className="btn"
                data-testid="web-push-test-btn"
                disabled={
                  !isOnline ||
                  pushTestBusy ||
                  !webPushConfigured ||
                  pushSubs.length === 0
                }
                aria-busy={pushTestBusy}
                onClick={() => {
                  void handleSendTestWebPush();
                }}
              >
                {pushTestBusy ? (
                  <span className="btn-spinner" aria-hidden="true" />
                ) : (
                  <IconBell size="sm" />
                )}
                <span>
                  {pushTestBusy ? 'جاري الإرسال...' : 'إرسال إشعار تجريبي'}
                </span>
              </button>
            </div>
          </div>

          <div className="push-devices-wrap">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="pref-heading">الأجهزة المشتركة</span>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!isOnline || pushLoading}
                onClick={() => {
                  void refreshPushSubscriptions();
                }}
              >
                <IconRefresh size="sm" />
                <span>{pushLoading ? 'جاري التحديث...' : 'تحديث القائمة'}</span>
              </button>
            </div>

            {pushSubs.length === 0 ? (
              <div className="panel-meta">
                لا توجد أجهزة مفعّلة لاستقبال Web Push على هذا الحساب بعد.
              </div>
            ) : (
              <div className="push-devices-list">
                {pushSubs.map((sub) => {
                  const isCurrent =
                    currentBrowserEndpoint !== null &&
                    sub.endpoint === currentBrowserEndpoint;
                  return (
                    <div key={sub.id} className="push-device-row">
                      <div className="push-device-info">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong>{sub.device_label}</strong>
                          {isCurrent && (
                            <span className="rate-pill good">هذا الجهاز</span>
                          )}
                          {sub.failure_count > 0 && (
                            <span className="rate-pill warn nums">
                              إخفاقات: {sub.failure_count}
                            </span>
                          )}
                        </div>
                        <span className="panel-meta nums">
                          أُضيف: {formatArabicShortDate(sub.created_at)}
                          {sub.last_used_at
                            ? ` · آخر إرسال: ${formatArabicShortDate(sub.last_used_at)}`
                            : ''}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        data-testid={`push-delete-${sub.id}`}
                        aria-label={`حذف جهاز ${sub.device_label}`}
                        disabled={!isOnline || pushDeletingId === sub.id}
                        onClick={() => {
                          void handleDeletePushSubscription(sub);
                        }}
                      >
                        <IconTrash size="sm" />
                        <span>حذف</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
