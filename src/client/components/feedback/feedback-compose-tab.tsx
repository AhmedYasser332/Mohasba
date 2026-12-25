'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APP_VERSION,
  type FeedbackCategory,
  type FeedbackTechInfo,
} from '@/domain';
import { apiFetchJson } from '../../api/api-client';
import { isCapacitorAndroidRuntime } from '../../runtime/capacitor/capacitor-plugins';
import { openExternalUrl } from '../../runtime/external-url';
import { isTauriDesktopRuntime } from '../../runtime/tauri/tauri-invoke';
import {
  compressFeedbackImage,
  extractClipboardImageFiles,
  type AttachedFeedbackImage,
} from './feedback-image-utils';

const FEEDBACK_SUBMIT_TIMEOUT_MS = 35_000;

interface FeedbackSubmitResponse {
  ok: true;
  report_id?: string | null;
  issue_number: number | null;
  issue_url: string | null;
  telegram_delivered?: boolean;
  telegram_delivery_in_progress?: boolean;
}

const CATEGORY_OPTIONS: ReadonlyArray<{
  id: FeedbackCategory;
  label: string;
}> = [
  { id: 'bug', label: 'بلاغ عطل' },
  { id: 'enhancement', label: 'اقتراح ميزة' },
  { id: 'feedback', label: 'ملاحظة عامة' },
];

