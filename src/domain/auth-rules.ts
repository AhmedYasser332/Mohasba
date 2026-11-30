import { z } from 'zod';

export const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{2,23}$/;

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

/**
 * New password schema for registration, password changes, and operator CLI.
 * Never trimmed so spaces are preserved intentionally.
 */
export const NewPasswordSchema = z.string().min(6).max(128);

export const AuthUserSchema = z.object({
  id: z.string().uuid(),
  username: z.string().min(3).max(24),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;
