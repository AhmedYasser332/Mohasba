import Link from 'next/link';
import type { Metadata } from 'next';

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
            آخر تحديث: <bdi dir="ltr">2026-12-06</bdi>
          </span>
          </div>
          <Link href="/" className="btn">
            العودة إلى التطبيق
          </Link>
        </div>

        <div className="p-4 flex flex-col gap-4 text-sm leading-relaxed">
          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">1. طبيعة الخدمة</h2>
            <p className="m-0">
              «جدول المحاسبة» تطبيق مجاني مفتوح المصدر مخصّص للمحاسبة الشخصية
              اليومية والأسبوعية. يُقدّم التطبيق كما هو بحسن نية للمساعدة على
              الانتظام في العبادات والأوراد.
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">2. مسؤولية الحساب والنسخ الاحتياطي</h2>
            <p className="m-0">
              أنت مسؤول عن حفظ كلمة المرور وأكواد الاسترداد الاحتياطية في مكان
              آمن. نوصي بتنزيل نسخة احتياطية JSON دورياً من صفحة الإعدادات
              للحفاظ على سجلاتك التاريخية.
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">3. الاستخدام العادل</h2>
            <p className="m-0">
              يُمنع إساءة استخدام الخادم أو محاولة تجاوز حدود الأمان أو إرسال
              طلبات آلية مفرطة تؤثر على استقرار الخدمة لبقية المستخدمين.
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">4. إنهاء الحساب</h2>
            <p className="m-0">
              يمكنك إيقاف استخدام التطبيق وحذف حسابك وجميع بياناتك نهائياً في أي
              وقت من «الإعدادات ← الحساب والأمان». راجع أيضاً{' '}
              <Link href="/privacy" className="underline">
                سياسة الخصوصية
              </Link>
              .
            </p>
          </section>

          <hr className="border-[var(--border-hairline)] my-2" />

          <section dir="ltr" className="flex flex-col gap-2 text-left">
            <h2 className="font-bold text-base m-0">Terms of Service (English Summary)</h2>
            <p className="m-0">
              Mohasba Tracker is provided as an open-source personal
              accountability tool &quot;as is&quot; without warranty. You are
              responsible for keeping your password and one-time recovery codes
              safe and maintaining periodic JSON exports of your personal data.
              Abusive automated traffic or attempts to compromise server security
              are prohibited. You may delete your account and all stored records
              at any time from Settings → Account &amp; Security.
            </p>
          </section>
        </div>
      </article>
    </main>
  );
}
