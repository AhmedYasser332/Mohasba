'use client';

import React, { useRef } from 'react';
import { isSafeInternalHref, type AnnouncementItem } from '@/domain';
import { useMohasba } from '../store/mohasba-provider';
import { AppDialog } from './app-dialog';
import { renderBidiText } from './bell-inbox';
import { IconCross, IconMegaphone, IconX } from './icons';
import { Tooltip } from './tooltip';

export interface AnnouncementBannerProps {
  onNavigateHref: (href: string) => void;
}

export function AnnouncementBanner({
  onNavigateHref,
}: AnnouncementBannerProps) {
  const { bellAnnouncements, markBellRead } = useMohasba();

  const banners = bellAnnouncements.filter(
    (item) => item.display_mode === 'banner' && !item.dismissed_at,
  );

  if (banners.length === 0) return null;

  return (
    <div className="announcement-banner-stack">
      {banners.map((ann) => {
        const safeCta =
          ann.cta_href && isSafeInternalHref(ann.cta_href)
            ? ann.cta_href
            : null;
        return (
          <div
            key={ann.id}
            className="announcement-banner"
            data-testid={`announcement-banner-${ann.id}`}
            role="status"
          >
            <div className="announcement-banner-content">
              <span className="announcement-banner-badge">
                <IconMegaphone size="sm" />
                <span>إعلان</span>
              </span>
              <div className="announcement-banner-copy">
                <strong className="announcement-banner-title">
                  {renderBidiText(ann.title)}
                </strong>
                <span className="announcement-banner-body">
                  {renderBidiText(ann.body)}
                </span>
              </div>
            </div>
            <div className="announcement-banner-actions">
              {safeCta && (
                <button
                  type="button"
                  className="btn btn-live announcement-cta-btn"
                  onClick={() => {
                    void markBellRead({ dismiss_announcement_ids: [ann.id] });
                    onNavigateHref(safeCta);
                  }}
                >
                  <span>{ann.cta_label ?? 'فتح'}</span>
                </button>
              )}
              <Tooltip content="إغلاق الإعلان" description="إخفاء هذا الإعلان">
                <button
                  type="button"
                  className="btn btn-icon notice-dismiss-btn announcement-dismiss-btn"
                  aria-label="إغلاق الإعلان"
                  data-testid={`announcement-dismiss-${ann.id}`}
                  onClick={() => {
                    void markBellRead({ dismiss_announcement_ids: [ann.id] });
                  }}
                >
                  <IconX size="sm" />
                </button>
              </Tooltip>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export interface AnnouncementModalProps {
  open: boolean;
  announcement: AnnouncementItem | null;
  onNavigateHref: (href: string) => void;
  onDismiss: (id: string) => void;
}

export function AnnouncementModal({
  open,
  announcement,
  onNavigateHref,
  onDismiss,
}: AnnouncementModalProps) {
  const dismissBtnRef = useRef<HTMLButtonElement | null>(null);
  if (!announcement) return null;

  const safeCta =
    announcement.cta_href && isSafeInternalHref(announcement.cta_href)
      ? announcement.cta_href
      : null;

  const handleDismiss = () => {
    onDismiss(announcement.id);
  };

  return (
    <AppDialog
      open={open}
      onRequestClose={handleDismiss}
      initialFocusRef={dismissBtnRef}
      className="app-dialog"
      aria-labelledby="announcement-modal-title"
      data-testid="announcement-modal"
    >
      <div className="dialog-head">
        <h2
          className="dialog-title flex items-center gap-2"
          id="announcement-modal-title"
        >
          <IconMegaphone size="sm" />
          <span>{renderBidiText(announcement.title)}</span>
        </h2>
        <Tooltip
          content="إغلاق"
          description="إغلاق نافذة الإعلان"
          shortcut="Esc"
        >
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق الإعلان"
            onClick={handleDismiss}
          >
            <IconCross size="sm" />
          </button>
        </Tooltip>
      </div>

      <div className="dialog-body dialog-body-scroll">
        <p className="announcement-modal-body">
          {renderBidiText(announcement.body)}
        </p>
      </div>

      <div className="dialog-foot">
        {safeCta && (
          <button
            type="button"
            className="btn"
            data-testid="announcement-modal-cta"
            onClick={() => {
              onDismiss(announcement.id);
              onNavigateHref(safeCta);
            }}
          >
            <span>{announcement.cta_label ?? 'فتح القسم'}</span>
          </button>
        )}
        <button
          ref={dismissBtnRef}
          type="button"
          className="btn btn-live"
          data-testid="announcement-modal-dismiss"
          onClick={handleDismiss}
        >
          حسناً
        </button>
      </div>
    </AppDialog>
  );
}
