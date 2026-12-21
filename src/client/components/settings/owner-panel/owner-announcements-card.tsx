'use client';

import React, { useState } from 'react';
import {
  isSafeInternalHref,
  type AnnouncementDisplayMode,
  type AnnouncementItem,
} from '@/domain';
import { apiFetchJson } from '../../../api/http-client';
import { AppDialog } from '../../app-dialog';
import { IconBell, IconCross, IconEdit, IconTrash } from '../../icons';
import {
  ANNOUNCEMENT_MODE_LABELS,
  formatArabicDateTime,
  mapOwnerErrorMessage,
  toDatetimeLocalValue,
} from './owner-shared';

interface OwnerAnnouncementsCardProps {
  isOnline: boolean;
  announcements: AnnouncementItem[];
  setAnnouncements: React.Dispatch<React.SetStateAction<AnnouncementItem[]>>;
  onFeedback: (text: string, isError?: boolean) => void;
}

export function OwnerAnnouncementsCard({
  isOnline,
  announcements,
  setAnnouncements,
  onFeedback,
}: OwnerAnnouncementsCardProps) {
  const [editingAnnId, setEditingAnnId] = useState<string | null>(null);
  const [annTitle, setAnnTitle] = useState('');
  const [annBody, setAnnBody] = useState('');
  const [annMode, setAnnMode] = useState<AnnouncementDisplayMode>('bell_only');
  const [annCtaLabel, setAnnCtaLabel] = useState('');
  const [annCtaHref, setAnnCtaHref] = useState('');
  const [annExpires, setAnnExpires] = useState('');
  const [annActive, setAnnActive] = useState(true);
  const [annBusy, setAnnBusy] = useState(false);
  const [annBusyId, setAnnBusyId] = useState<string | null>(null);
  const [pendingDeleteAnn, setPendingDeleteAnn] =
    useState<AnnouncementItem | null>(null);

  const resetAnnouncementForm = () => {
    setEditingAnnId(null);
    setAnnTitle('');
    setAnnBody('');
    setAnnMode('bell_only');
    setAnnCtaLabel('');
    setAnnCtaHref('');
    setAnnExpires('');
    setAnnActive(true);
  };

  const handleSaveAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || annBusy) return;

    const title = annTitle.trim();
    const body = annBody.trim();
    if (!title || !body) {
      onFeedback('أدخل عنوان الإعلان ونصّه.', true);
      return;
    }

    const ctaHref = annCtaHref.trim();
    const ctaLabel = annCtaLabel.trim();
    if (ctaHref && !isSafeInternalHref(ctaHref)) {
      onFeedback(
        'رابط الزر يجب أن يكون مساراً داخلياً آمناً يبدأ بـ / مثل /?view=settings',
        true,
      );
      return;
    }

    let expiresAt: string | null = null;
    if (annExpires.trim()) {
      const d = new Date(annExpires.trim());
      if (Number.isNaN(d.getTime())) {
        onFeedback('تاريخ انتهاء الإعلان غير صالح.', true);
        return;
      }
      expiresAt = d.toISOString();
    }

    setAnnBusy(true);
    try {
      const payload = {
        title,
        body,
        display_mode: annMode,
        cta_href: ctaHref || null,
        cta_label: ctaHref ? ctaLabel || null : null,
        expires_at: expiresAt,
        is_active: annActive,
      };
      const url = editingAnnId
        ? `/api/owner/announcements/${encodeURIComponent(editingAnnId)}`
        : '/api/owner/announcements';
      const method = editingAnnId ? 'PATCH' : 'POST';

      const res = await apiFetchJson<{ announcement?: AnnouncementItem }>(url, {
        method,
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حفظ الإعلان.',
          ),
          true,
        );
        return;
      }
      if (res.data.announcement) {
        if (editingAnnId) {
          setAnnouncements((prev) =>
            prev.map((a) =>
              a.id === editingAnnId ? res.data.announcement! : a,
            ),
          );
        } else {
          setAnnouncements((prev) => [res.data.announcement!, ...prev]);
        }
      }
      resetAnnouncementForm();
      onFeedback(
        editingAnnId ? 'تم تحديث الإعلان بنجاح.' : 'تم نشر الإعلان بنجاح.',
      );
    } finally {
      setAnnBusy(false);
    }
  };

  const handleToggleAnnouncement = async (ann: AnnouncementItem) => {
    if (!isOnline || annBusyId) return;
    setAnnBusyId(ann.id);
    try {
      const res = await apiFetchJson<{ announcement?: AnnouncementItem }>(
        `/api/owner/announcements/${encodeURIComponent(ann.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ is_active: !ann.is_active }),
        },
      );
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر تحديث حالة الإعلان.',
          ),
          true,
        );
        return;
      }
      if (res.data.announcement) {
        setAnnouncements((prev) =>
          prev.map((a) => (a.id === ann.id ? res.data.announcement! : a)),
        );
      }
      onFeedback(ann.is_active ? 'تم إيقاف الإعلان.' : 'تم تفعيل الإعلان.');
    } finally {
      setAnnBusyId(null);
    }
  };

  const handleDeleteAnnouncement = async (ann: AnnouncementItem) => {
    if (!isOnline || annBusyId) return;
    setAnnBusyId(ann.id);
    try {
      const res = await apiFetchJson(
        `/api/owner/announcements/${encodeURIComponent(ann.id)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حذف الإعلان.',
          ),
          true,
        );
        return;
      }
      setAnnouncements((prev) => prev.filter((a) => a.id !== ann.id));
      if (editingAnnId === ann.id) {
        resetAnnouncementForm();
      }
      onFeedback('تم حذف الإعلان.');
    } finally {
      setAnnBusyId(null);
    }
  };

  return (
    <>
      <section
        className="settings-group"
        aria-labelledby="owner-announcements-group"
      >
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-announcements-group" className="settings-group-title">
              إعلانات السيرفر
            </h3>
            <p className="settings-group-desc">
              نشر تنبيهات أو توجيهات للأعضاء داخل الجرس أو كشريط علوي هادئ أو
              نافذة مرة واحدة.
            </p>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          <form
            className="owner-subform"
            onSubmit={(e) => {
              void handleSaveAnnouncement(e);
            }}
          >
            <div className="field-grid">
              <label className="field-label">
                <span>عنوان الإعلان</span>
                <input
                  type="text"
                  className="field-input"
                  maxLength={120}
                  placeholder="مثال: تفعيل إشعارات المتصفح المباشرة"
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>طريقة العرض</span>
                <select
                  className="field-select"
                  value={annMode}
                  onChange={(e) =>
                    setAnnMode(e.target.value as AnnouncementDisplayMode)
                  }
                >
                  <option value="bell_only">داخل الجرس فقط</option>
                  <option value="banner">شريط علوي هادئ</option>
                  <option value="modal">نافذة بارزة مرة واحدة</option>
                </select>
              </label>
            </div>

            <label className="field-label">
              <span>نص الإعلان</span>
              <textarea
                className="field-textarea"
                maxLength={1000}
                placeholder="تفاصيل التحديث أو التنبيه للأعضاء..."
                value={annBody}
                onChange={(e) => setAnnBody(e.target.value)}
              />
            </label>

            <div className="field-grid-3">
              <label className="field-label">
                <span>نص الزر الداخلي (اختياري)</span>
                <input
                  type="text"
                  className="field-input"
                  maxLength={60}
                  placeholder="افتح الإعدادات"
                  value={annCtaLabel}
                  onChange={(e) => setAnnCtaLabel(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>مسار الزر الداخلي (اختياري)</span>
                <input
                  type="text"
                  className="field-input nums"
                  dir="ltr"
                  maxLength={256}
                  placeholder="/?view=settings&section=notifications"
                  value={annCtaHref}
                  onChange={(e) => setAnnCtaHref(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>تاريخ الانتهاء (اختياري)</span>
                <input
                  type="datetime-local"
                  className="field-input nums"
                  dir="ltr"
                  value={annExpires}
                  onChange={(e) => setAnnExpires(e.target.value)}
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={annActive}
                  onChange={(e) => setAnnActive(e.target.checked)}
                />
                <span>إعلان نشط ومفعّل</span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                {editingAnnId && (
                  <button
                    type="button"
                    className="btn"
                    onClick={resetAnnouncementForm}
                  >
                    إلغاء التعديل
                  </button>
                )}
                <button
                  type="submit"
                  className="btn btn-live"
                  data-testid="owner-save-announcement-btn"
                  disabled={!isOnline || annBusy}
                >
                  <IconBell size="sm" />
                  <span>
                    {annBusy
                      ? 'جاري الحفظ...'
                      : editingAnnId
                        ? 'حفظ تعديل الإعلان'
                        : 'نشر الإعلان'}
                  </span>
                </button>
              </div>
            </div>
          </form>

          {announcements.length === 0 ? (
            <div className="empty-state">
              <span>لا توجد إعلانات حالياً.</span>
            </div>
          ) : (
            <div className="owner-list-stack">
              {announcements.map((ann) => {
                const rowBusy = annBusyId === ann.id;
                return (
                  <div key={ann.id} className="owner-item-card">
                    <div className="owner-item-head">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <strong>{ann.title}</strong>
                        <span className="count-chip">
                          {ANNOUNCEMENT_MODE_LABELS[ann.display_mode]}
                        </span>
                        <span
                          className={`rate-pill ${ann.is_active ? 'good' : 'warn'}`}
                        >
                          {ann.is_active ? 'نشط' : 'موقوف'}
                        </span>
                      </div>
                      <div className="owner-item-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            setEditingAnnId(ann.id);
                            setAnnTitle(ann.title);
                            setAnnBody(ann.body);
                            setAnnMode(ann.display_mode);
                            setAnnCtaLabel(ann.cta_label ?? '');
                            setAnnCtaHref(ann.cta_href ?? '');
                            setAnnExpires(toDatetimeLocalValue(ann.expires_at));
                            setAnnActive(ann.is_active);
                          }}
                        >
                          <IconEdit size="sm" />
                          <span>تعديل</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            void handleToggleAnnouncement(ann);
                          }}
                        >
                          {ann.is_active ? 'إيقاف' : 'تفعيل'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label={`حذف إعلان ${ann.title}`}
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            setPendingDeleteAnn(ann);
                          }}
                        >
                          <IconTrash size="sm" />
                        </button>
                      </div>
                    </div>

                    <p className="m-0 text-xs text-[var(--ink-secondary)]">
                      {ann.body}
                    </p>

                    {(ann.cta_href || ann.expires_at) && (
                      <div className="owner-item-meta">
                        {ann.cta_href && (
                          <span>
                            الزر: {ann.cta_label ?? 'فتح'} (
                            <bdi dir="ltr">{ann.cta_href}</bdi>)
                          </span>
                        )}
                        {ann.expires_at && (
                          <span className="nums">
                            ينتهي: {formatArabicDateTime(ann.expires_at)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <AppDialog
        open={pendingDeleteAnn !== null}
        onRequestClose={() => setPendingDeleteAnn(null)}
        aria-labelledby="owner-confirm-ann-delete-title"
      >
        <div className="dialog-head">
          <h3 id="owner-confirm-ann-delete-title" className="dialog-title">
            تأكيد حذف الإعلان
          </h3>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="إغلاق"
            onClick={() => setPendingDeleteAnn(null)}
          >
            <IconCross size="sm" />
          </button>
        </div>
        {pendingDeleteAnn && (
          <div className="dialog-body">
            <p className="m-0 text-sm text-[var(--ink-secondary)] leading-relaxed">
              هل تريد حذف الإعلان «{pendingDeleteAnn.title}» نهائياً من السيرفر؟
            </p>
          </div>
        )}
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            onClick={() => setPendingDeleteAnn(null)}
          >
            إلغاء
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid={
              pendingDeleteAnn ? 'owner-confirm-action-btn' : undefined
            }
            disabled={!isOnline || Boolean(annBusyId)}
            onClick={() => {
              const target = pendingDeleteAnn;
              setPendingDeleteAnn(null);
              if (target) void handleDeleteAnnouncement(target);
            }}
          >
            <span>تأكيد التنفيذ</span>
          </button>
        </div>
      </AppDialog>
    </>
  );
}
