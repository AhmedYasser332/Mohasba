'use client';

import React, { useState } from 'react';
import { isNativeRuntime } from '../../runtime/platform';
import { AppDialog } from '../app-dialog';
import { PrivacyPolicyContent, TermsOfServiceContent } from './legal-content';

export type LegalDocKind = 'privacy' | 'terms';

interface LegalLinksProps {
  variant?: 'inline' | 'buttons';
}

export function LegalDocumentLinks({ variant = 'inline' }: LegalLinksProps) {
  const [openDoc, setOpenDoc] = useState<LegalDocKind | null>(null);
  const native = isNativeRuntime();

  const linkClass =
    variant === 'buttons'
      ? 'btn min-h-[44px]'
      : 'underline min-h-[32px] inline-flex items-center';

  return (
    <>
      <span className="inline-flex flex-wrap items-center gap-3">
        {native ? (
          <>
            <button
              type="button"
              className={
                variant === 'buttons'
                  ? 'btn min-h-[44px]'
                  : 'underline min-h-[32px] inline-flex items-center bg-transparent border-0 p-0 text-inherit cursor-pointer'
              }
              onClick={() => setOpenDoc('privacy')}
            >
              سياسة الخصوصية
            </button>
            <button
              type="button"
              className={
                variant === 'buttons'
                  ? 'btn min-h-[44px]'
                  : 'underline min-h-[32px] inline-flex items-center bg-transparent border-0 p-0 text-inherit cursor-pointer'
              }
              onClick={() => setOpenDoc('terms')}
            >
              شروط الاستخدام
            </button>
          </>
        ) : (
          <>
            <a href="/privacy" className={linkClass}>
              سياسة الخصوصية
            </a>
            <a href="/terms" className={linkClass}>
              شروط الاستخدام
            </a>
          </>
        )}
      </span>

      <AppDialog
        open={Boolean(openDoc)}
        onRequestClose={() => setOpenDoc(null)}
        canDismiss={true}
        className="app-dialog dialog-wide"
        aria-labelledby="legal-modal-title"
      >
        {openDoc && (
          <div>
            <div className="dialog-head">
              <div className="dialog-head-main">
                <h2 id="legal-modal-title" className="dialog-title">
                  {openDoc === 'privacy' ? 'سياسة الخصوصية' : 'شروط الاستخدام'}
                </h2>
                <span className="text-xs text-[var(--ink-secondary)]">
                  آخر تحديث: <bdi dir="ltr">2026-12-13</bdi>
                </span>
              </div>
              <button
                type="button"
                className="btn btn-sm min-h-[44px]"
                onClick={() => setOpenDoc(null)}
              >
                إغلاق
              </button>
            </div>
            <div className="dialog-body max-h-[70vh] overflow-y-auto">
              {openDoc === 'privacy' ? (
                <PrivacyPolicyContent />
              ) : (
                <TermsOfServiceContent />
              )}
            </div>
          </div>
        )}
      </AppDialog>
    </>
  );
}
