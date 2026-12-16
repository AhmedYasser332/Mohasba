import type { SettingsSectionKey } from './settings-nav-config';

export interface SettingSearchEntry {
  id: string;
  targetSelector?: string;
  sectionKey: SettingsSectionKey;
  drawerId?: string;
  title: string;
  description: string;
  breadcrumb: string;
  keywords: string;
  desktopOnly?: boolean;
  desktopRuntimeOnly?: boolean;
  androidRuntimeOnly?: boolean;
  webOnly?: boolean;
  ownerOnly?: boolean;
}

export interface SearchSettingsOptions {
  isOwner: boolean;
  isDesktopSurface: boolean;
  isAndroidSurface?: boolean;
  isNative: boolean;
  hideDesktopOnlyControls: boolean;
  limit?: number;
}

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;

/**
 * Normalizes Arabic orthographic variants (alef forms, ta marbuta, alif maqsura,
 * hamza seats, tashkeel, tatweel) and Latin case for forgiving setting search.
 */
export function normalizeArabicSearch(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ');
}

export const SETTINGS_SEARCH_INDEX: readonly SettingSearchEntry[] = [
  // ── General (Essentials) ────────────────────────────────────────────────
  {
    id: 'pref-default-home-view',
    sectionKey: 'general',
    title: 'الشاشة الافتراضية عند الفتح',
    description: 'اختيار التبويب الذي يفتح به التطبيق تلقائياً (الآن، الجدول، القضاء، التحليلات).',
    breadcrumb: 'التفضيلات والعرض',
    keywords: 'الشاشة الافتراضية الصفحة الرئيسية home view الآن الجدول الأسبوعي القضاء التحليلات',
  },
  {
    id: 'pref-default-week-mode',
    sectionKey: 'general',
    title: 'الوضع الافتراضي للجدول الأسبوعي',
    description: 'التبديل بين العرض القياسي أو وضع «نظرة واحدة» المضغوط على سطح المكتب.',
    breadcrumb: 'التفضيلات والعرض',
    keywords: 'الوضع الافتراضي الجدول الأسبوعي نظرة واحدة glance standard سكرين شوت',
    desktopOnly: true,
  },
  {
    id: 'pref-show-hijri-date',
    sectionKey: 'general',
    title: 'إظهار التاريخ الهجري',
    description: 'عرض التاريخ الهجري بجانب الميلادي في الرأس والجدول الأسبوعي.',
    breadcrumb: 'التفضيلات والعرض',
    keywords: 'التاريخ الهجري هجري تقويم hijri date',
  },
  {
    id: 'pref-show-catchup-banner',
    sectionKey: 'general',
    title: 'إظهار شريط استدراك آخر ٤٨ ساعة',
    description: 'تنبيه للأعمال غير المسجلة من اليوم السابق لتسجيلها أو ترحيلها للقضاء.',
    breadcrumb: 'التفضيلات والعرض',
    keywords: 'شريط الاستدراك استدراك 48 ساعة catchup فائتة',
  },
  {
    id: 'pref-app-font-scale',
    sectionKey: 'general',
    title: 'حجم خط التطبيق العام',
    description: 'تكبير أو تصغير حجم الخط والنصوص على هذا الجهاز (85% إلى 130%).',
    breadcrumb: 'التفضيلات والعرض',
    keywords: 'حجم الخط خط التطبيق تكبير تصغير قراءة font scale zoom',
  },
  {
    id: 'pref-celebration-sound',
    sectionKey: 'general',
    title: 'المؤثرات والصوت الطبيعي عند الإنجاز',
    description: 'التحكم في الوميض الهادئ وصوت قطرة الماء الطبيعي عند إتمام فترة.',
    breadcrumb: 'التفضيلات والعرض',
    keywords: 'مؤثرات احتفال صوت طبيعي قطرة ماء اهتزاز celebration sound haptic',
  },
  {
    id: 'pref-pwa-install',
    sectionKey: 'general',
    title: 'تثبيت التطبيق على الجهاز (PWA)',
    description: 'تثبيت جدول المحاسبة على الشاشة الرئيسية للعمل السريع دون إنترنت.',
    breadcrumb: 'التفضيلات والعرض',
    keywords: 'تثبيت تطبيق pwa شاشة رئيسية اوفلاين offline install',
    webOnly: true,
  },

  // ── General (Advanced Drawer) ───────────────────────────────────────────
  {
    id: 'pref-exclude-percentage-from-bulk-done',
    sectionKey: 'general',
    drawerId: 'general-advanced',
    title: 'استبعاد الأعمال ذات النسبة (%) من «تم الفترة بالكامل»',
    description: 'عند التفعيل، يتخطى زر تم الفترة بالكامل الأعمال التي تدعم النسبة المئوية.',
    breadcrumb: 'التفضيلات والعرض › إعدادات متقدمة',
    keywords: 'نسبة مئوية % استبعاد تم الفترة بالكامل bulk done percentage',
  },
  {
    id: 'pref-exclude-multi-bound-from-bulk-done',
    sectionKey: 'general',
    drawerId: 'general-advanced',
    title: 'استبعاد الأعمال متعددة الفترات من «تم الفترة بالكامل»',
    description: 'عدم إتمام الأعمال المرتبطة بعدة فترات تلقائياً إلا في فترتها الأخيرة.',
    breadcrumb: 'التفضيلات والعرض › إعدادات متقدمة',
    keywords: 'متعددة الفترات استبعاد تم الفترة بالكامل multi bound bulk done',
  },
  {
    id: 'pref-show-normal-day-badge',
    sectionKey: 'general',
    drawerId: 'general-advanced',
    title: 'إظهار زر «اليوم العادي» في الرأس',
    description: 'عرض أو إخفاء زر تسجيل قالب اليوم العادي السريع من الشريط العلوي.',
    breadcrumb: 'التفضيلات والعرض › إعدادات متقدمة',
    keywords: 'اليوم العادي normal day badge preset شريط علوي',
  },
  {
    id: 'pref-app-badge-mode',
    sectionKey: 'general',
    drawerId: 'general-advanced',
    title: 'شارة العدد على أيقونة التطبيق',
    description: 'تحديد ما يعرضه رقم الشارة على الأيقونة (الفترة الحالية، اليوم، أو إيقاف).',
    breadcrumb: 'التفضيلات والعرض › إعدادات متقدمة',
    keywords: 'شارة أيقونة التطبيق عدد المتبقي app badge icon counter',
  },
  {
    id: 'pref-enter-key-mode',
    sectionKey: 'general',
    drawerId: 'general-advanced',
    title: 'سلوك مفتاح Enter داخل الجدول الأسبوعي',
    description: 'الاختيار بين فتح محرر الخلية أو التبديل السريع لحالة «تم».',
    breadcrumb: 'التفضيلات والعرض › إعدادات متقدمة',
    keywords: 'مفتاح enter ادخال جدول اسبوعي محرر تبديل سريع',
    desktopOnly: true,
  },
  {
    id: 'pref-week-font-scale',
    sectionKey: 'general',
    drawerId: 'general-advanced',
    title: 'تخصيص حجم خط الجدول الأسبوعي',
    description: 'حجم خط مستقل للجدول الأسبوعي دون التأثير على بقية الشاشات.',
    breadcrumb: 'التفضيلات والعرض › إعدادات متقدمة',
    keywords: 'حجم خط الجدول الأسبوعي week font scale تكبير تصغير',
    desktopOnly: true,
  },
  {
    id: 'pref-crosshair',
    sectionKey: 'general',
    drawerId: 'general-advanced',
    title: 'تظليل الصف والعمود (Crosshair)',
    description: 'تظليل خفيف للصف والعمود تحت مؤشر الفأرة داخل الجدول الأسبوعي.',
    breadcrumb: 'التفضيلات والعرض › إعدادات متقدمة',
    keywords: 'تظليل صف عمود ماوس مؤشر الفأرة crosshair hover highlight',
    desktopOnly: true,
  },

  // ── Actions & Periods ───────────────────────────────────────────────────
  {
    id: 'actions-manage',
    sectionKey: 'actions',
    targetSelector: '[data-testid="settings-actions-section"]',
    title: 'إدارة الأعمال اليومية وتطوير الأهداف',
    description: 'إضافة وتعديل الأعمال، تفعيل القضاء والنسبة المئوية، وتحديث الهدف بأثر غير رجعي.',
    breadcrumb: 'الأعمال والأهداف',
    keywords: 'اعمال اهداف تطوير هدف قضاء نسبة مئوية مسجد ارشفة حذف سحب ترتيب actions targets',
  },
  {
    id: 'periods-manage',
    sectionKey: 'periods',
    targetSelector: '[data-testid="settings-periods-section"]',
    title: 'إدارة الفترات الموقوتة والمجموعات اليومية',
    description: 'تعديل مواقيت بداية ونهاية الفترات، إعادة الترتيب، أو الأرشفة.',
    breadcrumb: 'الفترات والمجموعات',
    keywords: 'فترات مجموعات صلاة فجر ظهر عصر مغرب عشاء ضحى قيام ترتيب ارشفة periods groups',
  },

  // ── Rollover & Prayer Location (Essentials) ─────────────────────────────
  {
    id: 'rollover-mode',
    sectionKey: 'rollover',
    title: 'بداية اليوم المحاسبي (الفجر / منتصف الليل)',
    description: 'اختيار موعد انقلاب اليوم المحاسبي بين أذان الفجر أو الساعة 12:00 ليلاً.',
    breadcrumb: 'المواقيت واليوم المحاسبي',
    keywords: 'بداية اليوم المحاسبي ترحيل rollover فجر منتصف الليل midnight fajr',
  },
  {
    id: 'rollover-city',
    sectionKey: 'rollover',
    title: 'المدينة والموقع الجغرافي للمواقيت',
    description: 'اختيار مدينتك أو تحديد موقعك تلقائياً لحساب مواقيت الصلاة بدقة.',
    breadcrumb: 'المواقيت واليوم المحاسبي',
    keywords: 'المدينة الموقع الجغرافي مواقيت الصلاة gps city location',
  },
  {
    id: 'rollover-week-start',
    sectionKey: 'rollover',
    title: 'أول يوم في الأسبوع',
    description: 'تحديد يوم بداية الجدول الأسبوعي (السبت، الأحد، أو الإثنين).',
    breadcrumb: 'المواقيت واليوم المحاسبي',
    keywords: 'اول يوم في الاسبوع بداية الاسبوع سبت احد اثنين week start day',
  },

  // ── Rollover & Prayer Location (Advanced Drawer) ────────────────────────
  {
    id: 'rollover-calc-method',
    sectionKey: 'rollover',
    drawerId: 'rollover-advanced',
    title: 'طريقة حساب المواقيت والمذهب الفقهي للعصر',
    description: 'اختيار الهيئة الحسابية (المصرية، أم القرى، رابطة العالم...) ومذهب العصر.',
    breadcrumb: 'المواقيت واليوم المحاسبي › ضبط دقيق للمواقيت',
    keywords: 'طريقة الحساب مذهب العصر شافعي حنفي ام القرى المصرية calc method asr madhhab',
  },
  {
    id: 'rollover-coords-tz',
    sectionKey: 'rollover',
    drawerId: 'rollover-advanced',
    title: 'الإحداثيات اليدوية والمنطقة الزمنية (IANA)',
    description: 'تعديل خط العرض وخط الطول والمنطقة الزمنية يدوياً عند الحاجة.',
    breadcrumb: 'المواقيت واليوم المحاسبي › ضبط دقيق للمواقيت',
    keywords: 'احداثيات خط العرض خط الطول منطقة زمنية latitude longitude timezone iana',
  },
  {
    id: 'rollover-prayer-offsets',
    sectionKey: 'rollover',
    drawerId: 'rollover-advanced',
    title: 'إزاحة دقائق الأذان لكل صلاة',
    description: 'تقديم أو تأخير وقت كل صلاة بالدقائق لتطابق مسجدك المحلي.',
    breadcrumb: 'المواقيت واليوم المحاسبي › ضبط دقيق للمواقيت',
    keywords: 'ازاحة دقائق اذان فجر شروق ظهر عصر مغرب عشاء prayer offsets تعديل وقت',
  },

  // ── Alarms & Quiet Hours ────────────────────────────────────────────────
  {
    id: 'alarms-rules-list',
    sectionKey: 'alarms',
    title: 'المنبهات والتذكيرات المخصصة',
    description: 'إنشاء وتعديل منبهات مرتبطة بالفترات أو بأوقات ثابتة وبأصوات طبيعية.',
    breadcrumb: 'المنبهات وأوقات الهدوء',
    keywords: 'منبه منبهات تذكير صوت طبيعي غفوة snooze alarm rules',
  },
  {
    id: 'alarms-prayer-quiet-toggle',
    sectionKey: 'alarms',
    title: 'أوقات هدوء الصلوات التلقائية',
    description: 'كتم أو تأجيل المنبهات تلقائياً أثناء وجودك في الصلاة.',
    breadcrumb: 'المنبهات وأوقات الهدوء',
    keywords: 'هدوء الصلوات كتم اثناء الصلاة مسجد prayer quiet',
  },
  {
    id: 'alarms-prayer-quiet-details',
    sectionKey: 'alarms',
    drawerId: 'alarms-prayer-quiet-details',
    title: 'تفاصيل مدة وسلوك هدوء كل صلاة',
    description: 'تخصيص مدة الهدوء (بالدقائق) وسلوك المنبه لكل من الصلوات الخمس.',
    breadcrumb: 'المنبهات وأوقات الهدوء › تخصيص كل صلاة',
    keywords: 'تخصيص هدوء الفجر الظهر العصر المغرب العشاء مدة الصلاة دقائق',
  },
  {
    id: 'alarms-custom-quiet',
    sectionKey: 'alarms',
    title: 'أوقات الهدوء المخصصة (النوم والمحاضرات)',
    description: 'إضافة نوافذ هدوء للنوم أو المحاضرات أو الاجتماعات المتكررة.',
    breadcrumb: 'المنبهات وأوقات الهدوء',
    keywords: 'نوم محاضرات اجتماعات اوقات هدوء مخصصة custom quiet windows sleep',
  },
  {
    id: 'alarms-preview',
    sectionKey: 'alarms',
    drawerId: 'alarms-preview',
    title: 'معاينة جدول المنبهات المحلي (7 / 14 يوماً)',
    description: 'عرض المواعيد القادمة المحسوبة محلياً والتحقق من عدم تعارضها مع أوقات الهدوء.',
    breadcrumb: 'المنبهات وأوقات الهدوء › معاينة الجدول',
    keywords: 'معاينة جدول المنبهات القادم 7 ايام 14 يوم schedule preview',
  },

  // ── Account & Security ──────────────────────────────────────────────────
  {
    id: 'account-display-name',
    sectionKey: 'account',
    title: 'الاسم الظاهر وهوية الحساب',
    description: 'تعديل اسمك الظاهر داخل التطبيق.',
    breadcrumb: 'الحساب والأمان',
    keywords: 'الاسم الظاهر هوية حساب بروفايل display name profile',
  },
  {
    id: 'account-google-link',
    sectionKey: 'account',
    title: 'ربط أو فك ربط حساب Google',
    description: 'تفعيل تسجيل الدخول السريع عبر Google أو إدارته.',
    breadcrumb: 'الحساب والأمان',
    keywords: 'google جوجل ربط فك تسجيل دخول oauth',
  },
  {
    id: 'account-password',
    sectionKey: 'account',
    title: 'تعيين أو تغيير كلمة المرور',
    description: 'تحديث كلمة مرور حسابك بأمان.',
    breadcrumb: 'الحساب والأمان',
    keywords: 'كلمة المرور باسورد تغيير password security',
  },
  {
    id: 'account-sessions',
    sectionKey: 'account',
    title: 'إدارة الجلسات وتسجيل الخروج',
    description: 'تسجيل الخروج من هذا الجهاز أو إبطال جميع الجلسات النشطة.',
    breadcrumb: 'الحساب والأمان',
    keywords: 'جلسات تسجيل خروج كل الاجهزة sessions logout',
  },
  {
    id: 'account-delete',
    sectionKey: 'account',
    drawerId: 'account-danger',
    title: 'حذف الحساب نهائياً',
    description: 'إزالة الحساب وجميع بياناته من السيرفر بشكل دائم لا يمكن التراجع عنه.',
    breadcrumb: 'الحساب والأمان › منطقة الخطر',
    keywords: 'حذف الحساب ازالة حساب منطقة الخطر delete account danger',
  },

  // ── Desktop App (Tauri) ─────────────────────────────────────────────────
  {
    id: 'desktop-tray-close',
    sectionKey: 'desktop',
    title: 'إخفاء النافذة لصينية النظام عند الإغلاق',
    description: 'إبقاء المنبهات والاختصارات تعمل في الخلفية عند إغلاق النافذة.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'صينية النظام tray اغلاق النافذة خلفية close to tray',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-autostart',
    sectionKey: 'desktop',
    title: 'التشغيل التلقائي مع بداية النظام',
    description: 'تشغيل جدول المحاسبة تلقائياً عند فتح الحاسوب.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'تشغيل تلقائي بداية النظام autostart startup windows',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-presence-toggle',
    sectionKey: 'desktop',
    title: 'كشف التواجد على الجهاز لمنع تكرار التنبيه',
    description: 'التعرف على وجودك أمام الحاسوب وتقليل إزعاج التنبيهات المكررة.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'كشف التواجد نشاط حضور presence active desktop',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-audio-volume',
    sectionKey: 'desktop',
    title: 'مستوى صوت المنبه المحلي واختبار الصوت',
    description: 'ضبط شدة صوت المنبه على الحاسوب وتجربة الأصوات الطبيعية.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'مستوى الصوت audio volume اختبار صوت منبه محلي',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-hotkeys',
    sectionKey: 'desktop',
    title: 'الاختصارات العالمية لسطح المكتب',
    description: 'تخصيص اختصارات الفتح السريع من أي نافذة على الحاسوب.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'اختصارات عالمية global hotkeys ctrl alt فتح سريع',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-quick-timer',
    sectionKey: 'desktop',
    title: 'منبّه سريع مؤقت',
    description: 'إطلاق منبّه لمرة واحدة بعد عدد دقائق محدد.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'منبه سريع مؤقت دقائق timer quick alarm',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-compact-aot',
    sectionKey: 'desktop',
    title: 'تثبيت نافذة «الآن» المصغّرة فوق النوافذ (Always on Top)',
    description: 'إبقاء نافذة «الآن» العائمة ظاهرة فوق التطبيقات الأخرى أثناء التسجيل السريع.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'عائمة مصغرة فوق النوافذ compact always on top overlay pin',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-compact-blur',
    sectionKey: 'desktop',
    title: 'إخفاء النافذة المصغّرة تلقائياً عند الضغط خارجها',
    description: 'إخفاء نافذة «الآن» العائمة إلى صينية النظام تلقائياً عند فقدان التركيز.',
    breadcrumb: 'تطبيق سطح المكتب',
    keywords: 'اخفاء تلقائي نافذة مصغرة عائمة blur focus compact hide',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-zoom',
    sectionKey: 'desktop',
    drawerId: 'desktop-advanced',
    title: 'مستوى التكبير (Zoom) في تطبيق سطح المكتب',
    description: 'تعديل حجم واجهة تطبيق سطح المكتب (70% إلى 175%) أو عبر Ctrl + / - / 0.',
    breadcrumb: 'تطبيق سطح المكتب › إعدادات متقدمة',
    keywords: 'تكبير تصغير حجم العرض zoom ctrl plus minus reset',
    desktopRuntimeOnly: true,
  },
  {
    id: 'desktop-advanced',
    sectionKey: 'desktop',
    drawerId: 'desktop-advanced',
    title: 'خيارات متقدمة لسطح المكتب (الخمول، التلاشي، الصوت المخصص، التحديثات)',
    description: 'بدء التشغيل مخفياً، إخفاء بـ Esc، عتبة الخمول، الصوت المخصص، والتحديث التلقائي.',
    breadcrumb: 'تطبيق سطح المكتب › إعدادات متقدمة',
    keywords: 'بدء مخفي esc خمول idle تلاشي fade صوت مخصص custom audio تحديث تلقائي auto update',
    desktopRuntimeOnly: true,
  },

  // ── Android App (Capacitor) ─────────────────────────────────────────────
  {
    id: 'android-reliability',
    sectionKey: 'android',
    title: 'فحص موثوقية المنبهات وأذونات أندرويد',
    description: 'المنبهات الدقيقة، استثناء تحسين البطارية، الإشعارات، وإرشادات الشركة المصنّعة.',
    breadcrumb: 'تطبيق أندرويد',
    keywords: 'موثوقية المنبهات بطارية اذن منبهات دقيقة android exact alarm battery samsung xiaomi doze',
    androidRuntimeOnly: true,
  },
  {
    id: 'android-alarms',
    sectionKey: 'android',
    title: 'منبهات الهاتف والإيقاف التلقائي وتدرّج الصوت',
    description: 'مدة الإيقاف التلقائي، شدة الصوت، تدرّج الصوت الهادئ، الاهتزاز، والكتم المؤقت.',
    breadcrumb: 'تطبيق أندرويد',
    keywords: 'منبهات الهاتف ايقاف تلقائي تدرج الصوت شدة الصوت اهتزاز لمسي haptics كتم مؤقت',
    androidRuntimeOnly: true,
  },
  {
    id: 'android-desktop-delay',
    sectionKey: 'android',
    title: 'مهلة أولوية سطح المكتب للمنبهات المشتركة',
    description: 'انتظار الحاسوب قبل رنين الهاتف لمنع تداخل المنبهات بين الأجهزة.',
    breadcrumb: 'تطبيق أندرويد',
    keywords: 'اولوية سطح المكتب مهلة انتظار منبهات مشتركة synced dismiss desktop priority delay',
    androidRuntimeOnly: true,
  },
  {
    id: 'android-alarm-privacy',
    sectionKey: 'android',
    title: 'إخفاء تفاصيل الأعمال على شاشة القفل (حماية من الرياء)',
    description: 'عرض عنوان محايد على شاشة القفل دون كشف أسماء العبادات أو الفترات.',
    breadcrumb: 'تطبيق أندرويد',
    keywords: 'خصوصية شاشة القفل رياء اخفاء تفاصيل الاعمال lock screen privacy anti riyaa',
    androidRuntimeOnly: true,
  },
  {
    id: 'android-widgets',
    sectionKey: 'android',
    title: 'ويدجت الشاشة الرئيسية وخصوصية الويدجت',
    description: 'إعدادات خصوصية ويدجت التسجيل السريع (4×2) والويدجت المصغّر (2×2) والتحديث الفوري.',
    breadcrumb: 'تطبيق أندرويد',
    keywords: 'ويدجت شاشة رئيسية تسجيل سريع مصغر خصوصية widget glance 4x2 2x2',
    androidRuntimeOnly: true,
  },
  {
    id: 'android-updates',
    sectionKey: 'android',
    title: 'تحديثات تطبيق أندرويد (SHA-256)',
    description: 'فحص وتحميل إصدارات أندرويد الرسمية مع التحقق الأمني قبل التثبيت.',
    breadcrumb: 'تطبيق أندرويد',
    keywords: 'تحديثات تطبيق اندرويد اصدار apk github sha256 google play update',
    androidRuntimeOnly: true,
  },

  // ── Shortcuts ───────────────────────────────────────────────────────────
  {
    id: 'shortcuts-customize',
    sectionKey: 'shortcuts',
    targetSelector: '[data-testid="settings-shortcuts-section"]',
    title: 'تخصيص اختصارات لوحة المفاتيح',
    description: 'تعديل اختصارات التنقل والأوامر العامة وكشف التعارضات.',
    breadcrumb: 'اختصارات لوحة المفاتيح',
    keywords: 'اختصارات لوحة المفاتيح كيبورد keyboard shortcuts ctrl alt shift',
    desktopOnly: true,
  },

  // ── Backup, Diagnostics & Danger ────────────────────────────────────────
  {
    id: 'backup-export',
    sectionKey: 'backup',
    title: 'تصدير نسخة احتياطية (JSON)',
    description: 'تنزيل نسخة كاملة أو نسخة طوارئ من بياناتك وأعمالك وسجلاتك.',
    breadcrumb: 'النسخ الاحتياطي والسجلات',
    keywords: 'نسخ احتياطي تصدير json تحميل backup export',
  },
  {
    id: 'backup-import',
    sectionKey: 'backup',
    title: 'استيراد نسخة احتياطية',
    description: 'استعادة بياناتك من ملف JSON مع خيار الدمج أو الاستبدال الكامل.',
    breadcrumb: 'النسخ الاحتياطي والسجلات',
    keywords: 'استيراد نسخة احتياطية استعادة restore import json',
  },
  {
    id: 'backup-templates',
    sectionKey: 'backup',
    drawerId: 'backup-diagnostics',
    title: 'دمج وترقية القوالب الجاهزة',
    description: 'إضافة فترات وأعمال من القوالب الجاهزة دون مسح سجلاتك السابقة.',
    breadcrumb: 'النسخ الاحتياطي والسجلات › قوالب وتشخيص',
    keywords: 'قوالب جاهزة ترقية دمج templates starter pack',
  },
  {
    id: 'backup-audit-logs',
    sectionKey: 'backup',
    drawerId: 'backup-diagnostics',
    title: 'سجل الأحداث والعمليات (Audit Log)',
    description: 'مراجعة سجل التعديلات والمزامنة الأخيرة على حسابك.',
    breadcrumb: 'النسخ الاحتياطي والسجلات › قوالب وتشخيص',
    keywords: 'سجل الاحداث العمليات audit logs history',
  },
  {
    id: 'backup-debug-report',
    sectionKey: 'backup',
    drawerId: 'backup-diagnostics',
    title: 'نسخ تقرير تشخيصي للدعم الفني',
    description: 'نسخ ملخص تقني خالٍ من البيانات الخاصة للمساعدة في حل الأعطال.',
    breadcrumb: 'النسخ الاحتياطي والسجلات › قوالب وتشخيص',
    keywords: 'تقرير تشخيصي دعم فني debug report مشكلة عطل',
  },
  {
    id: 'backup-workspace-reset',
    sectionKey: 'backup',
    drawerId: 'backup-danger',
    title: 'تصفير الجدول والعودة لمعالج البداية',
    description: 'حذف الفترات والأعمال والسجلات الحالية والبدء من جديد مع حفظ الإعدادات.',
    breadcrumb: 'النسخ الاحتياطي والسجلات › منطقة الخطر',
    keywords: 'تصفير الجدول اعادة تعيين معالج البداية reset workspace danger',
  },

  // ── Notifications (Web / Untouched ntfy-section.tsx via targetSelector) ─
  {
    id: 'ntfy-web-push',
    targetSelector: '[data-testid="web-push-section"]',
    sectionKey: 'ntfy',
    title: 'إشعارات الجهاز المباشرة (Web Push)',
    description: 'تفعيل واستلام التنبيهات مباشرة على المتصفح أو الجوال.',
    breadcrumb: 'التنبيهات',
    keywords: 'اشعارات الجهاز web push تنبيهات متصفح جوال',
    webOnly: true,
  },
  {
    id: 'ntfy-quiet-hours',
    targetSelector: '#ntfy-quiet-input',
    sectionKey: 'ntfy',
    title: 'ساعات الهدوء لإشعارات الويب',
    description: 'إيقاف إرسال إشعارات الخادم خلال ساعات النوم المحددة.',
    breadcrumb: 'التنبيهات',
    keywords: 'ساعات الهدوء كتم نوم اشعارات quiet hours ntfy',
    webOnly: true,
  },
  {
    id: 'ntfy-digest',
    targetSelector: '#ntfy-digest-input',
    sectionKey: 'ntfy',
    title: 'الملخص الليلي اليومي',
    description: 'تذكير مسائي لمراجعة المتبقي من أعمال اليوم.',
    breadcrumb: 'التنبيهات',
    keywords: 'الملخص الليلي تذكير مسائي digest ntfy',
    webOnly: true,
  },
  {
    id: 'ntfy-backup-nudge',
    targetSelector: '#ntfy-backup-nudge-input',
    sectionKey: 'ntfy',
    title: 'تذكير النسخ الاحتياطي الدوري',
    description: 'تذكير لطيف بأخذ نسخة احتياطية لبياناتك.',
    breadcrumb: 'التنبيهات',
    keywords: 'تذكير النسخ الاحتياطي backup reminder nudge',
    webOnly: true,
  },
  {
    id: 'ntfy-multi-bound-last-only',
    targetSelector: '[data-testid="pref-ntfy-multi-bound-last-only"]',
    sectionKey: 'ntfy',
    title: 'تنبيه الأعمال متعددة الفترات في الفترة الأخيرة فقط',
    description: 'منع تكرار تنبيه الأعمال المرتبطة بعدة فترات حتى آخر فترة لها.',
    breadcrumb: 'التنبيهات',
    keywords: 'متعددة الفترات الفترة الأخيرة فقط تنبيه multi bound last only ntfy',
    webOnly: true,
  },
  {
    id: 'ntfy-periods-schedule',
    targetSelector: '#ntfy-periods-group',
    sectionKey: 'ntfy',
    title: 'توقيت تنبيهات كل فترة',
    description: 'تفعيل أو تعطيل وتحديد توقيت إشعار كل فترة على حدة.',
    breadcrumb: 'التنبيهات',
    keywords: 'توقيت تنبيهات الفترات قبل النهاية بعد البداية period reminders',
    webOnly: true,
  },
  {
    id: 'ntfy-channel-setup',
    targetSelector: '#ntfy-channel-group',
    sectionKey: 'ntfy',
    title: 'إعداد قناة ntfy البديلة (متقدم)',
    description: 'ربط رابط قناة ntfy ورمز الوصول كبديل لإشعارات المتصفح.',
    breadcrumb: 'التنبيهات',
    keywords: 'قناة ntfy رابط توكن بديلة channel topic url token',
    webOnly: true,
  },

  // ── Owner Panel ─────────────────────────────────────────────────────────
  {
    id: 'owner-panel',
    sectionKey: 'owner',
    targetSelector: '[data-testid="settings-owner-section"]',
    title: 'إدارة السيرفر والدعوات والحسابات',
    description: 'صحة الخدمة، أكواد الدعوة، إدارة الأعضاء، وإعلانات الجرس.',
    breadcrumb: 'إدارة السيرفر',
    keywords: 'ادارة السيرفر مالك دعوات اعضاء اعلانات owner server invites',
    ownerOnly: true,
  },
];

