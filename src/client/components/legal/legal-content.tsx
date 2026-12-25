import React from 'react';

export function PrivacyPolicyContent() {
  return (
    <div className="p-4 flex flex-col gap-4 text-sm leading-relaxed">
      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">1. البيانات التي نحفظها</h2>
        <p className="m-0">
          تطبيق «جدول المحاسبة» أداة شخصية مفتوحة المصدر لمتابعة العبادات والأوراد
          اليومية. نحفظ فقط البيانات اللازمة لعمل حسابك ومزامنة جدولك عبر أجهزتك:
          اسم المستخدم، الاسم الظاهر (اختياري)، معرّف وبريد Google (فقط إذا اخترت
          ربط حساب Google)، إعدادات مواقيت الصلاة والمنبهات، وسجل الأعمال اليومية
          والقضاء الخاص بك.
        </p>
      </section>

      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">2. الخصوصية وعدم التتبع</h2>
        <p className="m-0">
          لا نعرض إعلانات، ولا نبيع بياناتك، ولا نستخدم أدوات تتبع سلوكي خارجية.
          سجلّك التعبّدي خاص بك بالكامل ومعزول على مستوى قاعدة البيانات لكل
          مستخدم. فقط عندما تختار طوعاً إرسال بلاغ أو اقتراح من نافذة البلاغات
          داخل التطبيق، تُرسل رسالتك إلى مشرف الخادم للمتابعة (عبر Telegram)،
          وإذا أبقيت خيار النشر العام مفعّلاً يُفتح بها موضوع منقّح على GitHub
          Issues بعد حذف الأرقام والروابط وبدون أي اسم مستخدم أو سجل عبادات.
        </p>
      </section>

      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">3. التنبيهات والبيانات المحلية</h2>
        <p className="m-0">
          يخزّن التطبيق نسخة محلية على جهازك (IndexedDB) ليعمل بدون إنترنت. إذا
          فعّلت المنبهات أو تنبيهات الجهاز (Web Push)، نستخدم إعداداتك فقط
          لإرسال التذكيرات التي ضبطتها أنت بنفسك.
        </p>
      </section>

      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">4. حقك في التصدير والحذف</h2>
        <p className="m-0">
          يمكنك في أي وقت تنزيل نسخة احتياطية كاملة لبياناتك بصيغة JSON، أو حذف
          حسابك وجميع بياناتك نهائياً وبشكل ذاتي من صفحة «الإعدادات ← الحساب
          والأمان».
        </p>
      </section>

      <hr className="border-[var(--border-hairline)] my-2" />

      <section dir="ltr" className="flex flex-col gap-2 text-left">
        <h2 className="font-bold text-base m-0">Privacy Policy (English Summary)</h2>
        <p className="m-0">
          Mohasba Tracker is an open-source, privacy-first personal worship and
          habit accountability app. We store only the minimum data required to
          sync your account across devices: your username, optional display name,
          Google account identifier/email (only if you choose Google Sign-In),
          prayer/alarm configuration, and your personal daily logs.
        </p>
        <p className="m-0">
          We serve zero ads, use zero third-party ad trackers, and never sell
          user data. Google OAuth is used solely for authentication (`openid
          email profile`). Only when you voluntarily submit an in-app bug report
          or feature suggestion is that message sent to the server maintainer
          (via Telegram) and, unless you opt out in the form, opened as an
          automatically scrubbed public GitHub Issue without your identity or
          worship logs. You can export a full JSON backup or delete your account
          at any time from Settings → Account &amp; Security.
        </p>
      </section>
    </div>
  );
}

export function TermsOfServiceContent() {
  return (
    <div className="p-4 flex flex-col gap-4 text-sm leading-relaxed">
      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">1. طبيعة الخدمة</h2>
        <p className="m-0">
          «جدول المحاسبة» تطبيق مجاني مفتوح المصدر مخصّص للمحاسبة الشخصية اليومية
          والأسبوعية. يُقدّم التطبيق كما هو بحسن نية للمساعدة على الانتظام في
          العبادات والأوراد.
        </p>
      </section>

      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">
          2. مسؤولية الحساب والنسخ الاحتياطي
        </h2>
        <p className="m-0">
          أنت مسؤول عن حفظ كلمة المرور وأكواد الاسترداد الاحتياطية في مكان آمن.
          نوصي بتنزيل نسخة احتياطية JSON دورياً من صفحة الإعدادات للحفاظ على
          سجلاتك التاريخية.
        </p>
      </section>

      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">3. الاستخدام العادل</h2>
        <p className="m-0">
          يُمنع إساءة استخدام الخادم أو محاولة تجاوز حدود الأمان أو إرسال طلبات
          آلية مفرطة تؤثر على استقرار الخدمة لبقية المستخدمين.
        </p>
      </section>

      <section className="flex flex-col gap-1.5">
        <h2 className="font-bold text-base m-0">4. إنهاء الحساب</h2>
        <p className="m-0">
          يمكنك إيقاف استخدام التطبيق وحذف حسابك وجميع بياناتك نهائياً في أي وقت
          من «الإعدادات ← الحساب والأمان».
        </p>
      </section>

      <hr className="border-[var(--border-hairline)] my-2" />

      <section dir="ltr" className="flex flex-col gap-2 text-left">
        <h2 className="font-bold text-base m-0">
          Terms of Service (English Summary)
        </h2>
        <p className="m-0">
          Mohasba Tracker is provided as an open-source personal accountability
          tool &quot;as is&quot; without warranty. You are responsible for keeping
          your password and one-time recovery codes safe and maintaining periodic
          JSON exports of your personal data. Abusive automated traffic or
          attempts to compromise server security are prohibited. You may delete
          your account and all stored records at any time from Settings → Account
          &amp; Security.
        </p>
      </section>
    </div>
  );
}
