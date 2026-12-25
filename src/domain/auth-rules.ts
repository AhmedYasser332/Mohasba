import { z } from 'zod';

export const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{2,23}$/;

// Unambiguous uppercase Crockford-style alphabet for 8-char recovery codes (excludes 0, O, 1, I)
export const RECOVERY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  'admin',
  'root',
  'system',
  'support',
  'api',
  'auth',
  'login',
  'register',
  'logout',
  'settings',
  'health',
  'cron',
  'null',
  'undefined',
]);

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export const UsernameSchema = z
  .string()
  .transform(normalizeUsername)
  .refine((value) => USERNAME_REGEX.test(value), {
    message:
      'Username must be 3-24 lowercase letters, digits, hyphens, or underscores starting with a letter or digit',
  })
  .refine((value) => !RESERVED_USERNAMES.has(value), {
    message: 'This username is reserved',
  });

/**
 * Login password schema: never trimmed, accepts any non-empty password up to 128 chars
 * so valid legacy or operator-set passwords are never rejected at login.
 */
export const LoginPasswordSchema = z.string().min(1).max(128);

const COMMON_WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'qwerty123',
  '11111111',
  '00000000',
  'abcdefgh',
]);

export const NEW_PASSWORD_MIN_LENGTH = 8;
export const NEW_PASSWORD_MAX_LENGTH = 128;

/**
 * New password schema for registration, password changes, and operator CLI.
 * Never trimmed so spaces are preserved intentionally.
 */
export const NewPasswordSchema = z
  .string()
  .min(NEW_PASSWORD_MIN_LENGTH, 'Password must be at least 8 characters')
  .max(NEW_PASSWORD_MAX_LENGTH)
  .refine((val) => !COMMON_WEAK_PASSWORDS.has(val.toLowerCase()), {
    message: 'Password is too common; please choose a stronger password',
  });

/**
 * Returns an Arabic UI validation error for a new password, distinguishing
 * length violations (< 8 or > 128) from common weak passwords.
 */
export function getNewPasswordValidationErrorAr(password: string): string | null {
  if (
    password.length < NEW_PASSWORD_MIN_LENGTH ||
    password.length > NEW_PASSWORD_MAX_LENGTH
  ) {
    return `كلمة المرور يجب أن تكون ${NEW_PASSWORD_MIN_LENGTH} أحرف على الأقل (حتى ${NEW_PASSWORD_MAX_LENGTH} حرفاً).`;
  }
  if (COMMON_WEAK_PASSWORDS.has(password.toLowerCase())) {
    return 'كلمة المرور شائعة وضعيفة جداً — اختر كلمة مرور أقوى.';
  }
  if (!NewPasswordSchema.safeParse(password).success) {
    return `كلمة المرور يجب أن تكون ${NEW_PASSWORD_MIN_LENGTH} أحرف على الأقل (حتى ${NEW_PASSWORD_MAX_LENGTH} حرفاً).`;
  }
  return null;
}

export const USER_GENDERS = ['male', 'female'] as const;
export type UserGender = (typeof USER_GENDERS)[number];

export const GenderSchema = z.enum(USER_GENDERS);

export const BirthYearSchema = z
  .number()
  .int()
  .min(1920, 'سنة الميلاد يجب أن تكون 1920 أو أحدث.')
  .max(2100, 'سنة الميلاد غير صالحة.')
  .refine(
    (year) => year <= new Date().getUTCFullYear() - 5,
    'سنة الميلاد يجب أن تكون قبل 5 سنوات على الأقل.',
  );

export const TelegramHandleSchema = z
  .string()
  .transform((raw) => raw.trim().replace(/^@+/, ''))
  .transform((val) => (val.length === 0 ? null : val))
  .nullable()
  .refine(
    (val) => val === null || /^[a-zA-Z0-9_]{3,32}$/.test(val),
    'اسم مستخدم تيليجرام يجب أن يكون من 3 إلى 32 حرفاً إنجليزياً أو أرقاماً أو (_).',
  );

