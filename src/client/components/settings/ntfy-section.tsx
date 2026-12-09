'use client';

import React, {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AR_STRINGS,
  type NtfyMode,
  type NtfySource,
  type Period,
  type PushSubscriptionSummary,
} from '@/domain';
import { isIosNonStandalone } from '../../pwa/register-sw';
import { useMohasba } from '../../store/mohasba-provider';
import { detectFriendlyDeviceLabel } from '../../utils/device-label';
import { fetchWithTimeout } from '../../utils/fetch-with-timeout';
import { generateSecureNtfyTopicUrl } from '../../utils/presets';
import {
  IconBell,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconRefresh,
  IconTrash,
} from '../icons';

const NTFY_SOURCE_LABELS: Record<NtfySource, string> = {
  db: 'مُعدّ لحسابك',
  none: 'غير مُهيّأ',
};

interface NtfyFormDraft {
  masterEnabled?: boolean;
  quietEnabled?: boolean;
  quietStart?: string;
  quietEnd?: string;
  digestEnabled?: boolean;
  digestHhmm?: string;
  backupReminderEnabled?: boolean;
}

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

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to temporary input copy below
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = text;
  input.setAttribute('readonly', '');
  input.style.position = 'fixed';
  input.style.top = '-9999px';
  input.style.opacity = '0';
  document.body.appendChild(input);
  try {
    input.focus();
    input.select();
    input.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(input);
  }
}

