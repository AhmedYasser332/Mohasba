import { z } from 'zod';
import { UsernameSchema } from '@/domain/auth-rules';
import { OwnerRuntimeLimitsPatchSchema } from '@/domain/owner-policy';
import {
  AllowedAuthMethodsSchema,
  AnnouncementDisplayModeSchema,
  RegistrationModeSchema,
  isSafeInternalHref,
  type AnnouncementItem,
  type OwnerUserSummary,
} from '@/domain/types';
import type { RuntimeConfig } from '../../config';
import { ServiceError } from '../../errors';

export const INVITE_CODE_REGEX = /^[A-Z0-9_-]{4,48}$/;
const INVITE_RANDOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const RESET_TOKEN_TTL_MS = 30 * 60_000;
export const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60_000;

export const OwnerSystemSettingsPatchSchema = OwnerRuntimeLimitsPatchSchema.extend({
  registration_mode: RegistrationModeSchema.optional(),
  allowed_auth_methods: AllowedAuthMethodsSchema.optional(),
  max_users: z.number().int().min(1).max(10000).nullable().optional(),
})
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one system setting field must be provided.',
  });

export const CreateOwnerInviteSchema = z
  .object({
    code: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase())
      .refine((v) => v.length === 0 || INVITE_CODE_REGEX.test(v), {
        message: 'Invite code must be 4-48 characters (A-Z, 0-9, _, -).',
      })
      .optional(),
    note: z.string().trim().max(120).nullable().optional(),
    max_uses: z.number().int().min(1).max(10000).nullable().optional(),
    expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();

export const UpdateOwnerInviteSchema = z
  .object({
    is_active: z.boolean().optional(),
    note: z.string().trim().max(120).nullable().optional(),
    max_uses: z.number().int().min(1).max(10000).nullable().optional(),
    expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one invite field must be provided.',
  });

export const UpdateOwnerUserSchema = z
  .object({
    is_active: z.boolean().optional(),
    username: UsernameSchema.optional(),
  })
  .strict()
  .refine((obj) => obj.is_active !== undefined || obj.username !== undefined, {
    message: 'Provide is_active or username.',
  });

export const DeleteOwnerUserSchema = z
  .object({
    confirm_username: z.string().trim().min(1).max(64),
  })
  .strict();

export const CreateAnnouncementSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(1000),
    display_mode: AnnouncementDisplayModeSchema.default('bell_only'),
    cta_label: z.string().trim().max(60).nullable().optional(),
    cta_href: z.string().trim().max(256).nullable().optional(),
    is_active: z.boolean().default(true),
    expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();

export const UpdateAnnouncementSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    body: z.string().trim().min(1).max(1000).optional(),
    display_mode: AnnouncementDisplayModeSchema.optional(),
    cta_label: z.string().trim().max(60).nullable().optional(),
    cta_href: z.string().trim().max(256).nullable().optional(),
    is_active: z.boolean().optional(),
    expires_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one announcement field must be provided.',
  });

export function generateRandomInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let suffix = '';
  for (let i = 0; i < bytes.length; i += 1) {
    suffix +=
      INVITE_RANDOM_ALPHABET[(bytes[i] ?? 0) % INVITE_RANDOM_ALPHABET.length]!;
  }
  return `MOHASBA-${suffix}`;
}

export function validateAndNormalizeAnnouncementCta(params: {
  ctaHref: string | null | undefined;
  ctaLabel: string | null | undefined;
}): { cta_href: string | null; cta_label: string | null } {
  const rawHref =
    typeof params.ctaHref === 'string' ? params.ctaHref.trim() : '';
  if (!rawHref) {
    return { cta_href: null, cta_label: null };
  }
  if (!isSafeInternalHref(rawHref)) {
    throw new ServiceError(
      400,
      'INVALID_CTA_HREF',
      'cta_href must be a safe root-relative path (/ or /?...).',
    );
  }
  const rawLabel =
    typeof params.ctaLabel === 'string' ? params.ctaLabel.trim() : '';
  return {
    cta_href: rawHref,
    cta_label: rawLabel.length > 0 ? rawLabel : null,
  };
}

export function mapAnnouncementRow(row: Record<string, unknown>): AnnouncementItem {
  return {
    id: String(row.id),
    title: String(row.title),
    body: String(row.body),
    display_mode: row.display_mode as AnnouncementItem['display_mode'],
    cta_label: row.cta_label ? String(row.cta_label) : null,
    cta_href: row.cta_href ? String(row.cta_href) : null,
    is_active: Boolean(row.is_active),
    expires_at: row.expires_at ? String(row.expires_at) : null,
    created_at: String(row.created_at),
    updated_at: row.updated_at ? String(row.updated_at) : undefined,
  };
}

export function mapUserSummary(params: {
  row: Record<string, unknown>;
  config: RuntimeConfig;
  invitedByCode: string | null;
  webPushDeviceCount: number;
}): OwnerUserSummary {
  const { row, config, invitedByCode, webPushDeviceCount } = params;
  const username = String(row.username);
  const passwordHash =
    typeof row.password_hash === 'string' ? row.password_hash : '';
  return {
    id: String(row.id),
    username,
    display_name: row.display_name ? String(row.display_name) : null,
    birth_year:
      typeof row.birth_year === 'number' ? Number(row.birth_year) : null,
    gender:
      row.gender === 'male' || row.gender === 'female' ? row.gender : null,
    telegram_handle:
      typeof row.telegram_handle === 'string' && row.telegram_handle.length > 0
        ? row.telegram_handle
        : null,
    whatsapp_phone:
      typeof row.whatsapp_phone === 'string' && row.whatsapp_phone.length > 0
        ? row.whatsapp_phone
        : null,
    is_active: Boolean(row.is_active),
    is_owner: Boolean(
      config.ownerUsername && username === config.ownerUsername,
    ),
    google_linked: Boolean(row.google_sub),
    has_password:
      passwordHash.startsWith('pbkdf2_sha256$') ||
      passwordHash.startsWith('scrypt$'),
    created_at: String(row.created_at),
    last_seen_at: row.last_seen_at ? String(row.last_seen_at) : null,
    invited_by_code: invitedByCode,
    web_push_device_count: webPushDeviceCount,
  };
}
