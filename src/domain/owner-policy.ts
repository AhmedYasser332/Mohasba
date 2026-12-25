import { z } from 'zod';

export interface OwnerRuntimeLimits {
  signup_web_ip_max: number;
  signup_web_global_max: number;
  signup_native_ip_max: number;
  signup_native_global_max: number;
  feedback_enabled: boolean;
  feedback_github_auto_publish: boolean;
  feedback_user_hourly_max: number;
  feedback_user_daily_max: number;
  feedback_global_hourly_max: number;
  feedback_github_daily_max: number;
  feedback_max_images: number;
  feedback_github_maturity_hours: number;
  fcm_hourly_soft_high_cap: number;
  fcm_hourly_hard_cap: number;
}

export interface OwnerRuntimeLimitOverrides {
  signup_web_ip_max: number | null;
  signup_web_global_max: number | null;
  signup_native_ip_max: number | null;
  signup_native_global_max: number | null;
  feedback_enabled: boolean;
  feedback_github_auto_publish: boolean;
  feedback_user_hourly_max: number | null;
  feedback_user_daily_max: number | null;
  feedback_global_hourly_max: number | null;
  feedback_github_daily_max: number | null;
  feedback_max_images: number | null;
  feedback_github_maturity_hours: number | null;
  fcm_hourly_soft_high_cap: number | null;
  fcm_hourly_hard_cap: number | null;
}

export const DEFAULT_OWNER_RUNTIME_LIMITS: Readonly<OwnerRuntimeLimits> = {
  signup_web_ip_max: 15,
  signup_web_global_max: 300,
  signup_native_ip_max: 5,
  signup_native_global_max: 30,
  feedback_enabled: true,
  feedback_github_auto_publish: true,
  feedback_user_hourly_max: 3,
  feedback_user_daily_max: 5,
  feedback_global_hourly_max: 25,
  feedback_github_daily_max: 10,
  feedback_max_images: 3,
  feedback_github_maturity_hours: 24,
  fcm_hourly_soft_high_cap: 40,
  fcm_hourly_hard_cap: 100,
};

export const OWNER_RUNTIME_LIMIT_BOUNDS = {
  signup_web_ip_max: { min: 1, max: 500 },
  signup_web_global_max: { min: 1, max: 10_000 },
  signup_native_ip_max: { min: 1, max: 500 },
  signup_native_global_max: { min: 1, max: 10_000 },
  feedback_user_hourly_max: { min: 1, max: 50 },
  feedback_user_daily_max: { min: 1, max: 200 },
  feedback_global_hourly_max: { min: 1, max: 1_000 },
  feedback_github_daily_max: { min: 0, max: 200 },
  feedback_max_images: { min: 0, max: 5 },
  feedback_github_maturity_hours: { min: 0, max: 720 },
  fcm_hourly_soft_high_cap: { min: 1, max: 500 },
  fcm_hourly_hard_cap: { min: 1, max: 1_000 },
} as const;

const nullableBoundedInt = (min: number, max: number) =>
  z.number().int().min(min).max(max).nullable().optional();

export const OwnerRuntimeLimitsPatchSchema = z
  .object({
    signup_web_ip_max: nullableBoundedInt(1, 500),
    signup_web_global_max: nullableBoundedInt(1, 10_000),
    signup_native_ip_max: nullableBoundedInt(1, 500),
    signup_native_global_max: nullableBoundedInt(1, 10_000),
    feedback_enabled: z.boolean().optional(),
    feedback_github_auto_publish: z.boolean().optional(),
    feedback_user_hourly_max: nullableBoundedInt(1, 50),
    feedback_user_daily_max: nullableBoundedInt(1, 200),
    feedback_global_hourly_max: nullableBoundedInt(1, 1_000),
    feedback_github_daily_max: nullableBoundedInt(0, 200),
    feedback_max_images: nullableBoundedInt(0, 5),
    feedback_github_maturity_hours: nullableBoundedInt(0, 720),
    fcm_hourly_soft_high_cap: nullableBoundedInt(1, 500),
    fcm_hourly_hard_cap: nullableBoundedInt(1, 1_000),
  })
  .strict();