export function NtfySection() {
  const {
    settings,
    periods,
    ntfyConfigured,
    ntfySource,
    ntfyTopicHint,
    ntfyHasToken,
    webPushConfigured,
    isOnline,
    updateSettings,
    updatePeriod,
    refreshBootstrap,
    testNtfy,
    revealNtfyTopicUrl,
  } = useMohasba();

  // Web Push state
  const [pushSubs, setPushSubs] = useState<PushSubscriptionSummary[]>([]);
  const [pushLoading, setPushLoading] = useState(false);
  const [pushEnableBusy, setPushEnableBusy] = useState(false);
  const [pushTestBusy, setPushTestBusy] = useState(false);
  const [pushDeletingId, setPushDeletingId] = useState<string | null>(null);
  const [currentBrowserEndpoint, setCurrentBrowserEndpoint] = useState<
    string | null
  >(null);
  const [pushFeedback, setPushFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const iosNonStandalone = useIsIosNonStandalone();
  const webPushEnabled = settings?.web_push_enabled ?? true;

  // ntfy & Shared schedule state
  const [draft, setDraft] = useState<NtfyFormDraft>({});
  const [topicUrlDraft, setTopicUrlDraft] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedSavedUrl, setCopiedSavedUrl] = useState(false);
  const [revealBusy, setRevealBusy] = useState(false);
  const [revealedFallbackUrl, setRevealedFallbackUrl] = useState<string | null>(
    null,
  );
  const [ntfyAdvancedOpen, setNtfyAdvancedOpen] = useState<boolean>(() =>
    Boolean(ntfyConfigured || settings?.ntfy_master_enabled),
  );

  useEffect(() => () => setRevealedFallbackUrl(null), []);

  const fetchPushSubscriptionsSnapshot = useCallback(async () => {
    const [subsRes, browserSub] = await Promise.all([
      fetchWithTimeout('/api/push/subscriptions', {
        method: 'GET',
        credentials: 'same-origin',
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

  const [offsetDrafts, setOffsetDrafts] = useState<Record<string, string>>({});

  const [busy, setBusy] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [testFeedback, setTestFeedback] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);

  const timeBoundPeriods = useMemo(
    () =>
      periods
        .filter((p) => p.side === 'TIME_BOUND' && p.archived_at === null)
        .sort((a, b) => a.sort_order - b.sort_order),
    [periods],
  );

  if (!settings) return null;

  const masterEnabled = draft.masterEnabled ?? settings.ntfy_master_enabled;
  const quietEnabled =
    draft.quietEnabled ??
    Boolean(settings.quiet_start_hhmm && settings.quiet_end_hhmm);
  const quietStart = draft.quietStart ?? settings.quiet_start_hhmm ?? '23:00';
  const quietEnd = draft.quietEnd ?? settings.quiet_end_hhmm ?? '04:00';
  const digestEnabled = draft.digestEnabled ?? settings.digest_enabled;
  const digestHhmm = draft.digestHhmm ?? settings.digest_hhmm ?? '22:30';
  const backupReminderEnabled =
    draft.backupReminderEnabled ?? settings.backup_reminder_enabled;

  const handleToggleWebPushMaster = async (next: boolean) => {
    if (!isOnline) return;
    setPushFeedback(null);
    // Non-destructive pause/resume (UX-P3-01): preserve device subscriptions so toggling back ON resumes immediately.
    const res = await updateSettings(
      { web_push_enabled: next },
      { optimistic: false },
    );
    if (res.ok) {
      await refreshPushSubscriptions();
      setPushFeedback({
        text: next
          ? pushSubs.length > 0
            ? 'تم استئناف إشعارات الجهاز المباشرة (Web Push).'
            : 'تم تفعيل المفتاح — اضغط «تفعيل الإشعارات على هذا الجهاز» أدناه لربط جهازك.'
          : 'تم إيقاف إشعارات الجهاز المباشرة (Web Push) مؤقتاً دون حذف أجهزتك المسجّلة.',
        isError: false,
      });
    } else {
      setPushFeedback({
        text: res.errorMessage ?? 'تعذر تحديث حالة إشعارات الجهاز.',
        isError: true,
      });
    }
  };

  const handleEnablePushOnThisDevice = async () => {
    if (!isOnline || pushEnableBusy) return;
    setPushFeedback(null);

    if (
      typeof window === 'undefined' ||
      typeof navigator === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      setPushFeedback({
        text: isIosNonStandalone()
          ? 'على أجهزة iPhone: أضف التطبيق للشاشة الرئيسية أولاً عبر زر المشاركة ⬆ ثم فعّل الإشعارات.'
          : 'هذا المتصفح لا يدعم إشعارات الويب المباشرة (Web Push).',
        isError: true,
      });
      return;
    }

    if (Notification.permission === 'denied') {
      setPushFeedback({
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
        setPushFeedback({
          text: 'تم رفض إذن الإشعارات — يمكنك تفعيله من إعدادات الموقع في المتصفح ثم إعادة المحاولة.',
          isError: true,
        });
        return;
      }

      const keyRes = await fetchWithTimeout('/api/push/vapid-key', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
      });
      if (!keyRes.ok) {
        setPushFeedback({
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
        setPushFeedback({
          text: 'إشعارات Web Push غير مهيأة على هذا الخادم (مفاتيح VAPID غير مضبوطة).',
          isError: true,
        });
        return;
      }

      const reg =
        (await navigator.serviceWorker.getRegistration('/')) ??
        (await navigator.serviceWorker.ready);
      if (!reg || !reg.pushManager) {
        setPushFeedback({
          text: 'تعذر جاهزية مشغّل الخدمة (Service Worker) على هذا المتصفح.',
          isError: true,
        });
        return;
      }

      const expectedKeyBytes = urlBase64ToUint8Array(keyJson.public_key);
      let sub = await reg.pushManager.getSubscription();
      if (sub) {
        // Detect rotated VAPID key mismatch and re-subscribe cleanly (REL-15)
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
        setPushFeedback({
          text: 'تعذر استخراج مفاتيح اشتراك الإشعارات من المتصفح.',
          isError: true,
        });
        return;
      }

      const subRes = await fetchWithTimeout('/api/push/subscribe', {
        method: 'POST',
        credentials: 'same-origin',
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
        setPushFeedback({ text: errText, isError: true });
        return;
      }

      if (!webPushEnabled) {
        await updateSettings({ web_push_enabled: true }, { optimistic: true });
      }

      setCurrentBrowserEndpoint(endpoint);
      await refreshPushSubscriptions();
      setPushFeedback({
        text: 'تم تفعيل إشعارات الجهاز المباشرة على هذا الجهاز بنجاح.',
        isError: false,
      });
    } catch {
      setPushFeedback({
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
    setPushFeedback(null);
    try {
      const res = await fetchWithTimeout(
        `/api/push/subscriptions/${encodeURIComponent(sub.id)}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'X-Requested-With': 'fetch' },
        },
      );
      if (!res.ok) {
        setPushFeedback({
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
      setPushFeedback({
        text: `تمت إزالة جهاز «${sub.device_label}» من قائمة الإشعارات.`,
        isError: false,
      });
    } catch {
      setPushFeedback({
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
    setPushFeedback(null);
    try {
      const res = await fetchWithTimeout('/api/push/test', {
        method: 'POST',
        credentials: 'same-origin',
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
          setPushFeedback({
            text: 'لا يوجد جهاز مشترك لهذه الجلسة بعد — اضغط «تفعيل الإشعارات على هذا الجهاز» أولاً.',
            isError: true,
          });
        } else if (code === 'WEB_PUSH_NOT_CONFIGURED') {
          setPushFeedback({
            text: 'خدمة Web Push غير مهيأة على الخادم حالياً.',
            isError: true,
          });
        } else if (code === 'RATE_LIMITED') {
          setPushFeedback({
            text: retrySec
              ? `محاولات اختبار متكررة — انتظر ${retrySec} ثانية.`
              : AR_STRINGS.errors.rateLimited,
            isError: true,
          });
        } else {
          setPushFeedback({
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
        setPushFeedback({
          text:
            failed > 0
              ? `تم إرسال الإشعار التجريبي إلى ${sent} جهاز (تعذر التسليم لـ ${failed}).`
              : `تم إرسال الإشعار التجريبي بنجاح إلى ${sent} جهاز.`,
          isError: false,
        });
      } else {
        setPushFeedback({
          text: 'تعذر تسليم الإشعار التجريبي لأي جهاز مشترك.',
          isError: true,
        });
      }
    } catch {
      setPushFeedback({
        text: 'تعذر الاتصال بالخادم لإرسال الإشعار التجريبي — حاول مجدداً.',
        isError: true,
      });
    } finally {
      setPushTestBusy(false);
    }
  };

  const handleGenerateTopicUrl = () => {
    const generated = generateSecureNtfyTopicUrl();
    setTopicUrlDraft(generated);
    setCopiedUrl(false);
    setFeedback({
      text: 'تم توليد رابط قناة آمن؛ انسخه للاشتراك في تطبيق ntfy على هاتفك ثم اضغط «حفظ إعدادات التنبيهات».',
      isError: false,
    });
  };

  const handleCopyTopicUrl = async () => {
    const value = topicUrlDraft.trim();
    if (!value) return;
    const copied = await copyTextToClipboard(value);
    if (copied) {
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } else {
      setFeedback({
        text: 'تعذر النسخ التلقائي؛ يمكنك تحديد الرابط ونسخه يدوياً.',
        isError: true,
      });
    }
  };

  const handleCopySavedTopicUrl = async () => {
    if (!ntfyConfigured || !isOnline || revealBusy || busy) return;
    setRevealBusy(true);
    setFeedback(null);
    setRevealedFallbackUrl(null);
    try {
      const revealPromise = revealNtfyTopicUrl();

      if (
        typeof ClipboardItem !== 'undefined' &&
        typeof navigator !== 'undefined' &&
        navigator.clipboard &&
        typeof navigator.clipboard.write === 'function'
      ) {
        try {
          const blobPromise = revealPromise.then((res) => {
            if (!res.ok || !res.data?.url) {
              throw new Error(res.errorMessage ?? 'REVEAL_FAILED');
            }
            return new Blob([res.data.url], { type: 'text/plain' });
          });
          void blobPromise.catch(() => {});
          await navigator.clipboard.write([
            new ClipboardItem({ 'text/plain': blobPromise }),
          ]);
          setCopiedSavedUrl(true);
          setFeedback({
            text: 'تم نسخ الرابط الحالي إلى الحافظة.',
            isError: false,
          });
          setTimeout(() => setCopiedSavedUrl(false), 2500);
          return;
        } catch {
          // Fall through to inspect revealPromise result and legacy fallback
        }
      }

      const res = await revealPromise;
      if (!res.ok || !res.data?.url) {
        setFeedback({
          text:
            res.errorCode === 'NTFY_NOT_CONFIGURED'
              ? 'قناة ntfy غير مهيأة بعد.'
              : (res.errorMessage ?? 'تعذر استرجاع رابط القناة الحالي.'),
          isError: true,
        });
        return;
      }
      const copied = await copyTextToClipboard(res.data.url);
      if (copied) {
        setCopiedSavedUrl(true);
        setFeedback({
          text: 'تم نسخ الرابط الحالي إلى الحافظة.',
          isError: false,
        });
        setTimeout(() => setCopiedSavedUrl(false), 2500);
      } else {
        setRevealedFallbackUrl(res.data.url);
        setFeedback({
          text: 'تعذر النسخ التلقائي؛ تم إظهار الرابط مؤقتاً لتحديده ونسخه يدوياً.',
          isError: false,
        });
      }
    } finally {
      setRevealBusy(false);
    }
  };

  const handleClearSavedTopic = async () => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateSettings({ ntfy_topic_url: null });
      if (res.ok) {
        setTopicUrlDraft('');
        setRevealedFallbackUrl(null);
        setCopiedSavedUrl(false);
        setFeedback({
          text: 'تم مسح القناة المحفوظة لهذا الحساب.',
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر مسح رابط القناة المحفوظة.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClearSavedToken = async () => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateSettings({ ntfy_access_token: null });
      if (res.ok) {
        setTokenDraft('');
        setFeedback({
          text: 'تم مسح Access Token المحفوظ.',
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر مسح التوكن المحفوظ.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNtfySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || busy) return;

    const trimmedUrl = topicUrlDraft.trim();
    if (trimmedUrl && !trimmedUrl.toLowerCase().startsWith('https://')) {
      setFeedback({
        text: 'يجب أن يبدأ رابط قناة ntfy بـ https:// لأسباب أمنية.',
        isError: true,
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    try {
      const patch: Record<string, unknown> = {
        ntfy_master_enabled: masterEnabled,
        quiet_start_hhmm: quietEnabled ? quietStart : null,
        quiet_end_hhmm: quietEnabled ? quietEnd : null,
        digest_enabled: digestEnabled,
        digest_hhmm: digestHhmm,
        backup_reminder_enabled: backupReminderEnabled,
      };
      if (trimmedUrl) {
        patch.ntfy_topic_url = trimmedUrl;
      }
      if (tokenDraft.trim()) {
        patch.ntfy_access_token = tokenDraft.trim();
      }

      const res = await updateSettings(patch);

      if (res.ok) {
        setDraft({});
        setTopicUrlDraft('');
        setTokenDraft('');
        setRevealedFallbackUrl(null);
        setCopiedSavedUrl(false);
        setFeedback({
          text: 'تم حفظ إعدادات التنبيهات بنجاح.',
          isError: false,
        });
      } else {
        setFeedback({
          text: res.errorMessage ?? 'تعذر حفظ إعدادات التنبيهات.',
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTestNtfy = async () => {
    if (!isOnline || testBusy) return;
    setTestBusy(true);
    setTestFeedback(null);
    try {
      const res = await testNtfy();
      if (res.ok) {
        const data = res.data as { ok?: boolean; status?: number } | undefined;
        const status = data?.status ?? 200;
        if (data?.ok) {
          setTestFeedback({
            text: 'تم إرسال التنبيه التجريبي بنجاح (HTTP 200). تحقق من تطبيق ntfy على هاتفك الآن.',
            isError: false,
          });
        } else if (status === 401 || status === 403) {
          setTestFeedback({
            text: `رفض خادم ntfy الإرسال (HTTP ${status}). تحقق من صحة Access Token وصلاحية النشر للقناة.`,
            isError: true,
          });
        } else if (status === 400 || status === 404) {
          setTestFeedback({
            text: `رابط القناة غير صالح أو غير موجود (HTTP ${status}). تأكد أن الرابط ينتهي باسم القناة مثل https://ntfy.sh/your-topic.`,
            isError: true,
          });
        } else {
          setTestFeedback({
            text: `تعذر تسليم التنبيه التجريبي (HTTP ${status}). تحقق من إعدادات الخادم.`,
            isError: true,
          });
        }
      } else if (res.errorCode === 'NTFY_NOT_CONFIGURED') {
        setTestFeedback({
          text: 'قناة ntfy غير مهيأة بعد لهذا الحساب. أدخل رابط القناة في الخطوة 2 واحفظ الإعدادات.',
          isError: true,
        });
      } else if (res.errorCode === 'VALIDATION_ERROR') {
        setTestFeedback({
          text: 'رابط قناة ntfy غير صالح أو مرفوض أمنياً. يجب استخدام رابط https:// عام خارجي دون عناوين محلية.',
          isError: true,
        });
      } else if (
        res.errorCode === 'NTFY_DISPATCH_FAILED' ||
        res.errorCode === 'NETWORK_ERROR'
      ) {
        setTestFeedback({
          text: 'تعذر الاتصال بخادم ntfy أو انتهت المهلة خلال 5 ثوانٍ. تحقق من الرابط واتصال الخادم بالإنترنت.',
          isError: true,
        });
      } else {
        setTestFeedback({
          text: res.errorMessage ?? 'تعذر إرسال التنبيه التجريبي.',
          isError: true,
        });
      }
    } finally {
      setTestBusy(false);
    }
  };

  const handlePeriodNtfyPatch = async (
    period: Period,
    patch: {
      ntfy_enabled?: boolean;
      ntfy_mode?: NtfyMode;
      ntfy_offset_min?: number;
    },
  ) => {
    if (!isOnline || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updatePeriod(period.id, patch, { optimistic: false });
      if (!res.ok) {
        setFeedback({
          text: res.errorMessage ?? `تعذر تحديث تنبيه فترة ${period.title}.`,
          isError: true,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const commitPeriodOffset = (period: Period) => {
    const raw = offsetDrafts[period.id];
    if (raw === undefined) return;
    const parsed = Number(raw);
    const clamped = Math.min(
      180,
      Math.max(1, Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 25),
    );
    setOffsetDrafts((prev) => {
      const next = { ...prev };
      delete next[period.id];
      return next;
    });
    if (clamped !== period.ntfy_offset_min) {
      void handlePeriodNtfyPatch(period, { ntfy_offset_min: clamped });
    }
  };

  const handleToggleAllPeriodsNtfy = async (enabled: boolean) => {
    if (!isOnline || busy) return;
    const targets = timeBoundPeriods.filter((p) => p.ntfy_enabled !== enabled);
    if (targets.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const results = await Promise.allSettled(
        targets.map((period) =>
          updatePeriod(
            period.id,
            { ntfy_enabled: enabled },
            { skipRefresh: true, optimistic: false },
          ),
        ),
      );
      await refreshBootstrap({ full: true });
      const failedCount = results.filter(
        (r) => r.status === 'rejected' || !r.value.ok,
      ).length;
      if (failedCount > 0) {
        const succeeded = targets.length - failedCount;
        const errMsg =
          succeeded > 0
            ? `تم تحديث ${succeeded} من ${targets.length} فترات وتعذر تحديث ${failedCount}.`
            : 'تعذر تحديث تنبيهات الفترات.';
        setFeedback({ text: errMsg, isError: true });
        setPushFeedback({ text: errMsg, isError: true });
        return;
      }
      const okMsg = enabled
        ? 'تم تفعيل التنبيهات لجميع الفترات الموقوتة.'
        : 'تم إيقاف التنبيهات لجميع الفترات الموقوتة.';
      setFeedback({ text: okMsg, isError: false });
      setPushFeedback({ text: okMsg, isError: false });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-sections-stack">
      {/* Top Primary Card — Direct Web Push Notifications */}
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
                  إشعارات Web Push غير مفعّلة بعد على هذا السيرفر (مفاتيح VAPID غير مضبوطة). يمكنك استخدام قناة ntfy البديلة بالأسفل.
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
                    onClick={() => {
                      void handleToggleAllPeriodsNtfy(true);
                    }}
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
                  <IconBell size="sm" />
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

      {feedback && (
        <div
          className={`status-note ${feedback.isError ? 'is-error' : ''}`}
          role="status"
        >
          {feedback.text}
        </div>
      )}

      {testFeedback && (
        <div
          className={`status-note ${testFeedback.isError ? 'is-error' : ''}`}
          data-testid="ntfy-test-feedback"
          role="status"
        >
          {testFeedback.text}
        </div>
      )}

      {/* Middle Shared Schedule Settings + Bottom Collapsible ntfy Card */}
      <form
        className="settings-sections-stack"
        onSubmit={(e) => {
          void handleSaveNtfySettings(e);
        }}
      >
        {/* Group 2: Shared Schedule, Quiet Hours & Digest */}
        <section className="settings-group" aria-labelledby="ntfy-schedule-group">
          <div className="settings-group-header">
            <div className="settings-group-heading">
              <h3 id="ntfy-schedule-group" className="settings-group-title">
                جدول التنبيهات والهدوء
              </h3>
              <p className="settings-group-desc">
                تطبق هذه المواعيد وساعات الصمت والملخص الليلي على إشعارات الجهاز المباشرة (Web Push) وقناة ntfy معاً.
              </p>
            </div>
            <div className="settings-group-actions">
              <button
                type="submit"
                className="btn btn-live"
                data-testid="ntfy-save-btn"
                aria-busy={busy}
                disabled={!isOnline || busy}
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الحفظ...' : 'حفظ إعدادات التنبيهات'}</span>
              </button>
            </div>
          </div>

          <div className="settings-group-body">
            <div className="settings-row">
              <div className="settings-row-info">
                <label htmlFor="ntfy-quiet-input" className="settings-row-title">
                  ساعات الهدوء
                </label>
                <span className="settings-row-desc">
                  يمنع إرسال أي تنبيهات خلال فترة النوم أو الصمت المحددة يومياً.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="ntfy-quiet-input"
                    type="checkbox"
                    className="settings-switch"
                    checked={quietEnabled}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        quietEnabled: e.target.checked,
                      }))
                    }
                  />
                </label>
                <label className="field-label ntfy-time-field">
                  <span>بداية الهدوء</span>
                  <input
                    type="time"
                    className="field-input nums ntfy-time-input"
                    dir="ltr"
                    disabled={!quietEnabled}
                    value={quietStart}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        quietStart: e.target.value,
                      }))
                    }
                  />
                </label>
                <label className="field-label ntfy-time-field">
                  <span>نهاية الهدوء</span>
                  <input
                    type="time"
                    className="field-input nums ntfy-time-input"
                    dir="ltr"
                    disabled={!quietEnabled}
                    value={quietEnd}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        quietEnd: e.target.value,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label htmlFor="ntfy-digest-input" className="settings-row-title">
                  الملخص الليلي (أعمال اليوم المرنة + استدراك 48 ساعة)
                </label>
                <span className="settings-row-desc">
                  يرسل تنبيهاً واحداً في الموعد المحدد إذا بقيت أعمال غير مسجّلة في المجموعات اليومية اليوم أو خانات فائتة في استدراك آخر 48 ساعة، ويفتح عند الضغط مباشرة على «أعمال اليوم».
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="ntfy-digest-input"
                    type="checkbox"
                    className="settings-switch"
                    checked={digestEnabled}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        digestEnabled: e.target.checked,
                      }))
                    }
                  />
                </label>
                <label className="field-label ntfy-time-field">
                  <span>وقت الملخص الليلي</span>
                  <input
                    type="time"
                    className="field-input nums ntfy-time-input"
                    dir="ltr"
                    disabled={!digestEnabled}
                    value={digestHhmm}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        digestHhmm: e.target.value,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label
                  htmlFor="ntfy-backup-nudge-input"
                  className="settings-row-title"
                >
                  تذكير النسخ الاحتياطي نصف الشهري
                </label>
                <span className="settings-row-desc">
                  يرسل تذكيراً لطيفاً كل أسبوعين لتنزيل نسخة JSON احتياطية من سجلاتك.
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="ntfy-backup-nudge-input"
                    type="checkbox"
                    className="settings-switch"
                    checked={backupReminderEnabled}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        backupReminderEnabled: e.target.checked,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="settings-row-info">
                <label
                  htmlFor="ntfy-multi-bound-last-only-input"
                  className="settings-row-title"
                >
                  قصر التنبيه للأعمال متعددة الفترات على آخر فترة فقط
                </label>
                <span className="settings-row-desc">
                  عند التفعيل، لا يُرسل تنبيه للعمل المرتبط بعدة فترات إلا قبل انتهاء آخر فترة مرتبطة به؛ الافتراضي التنبيه في كل فترة (يُحفظ فورياً).
                </span>
              </div>
              <div className="settings-row-control">
                <label className="settings-switch-wrap">
                  <input
                    id="ntfy-multi-bound-last-only-input"
                    type="checkbox"
                    className="settings-switch"
                    data-testid="pref-ntfy-multi-bound-last-only"
                    checked={settings.ntfy_multi_bound_last_only ?? false}
                    disabled={!isOnline}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setFeedback({
                        text: next
                          ? 'تم قصر تنبيه الأعمال متعددة الفترات على آخر فترة فقط.'
                          : 'تم تفعيل تنبيه الأعمال متعددة الفترات في كل فترة مرتبطة.',
                        isError: false,
                      });
                      void updateSettings({ ntfy_multi_bound_last_only: next }).then(
                        (res) => {
                          if (!res.ok) {
                            setFeedback({
                              text:
                                res.errorMessage ??
                                'تعذر حفظ تفضيل تنبيه الأعمال متعددة الفترات.',
                              isError: true,
                            });
                          }
                        },
                      );
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="settings-row">
              <div className="notice-bar w-full">
                <span>
                  نص الإشعار: اقترب انتهاء وقت [الفترة]: تذكير بالمحاسبة (تجاهله إن كنت قد سجلت دون إنترنت)
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Group 3: Per-Period Quick Customization */}
        {timeBoundPeriods.length > 0 && (
          <section className="settings-group" aria-labelledby="ntfy-periods-group">
            <div className="settings-group-header">
              <div className="settings-group-heading">
                <h3 id="ntfy-periods-group" className="settings-group-title">
                  تنبيهات الفترات الموقوتة
                </h3>
                <p className="settings-group-desc">
                  يُحفظ تغيير كل فترة فورياً عند تبديل النمط أو الخروج من حقل الدقائق أو الضغط على Enter (يطبق على Web Push و ntfy).
                </p>
              </div>
              <div className="settings-group-actions">
                <button
                  type="button"
                  className="btn"
                  data-testid="ntfy-enable-all-periods"
                  disabled={
                    !isOnline ||
                    busy ||
                    timeBoundPeriods.every((p) => p.ntfy_enabled)
                  }
                  onClick={() => {
                    void handleToggleAllPeriodsNtfy(true);
                  }}
                >
                  تفعيل الكل
                </button>
                <button
                  type="button"
                  className="btn"
                  data-testid="ntfy-disable-all-periods"
                  disabled={
                    !isOnline ||
                    busy ||
                    timeBoundPeriods.every((p) => !p.ntfy_enabled)
                  }
                  onClick={() => {
                    void handleToggleAllPeriodsNtfy(false);
                  }}
                >
                  إيقاف الكل
                </button>
              </div>
            </div>

            <div className="settings-group-body">
              {timeBoundPeriods.map((period) => (
                <div key={period.id} className="ntfy-period-row">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      disabled={!isOnline || busy}
                      checked={period.ntfy_enabled}
                      onChange={(e) => {
                        void handlePeriodNtfyPatch(period, {
                          ntfy_enabled: e.target.checked,
                        });
                      }}
                    />
                    <span>{period.title}</span>
                  </label>

                  <div className="ntfy-period-controls">
                    <select
                      className="field-select"
                      aria-label={`نمط تنبيه ${period.title}`}
                      disabled={!isOnline || busy || !period.ntfy_enabled}
                      value={period.ntfy_mode ?? 'pre_expiry'}
                      onChange={(e) => {
                        void handlePeriodNtfyPatch(period, {
                          ntfy_mode: e.target.value as NtfyMode,
                        });
                      }}
                    >
                      <option value="pre_expiry">قبل الانتهاء</option>
                      <option value="post_start">بعد البداية</option>
                    </select>

                    <div className="ntfy-offset-wrap">
                      <input
                        type="number"
                        className="field-input nums ntfy-offset-input"
                        aria-label={`دقائق تنبيه ${period.title}`}
                        min={1}
                        max={180}
                        disabled={!isOnline || busy || !period.ntfy_enabled}
                        value={
                          offsetDrafts[period.id] ??
                          String(period.ntfy_offset_min)
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          setOffsetDrafts((prev) => ({
                            ...prev,
                            [period.id]: val,
                          }));
                        }}
                        onBlur={() => commitPeriodOffset(period)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitPeriodOffset(period);
                          }
                        }}
                      />
                      <span className="panel-meta">دقيقة</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Bottom Collapsible Card — Advanced Alternative Channel (ntfy) */}
        <details
          className="settings-group ntfy-advanced-details"
          open={ntfyAdvancedOpen}
          onToggle={(e) => {
            setNtfyAdvancedOpen(e.currentTarget.open);
          }}
        >
          <summary className="settings-group-header ntfy-advanced-summary">
            <div className="settings-group-heading">
              <div className="flex items-center gap-2">
                <IconChevronDown
                  size="sm"
                  className={`ntfy-details-chevron ${ntfyAdvancedOpen ? 'is-open' : ''}`}
                />
                <h3 id="ntfy-channel-group" className="settings-group-title">
                  قناة بديلة متقدمة (ntfy)
                </h3>
              </div>
              <p className="settings-group-desc">
                خيار إضافي لاستقبال التنبيهات عبر تطبيق ntfy — مستقل عن إشعارات Web Push.
              </p>
            </div>
            <div
              className="settings-group-actions"
              onClick={(e) => e.stopPropagation()}
            >
              <span
                className={`rate-pill ${ntfyConfigured ? 'good' : 'warn'}`}
                data-testid="ntfy-configured-badge"
              >
                {NTFY_SOURCE_LABELS[ntfySource]}
              </span>
              {ntfyTopicHint && (
                <span
                  className="target-tag nums"
                  dir="ltr"
                  data-testid="ntfy-topic-hint"
                >
                  {ntfyTopicHint}
                </span>
              )}
              {ntfyHasToken && (
                <span
                  className="target-tag nums"
                  data-testid="ntfy-has-token-badge"
                >
                  توكن محفوظ ••••••••
                </span>
              )}
              <label
                className="settings-switch-wrap"
                title={AR_STRINGS.settings.ntfyMasterToggle}
              >
                <input
                  id="ntfy-master-input"
                  type="checkbox"
                  className="settings-switch"
                  data-testid="ntfy-master-toggle"
                  aria-label={AR_STRINGS.settings.ntfyMasterToggle}
                  checked={masterEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setDraft((prev) => ({
                      ...prev,
                      masterEnabled: checked,
                    }));
                    if (checked) {
                      setNtfyAdvancedOpen(true);
                    }
                  }}
                />
              </label>
            </div>
          </summary>

          <div className="settings-group-body">
            <div className="settings-row">
              <div className="settings-row-info">
                <span className="settings-row-title">
                  اختبار وحفظ قناة ntfy
                </span>
                <span className="settings-row-desc">
                  احفظ الرابط أولاً ثم اضغط «تجربة التنبيه» للتحقق من وصول الإشعار لتطبيق ntfy.
                </span>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="btn"
                  data-testid="ntfy-test-btn"
                  aria-busy={testBusy}
                  disabled={!isOnline || testBusy}
                  onClick={() => {
                    void handleTestNtfy();
                  }}
                >
                  {testBusy ? (
                    <span className="btn-spinner" aria-hidden="true" />
                  ) : (
                    <IconBell size="sm" />
                  )}
                  <span>
                    {testBusy
                      ? 'جاري الإرسال...'
                      : AR_STRINGS.settings.ntfyTestButton}
                  </span>
                </button>
                <button
                  type="submit"
                  className="btn btn-live"
                  aria-busy={busy}
                  disabled={!isOnline || busy}
                >
                  {busy && <span className="btn-spinner" aria-hidden="true" />}
                  <span>{busy ? 'جاري الحفظ...' : 'حفظ قناة ntfy'}</span>
                </button>
              </div>
            </div>

            <div className="ntfy-steps" aria-label="خطوات ربط ntfy">
              <div className="ntfy-step">
                <span className="ntfy-step-badge nums" aria-hidden="true">
                  1
                </span>
                <div className="ntfy-step-content">
                  <strong>اشترك في قناة خاصة على تطبيق ntfy في هاتفك</strong>
                  <span className="panel-meta">
                    ثبّت تطبيق ntfy (Android أو iOS) ثم ولّد رابط قناة طويل غير قابل للتخمين واشترك في اسم القناة داخل التطبيق.
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn"
                      data-testid="ntfy-generate-btn"
                      disabled={!isOnline || busy}
                      onClick={handleGenerateTopicUrl}
                    >
                      <IconRefresh size="sm" />
                      <span>توليد رابط عشوائي آمن</span>
                    </button>
                    {topicUrlDraft.trim().length > 0 && (
                      <button
                        type="button"
                        className="btn"
                        data-testid="ntfy-copy-url-btn"
                        onClick={() => {
                          void handleCopyTopicUrl();
                        }}
                      >
                        {copiedUrl ? (
                          <>
                            <IconCheck size="sm" />
                            <span>تم النسخ</span>
                          </>
                        ) : (
                          <>
                            <IconCopy size="sm" />
                            <span>نسخ الرابط</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="ntfy-step">
                <span className="ntfy-step-badge nums" aria-hidden="true">
                  2
                </span>
                <div className="ntfy-step-content">
                  <strong>أدخل رابط قناة ntfy ورمز الوصول (اختياري)</strong>
                  <div className="field-grid">
                    <label className="field-label">
                      <span>رابط قناة ntfy (Topic URL)</span>
                      <input
                        type="url"
                        className="field-input nums ntfy-url-input"
                        dir="ltr"
                        data-testid="ntfy-topic-url-input"
                        placeholder={
                          ntfyTopicHint
                            ? `محفوظ (${ntfyTopicHint}) — أدخل رابطاً جديداً للاستبدال`
                            : 'https://ntfy.sh/mohasba-...'
                        }
                        value={topicUrlDraft}
                        onChange={(e) => setTopicUrlDraft(e.target.value)}
                      />
                    </label>

                    <label className="field-label">
                      <span>Access Token (اختياري للقنوات الخاصة)</span>
                      <input
                        type="password"
                        className="field-input nums"
                        dir="ltr"
                        autoComplete="off"
                        data-testid="ntfy-access-token-input"
                        placeholder={
                          ntfyHasToken
                            ? 'توكن محفوظ •••••••• (أدخل رمزاً جديداً للاستبدال)'
                            : 'tk_...'
                        }
                        value={tokenDraft}
                        onChange={(e) => setTokenDraft(e.target.value)}
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {ntfyConfigured && (
                      <button
                        type="button"
                        className="btn"
                        data-testid="ntfy-copy-saved-url-btn"
                        disabled={!isOnline || busy || revealBusy}
                        onClick={() => {
                          void handleCopySavedTopicUrl();
                        }}
                      >
                        {copiedSavedUrl ? (
                          <>
                            <IconCheck size="sm" />
                            <span>تم نسخ الرابط الحالي</span>
                          </>
                        ) : (
                          <>
                            <IconCopy size="sm" />
                            <span>
                              {revealBusy ? 'جاري التحضير...' : 'نسخ الرابط الحالي'}
                            </span>
                          </>
                        )}
                      </button>
                    )}
                    {ntfySource === 'db' && (
                      <button
                        type="button"
                        className="btn"
                        data-testid="ntfy-clear-topic-btn"
                        disabled={!isOnline || busy}
                        onClick={() => {
                          void handleClearSavedTopic();
                        }}
                      >
                        <IconTrash size="sm" />
                        <span>مسح القناة المحفوظة</span>
                      </button>
                    )}
                    {ntfyHasToken && (
                      <button
                        type="button"
                        className="btn"
                        data-testid="ntfy-clear-token-btn"
                        disabled={!isOnline || busy}
                        onClick={() => {
                          void handleClearSavedToken();
                        }}
                      >
                        <IconTrash size="sm" />
                        <span>مسح التوكن</span>
                      </button>
                    )}
                  </div>

                  {revealedFallbackUrl && (
                    <div
                      className="flex flex-wrap items-center gap-2"
                      data-testid="ntfy-revealed-fallback-wrap"
                    >
                      <input
                        type="text"
                        readOnly
                        dir="ltr"
                        className="field-input nums ntfy-url-input flex-1"
                        aria-label="رابط قناة ntfy الحالي"
                        value={revealedFallbackUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        onClick={(e) => e.currentTarget.select()}
                      />
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setRevealedFallbackUrl(null)}
                      >
                        إخفاء
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="ntfy-step">
                <span className="ntfy-step-badge nums" aria-hidden="true">
                  3
                </span>
                <div className="ntfy-step-content">
                  <strong>احفظ الإعدادات واضغط «تجربة التنبيه» للتحقق</strong>
                  <span className="panel-meta">
                    يبقى الرابط السري والتوكن مخفيّين افتراضياً ولا يُضمّنان في ملفات النسخ الاحتياطي، ويمكنك نسخ الرابط عند الحاجة من زر «نسخ الرابط الحالي» أعلاه.
                  </span>
                </div>
              </div>
            </div>
          </div>
        </details>
      </form>
    </div>
  );
}
