'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  computeAgeFromBirthYear,
  FEEDBACK_CATEGORY_LABELS_AR,
  FEEDBACK_STATUS_LABELS_AR,
  type FeedbackMessageItem,
  type FeedbackReportSummary,
  type FeedbackStatus,
} from '@/domain';
import { apiFetchJson } from '../../../api/http-client';
import { openExternalUrl } from '../../../runtime/external-url';
import { IconRefresh } from '../../icons';
import { formatArabicDateTime, mapOwnerErrorMessage } from './owner-shared';

const STATUS_OPTIONS: ReadonlyArray<{ id: 'all' | FeedbackStatus; label: string }> = [
  { id: 'all', label: 'الكل' },
  { id: 'new', label: 'جديد' },
  { id: 'in_progress', label: 'قيد المراجعة' },
  { id: 'awaiting_user', label: 'بانتظار رد المستخدم' },
  { id: 'resolved', label: 'تم الحل' },
  { id: 'closed', label: 'مغلق' },
];

const QUICK_REPLIES: ReadonlyArray<{ label: string; text: string; status: FeedbackStatus }> = [
  {
    label: 'تم الإصلاح',
    text: 'جزاك الله خيراً! تم إصلاح هذه المشكلة وسيصلك التحديث قريباً بإذن الله.',
    status: 'resolved',
  },
  {
    label: 'طلب وسيلة تواصل',
    text: 'أحتاج التواصل معك لتوضيح بعض التفاصيل — هل يمكنك إضافة معرّف تيليجرام أو رقم واتساب في «إعدادات الحساب -> الملف الشخصي» أو الرد هنا؟',
    status: 'awaiting_user',
  },
  {
    label: 'طلب تفاصيل إضافية',
    text: 'هل يمكنك توضيح الخطوات التي حدثت قبل المشكلة أو إرسال لقطة شاشة إضافية لمساعدتنا في حلها سريعاً؟',
    status: 'awaiting_user',
  },
];

interface OwnerFeedbackInboxCardProps {
  isOnline: boolean;
  onFeedback: (text: string, isError?: boolean) => void;
}