function collectClientTechInfo(): FeedbackTechInfo {
  const platform: FeedbackTechInfo['platform'] = isCapacitorAndroidRuntime()
    ? 'android'
    : isTauriDesktopRuntime()
      ? 'desktop'
      : 'web';
  const viewport =
    typeof window !== 'undefined'
      ? `${Math.max(1, Math.round(window.innerWidth))}x${Math.max(1, Math.round(window.innerHeight))}`
      : undefined;
  const theme: FeedbackTechInfo['theme'] =
    typeof document !== 'undefined' &&
    document.documentElement.dataset.theme === 'dark'
      ? 'dark'
      : 'light';
  const isStandalone =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;

  return {
    app_version: APP_VERSION,
    platform,
    viewport,
    language: 'ar',
    theme,
    display_mode: isStandalone ? 'standalone' : 'browser',
  };
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export interface FeedbackComposeTabProps {
  isOnline: boolean;
  feedbackChannels: { telegram: boolean; github: boolean; max_images: number };
  busy: boolean;
  setBusy: (b: boolean) => void;
  onSubmittedSuccess: () => void;
  onSwitchToMyReports: () => void;
  onClose: () => void;
}

export function FeedbackComposeTab({
  isOnline,
  feedbackChannels,
  busy,
  setBusy,
  onSubmittedSuccess,
  onSwitchToMyReports,
  onClose,
}: FeedbackComposeTabProps) {
  const maxImages = Math.max(0, Math.min(5, feedbackChannels.max_images ?? 3));

  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState('');
  const [images, setImages] = useState<AttachedFeedbackImage[]>([]);
  const [clientRequestId, setClientRequestId] = useState<string>(() => makeUuid());
  const [compressing, setCompressing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [retryWarning, setRetryWarning] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<{
    issueUrl: string | null;
    issueNumber: number | null;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imagesRef = useRef<AttachedFeedbackImage[]>(images);
  const techInfo = useMemo(() => collectClientTechInfo(), []);

  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  useEffect(() => {
    return () => {
      for (const img of imagesRef.current) {
        URL.revokeObjectURL(img.previewUrl);
      }
    };
  }, []);

  const addImageFiles = async (incomingFiles: File[]) => {
    if (maxImages <= 0 || incomingFiles.length === 0) return;
    const remainingSlots = maxImages - imagesRef.current.length;
    if (remainingSlots <= 0) {
      setErrorText(`الحد الأقصى للصور المرفقة هو ${maxImages} صور.`);
      return;
    }
    const slice = incomingFiles.slice(0, remainingSlots);
    setCompressing(true);
    setErrorText(null);
    try {
      const processed: AttachedFeedbackImage[] = [];
      for (const file of slice) {
        if (!file.type.startsWith('image/')) continue;
        const compressed = await compressFeedbackImage(file, file.name || 'paste.jpg');
        processed.push(compressed);
      }
      if (processed.length > 0) {
        setImages((prev) => [...prev, ...processed].slice(0, maxImages));
      }
    } catch (err) {
      setErrorText(
        err instanceof Error
          ? err.message
          : 'تعذر معالجة الصورة — جرّب صورة بصيغة PNG أو JPG أو WebP.',
      );
    } finally {
      setCompressing(false);
    }
  };

  const removeImage = (id: string) => {
    setImages((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.id !== id);
    });
  };

  const clearAllImages = () => {
    setImages((prev) => {
      for (const img of prev) URL.revokeObjectURL(img.previewUrl);
      return [];
    });
  };

  const trimmedTitle = title.trim();
  const trimmedMessage = message.trim();
  const canSubmit =
    !busy &&
    !compressing &&
    isOnline &&
    (trimmedTitle.length > 0 || trimmedMessage.length > 0 || images.length > 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || compressing) return;
    if (!isOnline) {
      setErrorText('أنت غير متصل بالإنترنت حاليًا — يلزم الاتصال لإرسال البلاغ.');
      return;
    }
    if (!trimmedTitle && !trimmedMessage && images.length === 0) {
      setErrorText('اكتب عنوانًا أو تفاصيل أو أرفق صورة واحدة على الأقل.');
      return;
    }

    setBusy(true);
    setErrorText(null);
    setRetryWarning(null);
    try {
      const payload = {
        client_request_id: clientRequestId,
        category,
        title: trimmedTitle,
        message: trimmedMessage,
        include_tech_info: true,
        publish_public_issue: true,
        tech_info: techInfo,
        ...(website ? { website } : {}),
      };

      let fetchInit: RequestInit;
      if (images.length > 0) {
        const fd = new FormData();
        fd.append('payload', JSON.stringify(payload));
        images.forEach((img, idx) => {
          fd.append(`image_${idx}`, img.blob, img.name);
        });
        fetchInit = { method: 'POST', body: fd };
      } else {
        fetchInit = { method: 'POST', body: JSON.stringify(payload) };
      }

      const res = await apiFetchJson<FeedbackSubmitResponse>(
        '/api/feedback',
        fetchInit,
        FEEDBACK_SUBMIT_TIMEOUT_MS,
      );

      if (res.ok) {
        // If Telegram is configured and failed (not merely in-flight), lock draft for idempotent retry
        if (
          feedbackChannels.telegram &&
          res.data.telegram_delivered === false &&
          !res.data.telegram_delivery_in_progress
        ) {
          setRetryWarning(
            'تم حفظ البلاغ في حسابك، لكن تعذر إرسال التنبيه/الصور لتيليجرام مؤقتاً — اضغط «إعادة المحاولة» الآن دون تكرار البلاغ، أو «بلاغ جديد» لبدء رسالة أخرى.',
          );
          onSubmittedSuccess();
          return;
        }
        setSubmittedResult({
          issueUrl: res.data.issue_url ?? null,
          issueNumber: res.data.issue_number ?? null,
        });
        setTitle('');
        setMessage('');
        setWebsite('');
        clearAllImages();
        setClientRequestId(makeUuid());
        onSubmittedSuccess();
      } else if (res.errorCode === 'RATE_LIMITED') {
        const retrySec = Number(res.response?.headers.get('Retry-After') ?? '0');
        setErrorText(
          retrySec > 0
            ? `وصلت للحد المسموح من البلاغات مؤقتًا — حاول بعد ${Math.ceil(retrySec / 60)} دقيقة.`
            : 'وصلت للحد المسموح من البلاغات مؤقتًا — حاول لاحقًا.',
        );
      } else if (res.isNetworkError) {
        setErrorText('تعذر الاتصال بالخادم — تحقق من الإنترنت وحاول مرة أخرى.');
      } else {
        setErrorText(
          res.errorMessage ?? 'تعذر إرسال البلاغ حاليًا — حاول مرة أخرى.',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  if (submittedResult) {
    return (
      <div className="p-4 flex flex-col gap-4" data-testid="feedback-success">
        <div className="confirm-banner" role="status">
          <span>
            تم استلام بلاغك بنجاح — يمكنك متابعة حالته والردود مباشرة من تبويب
            «بلاغاتي».
          </span>
        </div>
        {submittedResult.issueUrl && (
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded border border-[var(--border-hairline)] text-xs">
            <span className="panel-meta">
              تم فتح تذكرة منقّحة لمتابعة التطوير
              {submittedResult.issueNumber
                ? ` (#${submittedResult.issueNumber})`
                : ''}
              :
            </span>
            <a
              href={submittedResult.issueUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold min-h-[36px] inline-flex items-center"
              data-testid="feedback-issue-link"
              onClick={(e) => {
                e.preventDefault();
                if (submittedResult.issueUrl) {
                  void openExternalUrl(submittedResult.issueUrl);
                }
              }}
            >
              عرض على GitHub
            </a>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            className="btn min-h-[44px]"
            onClick={() => {
              setSubmittedResult(null);
              onSwitchToMyReports();
            }}
          >
            متابعة في «بلاغاتي»
          </button>
          <button
            type="button"
            className="btn btn-live min-h-[44px]"
            onClick={onClose}
          >
            إغلاق
          </button>
        </div>
      </div>
    );
  }

  const retryLocked = retryWarning !== null;
  const resetToNewReport = () => {
    setRetryWarning(null);
    setErrorText(null);
    setTitle('');
    setMessage('');
    setWebsite('');
    clearAllImages();
    setClientRequestId(makeUuid());
  };

  return (
    <form
      onSubmit={(e) => {
        void handleSubmit(e);
      }}
      onPaste={(e) => {
        if (retryLocked) return;
        const pasted = extractClipboardImageFiles(e.clipboardData);
        if (pasted.length > 0) {
          e.preventDefault();
          void addImageFiles(pasted);
        }
      }}
      onDragOver={(e) => {
        if (maxImages > 0 && !retryLocked) e.preventDefault();
      }}
      onDrop={(e) => {
        if (maxImages <= 0 || retryLocked) return;
        e.preventDefault();
        const dropped = Array.from(e.dataTransfer.files).filter((f) =>
          f.type.startsWith('image/'),
        );
        if (dropped.length > 0) {
          void addImageFiles(dropped);
        }
      }}
      className="p-4 flex flex-col gap-3"
      noValidate
    >
      {!isOnline && (
        <div className="confirm-banner" role="status">
          <span>
            أنت غير متصل بالإنترنت حاليًا — يلزم الاتصال لإرسال البلاغ.
          </span>
        </div>
      )}

      {/* Hidden honeypot field */}
      <input
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        className="sr-only"
        value={website}
        onChange={(e) => setWebsite(e.target.value)}
      />

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold">نوع الرسالة</span>
        <div
          className="flex flex-wrap gap-2"
          role="radiogroup"
          aria-label="نوع الرسالة"
        >
          {CATEGORY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={category === opt.id}
              className={`btn min-h-[44px] flex-1 ${category === opt.id ? 'btn-live' : ''}`}
              disabled={busy || retryLocked}
              onClick={() => setCategory(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <label className="field-label">
        <span>العنوان (اختياري)</span>
        <input
          type="text"
          className="field-input min-h-[44px]"
          maxLength={140}
          data-testid="feedback-title-input"
          placeholder="مثال: زر التحديث في الويدجت"
          disabled={busy || retryLocked || !isOnline}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>

      <label className="field-label">
        <span className="flex items-center justify-between gap-2">
          <span>التفاصيل</span>
          <span className="panel-meta nums text-xs">
            {message.length} / 2000
          </span>
        </span>
        <textarea
          className="field-input min-h-[104px] resize-y"
          maxLength={2000}
          data-testid="feedback-message-input"
          placeholder="اشرح المشكلة أو الفكرة باختصار... يمكنك لصق لقطة شاشة مباشرة بـ Ctrl+V"
          disabled={busy || retryLocked || !isOnline}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>

      {maxImages > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold">
              لقطات شاشة (اختياري · حتى {maxImages} صور)
            </span>
            <button
              type="button"
              className="btn btn-sm min-h-[44px]"
              data-testid="feedback-attach-image-btn"
              disabled={busy || retryLocked || compressing || images.length >= maxImages}
              onClick={() => fileInputRef.current?.click()}
            >
              {compressing ? 'جاري ضغط الصورة...' : 'إرفاق صورة أو لصق Ctrl+V'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              className="sr-only"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                void addImageFiles(picked);
              }}
            />
          </div>

          {images.length > 0 && (
            <div
              className="flex flex-wrap gap-2"
              data-testid="feedback-image-previews"
            >
              {images.map((img) => (
                <div
                  key={img.id}
                  className="relative w-20 h-20 rounded border border-[var(--border-hairline)] overflow-hidden bg-[var(--bg-subtle)]"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={img.previewUrl}
                    alt="لقطة مرفقة"
                    className="w-full h-full object-cover"
                  />
                  <button
                    type="button"
                    aria-label="حذف الصورة"
                    className="absolute top-0.5 end-0.5 w-7 h-7 rounded-full bg-black/70 text-white text-xs flex items-center justify-center cursor-pointer border-0"
                    disabled={busy || retryLocked}
                    onClick={() => removeImage(img.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <p className="panel-meta text-[11px] m-0">
            الصور المرفقة تُرسل للمطوّر فقط على تيليجرام وتُزال بيانات الموقع
            الجغرافي (EXIF) تلقائياً ولا تُنشر أبداً في GitHub.
          </p>
        </div>
      )}

      <p className="panel-meta text-[11px] leading-relaxed m-0 px-2.5 py-2 rounded bg-[var(--bg-subtle)] border border-[var(--border-hairline)]">
        تُرفق معلومات تقنية عامة ({techInfo.app_version} · {techInfo.platform})
        تلقائياً لتسريع الحل، وتُحذف أي أرقام أو روابط أو رموز حساسة تلقائياً
        قبل فتح أي تذكرة تطوير عامة.
      </p>

      {retryWarning && (
        <div className="confirm-banner text-xs" role="status">
          <span>{retryWarning}</span>
        </div>
      )}

      {errorText && (
        <div className="status-note is-error" role="alert">
          {errorText}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
        {retryLocked && (
          <button
            type="button"
            className="btn min-h-[44px]"
            disabled={busy}
            onClick={resetToNewReport}
          >
            بلاغ جديد
          </button>
        )}
        <button
          type="button"
          className="btn min-h-[44px]"
          disabled={busy}
          onClick={onClose}
        >
          إلغاء
        </button>
        <button
          type="submit"
          className="btn btn-live min-h-[44px]"
          data-testid="feedback-submit-btn"
          disabled={!canSubmit}
          aria-busy={busy}
        >
          {busy ? 'جاري الإرسال...' : retryWarning ? 'إعادة المحاولة' : 'إرسال البلاغ'}
        </button>
      </div>
    </form>
  );
}
