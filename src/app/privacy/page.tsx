import Link from 'next/link';
import type { Metadata } from 'next';
import { PrivacyPolicyContent } from '@/client/components/legal/legal-content';

export const metadata: Metadata = {
  title: 'سياسة الخصوصية | جدول المحاسبة — Privacy Policy',
  description:
    'سياسة الخصوصية لتطبيق جدول المحاسبة اليومي والأسبوعي (Mohasba Tracker).',
};

export default function PrivacyPage() {
  return (
    <main className="workspace" style={{ maxWidth: 780, paddingBlock: 28 }}>
      <article className="panel">
        <div className="panel-header">
          <div>
            <h1 className="panel-title">سياسة الخصوصية</h1>
            <span className="panel-meta">
              آخر تحديث: <bdi dir="ltr">2026-12-13</bdi>
            </span>
          </div>
          <Link href="/" className="btn">
            العودة إلى التطبيق
          </Link>
        </div>
        <PrivacyPolicyContent />
      </article>
    </main>
  );
}
