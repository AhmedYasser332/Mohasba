export const APP_VERSION = '2.1.2' as const;

export interface ChangelogItem {
  area: string;
  text: string;
  ctaLabel?: string;
  ctaHref?: string;
}

export interface ChangelogRelease {
  version: string;
  date: string;
  kind: 'major' | 'minor' | 'patch';
  title: string;
  summary: string;
  highlights: string[];
  sections: {
    new: ChangelogItem[];
    improved: ChangelogItem[];
    fixed: ChangelogItem[];
  };
}

export const CHANGELOG_RELEASES: readonly ChangelogRelease[] = [
  {
    version: '2.1.2',
    date: '2026-12-05',
    kind: 'patch',
    title: 'تحصين شامل للأداء والمزامنة الأوفلاين والأمان والتشغيل',
    summary: [
      'أصبح فتح التطبيق بدون إنترنت فورياً من الذاكرة المحلية مع حماية أفضل للجلسات والمزامنة التلقائية دون تعليق.',
      'سرّعنا تحميل الشاشة الأولى عبر تقسيم الكود والأنماط وتخفيف استهلاك الذاكرة أثناء التصدير والاستيراد وقوائم القضاء.',
      'عزّزنا الأمان وقابلية التوسع في الخادم وقاعدة البيانات مع تأكيدات أمان إضافية في لوحة إدارة السيرفر.',
    ].join('\n'),
    highlights: [
      'فتح فوري للتطبيق بدون إنترنت مع حماية أخطاء الواجهة واستعادة تلقائية للاتصال',
      'معاينة وتأكيد قبل استيراد النسخ الاحتياطية مع تصدير متدفق خفيف الذاكرة',
      'تسريع تحميل الصفحة الأولى وتخفيف استهلاك البطارية في العداد والسحب والإفلات',
      'ترقية تشفير كلمات المرور وحماية التوسع في المزامنة والكرون وتأكيدات لوحة الإدارة',
    ],
    sections: {
      new: [
        {
          area: 'استيراد النسخ الاحتياطية',
          text: 'إضافة نافذة معاينة وتأكيد قبل استيراد أي ملف نسخة احتياطية JSON لعرض عدد الفترات والأعمال والسجلات قبل التطبيق.',
          ctaLabel: 'النسخ الاحتياطي',
          ctaHref: '/?view=settings&section=backup',
        },
        {
          area: 'تأكيدات لوحة الإدارة',
          text: 'إضافة نوافذ تأكيد واضحة قبل تجميد حساب أو طرد الجلسات أو حذف أكواد الدعوة أو الإعلانات، مع منع قفل التسجيل على Google قبل إعداده.',
        },
      ],
      improved: [
        {
          area: 'سرعة الفتح والأداء',
          text: 'تقسيم تحميل الشاشات الفرعية والإعدادات وتصدير JSON بالتدفق المستمر وتقسيم قوائم القضاء والفوائت إلى صفحات لتسريع الهاتف.',
        },
        {
          area: 'العمل أوفلاين والمزامنة',
          text: 'تشغيل فوري من التخزين المحلي عند انقطاع الشبكة مع عزل أخطاء المزامنة الفردية ومقاومة انحراف ساعة الجهاز واستعادة اتصال IndexedDB تلقائياً.',
        },
        {
          area: 'الأمان والاستقرار',
          text: 'ترقية PBKDF2 إلى 600,000 دورة، وتقوية حدود العناوين والشبكة وCSP/HSTS، وتقسيم مهام الكرون والصيانة الدورية لدعم مئات المستخدمين بسلاسة.',
        },
      ],
      fixed: [
        {
          area: 'القضاء والمنتصف الليلي',
          text: 'إصلاح تراجع «تأجيل الكل للقضاء» في وضع الأونلاين، وإصلاح استقرار التاريخ عند استخدام منتصف الليل كبداية لليوم، ودعم خطوط العرض القطبية في حساب المواقيت.',
        },
        {
          area: 'تنبيهات المتصفح',
          text: 'تحسين فتح الرابط الصحيح عند الضغط على إشعار المتصفح، وكشف تغيّر مفتاح VAPID وتجديد الاشتراك تلقائياً.',
        },
      ],
    },
  },
  {
    version: '2.1.1',
    date: '2026-12-04',
    kind: 'patch',
    title: 'تحسينات بصرية وراحة الاستخدام في الجدول الأسبوعي والإعدادات',
    summary: [
      'أصبح الجدول الأسبوعي أهدأ بصرياً مع نقطة بسيطة لتمييز أعمال «يوم اعتيادي» وإبراز أوضح لعمود اليوم الحالي.',
      'أضفنا خيارات التحكم في حجم الخط العام وخط الجدول الأسبوعي على هذا الجهاز، ومنعنا ظهور نافذة الشرح تلقائياً عند فتح تعديل الخلية.',
    ].join('\n'),
    highlights: [
      'خيار مستقل في الإعدادات لضبط حجم الخط العام وتكبير خط الجدول الأسبوعي',
      'تمييز أوضح لعمود اليوم الحالي في الجدول الأسبوعي وبطاقات الموبايل',
      'نقطة ملوّنة بسيطة لتمييز أعمال «يوم اعتيادي» بدل الشارة النصية',
      'إزالة نوافذ الشرح الزائدة عن أزرار الحالة داخل محرر الخلية',
    ],
    sections: {
      new: [
        {
          area: 'حجم الخط والقراءة',
          text: 'إضافة تحكم في حجم الخط العام للتطبيق (90%–130%) وتخصيص مستقل لحجم خط الجدول الأسبوعي (حتى 160%) محفوظين لكل جهاز لسهولة أخذ لقطة شاشة كاملة.',
          ctaLabel: 'فتح تفضيلات العرض',
          ctaHref: '/?view=settings&section=general',
        },
      ],
      improved: [
        {
          area: 'تمييز اليوم الحالي',
          text: 'تقوية إبراز عمود اليوم الحالي في الجدول الأسبوعي وبطاقات الموبايل في الوضعين الفاتح والداكن دون تداخل مع ألوان الحالات.',
        },
        {
          area: 'مؤشر يوم اعتيادي',
          text: 'استبدال شارة «اعتيادي» النصية بنقطة خضراء صغيرة بمحاذاة ثابتة بجانب عمود الفترة لتخفيف الزحام البصري.',
        },
      ],
      fixed: [
        {
          area: 'محرر الخلية',
          text: 'منع ظهور صندوق الشرح الأسود تلقائياً فوق الأزرار عند فتح نافذة تعديل العمل.',
        },
      ],
    },
  },
  {
    version: '2.1.0',
    date: '2026-12-04',
    kind: 'minor',
    title: 'الدخول بجوجل، إشعارات الجهاز المباشرة، وجرس التحديثات',
    summary: [
      'أصبح بإمكانك الدخول أو ربط حسابك بجوجل بخطوة واحدة مع اسم عرض مخصص بجانب اسم المستخدم.',
      'تصل تنبيهات الفترات والملخص الليلي الآن مباشرة إلى جهازك عبر إشعارات المتصفح دون إعدادات معقدة.',
      'أضفنا جرس التنبيهات وسجل التحديثات، مع حماية كاملة لتعديلاتك غير المتزامنة عند إعادة تعيين الجدول.',
    ].join('\n'),
    highlights: [
      'تسجيل الدخول وربط الحساب عبر جوجل مع دعم الاسم الظاهر',
      'إشعارات الجهاز المباشرة (Web Push) وعدّاد أيقونة التطبيق القابل للتخصيص',
      'جرس التحديثات الموحّد لمتابعة التنبيهات الأمنية وإعلانات السيرفر وما الجديد',
      'حفظ فوري لنسخة احتياطية قبل تحديث الجدول إذا كان لديك تعديلات معلّقة أوفلاين',
    ],
    sections: {
      new: [
        {
          area: 'الحساب والهوية',
          text: 'إضافة تسجيل الدخول بحساب جوجل، وربطه أو فكّه من إعدادات الحساب، وتعديل اسم العرض المستقل عن @username.',
          ctaLabel: 'إعدادات الحساب والأمان',
          ctaHref: '/?view=settings&section=account',
        },
        {
          area: 'إشعارات الجهاز',
          text: 'تفعيل إشعارات المتصفح المباشرة (Web Push) على الهاتف والكمبيوتر مع إدارة الأجهزة المتصلة وإرسال إشعار تجريبي.',
          ctaLabel: 'فتح إعدادات التنبيهات',
          ctaHref: '/?view=settings&section=ntfy',
        },
        {
          area: 'عدّاد الأيقونة',
          text: 'خيار جديد لاختيار ما يظهر على أيقونة التطبيق: المتبقي في الفترة الحالية، أو متبقي اليوم، أو القضاء المفتوح، أو إيقافه.',
          ctaLabel: 'ضبط عدّاد الأيقونة',
          ctaHref: '/?view=settings&section=general',
        },
        {
          area: 'جرس التحديثات',
          text: 'مركز إشعارات هادئ في الشريط العلوي يجمع تنبيهات الأمان، إعلانات الإدارة، وسجل ما الجديد في كل إصدار.',
        },
      ],
      improved: [
        {
          area: 'المزامنة الأوفلاين',
          text: 'حماية التعديلات المعلّقة عند استيراد نسخة أو إعادة ضبط الجدول عبر إتاحة تصدير النسخة المحلية قبل المزامنة.',
        },
        {
          area: 'إدارة الجلسات',
          text: 'إمكانية تسجيل الخروج من بقية الأجهزة بنقرة واحدة مع إبقاء جهازك الحالي متصلاً.',
          ctaLabel: 'إدارة الجلسات',
          ctaHref: '/?view=settings&section=account',
        },
        {
          area: 'تجربة التطبيق المثبّت',
          text: 'اختصارات سريعة من أيقونة التطبيق المثبّت للوصول مباشرة إلى «الآن» و«أعمال اليوم» و«القضاء».',
        },
      ],
      fixed: [
        {
          area: 'تعدّد المستخدمين على نفس الجهاز',
          text: 'منع وصول إشعارات الجهاز لحساب سابق بعد تسجيل الخروج أو إيقاف الإشعارات على المتصفح المشترك.',
        },
        {
          area: 'تعارض المزامنة بعد إعادة الضبط',
          text: 'معالجة اختلاف حقبة الجدول ذرياً على السيرفر حتى لا تضيع أي تعديلات سُجّلت أثناء انقطاع الاتصال.',
        },
      ],
    },
  },
  {
    version: '2.0.0',
    date: '2026-11-15',
    kind: 'major',
    title: 'الإصدار التأسيسي لجدول المحاسبة اليومي',
    summary: [
      'بداية جدول المحاسبة اليومي المبني على مواقيت الصلاة واليوم الشرعي الذي يبدأ من الفجر.',
      'تجربة سريعة لتسجيل أعمال الفترة الحالية على الجوال، مع جدول أسبوعي متكامل على سطح المكتب.',
      'مزامنة أوفلاين كاملة عبر IndexedDB، تتبّع القضاء، وتدرّج الأهداف الأسبوعية.',
    ].join('\n'),
    highlights: [
      'عرض «الآن» المخصّص للتسجيل السريع بعد الصلاة في ثوانٍ',
      'جدول الأسبوع الكامل مع اختصارات لوحة المفاتيح والتراجع والإعادة',
      'حساب مواقيت الصلاة المحلية واليوم الشرعي تلقائياً',
      'عمل كامل دون اتصال مع مزامنة ذرية وتصدير واستيراد JSON',
    ],
    sections: {
      new: [
        {
          area: 'المحاسبة اليومية',
          text: 'إطلاق عرض «الآن»، والجدول الأسبوعي، وسجل القضاء المفتوح، ولوحة التحليلات الأسبوعية.',
          ctaLabel: 'العودة إلى الآن',
          ctaHref: '/?view=now',
        },
        {
          area: 'المزامنة والخصوصية',
          text: 'تخزين محلي فوري مع مزامنة متعددة الأجهزة ونسخ احتياطي كامل للبيانات.',
          ctaLabel: 'النسخ الاحتياطي',
          ctaHref: '/?view=settings&section=backup',
        },
      ],
      improved: [],
      fixed: [],
    },
  },
];

