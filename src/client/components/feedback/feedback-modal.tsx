'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APP_VERSION,
  type FeedbackCategory,
  type FeedbackTechInfo,
} from '@/domain';
import { apiFetchJson } from '../../api/api-client';
import { isCapacitorAndroidRuntime } from '../../runtime/capacitor/capacitor-plugins';
import { isTauriDesktopRuntime } from '../../runtime/tauri/tauri-invoke';
import { IconCross } from '../icons';

const FEEDBACK_SUBMIT_TIMEOUT_MS = 18_000;

interface FeedbackSubmitResponse {
  ok: true;
  issue_number: number | null;
  issue_url: string | null;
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

export interface FeedbackModalProps {
  open: boolean;
  isOnline: boolean;
  feedbackChannels?: { telegram: boolean; github: boolean };
  onClose: () => void;
}

export function FeedbackModal({
  open,
  isOnline,
  feedbackChannels,
  onClose,
}: FeedbackModalProps) {
  const githubAvailable = feedbackChannels ? feedbackChannels.github : true;
  const telegramAvailable = feedbackChannels ? feedbackChannels.telegram : true;
  const publicIssueMandatory = githubAvailable && !telegramAvailable;

  const [category, setCategory] = useState<FeedbackCategory>('bug');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [includeTechInfo, setIncludeTechInfo] = useState(true);
  const [publishPublicIssue, setPublishPublicIssue] = useState(githubAvailable);
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<{
    issueUrl: string | null;
    issueNumber: number | null;
  } | null>(null);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);
  const techInfo = useMemo(() => (open ? collectClientTechInfo() : undefined), [open]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const resetAndCloseRef = useRef<() => void>(() => {});
  const handleResetAndClose = () => {
    if (busyRef.current) return;
    setErrorText(null);
    setSubmittedResult(null);
    setTitle('');
    setMessage('');
    setWebsite('');
    onCloseRef.current();
  };
  useEffect(() => {
    resetAndCloseRef.current = handleResetAndClose;
  });

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusTimer = window.setTimeout(() => {
      titleInputRef.current?.focus();
    }, 30);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) {
        e.preventDefault();
        resetAndCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus?.();
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const trimmedTitle = title.trim();
  const trimmedMessage = message.trim();
  const canSubmit =
    !busy &&
    isOnline &&
    trimmedTitle.length >= 5 &&
    trimmedMessage.length >= 10;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!isOnline) {
      setErrorText('أنت غير متصل بالإنترنت حاليًا — يلزم الاتصال لإرسال البلاغ.');
      return;
    }
    if (trimmedTitle.length < 5) {
      setErrorText('اكتب عنوانًا واضحًا من 5 أحرف على الأقل.');
      return;
    }
    if (trimmedMessage.length < 10) {
      setErrorText('اكتب تفاصيل البلاغ أو الاقتراح (10 أحرف على الأقل).');
      return;
    }

    setBusy(true);
    setErrorText(null);
    try {
      const res = await apiFetchJson<FeedbackSubmitResponse>(
        '/api/feedback',
        {
          method: 'POST',
          body: JSON.stringify({
            category,
            title: trimmedTitle,
            message: trimmedMessage,
            include_tech_info: includeTechInfo,
            publish_public_issue: githubAvailable
              ? publicIssueMandatory || publishPublicIssue
              : false,
            ...(includeTechInfo && techInfo ? { tech_info: techInfo } : {}),
            ...(website ? { website } : {}),
          }),
        },
        FEEDBACK_SUBMIT_TIMEOUT_MS,
      );

      if (res.ok) {
        setSubmittedResult({
          issueUrl: res.data.issue_url ?? null,
          issueNumber: res.data.issue_number ?? null,
        });
        setTitle('');
        setMessage('');
        setWebsite('');
      } else if (res.errorCode === 'RATE_LIMITED') {
        const retrySec = Number(res.response?.headers.get('Retry-After') ?? '0');
        setErrorText(
          retrySec > 0
            ? `وصلت للحد المسموح من البلاغات مؤقتًا — حاول بعد ${Math.ceil(retrySec / 60)} دقيقة.`
            : 'وصلت للحد المسموح من البلاغات مؤقتًا — حاول لاحقًا.',
        );
      } else if (res.errorCode === 'FEEDBACK_ACCOUNT_TOO_NEW') {
        setErrorText(
          'لإرسال بلاغ عبر GitHub العام على هذا الخادم، يجب أن يمر 24 ساعة على إنشاء الحساب أو تسجيل يوم واحد على الأقل.',
        );
      } else if (res.errorCode === 'FEEDBACK_PRIVATE_CHANNEL_UNAVAILABLE') {
        setErrorText(
          'القناة الخاصة غير مفعّلة على هذا الخادم، ولا يمكن نشر هذا البلاغ علنًا (تأكد من إبقاء خيار GitHub مفعّلًا وإزالة أي رموز حساسة).',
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

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          handleResetAndClose();
        }
      }}
    >
      <div
        className="modal-card w-full max-w-[520px] max-h-[90dvh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-modal-title"
        data-testid="feedback-modal"
      >
        <div className="panel-header flex items-center justify-between gap-2">
          <h2 id="feedback-modal-title" className="panel-title m-0">
            إبلاغ عن مشكلة أو اقتراح ميزة
          </h2>
          <button
            type="button"
            className="btn btn-icon min-h-[44px] min-w-[44px]"
            aria-label="إغلاق نافذة البلاغ"
            disabled={busy}
            onClick={handleResetAndClose}
          >
            <IconCross size="sm" />
          </button>
        </div>