export type OwnerRuntimeLimitsPatch = z.infer<
  typeof OwnerRuntimeLimitsPatchSchema
>;

function clampInt(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.trunc(val)));
}

/**
 * Resolves effective runtime limits by applying DB overrides over env/built-in defaults,
 * and defensively clamping cross-field invariants (e.g. soft <= hard, ip <= global, hourly <= daily).
 */
export function resolveEffectiveRuntimeLimits(params: {
  overrides?: Partial<OwnerRuntimeLimitOverrides> | null;
  envDefaults?: Partial<OwnerRuntimeLimits>;
}): OwnerRuntimeLimits {
  const env = params.envDefaults ?? {};
  const ov = params.overrides ?? {};

  const pickInt = <K extends keyof typeof OWNER_RUNTIME_LIMIT_BOUNDS>(
    key: K,
  ): number => {
    const b = OWNER_RUNTIME_LIMIT_BOUNDS[key];
    const raw = ov[key] ?? env[key] ?? DEFAULT_OWNER_RUNTIME_LIMITS[key];
    return clampInt(Number(raw), b.min, b.max);
  };

  let signupWebIp = pickInt('signup_web_ip_max');
  const signupWebGlobal = pickInt('signup_web_global_max');
  if (signupWebIp > signupWebGlobal) signupWebIp = signupWebGlobal;

  let signupNativeIp = pickInt('signup_native_ip_max');
  const signupNativeGlobal = pickInt('signup_native_global_max');
  if (signupNativeIp > signupNativeGlobal) signupNativeIp = signupNativeGlobal;

  let feedbackUserHourly = pickInt('feedback_user_hourly_max');
  const feedbackUserDaily = pickInt('feedback_user_daily_max');
  if (feedbackUserHourly > feedbackUserDaily) {
    feedbackUserHourly = feedbackUserDaily;
  }

  let fcmSoftHigh = pickInt('fcm_hourly_soft_high_cap');
  const fcmHard = pickInt('fcm_hourly_hard_cap');
  if (fcmSoftHigh > fcmHard) fcmSoftHigh = fcmHard;

  return {
    signup_web_ip_max: signupWebIp,
    signup_web_global_max: signupWebGlobal,
    signup_native_ip_max: signupNativeIp,
    signup_native_global_max: signupNativeGlobal,
    feedback_enabled:
      ov.feedback_enabled ??
      env.feedback_enabled ??
      DEFAULT_OWNER_RUNTIME_LIMITS.feedback_enabled,
    feedback_github_auto_publish:
      ov.feedback_github_auto_publish ??
      env.feedback_github_auto_publish ??
      DEFAULT_OWNER_RUNTIME_LIMITS.feedback_github_auto_publish,
    feedback_user_hourly_max: feedbackUserHourly,
    feedback_user_daily_max: feedbackUserDaily,
    feedback_global_hourly_max: pickInt('feedback_global_hourly_max'),
    feedback_github_daily_max: pickInt('feedback_github_daily_max'),
    feedback_max_images: pickInt('feedback_max_images'),
    feedback_github_maturity_hours: pickInt('feedback_github_maturity_hours'),
    fcm_hourly_soft_high_cap: fcmSoftHigh,
    fcm_hourly_hard_cap: fcmHard,
  };
}

/**
 * Validates cross-field invariants on resolved effective limits BEFORE persisting an owner patch.
 * Returns an Arabic validation error message if invalid, or null if valid.
 */
