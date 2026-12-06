import Link from 'next/link';
import type { Metadata } from 'next';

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
            آخر تحديث: <bdi dir="ltr">2026-12-06</bdi>
          </span>
          </div>
          <Link href="/" className="btn">
            العودة إلى التطبيق
          </Link>
        </div>

        <div className="p-4 flex flex-col gap-4 text-sm leading-relaxed">
          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">1. البيانات التي نحفظها</h2>
            <p className="m-0">
              تطبيق «جدول المحاسبة» أداة شخصية مفتوحة المصدر لمتابعة العبادات
              والأوراد اليومية. نحفظ فقط البيانات اللازمة لعمل حسابك ومزامنة
              جدولك عبر أجهزتك: اسم المستخدم، الاسم الظاهر (اختياري)، معرّف وبريد
              Google (فقط إذا اخترت ربط حساب Google)، إعدادات مواقيت الصلاة،
              وسجل الأعمال اليومية والقضاء الخاص بك.
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">2. الخصوصية وعدم التتبع</h2>
            <p className="m-0">
              لا نعرض إعلانات، ولا نبيع أو نشارك بياناتك مع أي طرف ثالث، ولا
              نستخدم أدوات تتبع سلوكي خارجية. سجلّك التعبّدي خاص بك بالكامل ومعزول
              على مستوى قاعدة البيانات لكل مستخدم.
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">3. التنبيهات والبيانات المحلية</h2>
            <p className="m-0">
              يخزّن التطبيق نسخة محلية في متصفحك (IndexedDB) ليعمل بدون إنترنت.
              إذا فعّلت تنبيهات الجهاز (Web Push) أو ntfy، نستخدم اشتراك
              الإشعارات فقط لإرسال التذكيرات التي ضبطتها أنت بنفسك.
            </p>
          </section>

          <section className="flex flex-col gap-1.5">
            <h2 className="font-bold text-base m-0">4. حقك في التصدير والحذف</h2>
            <p className="m-0">
              يمكنك في أي وقت تنزيل نسخة احتياطية كاملة لبياناتك بصيغة JSON، أو
              حذف حسابك وجميع بياناتك نهائياً وبشكل ذاتي من صفحة «الإعدادات ←
              الحساب والأمان».
            </p>
          </section>

          <hr className="border-[var(--border-hairline)] my-2" />

          <section dir="ltr" className="flex flex-col gap-2 text-left">
            <h2 className="font-bold text-base m-0">Privacy Policy (English Summary)</h2>
            <p className="m-0">
              Mohasba Tracker is an open-source, privacy-first personal worship
              and habit accountability PWA. We store only the minimum data
              required to sync your account across devices: your username,
              optional display name, Google account identifier/email (only if you
              choose Google Sign-In), prayer/schedule configuration, and your
              personal daily logs.
            </p>
            <p className="m-0">
              We serve zero ads, use zero third-party ad trackers, and never sell
              or share user data. Google OAuth is used solely for authentication
              (`openid email profile`). You can export a full JSON backup or
              permanently delete your account and all associated data anytime
              from Settings → Account &amp; Security.
            </p>
          </section>
        </div>
      </article>
    </main>
  );
}
