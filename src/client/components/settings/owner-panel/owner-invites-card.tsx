'use client';

import React, { useState } from 'react';
import type { OwnerInviteCode, OwnerOverview } from '@/domain';
import { apiFetchJson } from '../../../api/http-client';
import { AppDialog } from '../../app-dialog';
import {
  IconCheck,
  IconCopy,
  IconCross,
  IconPlus,
  IconTrash,
} from '../../icons';
import {
  copyText,
  formatArabicDateTime,
  mapOwnerErrorMessage,
} from './owner-shared';

interface OwnerInvitesCardProps {
  isOnline: boolean;
  overview: OwnerOverview | null;
  setOverview: React.Dispatch<React.SetStateAction<OwnerOverview | null>>;
  invites: OwnerInviteCode[];
  setInvites: React.Dispatch<React.SetStateAction<OwnerInviteCode[]>>;
  nowSnapshotMs: number;
  onFeedback: (text: string, isError?: boolean) => void;
}

export function OwnerInvitesCard({
  isOnline,
  overview,
  setOverview,
  invites,
  setInvites,
  nowSnapshotMs,
  onFeedback,
}: OwnerInvitesCardProps) {
  const [inviteCodeInput, setInviteCodeInput] = useState('');
  const [inviteNoteInput, setInviteNoteInput] = useState('');
  const [inviteMaxUsesInput, setInviteMaxUsesInput] = useState('');
  const [inviteExpiresInput, setInviteExpiresInput] = useState('');
  const [inviteCreateBusy, setInviteCreateBusy] = useState(false);
  const [inviteBusyId, setInviteBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pendingDeleteInvite, setPendingDeleteInvite] =
    useState<OwnerInviteCode | null>(null);

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline || inviteCreateBusy) return;

    const codeTrimmed = inviteCodeInput.trim().toUpperCase();
    if (codeTrimmed && !/^[A-Z0-9_-]{4,48}$/.test(codeTrimmed)) {
      onFeedback(
        'كود الدعوة يجب أن يكون 4–48 حرفاً إنجليزياً كبيراً أو أرقاماً أو _ أو -.',
        true,
      );
      return;
    }

    let maxUses: number | null = null;
    if (inviteMaxUsesInput.trim().length > 0) {
      const n = Number(inviteMaxUsesInput.trim());
      if (!Number.isInteger(n) || n < 1 || n > 10000) {
        onFeedback('حد الاستخدامات يجب أن يكون رقماً صحيحاً >= 1.', true);
        return;
      }
      maxUses = n;
    }

    let expiresIso: string | null = null;
    if (inviteExpiresInput.trim()) {
      const d = new Date(inviteExpiresInput.trim());
      if (Number.isNaN(d.getTime())) {
        onFeedback('تاريخ الانتهاء غير صالح.', true);
        return;
      }
      expiresIso = d.toISOString();
    }

    setInviteCreateBusy(true);
    try {
      const res = await apiFetchJson<{ invite?: OwnerInviteCode }>(
        '/api/owner/invites',
        {
          method: 'POST',
          body: JSON.stringify({
            ...(codeTrimmed ? { code: codeTrimmed } : {}),
            note: inviteNoteInput.trim() || null,
            max_uses: maxUses,
            expires_at: expiresIso,
          }),
        },
      );
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر إنشاء كود الدعوة.',
          ),
          true,
        );
        return;
      }
      if (res.data.invite) {
        setInvites((prev) => [res.data.invite!, ...prev]);
      }
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              system: { ...prev.system, using_env_invite_fallback: false },
            }
          : prev,
      );
      setInviteCodeInput('');
      setInviteNoteInput('');
      setInviteMaxUsesInput('');
      setInviteExpiresInput('');
      onFeedback('تم إنشاء كود الدعوة بنجاح.');
    } finally {
      setInviteCreateBusy(false);
    }
  };

  const handleToggleInviteActive = async (inv: OwnerInviteCode) => {
    if (!isOnline || inviteBusyId) return;
    setInviteBusyId(inv.id);
    try {
      const res = await apiFetchJson<{ invite?: OwnerInviteCode }>(
        `/api/owner/invites/${encodeURIComponent(inv.id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ is_active: !inv.is_active }),
        },
      );
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر تحديث حالة كود الدعوة.',
          ),
          true,
        );
        return;
      }
      if (res.data.invite) {
        setInvites((prev) =>
          prev.map((item) => (item.id === inv.id ? res.data.invite! : item)),
        );
      }
      onFeedback(inv.is_active ? 'تم تعطيل كود الدعوة.' : 'تم تفعيل كود الدعوة.');
    } finally {
      setInviteBusyId(null);
    }
  };

  const handleDeleteInvite = async (inv: OwnerInviteCode) => {
    if (!isOnline || inviteBusyId) return;
    setInviteBusyId(inv.id);
    try {
      const res = await apiFetchJson(
        `/api/owner/invites/${encodeURIComponent(inv.id)}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        onFeedback(
          mapOwnerErrorMessage(
            res.errorCode,
            res.errorMessage,
            res.isNetworkError,
            'تعذر حذف كود الدعوة.',
          ),
          true,
        );
        return;
      }
      setInvites((prev) => prev.filter((item) => item.id !== inv.id));
      onFeedback('تم حذف كود الدعوة.');
    } finally {
      setInviteBusyId(null);
    }
  };

  const handleCopyInvite = async (
    key: string,
    text: string,
    message: string,
  ) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedId(key);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 2000);
      onFeedback(message);
    } else {
      onFeedback('تعذر النسخ التلقائي للحافظة.', true);
    }
  };

  return (
    <>
      <section className="settings-group" aria-labelledby="owner-invites-group">
        <div className="settings-group-header">
          <div className="settings-group-heading">
            <h3 id="owner-invites-group" className="settings-group-title">
              أكواد وروابط الدعوة
            </h3>
            <p className="settings-group-desc">
              أنشئ أكواد دعوة مخصصة أو تلقائية مع تتبع من سجّل بكل كود ونسخ رابط دعوة مباشر.
            </p>
          </div>
        </div>

        <div className="settings-group-body is-padded">
          {overview && (
            <div
              className="notice-bar"
              data-testid="owner-env-fallback-notice"
              role="note"
            >
              <span>
                {overview.system.using_env_invite_fallback
                  ? 'ملاحظة: الكود الثابت في متغير البيئة (INVITE_CODE) ما زال فعالاً حتى تنشئ أول كود دعوة من هنا.'
                  : 'أكواد قاعدة البيانات مفعّلة — تم تعطيل الكود الثابت من ملف البيئة تلقائياً.'}
              </span>
            </div>
          )}

          <form
            className="owner-subform"
            onSubmit={(e) => {
              void handleCreateInvite(e);
            }}
          >
            <div className="field-grid">
              <label className="field-label">
                <span>الكود (اختياري — اتركه فارغاً للتوليد التلقائي)</span>
                <input
                  type="text"
                  className="field-input nums"
                  dir="ltr"
                  maxLength={48}
                  placeholder="MOHASBA-2026"
                  value={inviteCodeInput}
                  onChange={(e) =>
                    setInviteCodeInput(e.target.value.toUpperCase())
                  }
                />
              </label>
              <label className="field-label">
                <span>ملاحظة تذكيرية (اختياري)</span>
                <input
                  type="text"
                  className="field-input"
                  maxLength={120}
                  placeholder="دعوة مجموعة المسجد"
                  value={inviteNoteInput}
                  onChange={(e) => setInviteNoteInput(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>الحد الأقصى للاستخدام (اختياري)</span>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  className="field-input nums"
                  dir="ltr"
                  placeholder="غير محدود"
                  value={inviteMaxUsesInput}
                  onChange={(e) => setInviteMaxUsesInput(e.target.value)}
                />
              </label>
              <label className="field-label">
                <span>تاريخ الانتهاء (اختياري)</span>
                <input
                  type="datetime-local"
                  className="field-input nums"
                  dir="ltr"
                  value={inviteExpiresInput}
                  onChange={(e) => setInviteExpiresInput(e.target.value)}
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                className="btn btn-live"
                data-testid="owner-create-invite-btn"
                disabled={!isOnline || inviteCreateBusy}
              >
                <IconPlus size="sm" />
                <span>
                  {inviteCreateBusy ? 'جاري الإنشاء...' : 'إنشاء كود دعوة'}
                </span>
              </button>
            </div>
          </form>

          {invites.length === 0 ? (
            <div className="empty-state">
              <span>لا توجد أكواد دعوة في قاعدة البيانات بعد.</span>
            </div>
          ) : (
            <div className="owner-list-stack">
              {invites.map((inv) => {
                const isExhausted =
                  inv.max_uses !== null && inv.uses_count >= inv.max_uses;
                const isExpired =
                  Boolean(inv.expires_at) &&
                  Date.parse(inv.expires_at!) <= nowSnapshotMs;
                const directLink =
                  typeof window !== 'undefined'
                    ? `${window.location.origin}/?invite=${encodeURIComponent(inv.code)}`
                    : `/?invite=${encodeURIComponent(inv.code)}`;
                const rowBusy = inviteBusyId === inv.id;

                return (
                  <div
                    key={inv.id}
                    className="owner-item-card"
                    data-testid={`owner-invite-card-${inv.code}`}
                  >
                    <div className="owner-item-head">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <strong className="owner-code-chip nums">
                          <bdi dir="ltr">{inv.code}</bdi>
                        </strong>
                        <span
                          className={`rate-pill ${
                            inv.is_active && !isExhausted && !isExpired
                              ? 'good'
                              : 'warn'
                          }`}
                        >
                          {!inv.is_active
                            ? 'معطّل'
                            : isExpired
                              ? 'منتهي'
                              : isExhausted
                                ? 'مكتمل'
                                : 'نشط'}
                        </span>
                        <span className="count-chip nums">
                          <bdi dir="ltr">
                            {inv.uses_count} / {inv.max_uses ?? '∞'}
                          </bdi>
                        </span>
                      </div>
                      <div className="owner-item-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void handleCopyInvite(
                              `code-${inv.id}`,
                              inv.code,
                              'تم نسخ كود الدعوة.',
                            );
                          }}
                        >
                          {copiedId === `code-${inv.id}` ? (
                            <IconCheck size="sm" />
                          ) : (
                            <IconCopy size="sm" />
                          )}
                          <span>نسخ الكود</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            void handleCopyInvite(
                              `link-${inv.id}`,
                              directLink,
                              'تم نسخ رابط الدعوة المباشر.',
                            );
                          }}
                        >
                          {copiedId === `link-${inv.id}` ? (
                            <IconCheck size="sm" />
                          ) : (
                            <IconCopy size="sm" />
                          )}
                          <span>نسخ رابط الدعوة المباشر</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={!isOnline || rowBusy}
                          onClick={() => {
                            void handleToggleInviteActive(inv);
                          }}
                        >
                          {inv.is_active ? 'تعطيل' : 'تفعيل'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          aria-label={`حذف كود ${inv.code}`}
                          disabled={!isOnline || rowBusy}
                          onClick={() => setPendingDeleteInvite(inv)}
                        >
                          <IconTrash size="sm" />
                        </button>
                      </div>
                    </div>

                    {(inv.note || inv.expires_at) && (
                      <div className="owner-item-meta">
                        {inv.note && <span>{inv.note}</span>}
                        {inv.expires_at && (
                          <span className="nums">
                            ينتهي: {formatArabicDateTime(inv.expires_at)}
                          </span>
                        )}
                      </div>
                    )}

                    {inv.used_by.length > 0 && (
                      <div className="owner-used-by">
                        <span className="panel-meta">سجّل به:</span>
                        {inv.used_by.map((u) => (
                          <span
                            key={`${inv.id}-${u.username}`}
                            className="target-tag"
                          >
                            {u.display_name ? `${u.display_name} (` : ''}
                            <bdi dir="ltr">@{u.username}</bdi>
                            {u.display_name ? ')' : ''}
                          </span>
                        ))}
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
        open={pendingDeleteInvite !== null}
        onRequestClose={() => setPendingDeleteInvite(null)}
        aria-labelledby="owner-confirm-invite-delete-title"
      >
        <div className="dialog-head">
          <h3 id="owner-confirm-invite-delete-title" className="dialog-title">
            تأكيد حذف كود الدعوة
          </h3>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="إغلاق"
            onClick={() => setPendingDeleteInvite(null)}
          >
            <IconCross size="sm" />
          </button>
        </div>
        {pendingDeleteInvite && (
          <div className="dialog-body">
            <p className="m-0 text-sm text-[var(--ink-secondary)] leading-relaxed">
              هل تريد حذف كود الدعوة{' '}
              <bdi dir="ltr">{pendingDeleteInvite.code}</bdi> نهائياً؟ لن يتمكن
              أحد من التسجيل باستخدامه بعد الحذف.
            </p>
          </div>
        )}
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            onClick={() => setPendingDeleteInvite(null)}
          >
            إلغاء
          </button>
          <button
            type="button"
            className="btn btn-danger"
            data-testid={
              pendingDeleteInvite ? 'owner-confirm-action-btn' : undefined
            }
            disabled={!isOnline || Boolean(inviteBusyId)}
            onClick={() => {
              const target = pendingDeleteInvite;
              setPendingDeleteInvite(null);
              if (target) void handleDeleteInvite(target);
            }}
          >
            <span>تأكيد التنفيذ</span>
          </button>
        </div>
      </AppDialog>
    </>
  );
}
