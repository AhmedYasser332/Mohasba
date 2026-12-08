import type {
  AllowedAuthMethods,
  AnnouncementDisplayMode,
  RegistrationMode,
} from '@/domain';

export const REGISTRATION_MODE_OPTIONS: ReadonlyArray<{
  value: RegistrationMode;
  label: string;
}> = [
  { value: 'closed', label: 'مغلق' },
  { value: 'invite_only', label: 'بدعوة فقط' },
  { value: 'open', label: 'مفتوح للجميع' },
];

export const ALLOWED_AUTH_OPTIONS: ReadonlyArray<{
  value: AllowedAuthMethods;
  label: string;
}> = [
  { value: 'both', label: 'Google + كلمة مرور' },
  { value: 'google_only', label: 'Google فقط' },
  { value: 'password_only', label: 'كلمة مرور فقط' },
];

export const ANNOUNCEMENT_MODE_LABELS: Record<AnnouncementDisplayMode, string> =
  {
    bell_only: 'داخل الجرس فقط',
    banner: 'شريط علوي هادئ',
    modal: 'نافذة بارزة مرة واحدة',
  };

export function formatArabicDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(ts));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

export function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export async function copyText(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined' || !document.body) return false;
  const input = document.createElement('input');
  input.type = 'text';
  input.value = text;
  input.setAttribute('readonly', '');
  input.style.position = 'fixed';
  input.style.opacity = '0';
  document.body.appendChild(input);
  try {
    input.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(input);
  }
}

export function mapOwnerErrorMessage(
  code: string | null,
  message: string | null,
  isNetworkError: boolean,
  fallback: string,
): string {
  if (isNetworkError) {
    return 'تعذر الاتصال بالخادم — تحقق من الإنترنت وحاول مجدداً.';
  }
  switch (code) {
    case 'INVITE_CODE_EXISTS':
      return 'كود الدعوة هذا موجود بالفعل — اختر كوداً آخر.';
    case 'USERNAME_TAKEN':
      return 'اسم المستخدم مستخدم بالفعل.';
    case 'RESERVED_OWNER_USERNAME':
      return 'لا يمكن استخدام اسم المستخدم المحجوز لمدير السيرفر.';
    case 'CANNOT_MODIFY_SELF':
    case 'CANNOT_DELETE_SELF':
      return 'لا يمكنك تعديل أو حذف حساب المدير من هنا.';
    case 'USER_SUSPENDED':
      return 'لا يمكن إنشاء رابط استعادة لحساب مجمّد — فعّل الحساب أولاً.';
    case 'INVALID_CTA_HREF':
      return 'رابط الزر يجب أن يكون مساراً داخلياً يبدأ بـ / مثل /?view=settings';
    case 'CONFIRM_USERNAME_MISMATCH':
      return 'اسم المستخدم المؤكّد غير مطابق.';
    default:
      return message ?? fallback;
  }
}
