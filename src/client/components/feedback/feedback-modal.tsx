'use client';

import React, { useEffect, useRef, useState } from 'react';
import { IconCross } from '../icons';
import { FeedbackComposeTab } from './feedback-compose-tab';
import { MyFeedbackTab } from './my-feedback-tab';

export interface FeedbackModalProps {
  open: boolean;
  isOnline: boolean;
  feedbackChannels?: { telegram: boolean; github: boolean; max_images?: number };
  unreadCount?: number;
  onUnreadTotalChange?: (total: number) => void;
  onClose: () => void;
}

export function FeedbackModal({
  open,
  isOnline,
  feedbackChannels,
  unreadCount = 0,
  onUnreadTotalChange,
  onClose,
}: FeedbackModalProps) {
  const [activeTab, setActiveTab] = useState<'compose' | 'mine'>(() =>
    unreadCount > 0 ? 'mine' : 'compose',
  );
  const [busy, setBusy] = useState(false);
  const [reportsRefreshSeq, setReportsRefreshSeq] = useState(0);

  const busyRef = useRef(busy);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  const normalizedChannels = {
    telegram: feedbackChannels?.telegram ?? true,
    github: feedbackChannels?.github ?? false,
    max_images: feedbackChannels?.max_images ?? 3,
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        className="modal-card w-full max-w-[540px] max-h-[90dvh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-modal-title"
        data-testid="feedback-modal"
      >
        <div className="panel-header flex items-center justify-between gap-2">
          <h2 id="feedback-modal-title" className="panel-title m-0">
            البلاغات والاقتراحات
          </h2>
          <button
            type="button"
            className="btn btn-icon min-h-[44px] min-w-[44px]"
            aria-label="إغلاق نافذة البلاغات"
            disabled={busy}
            onClick={onClose}
          >
            <IconCross size="sm" />
          </button>
        </div>

        <div
          className="auth-gate-tabs"
          role="tablist"
          aria-label="تبويبات البلاغات"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'compose'}
            className={`auth-tab-btn min-h-[44px] ${activeTab === 'compose' ? 'is-active' : ''}`}
            data-testid="feedback-tab-compose"
            disabled={busy}
            onClick={() => setActiveTab('compose')}
          >
            إرسال بلاغ جديد
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'mine'}
            className={`auth-tab-btn min-h-[44px] flex items-center justify-center gap-1.5 ${activeTab === 'mine' ? 'is-active' : ''}`}
            data-testid="feedback-tab-mine"
            disabled={busy}
            onClick={() => setActiveTab('mine')}
          >
            <span>بلاغاتي</span>
            {unreadCount > 0 && (
              <span className="count-chip alert nums">{unreadCount}</span>
            )}
          </button>
        </div>

        {activeTab === 'compose' ? (
          <FeedbackComposeTab
            isOnline={isOnline}
            feedbackChannels={normalizedChannels}
            busy={busy}
            setBusy={setBusy}
            onSubmittedSuccess={() => setReportsRefreshSeq((s) => s + 1)}
            onSwitchToMyReports={() => setActiveTab('mine')}
            onClose={onClose}
          />
        ) : (
          <MyFeedbackTab
            key={reportsRefreshSeq}
            isOnline={isOnline}
            onUnreadTotalChange={(n) => onUnreadTotalChange?.(n)}
          />
        )}
      </div>
    </div>
  );
}
