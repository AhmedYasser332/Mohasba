'use client';

import React, { useState } from 'react';
import {
  AR_STRINGS,
  type AuditLogCategory,
  type AuditLogEntry,
  type AuditLogLevel,
} from '@/domain';
import { apiFetch } from '../../../api/api-client';
import { IconRefresh } from '../../icons';

const AUDIT_CATEGORIES: ReadonlyArray<AuditLogCategory> = [
  'SYNC',
  'CRUD',
  'TARGET',
  'CRON',
  'AUTH',
  'EXPORT_IMPORT',
  'SYSTEM',
];

export function BackupAuditLogsPanel({ isOnline }: { isOnline: boolean }) {
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLevel, setAuditLevel] = useState<'' | AuditLogLevel>('');
  const [auditCategory, setAuditCategory] = useState<'' | AuditLogCategory>('');
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const fetchAuditLogs = async (
    nextLevel: '' | AuditLogLevel = auditLevel,
    nextCategory: '' | AuditLogCategory = auditCategory,
  ) => {
    if (!isOnline || auditBusy) return;
    setAuditBusy(true);
    setAuditError(null);
    try {
      const params = new URLSearchParams();
      if (nextLevel) params.set('level', nextLevel);
      if (nextCategory) params.set('category', nextCategory);
      params.set('limit', '50');
      const res = await apiFetch(`/api/audit-logs?${params.toString()}`, {
        method: 'GET',
      });
      if (!res.ok) {
        setAuditError(`تعذر تحميل سجل الأحداث (HTTP ${res.status}).`);
        return;
      }
      const json = (await res.json()) as { audit_logs?: AuditLogEntry[] };
      setAuditLogs(json.audit_logs ?? []);
    } catch {
      setAuditError('تعذر الاتصال بالخادم لقراءة سجل الأحداث.');
    } finally {
      setAuditBusy(false);
    }
  };

  const handleToggleAuditPanel = () => {
    const nextOpen = !auditOpen;
    setAuditOpen(nextOpen);
    if (nextOpen && isOnline) {
      void fetchAuditLogs();
    }
  };

  return (
    <div
      className="settings-row is-vertical"
      data-testid="settings-audit-section"
      data-setting-id="backup-audit-logs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="settings-row-info">
          <span className="settings-row-title">
            {AR_STRINGS.settings.auditLogsTitle}
          </span>
          <span className="settings-row-desc">
            سجل تشخيصي على الخادم للقراءة فقط دون نصوص الملاحظات الخاصة.
          </span>
        </div>
        <button
          type="button"
          className="btn"
          data-testid="toggle-audit-logs-btn"
          aria-expanded={auditOpen}
          onClick={handleToggleAuditPanel}
        >
          <span>{auditOpen ? 'إغلاق السجل' : 'عرض آخر الأحداث'}</span>
        </button>
      </div>

      {auditOpen && (
        <div className="flex flex-col gap-3">
          <div className="field-grid-3">
            <label className="field-label">
              <span>المستوى</span>
              <select
                className="field-select"
                data-testid="audit-level-filter"
                value={auditLevel}
                onChange={(e) => {
                  const next = e.target.value as '' | AuditLogLevel;
                  setAuditLevel(next);
                  void fetchAuditLogs(next, auditCategory);
                }}
              >
                <option value="">الكل</option>
                <option value="INFO">INFO</option>
                <option value="WARN">WARN</option>
                <option value="ERROR">ERROR</option>
              </select>
            </label>

            <label className="field-label">
              <span>الفئة</span>
              <select
                className="field-select"
                data-testid="audit-category-filter"
                value={auditCategory}
                onChange={(e) => {
                  const next = e.target.value as '' | AuditLogCategory;
                  setAuditCategory(next);
                  void fetchAuditLogs(auditLevel, next);
                }}
              >
                <option value="">الكل</option>
                {AUDIT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-end">
              <button
                type="button"
                className="btn"
                disabled={!isOnline || auditBusy}
                onClick={() => {
                  void fetchAuditLogs();
                }}
              >
                <IconRefresh size="sm" />
                <span>تحديث</span>
              </button>
            </div>
          </div>

          {auditError && (
            <div className="status-note is-error">{auditError}</div>
          )}

          {auditLogs.length === 0 ? (
            <div className="empty-state" data-testid="audit-logs-empty">
              <span>
                {auditBusy
                  ? 'جاري تحميل الأحداث...'
                  : 'لا توجد أحداث مطابقة للتصفية الحالية.'}
              </span>
            </div>
          ) : (
            <div
              data-testid="audit-logs-list"
              className="border border-[var(--border-hairline)] rounded-[var(--r-control)] overflow-hidden"
            >
              {auditLogs.map((entry) => (
                <div key={entry.id} className="audit-log-row">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="target-tag nums">{entry.level}</span>
                      <span className="target-tag nums">{entry.category}</span>
                      <strong className="nums">{entry.event_name}</strong>
                    </div>
                    <span className="panel-meta nums" dir="ltr">
                      {entry.created_at.slice(0, 19).replace('T', ' ')}
                    </span>
                  </div>
                  <span>{entry.summary}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
