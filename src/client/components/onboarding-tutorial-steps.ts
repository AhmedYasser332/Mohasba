export type TutorialAppView =
  | 'now'
  | 'week'
  | 'qadaa'
  | 'analytics'
  | 'settings';

export interface TutorialStep {
  id: string;
  view: TutorialAppView | null;
  targets: readonly string[];
  title: string;
  description: string;
  actionHint?: string;
}

/**
 * Unified 9-step interactive guided tour ordered strictly top-to-bottom within
 * every view (zero upward jump inside «الآن»).
 */
export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    id: 'now-periods',
    view: 'now',
    targets: ['[data-tour="now-period-strip"]', '[data-tour="now-wrapup-pill"]'],
    title: 'شريط الأيام وفترات اليوم',
    description:
      'يبدأ يوم المحاسبة من الفجر ويعرض التاريخ الهجري والميلادي وفترات الصلوات الموقوتة مع المجموعات اليومية المرنة، وزر «عودة للآن» وتبويب «أعمال اليوم» لختام يومك قبل النوم.',
    actionHint: 'جرّب التنقل بين الفترات أو الأيام بحرية أثناء الجولة.',
  },
  {
    id: 'now-period-header',
    view: 'now',
    targets: ['[data-tour="now-period-header"]', 'main.workspace .panel .window-header'],
    title: 'بطاقة الفترة وتوقيت الصلاة',
    description:
      'تُظهر بداية ونهاية الفترة مع العدّ التنازلي المتبقي وأي إزاحة عن وقت الصلاة (مثل قبل الظهر بـ 10 دقائق لوقت النهي). ومن زر النقاط (⋮) يمكنك تعديل الفترة أو ضبط مواقيت الصلاة.',
    actionHint: 'يمكنك المرور على إزاحة الوقت أو فتح قائمة (⋮) للاستكشاف.',
  },
  {
    id: 'now-bulk-actions',
    view: 'now',
    targets: ['[data-tour="now-bulk-actions"]', 'main.workspace .panel'],
    title: 'التسجيل الجماعي بضغطة واحدة',
    description:
      'أعلى قائمة الأعمال تجد زر «تم المسجد» لتسجيل أعمال الصلاة الجماعية دفعة واحدة، وزر «تم الفترة بالكامل» لإنهاء ما تبقى في الفترة بثانية واحدة مع إمكانية التراجع الفوري.',
  },
  {
    id: 'now-logging',
    view: 'now',
    targets: ['[data-tour="now-logging"]', 'main.workspace .panel .action-list'],
    title: 'تسجيل الأعمال الفردية وتفاصيلها',
    description:
      'اضغط (✓) عند الإتمام أو (✕) عند الفوات، أو (%) لتسجيل نسبة جزئية للأعمال التي تقبل النسبة. ومن قائمة (⋮) لكل عمل تضيف ملاحظة، تعدّل الهدف، أو تعذر اليوم — حتى دون اتصال بالإنترنت.',
    actionHint: 'جرّب تسجيل عمل الآن، الجولة تفاعلية ولا تقفل الشاشة.',
  },
  {
    id: 'week-ledger',
    view: 'week',
    targets: [
      '[data-tour="week-toolbar"]',
      '[data-tour="week-normal-day-btn"]',
      '.week-toolbar',
    ],
    title: 'الجدول الأسبوعي عالي الكثافة',
    description:
      'استعرض أسبوعك كاملاً مع تمييز اليوم الحالي والأيام البيض (13–15 هجرياً). يمكنك التحديد المتعدد والنسخ واللصق والتنقل بالأسهم، واستخدام زر «يوم اعتيادي» لتسجيل أعمالك المعتادة بضغطة.',
    actionHint: 'جرّب الضغط على أي خلية أو التنقل بالأسهم داخل الجدول.',
  },
  {
    id: 'week-one-glance',
    view: 'week',
    targets: [
      '[data-tour="week-one-glance-btn"]',
      '[data-tour="week-toolbar"]',
    ],
    title: 'وضع «النظرة الواحدة» (One-Glance)',
    description:
      'اضغط هذا الزر لعرض الجدول الأسبوعي بالكامل في شاشة واحدة مركّزة ومنسّقة (وعلى سطح المكتب يفتحه الاختصار العام مباشرة بملء الشاشة).',
  },
  {
    id: 'qadaa',
    view: 'qadaa',
    targets: [
      'main.workspace > section.panel > .panel-header',
      'main.workspace > section.panel',
    ],
    title: 'القضاء والاستدراك',
    description:
      'الفترات الفائتة خلال آخر 48 ساعة تظهر في «الاستدراك» لتحديث حالتها، بينما يتجمع «القضاء المفتوح» للأعمال القابلة للقضاء لتسديدها دون المساس بسجل اليوم الأصلي.',
  },
  {
    id: 'analytics',
    view: 'analytics',
    targets: [
      'main.workspace .view-stack > section.panel:first-child',
      '[data-testid="analytics-weak-spots"]',
      'main.workspace > section.panel',
    ],
    title: 'الإحصائيات وتدرّج الأهداف',
    description:
      'تابع التزامك خلال 7 أو 30 يوماً، وراقب ثبات الصلوات الأساسية ونقاط الضعف واقتراحات رفع أو تخفيف الأهداف، دون احتساب الأيام المعذورة أو الفارغة ضدك.',
  },
  {
    id: 'settings',
    view: 'settings',
    targets: [
      '.settings-rail',
      '.settings-pane-header',
      'main.workspace .panel',
    ],
    title: 'الإعدادات والمواقيت والاختصارات',
    description:
      'من هنا تضبط المدينة وفوارق الأذان، وتخصص الفترات والأعمال والقوالب والنسخ الاحتياطي، وحجم الخط واختصارات لوحة المفاتيح وتحديثات التطبيق. ويمكنك إعادة هذه الجولة في أي وقت من «الإعدادات» أو نافذة (؟).',
  },
];