export function filterVisibleSearchEntries(
  entries: readonly SettingSearchEntry[],
  options: SearchSettingsOptions,
): SettingSearchEntry[] {
  return entries.filter((entry) => {
    if (entry.ownerOnly && !options.isOwner) return false;
    if (entry.desktopRuntimeOnly && !options.isDesktopSurface) return false;
    if (entry.androidRuntimeOnly && !options.isAndroidSurface) return false;
    if (entry.webOnly && options.isNative) return false;
    if (entry.desktopOnly && options.hideDesktopOnlyControls) return false;
    return true;
  });
}

function scoreEntry(entry: SettingSearchEntry, normQuery: string, tokens: string[]): number {
  const normTitle = normalizeArabicSearch(entry.title);
  const normDesc = normalizeArabicSearch(entry.description);
  const normBread = normalizeArabicSearch(entry.breadcrumb);
  const normKeywords = normalizeArabicSearch(entry.keywords);
  const haystack = `${normTitle} ${normKeywords} ${normBread} ${normDesc}`;

  for (const token of tokens) {
    if (!haystack.includes(token)) return 0;
  }

  if (normTitle === normQuery) return 100;
  if (normTitle.startsWith(normQuery)) return 85;
  if (normTitle.includes(normQuery)) return 70;
  if (normKeywords.includes(normQuery)) return 55;
  if (normBread.includes(normQuery)) return 40;
  if (normDesc.includes(normQuery)) return 30;
  // All individual tokens matched across fields
  let score = 20;
  for (const token of tokens) {
    if (normTitle.includes(token)) score += 6;
    else if (normKeywords.includes(token)) score += 3;
  }
  return score;
}

export function searchSettingsIndex(
  query: string,
  options: SearchSettingsOptions,
): SettingSearchEntry[] {
  const normQuery = normalizeArabicSearch(query);
  if (!normQuery) return [];
  const tokens = normQuery.split(' ').filter(Boolean);
  if (tokens.length === 0) return [];

  const visible = filterVisibleSearchEntries(SETTINGS_SEARCH_INDEX, options);
  const scored: Array<{ entry: SettingSearchEntry; score: number }> = [];

  for (const entry of visible) {
    const score = scoreEntry(entry, normQuery, tokens);
    if (score > 0) {
      scored.push({ entry, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const limit = options.limit ?? 10;
  return scored.slice(0, limit).map((s) => s.entry);
}
