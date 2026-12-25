'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  FEEDBACK_CATEGORY_LABELS_AR,
  FEEDBACK_STATUS_LABELS_AR,
  type FeedbackMessageItem,
  type FeedbackReportSummary,
} from '@/domain';
import { apiFetchJson } from '../../api/api-client';
import { openExternalUrl } from '../../runtime/external-url';
import { REALTIME_FEEDBACK_UPDATE_EVENT } from '../../store/use-realtime-sync';

function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

export interface MyFeedbackTabProps {
  isOnline: boolean;
  onUnreadTotalChange: (total: number) => void;
}

export function MyFeedbackTab({
  isOnline,
  onUnreadTotalChange,
}: MyFeedbackTabProps) {
  const [reports, setReports] = useState<FeedbackReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [threadReport, setThreadReport] =
    useState<FeedbackReportSummary | null>(null);
  const [messages, setMessages] = useState<FeedbackMessageItem[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const fetchReportsData = useCallback(async () => {
    const res = await apiFetchJson<{
      reports?: FeedbackReportSummary[];
      unread_total?: number;
    }>('/api/feedback?limit=30', { method: 'GET' });
    return res;
  }, []);

  const loadReports = useCallback(async () => {
    if (!isOnline) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorText(null);
    try {
      const res = await fetchReportsData();
      if (!res.ok) {
        setErrorText(res.errorMessage ?? 'تعذر تحميل قائمة البلاغات.');
        return;
      }
      setReports(res.data.reports ?? []);
      if (typeof res.data.unread_total === 'number') {
        onUnreadTotalChange(res.data.unread_total);
      }
    } finally {
      setLoading(false);
    }
  }, [fetchReportsData, isOnline, onUnreadTotalChange]);

  const loadThread = useCallback(
    async (reportId: string) => {
      if (!isOnline) return;
      setThreadLoading(true);
      setReplyError(null);
      try {
        const res = await apiFetchJson<{
          report: FeedbackReportSummary;
          messages: FeedbackMessageItem[];
        }>(`/api/feedback/${encodeURIComponent(reportId)}`, { method: 'GET' });
        if (!res.ok) {
          setReplyError(res.errorMessage ?? 'تعذر تحميل تفاصيل البلاغ.');
          return;
        }
        setThreadReport(res.data.report);
        setMessages(res.data.messages ?? []);

        if (res.data.report.user_unread_count > 0) {
          const readRes = await apiFetchJson<{ unread_total?: number }>(
            `/api/feedback/${encodeURIComponent(reportId)}/read`,
            { method: 'POST' },
          );
          if (readRes.ok && typeof readRes.data.unread_total === 'number') {
            onUnreadTotalChange(readRes.data.unread_total);
          }
          setReports((prev) =>
            prev.map((r) =>
              r.id === reportId ? { ...r, user_unread_count: 0 } : r,
            ),
          );
          setThreadReport((prev) =>
            prev && prev.id === reportId ? { ...prev, user_unread_count: 0 } : prev,
          );
        }
      } finally {
        setThreadLoading(false);
      }
    },
    [isOnline, onUnreadTotalChange],
  );

  useEffect(() => {
    if (!isOnline) return;
    let cancelled = false;
    void fetchReportsData().then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setErrorText(res.errorMessage ?? 'تعذر تحميل قائمة البلاغات.');
      } else {
        setErrorText(null);
        setReports(res.data.reports ?? []);
        if (typeof res.data.unread_total === 'number') {
          onUnreadTotalChange(res.data.unread_total);
        }
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchReportsData, isOnline, onUnreadTotalChange]);

  useEffect(() => {
    const onRealtime = () => {
      void loadReports();
      if (selectedId) {
        void loadThread(selectedId);
      }
    };
    window.addEventListener(REALTIME_FEEDBACK_UPDATE_EVENT, onRealtime);
    return () => {
      window.removeEventListener(REALTIME_FEEDBACK_UPDATE_EVENT, onRealtime);
    };
  }, [loadReports, loadThread, selectedId]);

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || !replyText.trim() || replyBusy || !isOnline) return;
    setReplyBusy(true);
    setReplyError(null);
    try {
      const res = await apiFetchJson<{ ok: true }>(
        `/api/feedback/${encodeURIComponent(selectedId)}/messages`,
        {
          method: 'POST',
          body: JSON.stringify({ body: replyText.trim() }),
        },
      );
      if (!res.ok) {
        setReplyError(res.errorMessage ?? 'تعذر إرسال الرد حالياً.');
        return;
      }
      setReplyText('');
      await loadThread(selectedId);
      await loadReports();
    } finally {
      setReplyBusy(false);
    }
  };

  if (!isOnline) {
    return (
      <div className="p-4">
        <div className="confirm-banner" role="status">
          <span>يلزم الاتصال بالإنترنت لعرض بلاغاتك ومتابعة ردود المطوّر.</span>
        </div>
      </div>
    );
  }

  if (selectedId) {
    const active = threadReport ?? reports.find((r) => r.id === selectedId);
    return (
      <div className="p-4 flex flex-col gap-3" data-testid="feedback-thread-view">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            className="btn btn-sm min-h-[44px]"
            onClick={() => {
              setSelectedId(null);
              setThreadReport(null);
              setMessages([]);
            }}
          >
            → الرجوع لبلاغاتي
          </button>
          {active && (
            <span className="rate-pill">
              {FEEDBACK_STATUS_LABELS_AR[active.status]}
            </span>
          )}
        </div>

        {threadLoading && !active ? (
          <p className="panel-meta text-xs">جاري تحميل المحادثة...</p>
        ) : active ? (
          <>
            <div className="p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="count-chip">
                  {FEEDBACK_CATEGORY_LABELS_AR[active.category]}
                </span>
                <strong className="text-sm">{active.title}</strong>
              </div>
              {active.message && (
                <p className="text-xs whitespace-pre-wrap leading-relaxed m-0">
                  {active.message}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] panel-meta">
                <span>{formatShortDate(active.created_at)}</span>
                {active.image_count > 0 && (
                  <span>مرفقات: {active.image_count} صورة</span>
                )}
                {active.github_issue_url && (
                  <a
                    href={active.github_issue_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline font-semibold"
                    onClick={(e) => {
                      e.preventDefault();
                      if (active.github_issue_url) {
                        void openExternalUrl(active.github_issue_url);
                      }
                    }}
                  >
                    GitHub #{active.github_issue_number ?? ''}{' '}
                    {active.github_issue_state === 'closed' ? '(مغلقة)' : '(مفتوحة)'}
                  </a>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-2 max-h-[240px] overflow-y-auto">
              {messages.length === 0 ? (
                <p className="panel-meta text-xs text-center py-3 m-0">
                  لا توجد ردود بعد — سيظهر رد المطوّر هنا فور وصوله.
                </p>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`p-2.5 rounded border text-xs flex flex-col gap-1 ${
                      m.sender_role === 'owner'
                        ? 'bg-[var(--accent-live-soft)] border-[var(--accent-live)]'
                        : 'bg-[var(--bg-surface)] border-[var(--border-hairline)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] panel-meta">
                      <strong>
                        {m.sender_role === 'owner' ? 'المطوّر' : 'أنت'}
                      </strong>
                      <span>{formatShortDate(m.created_at)}</span>
                    </div>
                    <p className="whitespace-pre-wrap m-0 leading-relaxed">
                      {m.body}
                    </p>
                  </div>
                ))
              )}
            </div>

            {active.status !== 'closed' ? (
              <form
                onSubmit={(e) => {
                  void handleSendReply(e);
                }}
                className="flex flex-col gap-2 pt-2 border-t border-[var(--border-hairline)]"
              >
                <textarea
                  className="field-input min-h-[72px] resize-y"
                  maxLength={1500}
                  placeholder="أضف رداً أو توضيحاً للمطوّر..."
                  disabled={replyBusy}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                />
                {replyError && (
                  <div className="status-note is-error">{replyError}</div>
                )}
                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="btn btn-live min-h-[44px]"
                    disabled={replyBusy || !replyText.trim()}
                  >
                    {replyBusy ? 'جاري الإرسال...' : 'إرسال الرد'}
                  </button>
                </div>
              </form>
            ) : (
              <p className="panel-meta text-xs text-center m-0">
                هذا البلاغ مغلق. يمكنك فتح بلاغ جديد من التبويب المجاور.
              </p>
            )}
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="p-4 flex flex-col gap-3" data-testid="my-feedback-list">
      {errorText && <div className="status-note is-error">{errorText}</div>}
      {loading ? (
        <p className="panel-meta text-xs text-center py-6 m-0">
          جاري تحميل بلاغاتك...
        </p>
      ) : reports.length === 0 ? (
        <p className="panel-meta text-xs text-center py-6 m-0">
          لم تُرسل أي بلاغات بعد.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {reports.map((r) => (
            <button
              key={r.id}
              type="button"
              className="w-full text-start p-3 rounded border border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer flex flex-col gap-1.5 min-h-[44px]"
              data-testid={`feedback-report-item-${r.id}`}
              onClick={() => {
                setSelectedId(r.id);
                void loadThread(r.id);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="count-chip">
                    {FEEDBACK_CATEGORY_LABELS_AR[r.category]}
                  </span>
                  <strong className="text-sm">{r.title}</strong>
                  {r.user_unread_count > 0 && (
                    <span className="count-chip alert nums">
                      {r.user_unread_count} جديد
                    </span>
                  )}
                </div>
                <span className="rate-pill text-[11px]">
                  {FEEDBACK_STATUS_LABELS_AR[r.status]}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 w-full text-[11px] panel-meta">
                <span>{formatShortDate(r.created_at)}</span>
                {r.github_issue_number && (
                  <span className="nums">
                    GitHub #{r.github_issue_number}
                  </span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
