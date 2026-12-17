'use client';

import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import {
  APP_VERSION,
  CHANGELOG_RELEASES,
  compareSemver,
  hasUnreadChangelog,
  isSafeInternalHref,
  type AnnouncementItem,
  type BellNotificationItem,
  type ChangelogItem,
  type NotificationKind,
} from '@/domain';
import { useMohasba } from '../store/mohasba-provider';
import {
  IconBell,
  IconCheck,
  IconCheckAll,
  IconChevronDown,
  IconChevronUp,
  IconCross,
  IconMegaphone,
  IconShield,
  IconSparkles,
} from './icons';
import { Tooltip } from './tooltip';

export type BellInboxTab = 'notifications' | 'whats_new';

export interface BellInboxProps {
  open: boolean;
  activeTab: BellInboxTab;
  onOpenChange: (open: boolean) => void;
  onTabChange: (tab: BellInboxTab) => void;
  onNavigateHref: (href: string) => void;
}

function formatBellTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const now = new Date();
    const isSameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();
    if (isSameDay) {
      return date.toLocaleTimeString('ar-EG-u-nu-latn', {
        hour: 'numeric',
        minute: '2-digit',
      });
    }
    return date.toLocaleDateString('ar-EG-u-nu-latn', {
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

function subscribeMobileQuery(callback: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia('(max-width: 768px)');
  mq.addEventListener('change', callback);
  return () => mq.removeEventListener('change', callback);
}

function getMobileQuerySnapshot(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(max-width: 768px)').matches;
}

function getMobileQueryServerSnapshot(): boolean {
  return false;
}

const BIDI_TOKEN_RE =
  /([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|@[a-zA-Z0-9_-]+|v\d+\.\d+(?:\.\d+)?|\d{4}-\d{2}-\d{2}|[+-]\d+(?:\.\d+)?%?|\d+%\s*[–—-]\s*\d+%|Web Push)/g;

export function renderBidiText(text: string): React.ReactNode {
  const parts = text.split(BIDI_TOKEN_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <bdi key={idx} dir="ltr">
        {part}
      </bdi>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    ),
  );
}

function getKindMeta(kind: NotificationKind): {
  label: string;
  isSecurity: boolean;
} {
  switch (kind) {
    case 'security':
      return { label: 'تنبيه أمني', isSecurity: true };
    case 'account':
      return { label: 'الحساب', isSecurity: false };
    case 'system':
    default:
      return { label: 'النظام', isSecurity: false };
  }
}

export function BellInbox({
  open,
  activeTab,
  onOpenChange,
  onTabChange,
  onNavigateHref,
}: BellInboxProps) {
  const {
    appVersion,
    serverVersion,
    isOnline,
    settings,
    bellNotifications,
    bellAnnouncements,
    bellUnreadCount,
    bellLoading,
    refreshBell,
    markBellRead,
    markChangelogSeen,
  } = useMohasba();

  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const markedChangelogVersionRef = useRef<string | null>(null);
  const isMobile = useSyncExternalStore(
    subscribeMobileQuery,
    getMobileQuerySnapshot,
    getMobileQueryServerSnapshot,
  );
  const [expandedReleases, setExpandedReleases] = useState<
    Record<string, boolean>
  >({});
  const [markingAll, setMarkingAll] = useState(false);

  const currentVersion = appVersion || APP_VERSION;
  const serverAheadVersion =
    serverVersion && compareSemver(serverVersion, currentVersion) > 0
      ? serverVersion
      : null;
  const lastSeenVersion = settings?.last_seen_changelog_version ?? null;
  const changelogUnread = hasUnreadChangelog(lastSeenVersion);
  const hasAnyUnread = bellUnreadCount > 0 || changelogUnread;

  // Refresh notifications when opened & online (UX-P2-06)
  useEffect(() => {
    if (!open || !isOnline) return;
    void refreshBell();
  }, [isOnline, open, refreshBell]);

  useEffect(() => {
    if (!open || activeTab !== 'whats_new') return;
    if (!changelogUnread) return;
    if (markedChangelogVersionRef.current === currentVersion) return;
    markedChangelogVersionRef.current = currentVersion;
    void markChangelogSeen(currentVersion);
  }, [activeTab, changelogUnread, currentVersion, markChangelogSeen, open]);

  // Reset local guard if settings change to a new unseen version later
  useEffect(() => {
    if (lastSeenVersion !== currentVersion && changelogUnread) {
      markedChangelogVersionRef.current = null;
    }
  }, [changelogUnread, currentVersion, lastSeenVersion]);

  // Move focus into mobile bottom sheet & lock viewport vertical scroll (works under html { overflow-x: clip }, UI-P2-02)
  useEffect(() => {
    if (!open || !isMobile) return;
    const prevHtmlOverflowY = document.documentElement.style.overflowY;
    const prevBodyOverflowY = document.body.style.overflowY;
    document.documentElement.style.overflowY = 'hidden';
    document.body.style.overflowY = 'hidden';
    const raf = window.requestAnimationFrame(() => {
      const panel = popoverRef.current;
      if (!panel) return;
      const firstFocusable = panel.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      (firstFocusable ?? panel).focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(raf);
      document.documentElement.style.overflowY = prevHtmlOverflowY;
      document.body.style.overflowY = prevBodyOverflowY;
    };
  }, [isMobile, open]);

  // Close on outside pointerdown (desktop) or Escape key + focus trap when mobile modal bottom sheet is open
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      // On mobile, .bell-backdrop handles click dismissal cleanly without touch click-through
      if (isMobile) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (wrapRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onOpenChange(false);
        triggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'Tab' && isMobile && popoverRef.current) {
        const panel = popoverRef.current;
        const focusables = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          e.preventDefault();
          panel.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !panel.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !panel.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isMobile, onOpenChange, open]);

  const sortedAnnouncements = useMemo(
    () =>
      [...bellAnnouncements].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      ),
    [bellAnnouncements],
  );

  const sortedNotifications = useMemo(
    () =>
      [...bellNotifications].sort((a, b) =>
        b.created_at.localeCompare(a.created_at),
      ),
    [bellNotifications],
  );

  const handleMarkAnnouncementRead = async (item: AnnouncementItem) => {
    if (item.read_at || !isOnline) return;
    await markBellRead({ announcement_ids: [item.id] });
  };

  const handleMarkNotificationRead = async (item: BellNotificationItem) => {
    if (item.read_at || !isOnline) return;
    await markBellRead({ notification_ids: [item.id] });
  };

  const handleMarkAllRead = async () => {
    if (markingAll || bellUnreadCount === 0 || !isOnline) return;
    setMarkingAll(true);
    try {
      await markBellRead({ mark_all_read: true });
    } finally {
      setMarkingAll(false);
    }
  };

  const handleNavigateAndClose = (href: string) => {
    if (!isSafeInternalHref(href)) return;
    onOpenChange(false);
    onNavigateHref(href);
  };

  const toggleReleaseExpanded = (version: string) => {
    setExpandedReleases((prev) => ({
      ...prev,
      [version]: !prev[version],
    }));
  };

  const triggerLabel =
    bellUnreadCount > 0
      ? `الإشعارات وما الجديد (${bellUnreadCount} غير مقروء)`
      : changelogUnread
        ? 'الإشعارات وما الجديد (تحديث جديد)'
        : 'الإشعارات وما الجديد';

  const renderChangelogItems = (
    items: readonly ChangelogItem[],
    heading: string,
  ) => {
    if (items.length === 0) return null;
    return (
      <div className="changelog-section-group">
        <div className="changelog-section-heading">{heading}</div>
        <ul className="changelog-section-list">
          {items.map((item, idx) => (
            <li key={`${item.area}-${idx}`} className="changelog-section-item">
              <div className="changelog-item-copy">
                <span className="changelog-area-badge">{item.area}</span>
                <span>{renderBidiText(item.text)}</span>
              </div>
              {item.ctaHref && isSafeInternalHref(item.ctaHref) && (
                <button
                  type="button"
                  className="btn changelog-cta-btn"
                  onClick={() => handleNavigateAndClose(item.ctaHref!)}
                >
                  <span>{item.ctaLabel ?? 'انتقال'}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  };

  const bellSheetContent = open ? (
    <>
      <div
        className="bell-backdrop"
        aria-hidden="true"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenChange(false);
          triggerRef.current?.focus({ preventScroll: true });
        }}
      />
      <section
        ref={popoverRef}
        id="bell-inbox-panel"
        className="bell-popover"
        data-testid="bell-inbox-panel"
        role={isMobile ? 'dialog' : undefined}
        aria-modal={isMobile ? 'true' : undefined}
        tabIndex={isMobile ? -1 : undefined}
        aria-label="مركز الإشعارات وما الجديد"
      >
            <div className="bell-sheet-handle" aria-hidden="true" />
            <div className="bell-popover-head">
              <div className="bell-head-title-wrap">
                <strong className="bell-head-title">مركز الإشعارات</strong>
                {bellUnreadCount > 0 && (
                  <span className="bell-unread-chip nums">
                    {bellUnreadCount}
                  </span>
                )}
              </div>
              <Tooltip
                content="إغلاق"
                description="إغلاق نافذة الإشعارات"
                shortcut="Esc"
              >
                <button
                  type="button"
                  className="btn btn-icon bell-close-btn"
                  aria-label="إغلاق الإشعارات"
                  onClick={() => {
                    onOpenChange(false);
                    triggerRef.current?.focus();
                  }}
                >
                  <IconCross size="sm" />
                </button>
              </Tooltip>
            </div>

            <div
              className="bell-tabs"
              role="tablist"
              aria-label="تبويبات مركز الإشعارات"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'notifications'}
                className={`bell-tab-btn ${
                  activeTab === 'notifications' ? 'is-active' : ''
                }`}
                data-testid="bell-tab-notifications"
                onClick={() => onTabChange('notifications')}
              >
                <IconBell size="sm" />
                <span>الإشعارات</span>
                {bellUnreadCount > 0 && (
                  <span className="bell-tab-count nums">{bellUnreadCount}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'whats_new'}
                className={`bell-tab-btn ${
                  activeTab === 'whats_new' ? 'is-active' : ''
                }`}
                data-testid="bell-tab-whats-new"
                onClick={() => onTabChange('whats_new')}
              >
                <IconSparkles size="sm" />
                <span>ما الجديد</span>
                {changelogUnread && (
                  <span
                    className="bell-tab-dot"
                    aria-label="تحديث غير مقروء"
                  />
                )}
              </button>
            </div>

            <div className="bell-popover-body">
              {activeTab === 'notifications' ? (
                <div
                  className="bell-notifications-pane"
                  role="tabpanel"
                  aria-label="الإشعارات"
                >
                  {!isOnline && (
                    <div className="status-note" role="status" data-testid="bell-offline-note">
                      أنت غير متصل — عرض الإشعارات المحفوظة، وتحتاج اتصالاً لتحديث حالة القراءة.
                    </div>
                  )}

                  <div className="bell-pane-toolbar">
                    <span className="panel-meta nums">
                      {bellUnreadCount > 0
                        ? `لديك ${bellUnreadCount} إشعار غير مقروء`
                        : 'جميع الإشعارات مقروءة'}
                    </span>
                    {bellUnreadCount > 0 && (
                      <button
                        type="button"
                        className="btn bell-mark-all-btn"
                        data-testid="bell-mark-all-btn"
                        disabled={markingAll || !isOnline}
                        onClick={() => {
                          void handleMarkAllRead();
                        }}
                      >
                        <IconCheckAll size="sm" />
                        <span>تحديد الكل كمقروء</span>
                      </button>
                    )}
                  </div>

                  {bellLoading &&
                    sortedAnnouncements.length === 0 &&
                    sortedNotifications.length === 0 && (
                      <div className="bell-empty">
                        <span className="panel-meta">
                          جاري تحميل الإشعارات...
                        </span>
                      </div>
                    )}

                  {!bellLoading &&
                    sortedAnnouncements.length === 0 &&
                    sortedNotifications.length === 0 && (
                      <div
                        className="bell-empty"
                        data-testid="bell-empty-notifications"
                      >
                        <IconBell />
                        <span>لا توجد إشعارات أو تنبيهات حالياً.</span>
                      </div>
                    )}

                  <div className="bell-list">
                    {sortedAnnouncements.map((ann) => {
                      const isUnread = !ann.read_at;
                      const safeCta =
                        ann.cta_href && isSafeInternalHref(ann.cta_href)
                          ? ann.cta_href
                          : null;
                      return (
                        <article
                          key={`ann-${ann.id}`}
                          className={`bell-item ${isUnread ? 'is-unread' : ''}`}
                          data-testid={`bell-announcement-${ann.id}`}
                        >
                          <div className="bell-item-top">
                            <span className="bell-kind-badge is-announcement">
                              <IconMegaphone size="sm" />
                              <span>إعلان الإدارة</span>
                            </span>
                            <span className="panel-meta nums">
                              {formatBellTimestamp(ann.created_at)}
                            </span>
                          </div>
                          <div className="bell-item-title-row">
                            {isUnread && (
                              <span
                                className="bell-item-dot"
                                aria-label="غير مقروء"
                              />
                            )}
                            <h3 className="bell-item-title">
                              {renderBidiText(ann.title)}
                            </h3>
                          </div>
                          <p className="bell-item-body">
                            {renderBidiText(ann.body)}
                          </p>
                          {(isUnread || safeCta) && (
                            <div className="bell-item-actions">
                              {safeCta && (
                                <button
                                  type="button"
                                  className="btn bell-action-btn"
                                  onClick={() => {
                                    void handleMarkAnnouncementRead(ann);
                                    handleNavigateAndClose(safeCta);
                                  }}
                                >
                                  <span>{ann.cta_label ?? 'فتح القسم'}</span>
                                </button>
                              )}
                              {isUnread && (
                                <button
                                  type="button"
                                  className="btn bell-read-btn"
                                  disabled={!isOnline}
                                  onClick={() => {
                                    void handleMarkAnnouncementRead(ann);
                                  }}
                                >
                                  <IconCheck size="sm" />
                                  <span>تحديد كمقروء</span>
                                </button>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}

                    {sortedNotifications.map((notif) => {
                      const isUnread = !notif.read_at;
                      const kindMeta = getKindMeta(notif.kind);
                      const safeCta =
                        notif.cta_href && isSafeInternalHref(notif.cta_href)
                          ? notif.cta_href
                          : null;
                      return (
                        <article
                          key={`notif-${notif.id}`}
                          className={`bell-item ${isUnread ? 'is-unread' : ''}`}
                          data-testid={`bell-notification-${notif.id}`}
                        >
                          <div className="bell-item-top">
                            <span
                              className={`bell-kind-badge ${
                                kindMeta.isSecurity ? 'is-security' : ''
                              }`}
                            >
                              {kindMeta.isSecurity && <IconShield size="sm" />}
                              <span>{kindMeta.label}</span>
                            </span>
                            <span className="panel-meta nums">
                              {formatBellTimestamp(notif.created_at)}
                            </span>
                          </div>
                          <div className="bell-item-title-row">
                            {isUnread && (
                              <span
                                className="bell-item-dot"
                                aria-label="غير مقروء"
                              />
                            )}
                            <h3 className="bell-item-title">
                              {renderBidiText(notif.title)}
                            </h3>
                          </div>
                          <p className="bell-item-body">
                            {renderBidiText(notif.body)}
                          </p>
                          {(isUnread || safeCta) && (
                            <div className="bell-item-actions">
                              {safeCta && (
                                <button
                                  type="button"
                                  className="btn bell-action-btn"
                                  onClick={() => {
                                    void handleMarkNotificationRead(notif);
                                    handleNavigateAndClose(safeCta);
                                  }}
                                >
                                  <span>فتح القسم</span>
                                </button>
                              )}
                              {isUnread && (
                                <button
                                  type="button"
                                  className="btn bell-read-btn"
                                  disabled={!isOnline}
                                  onClick={() => {
                                    void handleMarkNotificationRead(notif);
                                  }}
                                >
                                  <IconCheck size="sm" />
                                  <span>تحديد كمقروء</span>
                                </button>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div
                  className="bell-whats-new-pane"
                  role="tabpanel"
                  aria-label="ما الجديد"
                >
                  <div className="bell-version-bar">
                    <span className="panel-meta">الإصدار الحالي</span>
                    <div className="flex items-center gap-2">
                      <bdi dir="ltr" className="bell-version-pill nums">
                        v{currentVersion}
                      </bdi>
                      {serverAheadVersion && (
                        <span
                          className="panel-meta nums"
                          data-testid="bell-server-ahead-version"
                        >
                          (الخادم <bdi dir="ltr">v{serverAheadVersion}</bdi>)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="changelog-list">
                    {CHANGELOG_RELEASES.map((release) => {
                      const isExpanded = Boolean(
                        expandedReleases[release.version],
                      );
                      const summaryLines = release.summary
                        .split('\n')
                        .map((line) => line.trim())
                        .filter(Boolean);

                      return (
                        <article
                          key={release.version}
                          className="changelog-release-card"
                          data-testid={`changelog-release-${release.version}`}
                        >
                          <div className="changelog-release-head">
                            <div className="changelog-release-meta">
                              <bdi dir="ltr" className="bell-version-pill nums">
                                v{release.version}
                              </bdi>
                              <bdi dir="ltr" className="panel-meta nums">
                                {release.date}
                              </bdi>
                            </div>
                            <h3 className="changelog-release-title">
                              {renderBidiText(release.title)}
                            </h3>
                          </div>

                          <div className="changelog-summary">
                            {summaryLines.map((line, i) => (
                              <p key={i} className="changelog-summary-line">
                                {renderBidiText(line)}
                              </p>
                            ))}
                          </div>

                          <button
                            type="button"
                            className="btn changelog-details-toggle"
                            aria-expanded={isExpanded}
                            data-testid={`changelog-toggle-${release.version}`}
                            onClick={() =>
                              toggleReleaseExpanded(release.version)
                            }
                          >
                            <span>
                              {isExpanded
                                ? 'إخفاء التفاصيل الكاملة'
                                : 'عرض التفاصيل الكاملة'}
                            </span>
                            {isExpanded ? (
                              <IconChevronUp size="sm" />
                            ) : (
                              <IconChevronDown size="sm" />
                            )}
                          </button>

                          {isExpanded && (
                            <div
                              className="changelog-details"
                              data-testid={`changelog-details-${release.version}`}
                            >
                              {renderChangelogItems(
                                release.sections.new,
                                'جديد',
                              )}
                              {renderChangelogItems(
                                release.sections.improved,
                                'تحسينات',
                              )}
                              {renderChangelogItems(
                                release.sections.fixed,
                                'إصلاحات',
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </section>
    </>
  ) : null;

  return (
    <div className="bell-inbox-wrap" ref={wrapRef}>
      <Tooltip
        content="الإشعارات وما الجديد"
        description="تنبيهات الحساب، إعلانات الإدارة، وسجل تحديثات التطبيق"
      >
        <button
          ref={triggerRef}
          type="button"
          className="btn btn-icon bell-trigger-btn"
          data-testid="bell-inbox-trigger"
          aria-label={triggerLabel}
          aria-expanded={open}
          aria-controls="bell-inbox-panel"
          onClick={() => onOpenChange(!open)}
        >
          <IconBell />
          {hasAnyUnread && (
            <span
              className="bell-unread-dot"
              data-testid="bell-unread-dot"
              aria-hidden="true"
            />
          )}
        </button>
      </Tooltip>

      {isMobile && typeof document !== 'undefined'
        ? bellSheetContent && createPortal(bellSheetContent, document.body)
        : bellSheetContent}
    </div>
  );
}