        {submittedResult ? (
          <div className="p-4 flex flex-col gap-4" data-testid="feedback-success">
            <div className="confirm-banner" role="status">
              <span>
                تم استلام رسالتك وإرسالها للمطوّر بنجاح — جزاك الله خيرًا على
                مساهمتك في تحسين جدول المحاسبة.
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
                  className="underline font-semibold"
                  data-testid="feedback-issue-link"
                >
                  عرض على GitHub
                </a>
              </div>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                className="btn btn-live min-h-[44px]"
                onClick={handleResetAndClose}
              >
                إغلاق
              </button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              void handleSubmit(e);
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

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold">نوع الرسالة</span>
              <div
                className="flex flex-wrap gap-2"
                role="radiogroup"
                aria-label="نوع الرسالة"
              >
                {CATEGORY_OPTIONS.map((opt) => {
                  const selected = category === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`btn min-h-[44px] flex-1 ${selected ? 'btn-live' : ''}`}
                      data-testid={`feedback-cat-${opt.id}`}
                      onClick={() => setCategory(opt.id)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="field-label">
              <span>العنوان</span>
              <input
                ref={titleInputRef}
                type="text"
                className="field-input"
                maxLength={120}
                placeholder="مثال: زر التحديث في الويدجت لا يستجيب أحيانًا"
                data-testid="feedback-title-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>

            <label className="field-label">
              <div className="flex items-center justify-between gap-2">
                <span>التفاصيل</span>
                <span className="panel-meta text-xs nums">
                  {message.length} / 2000
                </span>
              </div>
              <textarea
                className="field-input min-h-[120px] py-2"
                maxLength={2000}
                rows={4}
                placeholder="اشرح المشكلة أو الفكرة بإيجاز ووضوح..."
                data-testid="feedback-message-input"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </label>

            {/* Hidden honeypot field (RTL-safe visually-hidden; zero horizontal overflow) */}
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                width: '1px',
                height: '1px',
                overflow: 'hidden',
                clipPath: 'inset(50%)',
                whiteSpace: 'nowrap',
              }}
            >
              <label htmlFor="feedback-website-hp">Website</label>
              <input
                id="feedback-website-hp"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
              />
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer text-xs leading-relaxed min-h-[44px] py-1">
              <input
                type="checkbox"
                className="mt-0.5 h-5 w-5 shrink-0"
                checked={includeTechInfo}
                onChange={(e) => setIncludeTechInfo(e.target.checked)}
                data-testid="feedback-tech-checkbox"
              />
              <span className="flex flex-col gap-0.5">
                <span className="font-semibold">
                  إرفاق معلومات تقنية عامة لتسريع الحل
                </span>
                {techInfo && (
                  <span className="panel-meta nums" dir="ltr">
                    v{techInfo.app_version} · {techInfo.platform} ·{' '}
                    {techInfo.viewport} · {techInfo.theme}
                  </span>
                )}
              </span>
            </label>

            {githubAvailable ? (
              <label className="flex items-start gap-2.5 cursor-pointer text-xs leading-relaxed min-h-[44px] py-1">
                <input
                  type="checkbox"
                  className="mt-0.5 h-5 w-5 shrink-0"
                  checked={publicIssueMandatory || publishPublicIssue}
                  disabled={publicIssueMandatory}
                  onChange={(e) => setPublishPublicIssue(e.target.checked)}
                  data-testid="feedback-public-github-checkbox"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="font-semibold">
                    نشر نسخة منقّحة في تذاكر المشروع العامة (GitHub Issues)
                  </span>
                  <span className="panel-meta">
                    {publicIssueMandatory
                      ? 'هذا الخادم يستقبل البلاغات عبر GitHub Issues فقط بعد حذف الأرقام والروابط تلقائيًا ودون نشر اسمك أو بريدك.'
                      : 'لا يُنشر اسمك أو بريدك أبدًا وتُحذف الأرقام والروابط تلقائيًا. يمكنك إلغاء التحديد لإرسال البلاغ خاصًا للمطوّر فقط.'}
                  </span>
                </span>
              </label>
            ) : (
              <p className="panel-meta text-xs m-0 leading-relaxed">
                يُرسل هذا البلاغ بشكل خاص إلى مطوّر الخادم فقط ولا يُنشر علنًا.
              </p>
            )}

            {errorText && (
              <div
                className="confirm-banner"
                role="alert"
                data-testid="feedback-error"
              >
                <span>{errorText}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--border-hairline)]">
              <button
                type="button"
                className="btn min-h-[44px]"
                disabled={busy}
                onClick={handleResetAndClose}
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="btn btn-live min-h-[44px]"
                disabled={!canSubmit}
                aria-busy={busy}
                data-testid="feedback-submit-btn"
              >
                {busy && <span className="btn-spinner" aria-hidden="true" />}
                <span>{busy ? 'جاري الإرسال...' : 'إرسال البلاغ'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
