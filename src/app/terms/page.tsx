import Link from 'next/link';
import type { Metadata } from 'next';
import { TermsOfServiceContent } from '@/client/components/legal/legal-content';

export const metadata: Metadata = {
  title: 'شروط الاستخدام | جدول المحاسبة — Terms of Service',
  description:
    'شروط الاستخدام لتطبيق جدول المحاسبة اليومي والأسبوعي (Mohasba Tracker).',
};

export default function TermsPage() {
  return (
    <main className="workspace" style={{ maxWidth: 780, paddingBlock: 28 }}>
      <article className="panel">
        <div className="panel-header">
          <div>
            <h1 className="panel-title">شروط الاستخدام</h1>
            <span className="panel-meta">
              آخر تحديث: <bdi dir="ltr">2026-12-13</bdi>
            </span>
          </div>
          <Link href="/" className="btn">
            العودة إلى التطبيق
          </Link>
        </div>
        <TermsOfServiceContent />
      </article>
    </main>
  );
}