export const WhatsappPhoneSchema = z
  .string()
  .transform((raw) => raw.trim().replace(/[\s()-]+/g, ''))
  .transform((val) => (val.length === 0 ? null : val))
  .nullable()
  .refine(
    (val) => val === null || /^\+[0-9]{7,15}$/.test(val),
    'رقم واتساب يجب أن يبدأ برمز الدولة (مثل +20) ويتكون من 7 إلى 15 رقماً.',
  );

export const OptionalDisplayNamePatchSchema = z
  .union([
    z.null(),
    z
      .string()
      .transform((value) => value.trim())
      .transform((value) => (value.length === 0 ? null : value)),
  ])
  .refine(
    (value) => value === null || (value.length >= 1 && value.length <= 60),
    'الاسم الظاهر يجب أن يكون بين 1 و 60 حرفاً.',
  )
  .refine(
    (value) => value === null || !/[\u0000-\u001F\u007F]/.test(value),
    'الاسم الظاهر لا يمكن أن يحتوي على أحرف تحكم.',
  );

export const UserProfilePatchSchema = z
  .object({
    display_name: OptionalDisplayNamePatchSchema.optional(),
    birth_year: BirthYearSchema.nullable().optional(),
    gender: GenderSchema.nullable().optional(),
    telegram_handle: TelegramHandleSchema.optional(),
    whatsapp_phone: WhatsappPhoneSchema.optional(),
    mark_onboarding_completed: z.boolean().optional(),
  })
  .strict();

export type UserProfilePatchInput = z.infer<typeof UserProfilePatchSchema>;

export function computeAgeFromBirthYear(
  birthYear: number | null | undefined,
  nowYear: number = new Date().getUTCFullYear(),
): number | null {
  if (typeof birthYear !== 'number' || !Number.isInteger(birthYear)) {
    return null;
  }
  const age = nowYear - birthYear;
  return age >= 5 && age <= 120 ? age : null;
}

export const AuthUserSchema = z.object({
  id: z.string().uuid(),
  username: z.string().min(3).max(24),
  display_name: z.string().nullable().optional(),
  birth_year: z.number().int().nullable().optional(),
  gender: GenderSchema.nullable().optional(),
  telegram_handle: z.string().nullable().optional(),
  whatsapp_phone: z.string().nullable().optional(),
  profile_onboarding_completed: z.boolean().optional(),
  is_owner: z.boolean().optional(),
  has_password: z.boolean().optional(),
  google_linked: z.boolean().optional(),
  google_email: z.string().nullable().optional(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

/**
 * Human-friendly display name: trimmed 1..60 chars, supports Arabic/English/spaces,
 * rejects whitespace-only strings and ASCII control characters.
 */
export const DisplayNameSchema = z
  .string()
  .transform((value) => value.trim())
  .refine((value) => value.length >= 1 && value.length <= 60, {
    message: 'Display name must be between 1 and 60 characters',
  })
  .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), {
    message: 'Display name cannot contain control characters',
  });

/**
 * Derives a valid, non-reserved 3..24 character username matching USERNAME_REGEX
 * from an email address.
 */
export function suggestUsernameFromEmail(email: string): string {
  const localPart = (email.split('@')[0] ?? '').toLowerCase();
  let candidate = localPart.replace(/[^a-z0-9_-]/g, '');
  candidate = candidate.replace(/^[_-]+/, '');

  if (candidate.length === 0) {
    candidate = 'user';
  }

  candidate = candidate.slice(0, 24);

  if (candidate.length < 3) {
    candidate = `${candidate}_user`.slice(0, 24);
  }

  if (RESERVED_USERNAMES.has(candidate)) {
    candidate = `${candidate.slice(0, 21)}_u1`;
  }

  if (!USERNAME_REGEX.test(candidate) || RESERVED_USERNAMES.has(candidate)) {
    return 'user_1';
  }

  return candidate;
}