export function validateCrossFieldRuntimeLimits(
  effective: OwnerRuntimeLimits,
): string | null {
  if (effective.signup_web_ip_max > effective.signup_web_global_max) {
    return 'حد تسجيل الويب لكل شبكة (IP) لا يمكن أن يتجاوز الحد العام للويب في الساعة.';
  }
  if (effective.signup_native_ip_max > effective.signup_native_global_max) {
    return 'حد تسجيل التطبيقات لكل شبكة (IP) لا يمكن أن يتجاوز الحد العام للتطبيقات في الساعة.';
  }
  if (effective.feedback_user_hourly_max > effective.feedback_user_daily_max) {
    return 'حد بلاغات المستخدم في الساعة لا يمكن أن يتجاوز الحد اليومي له.';
  }
  if (effective.fcm_hourly_soft_high_cap > effective.fcm_hourly_hard_cap) {
    return 'حد إشعارات FCM عالية الأولوية لا يمكن أن يتجاوز الحد الساعي الأقصى.';
  }
  return null;
}

/**
 * Plain-Arabic `ⓘ` tooltip explanations for every technical setting and health badge
 * in the Owner Panel (hover on Desktop, tap toggle on Mobile).
 */
export const OWNER_SETTING_HINTS_AR: Record<
  string,
  { title: string; description: string }
