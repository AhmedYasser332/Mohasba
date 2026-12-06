'use client';

import React, { useRef } from 'react';
import { APP_VERSION, CHANGELOG_RELEASES } from '@/domain';
import { useMohasba } from '../store/mohasba-provider';
import { AppDialog } from './app-dialog';
import { renderBidiText } from './bell-inbox';
import { IconCheck, IconCross, IconSparkles } from './icons';
import { Tooltip } from './tooltip';

export interface WhatsNewModalProps {
  open: boolean;
  onClose: () => void;
  onOpenFullChangelog: () => void;
}

export function WhatsNewModal({
  open,
  onClose,
  onOpenFullChangelog,
}: WhatsNewModalProps) {
  const { appVersion, markChangelogSeen } = useMohasba();
  const doneBtnRef = useRef<HTMLButtonElement | null>(null);
  const release = CHANGELOG_RELEASES[0];
  if (!release) return null;

  const targetVersion = release.version || appVersion || APP_VERSION;

  const handleDismiss = () => {
    void markChangelogSeen(targetVersion);
    onClose();
  };

  const handleOpenFull = () => {
    void markChangelogSeen(targetVersion);
    onOpenFullChangelog();
  };

  return (
    <AppDialog
      open={open}
      onRequestClose={handleDismiss}
      initialFocusRef={doneBtnRef}
      className="app-dialog dialog-wide"
      aria-labelledby="whats-new-modal-title"
      data-testid="whats-new-modal"
    >
      <div className="dialog-head">
        <div className="whats-new-head-main">
          <h2
            className="dialog-title flex items-center gap-2"
            id="whats-new-modal-title"
          >
            <IconSparkles size="sm" />
            <span>ما الجديد في جدول المحاسبة</span>
          </h2>
          <bdi dir="ltr" className="bell-version-pill nums">
            v{targetVersion}
          </bdi>
        </div>
        <Tooltip
          content="إغلاق"
          description="إغلاق نافذة ما الجديد"
          shortcut="Esc"
        >
          <button
            type="button"
            className="btn btn-icon"
            aria-label="إغلاق"
            onClick={handleDismiss}
          >
            <IconCross size="sm" />
          </button>
        </Tooltip>
      </div>

      <div className="dialog-body dialog-body-scroll">
        <div className="whats-new-intro">
          <h3 className="whats-new-release-title">
            {renderBidiText(release.title)}
          </h3>
          <bdi dir="ltr" className="panel-meta nums">
            {release.date}
          </bdi>
        </div>

        <ul className="whats-new-highlights">
          {release.highlights.map((highlight, idx) => (
            <li key={idx} className="whats-new-highlight-item">
              <span className="whats-new-highlight-icon" aria-hidden="true">
                <IconCheck size="sm" />
              </span>
              <span>{renderBidiText(highlight)}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="dialog-foot whats-new-foot">
        <button
          type="button"
          className="btn"
          data-testid="whats-new-details-btn"
          onClick={handleOpenFull}
        >
          عرض التفاصيل الكاملة
        </button>
        <button
          ref={doneBtnRef}
          type="button"
          className="btn btn-live"
          data-testid="whats-new-done-btn"
          onClick={handleDismiss}
        >
          تمام
        </button>
      </div>
    </AppDialog>
  );
}