function parseSemverParts(version: string): [number, number, number] {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0] ?? '';
  const rawParts = cleaned.split('.');
  const toPart = (index: number): number => {
    const raw = rawParts[index];
    if (!raw) {
      return 0;
    }
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  };
  return [toPart(0), toPart(1), toPart(2)];
}

/**
 * Compares two semantic version strings numerically.
 * Returns 1 if a > b, -1 if a < b, and 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) {
      return 1;
    }
    if (va < vb) {
      return -1;
    }
  }
  return 0;
}

export interface ShouldShowWhatsNewModalParams {
  lastSeenVersion: string | null;
  onboardingCompleted: boolean;
  tutorialCompletedAt: string | null;
  latestRelease?: ChangelogRelease;
}

/**
 * Determines whether the one-time What's New modal should be displayed.
 * Never opens during onboarding/tutorial or for patch releases.
 */
export function shouldShowWhatsNewModal(
  params: ShouldShowWhatsNewModalParams,
): boolean {
  if (!params.onboardingCompleted || !params.tutorialCompletedAt) {
    return false;
  }
  const release = params.latestRelease ?? CHANGELOG_RELEASES[0];
  if (!release || release.kind === 'patch') {
    return false;
  }
  if (!params.lastSeenVersion || params.lastSeenVersion.trim().length === 0) {
    return true;
  }
  return compareSemver(release.version, params.lastSeenVersion) > 0;
}

/**
 * Returns true if the user has not yet seen the latest changelog release.
 */
export function hasUnreadChangelog(lastSeenVersion: string | null): boolean {
  const latestVersion = CHANGELOG_RELEASES[0]?.version ?? APP_VERSION;
  if (!lastSeenVersion || lastSeenVersion.trim().length === 0) {
    return true;
  }
  return compareSemver(latestVersion, lastSeenVersion) > 0;
}