> = {
  registration_mode: {
    title: 'وضع التسجيل الجديد',
    description:
      'يتحكم في من يستطيع إنشاء حساب: «مفتوح للجميع» لأي زائر، «بكود دعوة فقط» لمن يملك كوداً، أو «مغلق» لإيقاف التسجيل مؤقتاً.',
  },
  allowed_auth_methods: {
    title: 'طرق التسجيل المسموحة',
    description:
      'يحدد هل يُسمح بإنشاء حسابات جديدة بكلمة مرور فقط، أو بحساب Google فقط، أو بكليهما معاً.',
  },
  max_users: {
    title: 'الحد الأقصى للمستخدمين',
    description:
      'سقف اختياري لإجمالي الحسابات على السيرفر. اتركه فارغاً لعدم وضع سقف، أو اكتب رقماً لحماية موارد السيرفر.',
  },
  signup_web_ip_max: {
    title: 'حد الويب / Google لكل شبكة (IP / ساعة)',
    description:
      'أقصى عدد حسابات جديدة في الساعة من نفس عنوان الإنترنت (مثلاً شبكة مسجد أو جامعة أو واي فاي واحد) عبر المتصفح أو Google.',
  },
  signup_web_global_max: {
    title: 'الحد العام للويب / Google (ساعة)',
    description:
      'أقصى إجمالي حسابات جديدة مسموحة للسيرفر كله في الساعة عبر الويب أو Google لمنع هجمات السبام الجماعية مع استيعاب حملات النشر.',
  },
  signup_native_ip_max: {
    title: 'حد الديسكتوب / الأندرويد لكل شبكة (IP / ساعة)',
    description:
      'أقصى عدد حسابات بكلمة مرور من نفس الشبكة في الساعة عبر تطبيق الديسكتوب أو الأندرويد (معزول عن الويب لعدم وجود Turnstile داخل التطبيق).',
  },
  signup_native_global_max: {
    title: 'الحد العام للديسكتوب / الأندرويد (ساعة)',
    description:
      'أقصى إجمالي حسابات بكلمة مرور في الساعة عبر التطبيقات الأصلية للسيرفر كله، معزول تماماً عن قناة الويب.',
  },
  feedback_enabled: {
    title: 'تفعيل نظام البلاغات داخل التطبيق',
    description:
      'مفتاح سريع لإتاحة أو إيقاف استقبال بلاغات الأعطال والاقتراحات من المستخدمين داخل التطبيق.',
  },
  feedback_github_auto_publish: {
    title: 'النشر التلقائي على GitHub Issues',
    description:
      'عند تفعيله تُفتح نسخة نصية منقّحة (بدون أسماء أو صور أو رموز سرية) تلقائياً في تذاكر GitHub للمستخدمين المؤهلين، مع بقاء تيليجرام وصندوق البلاغات شغالين دائماً.',
  },
  feedback_user_hourly_max: {
    title: 'بلاغات المستخدم في الساعة',
    description:
      'أقصى عدد بلاغات يستطيع نفس المستخدم إرسالها خلال ساعة واحدة لمنع التكرار والسبام.',
  },
  feedback_user_daily_max: {
    title: 'بلاغات المستخدم في اليوم',
    description:
      'أقصى عدد بلاغات يستطيع نفس المستخدم إرسالها خلال 24 ساعة.',
  },
  feedback_global_hourly_max: {
    title: 'إجمالي بلاغات السيرفر في الساعة',
    description:
      'سقف الحماية العام لكل البلاغات الواردة من جميع المستخدمين في الساعة حتى لا يغرق تيليجرامك أو قاعدة البيانات.',
  },
  feedback_github_daily_max: {
    title: 'حد تذاكر GitHub اليومي',
    description:
      'أقصى عدد تذاكر عامة تُفتح تلقائياً على GitHub خلال 24 ساعة. عند الوصول له تستمر البلاغات بالوصول إلى تيليجرام وصندوق البلاغات بشكل طبيعي.',
  },
  feedback_max_images: {
    title: 'أقصى عدد صور في البلاغ الواحد',
    description:
      'عدد لقطات الشاشة المسموح بإرفاقها أو لصقها مع البلاغ (تُضغط وتُرسل لتيليجرامك الخاص فقط ولا تُنشر أبداً على GitHub). اختر 0 لإيقاف الصور.',
  },
  feedback_github_maturity_hours: {
    title: 'شرط عمر الحساب للنشر على GitHub (ساعة)',
    description:
      'الحد الأدنى لعمر الحساب بالساعات (أو تسجيل يوم واحد على الأقل) قبل النشر التلقائي على GitHub. اجعله 0 للسماح بالنشر التلقائي للحسابات الجديدة فوراً.',
  },
  fcm_hourly_soft_high_cap: {
    title: 'حد إشعارات FCM عالية الأولوية (ساعة)',
    description:
      'عدد تنبيهات المزامنة الفورية الصامتة لكل مستخدم في الساعة بأولوية عالية (توقظ ويدجت الأندرويد فوراً حتى في وضع توفير البطارية Doze).',
  },
  fcm_hourly_hard_cap: {
    title: 'الحد الأقصى لإشعارات FCM (ساعة)',
    description:
      'أقصى عدد تنبيهات مزامنة FCM لكل مستخدم في الساعة لحماية حصة Firebase وبطارية الهاتف. القيمة 100 تكفي للاستخدام المكثف طوال اليوم.',
  },
  health_turnstile: {
    title: 'حماية Cloudflare Turnstile',
    description:
      'فحص ذكي غير مزعج ضد البوتات يعمل على تسجيل الويب فقط دون الحاجة لألغاز CAPTCHA.',
  },
  health_github_pat: {
    title: 'ربط GitHub Issues',
    description:
      'يشير إلى جاهزية رمز Fine-Grained PAT لفتح التذاكر المنقّحة ومزامنة حالتها تلقائياً.',
  },
  health_telegram: {
    title: 'تنبيهات تيليجرام الخاصة',
    description:
      'يشير إلى جاهزية بوت تيليجرام لاستقبال بلاغات المستخدمين وصورهم ومعلومات تواصلهم على حسابك الخاص.',
  },
  health_fcm: {
    title: 'المزامنة الفورية لويدجت الأندرويد (FCM)',
    description:
      'يشير إلى تفعيل Firebase Cloud Messaging على السيرفر لإيقاظ ويدجت الأندرويد في الخلفية لحظياً عند أي تعديل.',
  },
  health_cron: {
    title: 'المجدول الخلفي (Cron)',
    description:
      'مهمة دورية كل 10 دقائق على السيرفر ترسل تنبيهات Web Push وتنظف الجلسات المنتهية تلقائياً.',
  },
  health_lockouts: {
    title: 'عمليات الحظر المؤقت (Rate Lockouts)',
    description:
      'عدد عناوين IP أو الحسابات الموقوفة مؤقتاً حالياً بسبب تجاوز عدد محاولات الدخول أو التسجيل المسموح.',
  },
};