export function OwnerFeedbackInboxCard({
  isOnline,
  onFeedback,
}: OwnerFeedbackInboxCardProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | FeedbackStatus>('all');
  const [reports, setReports] = useState<FeedbackReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<FeedbackMessageItem[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [nextStatus, setNextStatus] = useState<FeedbackStatus>('in_progress');
  const [actionBusy, setActionBusy] = useState(false);
  const threadReqSeqRef = useRef(0);

  const fetchListData = useCallback(async () => {
    const qs =
      statusFilter === 'all'
        ? '?limit=40'
        : `?status=${encodeURIComponent(statusFilter)}&limit=40`;
    return apiFetchJson<{ reports?: FeedbackReportSummary[] }>(
      `/api/owner/feedback${qs}`,
    );
  }, [statusFilter]);

  const loadList = useCallback(async () => {
    if (!isOnline) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchListData();
      if (res.ok) {
        setReports(res.data.reports ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [fetchListData, isOnline]);

  const loadThread = useCallback(
    async (reportId: string) => {
      if (!isOnline) return;
      const reqSeq = ++threadReqSeqRef.current;
      setThreadLoading(true);
      try {
        const res = await apiFetchJson<{
          report: FeedbackReportSummary;
          messages: FeedbackMessageItem[];
        }>(`/api/owner/feedback/${encodeURIComponent(reportId)}`);
        if (reqSeq !== threadReqSeqRef.current) return;
        if (res.ok) {
          setMessages(res.data.messages ?? []);
          setNextStatus(res.data.report.status);
          if (res.data.report.owner_unread_count > 0) {
            void apiFetchJson(
              `/api/owner/feedback/${encodeURIComponent(reportId)}`,
              {
                method: 'PATCH',
                body: JSON.stringify({ mark_read: true }),
              },
            );
          }
          setReports((prev) =>
            prev.map((r) =>
              r.id === reportId
                ? { ...res.data.report, owner_unread_count: 0 }
                : r,
            ),
          );
        }
      } finally {
        if (reqSeq === threadReqSeqRef.current) {
          setThreadLoading(false);
        }
      }
    },
    [isOnline],
  );

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    void fetchListData().then((res) => {
      if (cancelled) return;
      if (res.ok) {
        setReports(res.data.reports ?? []);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchListData, isOnline]);

  const handleReplyOrUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !isOnline || actionBusy) return;
    setActionBusy(true);
    try {
      const payload: { status?: FeedbackStatus; reply_body?: string } = {
        status: nextStatus,
      };
      if (replyText.trim()) {
        payload.reply_body = replyText.trim();
      }
      const res = await apiFetchJson<{ ok: true }>(
        `/api/owner/feedback/${encodeURIComponent(selectedId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(payload),
        },
      );
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر تحديث البلاغ.',
          ),
          true,
        );
        return;
      }
      setReplyText('');
      await loadThread(selectedId);
      await loadList();
      onFeedback(
        payload.reply_body
          ? 'تم إرسال ردك للمستخدم وتحديث حالة البلاغ.'
          : 'تم تحديث حالة البلاغ بنجاح.',
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleManualPublishGithub = async (reportId: string) => {
    if (!isOnline || actionBusy) return;
    setActionBusy(true);
    try {
      const res = await apiFetchJson<{
        issue_number?: number;
        issue_url?: string;
      }>(`/api/owner/feedback/${encodeURIComponent(reportId)}/publish-github`, {
        method: 'POST',
      });
      if (!res.ok) {
        onFeedback(
          res.errorMessage ?? 'تعذر نشر التذكرة على GitHub.',
          true,
        );
        return;
      }
      onFeedback(
        res.data.issue_number
          ? `تم نشر نسخة منقّحة على GitHub (#${res.data.issue_number}).`
          : 'تم النشر على GitHub بنجاح.',
      );
      await loadThread(reportId);
      await loadList();
    } finally {
      setActionBusy(false);
    }
  };

  const selectedReport = reports.find((r) => r.id === selectedId) ?? null;

  return (
    <section
      className="settings-group"
      aria-labelledby="owner-feedback-inbox-group"
      data-testid="owner-feedback-inbox-card"
    >
      <div className="settings-group-header">
        <div className="settings-group-heading">
          <h3 id="owner-feedback-inbox-group" className="settings-group-title">
            صندوق البلاغات والاقتراحات
          </h3>
          <p className="settings-group-desc">
            تابع بلاغات الأصدقاء، ردّ عليهم مباشرة داخل التطبيق، أو انشر نسخة
            منقّحة على GitHub عند الحاجة.
          </p>
        </div>
        <div className="settings-group-actions">
          <button
            type="button"
            className="btn btn-sm min-h-[36px]"
            disabled={!isOnline || loading}
            onClick={() => void loadList()}
          >
            <IconRefresh size="sm" />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      <div className="settings-group-body is-padded flex flex-col gap-3">
        <div className="flex flex-wrap gap-1.5">
          {STATUS_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`btn btn-sm min-h-[36px] ${statusFilter === opt.id ? 'btn-live' : ''}`}
              onClick={() => {
                setStatusFilter(opt.id);
                setSelectedId(null);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="panel-meta text-xs">جاري تحميل صندوق البلاغات...</p>
        ) : reports.length === 0 ? (
          <p className="panel-meta text-xs py-4 text-center m-0">
            لا توجد بلاغات في هذا التصنيف حالياً.
          </p>
        ) : (
          <div className="owner-list-stack">
            {reports.map((r) => {
              const isExpanded = selectedId === r.id;
              const age = computeAgeFromBirthYear(r.birth_year);
              return (
                <div
                  key={r.id}
                  className="owner-item-card flex flex-col gap-2"
                  data-testid={`owner-feedback-item-${r.id}`}
                >
                  <button
                    type="button"
                    className="w-full text-start bg-transparent border-0 p-0 cursor-pointer flex flex-col gap-1.5"
                    onClick={() => {
                      if (isExpanded) {
                        setSelectedId(null);
                      } else {
                        setSelectedId(r.id);
                        setNextStatus(r.status);
                        void loadThread(r.id);
                      }
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="count-chip">
                          {FEEDBACK_CATEGORY_LABELS_AR[r.category]}
                        </span>
                        <strong className="text-sm">{r.title}</strong>
                        {r.owner_unread_count > 0 && (
                          <span className="count-chip alert nums">
                            {r.owner_unread_count} غير مقروء
                          </span>
                        )}
                      </div>
                      <span className="rate-pill text-[11px]">
                        {FEEDBACK_STATUS_LABELS_AR[r.status]}
                      </span>
                    </div>

                    <div className="owner-item-meta nums">
                      <span>
                        <bdi dir="ltr">@{r.username ?? 'user'}</bdi>
                        {r.display_name ? ` (${r.display_name})` : ''}
                      </span>
                      {age !== null && <span>{age} سنة</span>}
                      {r.gender && (
                        <span>{r.gender === 'male' ? 'ذكر' : 'أنثى'}</span>
                      )}
                      {r.telegram_handle && (
                        <span>
                          تيليجرام:{' '}
                          <bdi dir="ltr">{r.telegram_handle}</bdi>
                        </span>
                      )}
                      {r.whatsapp_phone && (
                        <span>
                          واتساب:{' '}
                          <bdi dir="ltr">{r.whatsapp_phone}</bdi>
                        </span>
                      )}
                      {r.image_count > 0 && <span>{r.image_count} صور</span>}
                      <span>{formatArabicDateTime(r.created_at)}</span>
                    </div>
                  </button>

                  {isExpanded && selectedReport && (
                    <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-col gap-3">
                      {r.message && (
                        <p className="text-xs whitespace-pre-wrap leading-relaxed m-0 p-2.5 rounded bg-[var(--bg-subtle)]">
                          {r.message}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        {r.github_issue_url ? (
                          <a
                            href={r.github_issue_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-sm min-h-[36px]"
                            onClick={(e) => {
                              e.preventDefault();
                              if (r.github_issue_url) {
                                void openExternalUrl(r.github_issue_url);
                              }
                            }}
                          >
                            فتح تذكرة GitHub #{r.github_issue_number ?? ''}
                          </a>
                        ) : r.github_block_reason ? (
                          <span className="panel-meta text-xs">
                            النشر على GitHub محظور دائماً (
                            {r.github_block_reason === 'user_opt_out'
                              ? 'اختار المستخدم إرساله خاصاً'
                              : 'احتوى على رموز حساسة'}
                            )
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-sm min-h-[36px]"
                            disabled={!isOnline || actionBusy}
                            onClick={() => void handleManualPublishGithub(r.id)}
                          >
                            نشر نسخة منقّحة على GitHub الآن
                          </button>
                        )}
                      </div>

                      {threadLoading ? (
                        <p className="panel-meta text-xs m-0">
                          جاري تحميل الردود...
                        </p>
                      ) : messages.length > 0 ? (
                        <div className="flex flex-col gap-1.5 max-h-[200px] overflow-y-auto">
                          {messages.map((m) => (
                            <div
                              key={m.id}
                              className={`p-2 rounded border text-xs ${
                                m.sender_role === 'owner'
                                  ? 'bg-[var(--accent-live-soft)] border-[var(--accent-live)]'
                                  : 'bg-[var(--bg-surface)] border-[var(--border-hairline)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 text-[11px] panel-meta mb-0.5">
                                <strong>
                                  {m.sender_role === 'owner'
                                    ? 'ردك (المدير)'
                                    : `@${r.username}`}
                                </strong>
                                <span>{formatArabicDateTime(m.created_at)}</span>
                              </div>
                              <p className="whitespace-pre-wrap m-0">
                                {m.body}
                              </p>
                            </div>
                          ))}
                        </div>
                      ) : null}

                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_REPLIES.map((qr) => (
                          <button
                            key={qr.label}
                            type="button"
                            className="btn btn-sm min-h-[36px]"
                            disabled={actionBusy}
                            onClick={() => {
                              setReplyText(qr.text);
                              setNextStatus(qr.status);
                            }}
                          >
                            {qr.label}
                          </button>
                        ))}
                      </div>

                      <form
                        onSubmit={(e) => {
                          void handleReplyOrUpdate(e);
                        }}
                        className="flex flex-col gap-2"
                      >
                        <textarea
                          className="field-input min-h-[72px] resize-y"
                          maxLength={1500}
                          placeholder="اكتب ردك للمستخدم (اختياري عند تغيير الحالة فقط)..."
                          disabled={actionBusy || !isOnline}
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <select
                            className="field-select min-h-[44px]"
                            aria-label="حالة البلاغ"
                            disabled={actionBusy || !isOnline}
                            value={nextStatus}
                            onChange={(e) =>
                              setNextStatus(e.target.value as FeedbackStatus)
                            }
                          >
                            {STATUS_OPTIONS.filter((o) => o.id !== 'all').map(
                              (opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ),
                            )}
                          </select>
                          <button
                            type="submit"
                            className="btn btn-live min-h-[44px]"
                            disabled={actionBusy || !isOnline}
                          >
                            {actionBusy
                              ? 'جاري الحفظ...'
                              : replyText.trim()
                                ? 'إرسال الرد وتحديث الحالة'
                                : 'تحديث الحالة'}
                          </button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
