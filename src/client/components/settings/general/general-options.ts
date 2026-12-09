import type {
  AppBadgeMode,
  DefaultHomeView,
  DefaultWeekMode,
  EnterKeyMode,
  KnownShortcutActionId,
} from '@/domain';
import type {
  CrosshairDisplayMode,
  CrosshairMotionMode,
} from '../../../utils/crosshair-prefs';

export const APP_FONT_PRESETS = [90, 100, 110, 120, 130] as const;
export const WEEK_FONT_PRESETS = [110, 125, 140, 155] as const;

export const HOME_VIEW_OPTIONS: ReadonlyArray<{
  value: DefaultHomeView;
  label: string;
  desc: string;
  shortcutId: KnownShortcutActionId;
}> = [
  {
    value: 'now',
    label: 'الآن',
    desc: 'يفتح على الفترة الحالية مباشرة للتسجيل السريع في أقل من 3 ثوانٍ.',
    shortcutId: 'nav_now',
  },
  {
    value: 'week',
    label: 'الجدول الأسبوعي',
    desc: 'يفتح مصفوفة الأسبوع كاملة لمتابعة جميع الفترات والأعمال.',
    shortcutId: 'nav_week',
  },
  {
    value: 'qadaa',
    label: 'القضاء',
    desc: 'يفتح مباشرة على قائمة الفوائت والاستدراك لتصفيتها.',
    shortcutId: 'nav_qadaa',
  },
  {
    value: 'analytics',
    label: 'التحليلات',
    desc: 'يفتح لوحة الالتزام ونقاط الضعف ومؤشرات القضاء.',
    shortcutId: 'nav_analytics',
  },
];

export const WEEK_MODE_OPTIONS: ReadonlyArray<{
  value: DefaultWeekMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'standard',
    label: 'العرض المريح',
    desc: 'جدول واسع مع مجموعات قابلة للطي ومساحة أوضح للنصوص.',
  },
  {
    value: 'one_glance',
    label: 'نظرة واحدة',
    desc: 'يقسّم الفترات والمجموعات في عمودين لرؤية الأسبوع كاملاً دون تمرير.',
  },
];

export const ENTER_KEY_MODE_OPTIONS: ReadonlyArray<{
  value: EnterKeyMode;
  label: string;
  desc: string;
  shortcut: readonly string[];
}> = [
  {
    value: 'editor',
    label: 'فتح محرر الخانة (الافتراضي)',
    desc: 'يفتح نافذة تعديل الحالة والنسبة المئوية والملاحظة للخانة المحددة.',
    shortcut: ['Enter'],
  },
  {
    value: 'move_down',
    label: 'الانتقال للصف التالي (مثل Excel)',
    desc: 'ينقل التركيز للعمل التالي عمودياً؛ ويمكنك الضغط على F2 لفتح المحرر.',
    shortcut: ['Enter', 'F2'],
  },
];

export const CROSSHAIR_MODE_OPTIONS: ReadonlyArray<{
  value: CrosshairDisplayMode;
  label: string;
  desc: string;
}> = [
  { value: 'both', label: 'الصف والعمود', desc: 'يُبرز صف العمل وعمود اليوم معاً.' },
  { value: 'row', label: 'الصف فقط', desc: 'يُبرز صف العمل الأفقي لتتبع أيامه.' },
  { value: 'col', label: 'العمود فقط', desc: 'يُبرز عمود اليوم الرأسي فقط.' },
  { value: 'off', label: 'إيقاف', desc: 'يعطّل التظليل بالكامل عند تحريك المؤشر.' },
];

export const CROSSHAIR_MOTION_OPTIONS: ReadonlyArray<{
  value: CrosshairMotionMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'instant',
    label: 'فوري (0ms)',
    desc: 'ينتقل التظليل فورياً مع المؤشر دون أي تأخير حركي.',
  },
  {
    value: 'smooth',
    label: 'انزلاق ناعم',
    desc: 'يتحرّك التظليل بانسيابية هادئة مع احترام تقليل الحركة في النظام.',
  },
];

export const APP_BADGE_MODE_OPTIONS: ReadonlyArray<{
  value: AppBadgeMode;
  label: string;
  desc: string;
}> = [
  {
    value: 'off',
    label: 'مغلق',
    desc: 'لا يعرض أي عدّاد رقمي على أيقونة التطبيق المثبت.',
  },
  {
    value: 'current_period',
    label: 'المتبقي في الفترة الحالية',
    desc: 'يعرض عدد الأعمال المتبقية غير المسجلة في الفترة النشطة الآن.',
  },
  {
    value: 'today_remaining',
    label: 'متبقي اليوم كله',
    desc: 'يعرض إجمالي الأعمال غير المسجلة المتبقية في يومك المحاسبي.',
  },
  {
    value: 'open_qadaa',
    label: 'القضاء المفتوح',
    desc: 'يعرض عدد بنود القضاء المفتوحة التي تنتظر التسديد.',
  },
];

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function subscribeDisplayMode(listener: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia('(display-mode: standalone)');
  mq.addEventListener('change', listener);
  window.addEventListener('appinstalled', listener);
  return () => {
    mq.removeEventListener('change', listener);
    window.removeEventListener('appinstalled', listener);
  };
}

export function getStandaloneSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone ===
        true,
  );
}

export function getIosSafariSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) && !/CriOS|FxiOS|OPiOS|EdgiOS/.test(ua);
}

export function subscribeNoop(): () => void {
  return () => {};
}
