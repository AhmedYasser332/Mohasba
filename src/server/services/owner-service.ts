import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { UsernameSchema } from '@/domain/auth-rules';
import {
  AllowedAuthMethodsSchema,
  AnnouncementDisplayModeSchema,
  RegistrationModeSchema,
  isSafeInternalHref,
  type AllowedAuthMethods,
  type AnnouncementItem,
  type OwnerInviteCode,
  type OwnerInviteCodeUsage,
  type OwnerOverview,
  type OwnerUserSummary,
  type RegistrationMode,
} from '@/domain/types';
import {
  isGoogleOAuthConfigured,
  isWebPushConfigured,
  type RuntimeConfig,
} from '../config';
import { ServiceError } from '../errors';
import { fetchAllRangePages } from '../db/pagination';
import { writeAuditLog } from '../observability/logger';
import { toBase64Url, toHex } from '../security/encoding';
import { writeUserNotification } from './notifications-service';

export const INVITE_CODE_REGEX = /^[A-Z0-9_-]{4,48}$/;
const INVITE_RANDOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RESET_TOKEN_TTL_MS = 30 * 60_000;
const ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60_000;

export const OwnerSystemSettingsPatchSchema = z
  .object({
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

function generateRandomInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let suffix = '';
  for (let i = 0; i < bytes.length; i += 1) {
    suffix +=
      INVITE_RANDOM_ALPHABET[(bytes[i] ?? 0) % INVITE_RANDOM_ALPHABET.length]!;
  }
  return `MOHASBA-${suffix}`;
}

function validateAndNormalizeAnnouncementCta(params: {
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

function mapAnnouncementRow(row: Record<string, unknown>): AnnouncementItem {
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

function mapUserSummary(params: {
  row: Record<string, unknown>;
  config: RuntimeConfig;
  invitedByCode: string | null;
  webPushDeviceCount: number;
  ntfyConfigured: boolean;
}): OwnerUserSummary {
  const { row, config, invitedByCode, webPushDeviceCount, ntfyConfigured } =
    params;
  const username = String(row.username);
  const passwordHash =
    typeof row.password_hash === 'string' ? row.password_hash : '';
  return {
    id: String(row.id),
    username,
    display_name: row.display_name ? String(row.display_name) : null,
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
    ntfy_configured: ntfyConfigured,
  };
}

/**
 * Returns aggregate server health KPIs and system policy without exposing any user workspace data.
 */
export async function getOwnerOverview(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
}): Promise<OwnerOverview> {
  const { supabase, config } = params;
  const nowMs = Date.now();
  const activeCutoffIso = new Date(nowMs - ACTIVE_WINDOW_MS).toISOString();
  const errors24hCutoffIso = new Date(nowMs - 24 * 60 * 60_000).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  const [
    totalUsersRes,
    active7dRes,
    pushRes,
    stateRes,
    invitesRes,
    errors24hRes,
    lockoutsRes,
  ] = await Promise.all([
    supabase.from('users').select('id', { count: 'exact', head: true }),
    supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .gte('last_seen_at', activeCutoffIso),
    supabase.from('push_subscriptions').select('id', { count: 'exact', head: true }),
    supabase
      .from('system_state')
      .select(
        'registration_mode, allowed_auth_methods, max_users, env_invite_fallback_disabled, last_cron_tick_at, last_cron_ok_at, last_cron_failed_count',
      )
      .eq('id', 1)
      .maybeSingle(),
    supabase.from('invite_codes').select('id', { count: 'exact', head: true }),
    supabase
      .from('audit_logs')
      .select('id', { count: 'exact', head: true })
      .eq('level', 'ERROR')
      .gte('created_at', errors24hCutoffIso),
    supabase
      .from('unlock_rate_limits')
      .select('ip_hash', { count: 'exact', head: true })
      .gt('locked_until', nowIso),
  ]);

  if (totalUsersRes.error) {
    throw new Error(`Failed to load users overview: ${totalUsersRes.error.message}`);
  }
  if (active7dRes.error) {
    throw new Error(
      `Failed to load active users overview: ${active7dRes.error.message}`,
    );
  }
  if (pushRes.error) {
    throw new Error(
      `Failed to load push device overview: ${pushRes.error.message}`,
    );
  }
  if (stateRes.error) {
    throw new Error(
      `Failed to load system_state overview: ${stateRes.error.message}`,
    );
  }
  if (invitesRes.error) {
    throw new Error(
      `Failed to load invite count overview: ${invitesRes.error.message}`,
    );
  }

  const totalUsers =
    typeof totalUsersRes.count === 'number'
      ? totalUsersRes.count
      : (totalUsersRes.data ?? []).length;
  const active7dUsers =
    typeof active7dRes.count === 'number'
      ? active7dRes.count
      : (active7dRes.data ?? []).length;
  const webPushDevices =
    typeof pushRes.count === 'number'
      ? pushRes.count
      : (pushRes.data ?? []).length;
  const dbInviteCount =
    typeof invitesRes.count === 'number'
      ? invitesRes.count
      : (invitesRes.data ?? []).length;
  const errors24h =
    !errors24hRes.error && typeof errors24hRes.count === 'number'
      ? errors24hRes.count
      : 0;
  const activeLockouts =
    !lockoutsRes.error && typeof lockoutsRes.count === 'number'
      ? lockoutsRes.count
      : 0;

  const state = stateRes.data as Record<string, unknown> | null;
  const registrationMode =
    (state?.registration_mode as RegistrationMode | undefined) ?? 'invite_only';
  const allowedAuthMethods =
    (state?.allowed_auth_methods as AllowedAuthMethods | undefined) ?? 'both';
  const maxUsers =
    state?.max_users !== null && state?.max_users !== undefined
      ? Number(state.max_users)
      : null;
  const envFallbackDisabled = Boolean(state?.env_invite_fallback_disabled);

  return {
    health: {
      total_users: totalUsers,
      active_7d_users: active7dUsers,
      web_push_devices: webPushDevices,
      last_cron_tick_at: state?.last_cron_tick_at
        ? String(state.last_cron_tick_at)
        : null,
      last_cron_ok_at: state?.last_cron_ok_at
        ? String(state.last_cron_ok_at)
        : null,
      last_cron_failed_count: Number(state?.last_cron_failed_count ?? 0),
      errors_24h: errors24h,
      active_rate_lockouts: activeLockouts,
    },
    system: {
      registration_mode: registrationMode,
      allowed_auth_methods: allowedAuthMethods,
      max_users: maxUsers,
      google_oauth_configured: isGoogleOAuthConfigured(config),
      web_push_configured: isWebPushConfigured(config),
      using_env_invite_fallback:
        Boolean(config.inviteCode) &&
        !envFallbackDisabled &&
        dbInviteCount === 0,
    },
  };
}

/**
 * Updates global registration policy fields on `public.system_state` (`id = 1`).
 */
export async function updateOwnerSystemSettings(params: {
  supabase: SupabaseClient;
  config?: RuntimeConfig;
  ownerUserId: string;
  patch: z.infer<typeof OwnerSystemSettingsPatchSchema>;
  requestId: string;
}): Promise<{
  registration_mode: RegistrationMode;
  allowed_auth_methods: AllowedAuthMethods;
  max_users: number | null;
}> {
  const { supabase, config, ownerUserId, patch, requestId } = params;
  if (
    patch.allowed_auth_methods === 'google_only' &&
    config &&
    !isGoogleOAuthConfigured(config)
  ) {
    throw new ServiceError(
      400,
      'GOOGLE_OAUTH_NOT_CONFIGURED',
      'Cannot enforce Google-only registration while Google OAuth is not configured.',
    );
  }
  const updates: Record<string, unknown> = {};
  if (patch.registration_mode !== undefined) {
    updates.registration_mode = patch.registration_mode;
  }
  if (patch.allowed_auth_methods !== undefined) {
    updates.allowed_auth_methods = patch.allowed_auth_methods;
  }
  if (patch.max_users !== undefined) {
    updates.max_users = patch.max_users;
  }

  const { data, error } = await supabase
    .from('system_state')
    .update(updates)
    .eq('id', 1)
    .select('registration_mode, allowed_auth_methods, max_users')
    .single();

  if (error || !data) {
    throw new Error(
      `Failed to update system settings: ${error?.message ?? 'Row missing'}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_settings_updated',
    request_id: requestId,
    summary: 'Owner updated system registration policy.',
    context: updates,
  });

  return {
    registration_mode: data.registration_mode as RegistrationMode,
    allowed_auth_methods: data.allowed_auth_methods as AllowedAuthMethods,
    max_users:
      data.max_users !== null && data.max_users !== undefined
        ? Number(data.max_users)
        : null,
  };
}

/**
 * Lists all invite codes along with `used_by` user metadata.
 */
export async function listOwnerInvites(params: {
  supabase: SupabaseClient;
}): Promise<{ invites: OwnerInviteCode[] }> {
  const { supabase } = params;

  const invitesQueryBase = supabase
    .from('invite_codes')
    .select(
      'id, code, note, max_uses, uses_count, expires_at, is_active, created_at',
    )
    .order('created_at', { ascending: false });
  const invitesQuery =
    typeof (invitesQueryBase as unknown as { limit?: unknown }).limit ===
    'function'
      ? invitesQueryBase.limit(500)
      : invitesQueryBase;

  const [invitesRes, usedByRows] = await Promise.all([
    invitesQuery,
    fetchAllRangePages<Record<string, unknown>>(
      async (from, to) => {
        const q = supabase
          .from('users')
          .select('username, display_name, created_at, invited_by_code_id')
          .not('invited_by_code_id', 'is', null)
          .order('created_at', { ascending: true });
        if (typeof (q as unknown as { range?: unknown }).range === 'function') {
          return (await q.range(from, to)) as {
            data: Record<string, unknown>[] | null;
            error: { message: string } | null;
          };
        }
        return (await q) as {
          data: Record<string, unknown>[] | null;
          error: { message: string } | null;
        };
      },
      { pageSize: 500, label: 'listOwnerInvites.usedBy' },
    ),
  ]);

  if (invitesRes.error) {
    throw new Error(`Failed to list invite codes: ${invitesRes.error.message}`);
  }

  const MAX_USED_BY_PREVIEW = 20;
  const usedByCodeId = new Map<string, OwnerInviteCodeUsage[]>();
  for (const row of usedByRows) {
    const codeId = row.invited_by_code_id
      ? String(row.invited_by_code_id)
      : null;
    if (!codeId) continue;
    const list = usedByCodeId.get(codeId) ?? [];
    if (list.length < MAX_USED_BY_PREVIEW) {
      list.push({
        username: String(row.username),
        display_name: row.display_name ? String(row.display_name) : null,
        created_at: String(row.created_at),
      });
      usedByCodeId.set(codeId, list);
    }
  }

  const invites: OwnerInviteCode[] = (invitesRes.data ?? []).map((row) => {
    const id = String(row.id);
    return {
      id,
      code: String(row.code),
      note: row.note ? String(row.note) : null,
      max_uses:
        row.max_uses !== null && row.max_uses !== undefined
          ? Number(row.max_uses)
          : null,
      uses_count: Number(row.uses_count ?? 0),
      expires_at: row.expires_at ? String(row.expires_at) : null,
      is_active: Boolean(row.is_active),
      created_at: String(row.created_at),
      used_by: usedByCodeId.get(id) ?? [],
    };
  });

  return { invites };
}

/**
 * Creates a new DB invite code and permanently disables static `.env` `INVITE_CODE` fallback.
 */
export async function createOwnerInvite(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  input: z.infer<typeof CreateOwnerInviteSchema>;
  requestId: string;
}): Promise<{ invite: OwnerInviteCode }> {
  const { supabase, ownerUserId, input, requestId } = params;
  const code =
    input.code && input.code.length > 0
      ? input.code.toUpperCase()
      : generateRandomInviteCode();
  const note = input.note && input.note.length > 0 ? input.note : null;

  const { data, error } = await supabase
    .from('invite_codes')
    .insert({
      code,
      note,
      max_uses: input.max_uses ?? null,
      expires_at: input.expires_at ?? null,
      is_active: true,
      created_by: ownerUserId,
    })
    .select(
      'id, code, note, max_uses, uses_count, expires_at, is_active, created_at',
    )
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new ServiceError(
        409,
        'INVITE_CODE_EXISTS',
        'An invite code with this code already exists.',
      );
    }
    throw new Error(`Failed to create invite code: ${error.message}`);
  }

  const { error: stateErr } = await supabase
    .from('system_state')
    .update({ env_invite_fallback_disabled: true })
    .eq('id', 1);

  if (stateErr) {
    throw new Error(
      `Failed to disable env invite fallback: ${stateErr.message}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_invite_created',
    request_id: requestId,
    entity_type: 'invite_code',
    entity_id: String(data.id),
    summary: 'Owner created a new invite code.',
    context: {
      max_uses: data.max_uses,
      has_expiry: Boolean(data.expires_at),
    },
  });

  return {
    invite: {
      id: String(data.id),
      code: String(data.code),
      note: data.note ? String(data.note) : null,
      max_uses:
        data.max_uses !== null && data.max_uses !== undefined
          ? Number(data.max_uses)
          : null,
      uses_count: Number(data.uses_count ?? 0),
      expires_at: data.expires_at ? String(data.expires_at) : null,
      is_active: Boolean(data.is_active),
      created_at: String(data.created_at),
      used_by: [],
    },
  };
}

/**
 * Updates an invite code's status, note, max_uses, or expiry.
 */
export async function updateOwnerInvite(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  inviteId: string;
  patch: z.infer<typeof UpdateOwnerInviteSchema>;
  requestId: string;
}): Promise<{ invite: OwnerInviteCode }> {
  const { supabase, ownerUserId, inviteId, patch, requestId } = params;
  const updates: Record<string, unknown> = {};
  if (patch.is_active !== undefined) updates.is_active = patch.is_active;
  if (patch.note !== undefined) {
    updates.note = patch.note && patch.note.length > 0 ? patch.note : null;
  }
  if (patch.max_uses !== undefined) updates.max_uses = patch.max_uses;
  if (patch.expires_at !== undefined) updates.expires_at = patch.expires_at;

  const { data, error } = await supabase
    .from('invite_codes')
    .update(updates)
    .eq('id', inviteId)
    .select(
      'id, code, note, max_uses, uses_count, expires_at, is_active, created_at',
    )
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to update invite code: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(404, 'INVITE_NOT_FOUND', 'Invite code not found.');
  }

  const { data: usedRows, error: usedErr } = await supabase
    .from('users')
    .select('username, display_name, created_at')
    .eq('invited_by_code_id', inviteId)
    .order('created_at', { ascending: true })
    .limit(20);

  if (usedErr) {
    throw new Error(
      `Failed to load invite code usages: ${usedErr.message}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_invite_updated',
    request_id: requestId,
    entity_type: 'invite_code',
    entity_id: inviteId,
    summary: 'Owner updated an invite code.',
    context: updates,
  });

  return {
    invite: {
      id: String(data.id),
      code: String(data.code),
      note: data.note ? String(data.note) : null,
      max_uses:
        data.max_uses !== null && data.max_uses !== undefined
          ? Number(data.max_uses)
          : null,
      uses_count: Number(data.uses_count ?? 0),
      expires_at: data.expires_at ? String(data.expires_at) : null,
      is_active: Boolean(data.is_active),
      created_at: String(data.created_at),
      used_by: (usedRows ?? []).map((u) => ({
        username: String(u.username),
        display_name: u.display_name ? String(u.display_name) : null,
        created_at: String(u.created_at),
      })),
    },
  };
}

/**
 * Deletes an invite code by ID.
 */
export async function deleteOwnerInvite(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  inviteId: string;
  requestId: string;
}): Promise<{ ok: true; id: string }> {
  const { supabase, ownerUserId, inviteId, requestId } = params;

  const { data, error } = await supabase
    .from('invite_codes')
    .delete()
    .eq('id', inviteId)
    .select('id')
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to delete invite code: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(404, 'INVITE_NOT_FOUND', 'Invite code not found.');
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_invite_deleted',
    request_id: requestId,
    entity_type: 'invite_code',
    entity_id: inviteId,
    summary: 'Owner deleted an invite code.',
  });

  return { ok: true, id: inviteId };
}

/**
 * Returns strictly administrative user metadata.
 * NEVER queries `periods`, `actions`, `target_versions`, or `daily_logs`,
 * and computes `ntfy_configured` strictly via `app_settings.select('user_id').not('ntfy_topic_url', 'is', null)`.
 */
export async function listOwnerUsers(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  q?: string | null;
  status?: 'all' | 'active' | 'suspended';
  page?: number;
  limit?: number;
}): Promise<{
  users: OwnerUserSummary[];
  total: number;
  page: number;
  limit: number;
  has_more: boolean;
}> {
  const { supabase, config } = params;
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 50)));
  const search = params.q?.trim().toLowerCase() ?? '';
  const status = params.status ?? 'all';
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  let usersQuery = supabase
    .from('users')
    .select(
      'id, username, display_name, is_active, password_hash, google_sub, created_at, last_seen_at, invited_by_code_id',
      { count: 'exact' },
    )
    .order('created_at', { ascending: false });

  if (status === 'active') {
    usersQuery = usersQuery.eq('is_active', true);
  } else if (status === 'suspended') {
    usersQuery = usersQuery.eq('is_active', false);
  }

  if (search && typeof (usersQuery as { or?: unknown }).or === 'function') {
    const safeTerm = search.replace(/[,()%*"\\]/g, '');
    if (safeTerm.length > 0) {
      usersQuery = usersQuery.or(
        `username.ilike.%${safeTerm}%,display_name.ilike.%${safeTerm}%`,
      );
    }
  }

  if (typeof (usersQuery as { range?: unknown }).range === 'function') {
    usersQuery = usersQuery.range(from, to);
  }

  const usersRes = await usersQuery;
  if (usersRes.error) {
    throw new Error(`Failed to list users: ${usersRes.error.message}`);
  }

  const pageRows = (usersRes.data ?? []) as Array<Record<string, unknown>>;
  const total =
    typeof usersRes.count === 'number' ? usersRes.count : pageRows.length;

  const pageUserIds = pageRows.map((r) => String(r.id));
  const inviteIds = Array.from(
    new Set(
      pageRows
        .map((r) => (r.invited_by_code_id ? String(r.invited_by_code_id) : null))
        .filter((v): v is string => v !== null),
    ),
  );

  const [invitesRes, pushRows, ntfyRes] = await Promise.all([
    inviteIds.length > 0
      ? supabase.from('invite_codes').select('id, code').in('id', inviteIds)
      : Promise.resolve({ data: [], error: null }),
    pageUserIds.length > 0
      ? fetchAllRangePages<Record<string, unknown>>(
          async (from, to) => {
            const base = supabase
              .from('push_subscriptions')
              .select('user_id')
              .in('user_id', pageUserIds);
            const ordered =
              typeof (base as unknown as { order?: unknown }).order ===
              'function'
                ? base.order('id', { ascending: true })
                : base;
            if (
              typeof (ordered as unknown as { range?: unknown }).range ===
              'function'
            ) {
              return (await ordered.range(from, to)) as {
                data: Record<string, unknown>[] | null;
                error: { message: string } | null;
              };
            }
            return (await ordered) as {
              data: Record<string, unknown>[] | null;
              error: { message: string } | null;
            };
          },
          { pageSize: 500, label: 'listOwnerUsers.pushSubscriptions' },
        )
      : Promise.resolve([]),
    pageUserIds.length > 0
      ? supabase
          .from('app_settings')
          .select('user_id')
          .in('user_id', pageUserIds)
          .not('ntfy_topic_url', 'is', null)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (invitesRes.error) {
    throw new Error(
      `Failed to load invite codes for users: ${invitesRes.error.message}`,
    );
  }
  if (ntfyRes.error) {
    throw new Error(
      `Failed to load ntfy configuration flags: ${ntfyRes.error.message}`,
    );
  }

  const codeById = new Map<string, string>();
  for (const inv of invitesRes.data ?? []) {
    codeById.set(String(inv.id), String(inv.code));
  }

  const pushCountByUser = new Map<string, number>();
  for (const sub of pushRows) {
    const uid = String(sub.user_id);
    pushCountByUser.set(uid, (pushCountByUser.get(uid) ?? 0) + 1);
  }

  const ntfyUserIds = new Set<string>();
  for (const row of ntfyRes.data ?? []) {
    ntfyUserIds.add(String(row.user_id));
  }

  const users: OwnerUserSummary[] = pageRows.map((row) => {
    const id = String(row.id);
    const invId = row.invited_by_code_id
      ? String(row.invited_by_code_id)
      : null;
    return mapUserSummary({
      row,
      config,
      invitedByCode: invId ? (codeById.get(invId) ?? null) : null,
      webPushDeviceCount: pushCountByUser.get(id) ?? 0,
      ntfyConfigured: ntfyUserIds.has(id),
    });
  });

  return {
    users,
    total,
    page,
    limit,
    has_more: from + users.length < total,
  };
}

/**
 * Updates a target user's `is_active` status or corrects their `username`.
 * Blocks self-modification, forbids renaming any user to `config.ownerUsername`,
 * and when suspending (`is_active: false`), atomically bumps `session_version`
 * and deletes target `push_subscriptions`.
 */
export async function updateOwnerUser(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ownerUserId: string;
  targetUserId: string;
  patch: z.infer<typeof UpdateOwnerUserSchema>;
  requestId: string;
}): Promise<{ user: OwnerUserSummary }> {
  const { supabase, config, ownerUserId, targetUserId, patch, requestId } =
    params;

  if (targetUserId === ownerUserId) {
    throw new ServiceError(
      400,
      'CANNOT_MODIFY_SELF',
      'You cannot modify your own owner account.',
    );
  }

  if (
    patch.username !== undefined &&
    config.ownerUsername &&
    patch.username === config.ownerUsername
  ) {
    throw new ServiceError(
      400,
      'RESERVED_OWNER_USERNAME',
      'Cannot rename a user to the configured owner username.',
    );
  }

  const { data: existing, error: fetchErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, is_active, session_version, password_hash, google_sub, created_at, last_seen_at, invited_by_code_id',
    )
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch target user: ${fetchErr.message}`);
  }
  if (!existing) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }

  const currentSessionVersion = Number(existing.session_version ?? 1);
  const updates: Record<string, unknown> = {};
  if (patch.username !== undefined) {
    updates.username = patch.username;
  }
  if (patch.is_active !== undefined) {
    updates.is_active = patch.is_active;
    if (patch.is_active === false) {
      updates.session_version = currentSessionVersion + 1;
    }
  }

  let updateQuery = supabase
    .from('users')
    .update(updates)
    .eq('id', targetUserId);

  if (patch.is_active === false) {
    updateQuery = updateQuery.eq('session_version', currentSessionVersion);
  }

  const { data: updated, error: updateErr } = await updateQuery
    .select(
      'id, username, display_name, is_active, session_version, password_hash, google_sub, created_at, last_seen_at, invited_by_code_id',
    )
    .maybeSingle();

  if (updateErr) {
    if (updateErr.code === '23505') {
      throw new ServiceError(
        409,
        'USERNAME_TAKEN',
        'Username is already taken.',
      );
    }
    throw new Error(`Failed to update user: ${updateErr.message}`);
  }

  if (!updated) {
    throw new ServiceError(
      409,
      'CONFLICT',
      'User session version changed concurrently; please retry.',
    );
  }

  if (patch.is_active === false) {
    const { error: pushDelErr } = await supabase
      .from('push_subscriptions')
      .delete()
      .eq('user_id', targetUserId);

    if (pushDelErr) {
      throw new Error(
        `Failed to revoke suspended user's push subscriptions: ${pushDelErr.message}`,
      );
    }

    await supabase
      .from('password_reset_tokens')
      .delete()
      .eq('user_id', targetUserId)
      .is('used_at', null);
  }

  const [invRes, pushRes, ntfyRes] = await Promise.all([
    updated.invited_by_code_id
      ? supabase
          .from('invite_codes')
          .select('code')
          .eq('id', String(updated.invited_by_code_id))
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from('push_subscriptions')
      .select('id')
      .eq('user_id', targetUserId),
    supabase
      .from('app_settings')
      .select('user_id')
      .eq('user_id', targetUserId)
      .not('ntfy_topic_url', 'is', null)
      .maybeSingle(),
  ]);

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_user_updated',
    request_id: requestId,
    entity_type: 'user',
    entity_id: targetUserId,
    summary: 'Owner updated user account status or username.',
    context: {
      target_user_id: targetUserId,
      is_active: patch.is_active,
      username_changed: patch.username !== undefined,
    },
  });

  return {
    user: mapUserSummary({
      row: updated as Record<string, unknown>,
      config,
      invitedByCode: invRes.data?.code ? String(invRes.data.code) : null,
      webPushDeviceCount: (pushRes.data ?? []).length,
      ntfyConfigured: Boolean(ntfyRes.data?.user_id),
    }),
  };
}

/**
 * Permanently deletes a non-owner user account via `delete_user_account_atomic`
 * after verifying exact `{ confirm_username }` match.
 */
export async function deleteOwnerUser(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  targetUserId: string;
  confirmUsername: string;
  requestId: string;
}): Promise<{ ok: true; deleted_user_id: string; username: string }> {
  const { supabase, ownerUserId, targetUserId, confirmUsername, requestId } =
    params;

  if (targetUserId === ownerUserId) {
    throw new ServiceError(
      400,
      'CANNOT_DELETE_SELF',
      'You cannot delete your own owner account.',
    );
  }

  const { data: target, error: fetchErr } = await supabase
    .from('users')
    .select('id, username')
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch user for deletion: ${fetchErr.message}`);
  }
  if (!target) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }

  const targetUsername = String(target.username);
  if (confirmUsername.trim() !== targetUsername) {
    throw new ServiceError(
      400,
      'CONFIRM_USERNAME_MISMATCH',
      'Confirmation username does not match the target user.',
    );
  }

  const { data: rpcRes, error: rpcErr } = await supabase.rpc(
    'delete_user_account_atomic',
    { p_user_id: targetUserId },
  );

  if (rpcErr) {
    throw new Error(`Failed to delete user atomically: ${rpcErr.message}`);
  }

  const outcome = (rpcRes as { outcome?: string } | null)?.outcome;
  if (outcome === 'not_found') {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }
  if (outcome !== 'deleted') {
    throw new Error('Unexpected response from delete_user_account_atomic.');
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'WARN',
    category: 'AUTH',
    event_name: 'owner_user_deleted',
    request_id: requestId,
    entity_type: 'user',
    entity_id: targetUserId,
    summary: 'Owner permanently deleted a user account.',
    context: {
      deleted_user_id: targetUserId,
      deleted_username: targetUsername,
    },
  });

  return {
    ok: true,
    deleted_user_id: targetUserId,
    username: targetUsername,
  };
}

/**
 * Generates a single-use 30-minute password reset link for an active user.
 * Invalidates prior unused tokens and stores only the SHA-256 hex digest.
 */
export async function createOwnerPasswordResetToken(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ownerUserId: string;
  targetUserId: string;
  requestOrigin: string;
  requestId: string;
}): Promise<{ token: string; reset_url: string; expires_at: string }> {
  const {
    supabase,
    config,
    ownerUserId,
    targetUserId,
    requestOrigin,
    requestId,
  } = params;

  const { data: stateRow } = await supabase
    .from('system_state')
    .select('registration_mode')
    .eq('id', 1)
    .maybeSingle();

  const regMode = String(stateRow?.registration_mode ?? 'invite_only');
  const ownerResetAllowed =
    config.allowOwnerResetTokens !== null &&
    config.allowOwnerResetTokens !== undefined
      ? config.allowOwnerResetTokens
      : regMode !== 'open';
  if (!ownerResetAllowed) {
    throw new ServiceError(
      403,
      'OWNER_RESET_DISABLED',
      'Owner-issued password reset links are disabled in public open-registration mode.',
    );
  }

  const { data: target, error: fetchErr } = await supabase
    .from('users')
    .select('id, username, is_active, password_hash')
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch target user: ${fetchErr.message}`);
  }
  if (!target) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }
  if (target.is_active !== true) {
    throw new ServiceError(
      400,
      'USER_SUSPENDED',
      'Cannot issue a password reset link for a suspended account.',
    );
  }
  if (String(target.password_hash ?? '') === '!GOOGLE_ONLY!') {
    throw new ServiceError(
      400,
      'GOOGLE_ONLY_ACCOUNT',
      'Cannot issue a password reset link for a Google-only account.',
    );
  }

  const { error: deleteErr } = await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', targetUserId)
    .is('used_at', null);

  if (deleteErr) {
    throw new Error(
      `Failed to invalidate prior reset tokens: ${deleteErr.message}`,
    );
  }

  const rawBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = toBase64Url(rawBytes);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token),
  );
  const tokenHash = toHex(new Uint8Array(digest));
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();

  const { error: insertErr } = await supabase
    .from('password_reset_tokens')
    .insert({
      user_id: targetUserId,
      token_hash: tokenHash,
      created_by: ownerUserId,
      expires_at: expiresAt,
    });

  if (insertErr) {
    throw new Error(
      `Failed to store password reset token: ${insertErr.message}`,
    );
  }

  const username = String(target.username);
  const appBase = (config.appUrl ?? requestOrigin).replace(/\/+$/, '');
  const resetUrl = `${appBase}/#reset_token=${token}&user=${encodeURIComponent(username)}`;

  await writeUserNotification({
    supabase,
    userId: targetUserId,
    kind: 'security',
    title: 'تم إنشاء رابط إعادة تعيين كلمة المرور',
    body: 'أصدر مسؤول الخادم رابطاً مؤقتاً (30 دقيقة) لإعادة تعيين كلمة مرور حسابك. إذا لم تطلب ذلك فغيّر كلمة مرورك فوراً.',
    ctaHref: '/?view=settings&section=account',
    bestEffort: true,
  });

  await Promise.all([
    writeAuditLog(supabase, {
      user_id: ownerUserId,
      level: 'INFO',
      category: 'AUTH',
      event_name: 'owner_user_reset_token_created',
      request_id: requestId,
      entity_type: 'user',
      entity_id: targetUserId,
      summary: 'Owner issued a 30-minute password reset link for a user.',
      context: {
        target_user_id: targetUserId,
        expires_at: expiresAt,
      },
    }),
    writeAuditLog(supabase, {
      user_id: targetUserId,
      level: 'WARN',
      category: 'AUTH',
      event_name: 'owner_reset_token_issued_for_account',
      request_id: requestId,
      entity_type: 'user',
      entity_id: targetUserId,
      summary: 'A 30-minute password reset link was issued by the server owner.',
      context: { expires_at: expiresAt },
    }),
  ]);

  return {
    token,
    reset_url: resetUrl,
    expires_at: expiresAt,
  };
}

/**
 * Forces sign-out across all devices for a target user by bumping `session_version`,
 * deleting all `push_subscriptions`, and writing a security bell notification.
 */
export async function ownerSignoutAllUser(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  targetUserId: string;
  requestId: string;
}): Promise<{ ok: true; user_id: string; session_version: number }> {
  const { supabase, ownerUserId, targetUserId, requestId } = params;

  const { data: target, error: fetchErr } = await supabase
    .from('users')
    .select('id, session_version')
    .eq('id', targetUserId)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to fetch target user: ${fetchErr.message}`);
  }
  if (!target) {
    throw new ServiceError(404, 'USER_NOT_FOUND', 'Target user not found.');
  }

  const currentVersion = Number(target.session_version ?? 1);
  const nextVersion = currentVersion + 1;

  const { data: updated, error: updateErr } = await supabase
    .from('users')
    .update({ session_version: nextVersion })
    .eq('id', targetUserId)
    .eq('session_version', currentVersion)
    .select('id, session_version')
    .maybeSingle();

  if (updateErr) {
    throw new Error(`Failed to bump user session_version: ${updateErr.message}`);
  }
  if (!updated) {
    throw new ServiceError(
      409,
      'CONFLICT',
      'User session version changed concurrently; please retry.',
    );
  }

  const { error: pushErr } = await supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', targetUserId);

  if (pushErr) {
    throw new Error(
      `Failed to delete target user push subscriptions: ${pushErr.message}`,
    );
  }

  await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', targetUserId)
    .is('used_at', null);

  await writeUserNotification({
    supabase,
    userId: targetUserId,
    kind: 'security',
    title: 'تم تسجيل الخروج من جميع الأجهزة',
    body: 'تم إنهاء جميع جلساتك النشطة من قِبل مسؤول السيرفر. يرجى تسجيل الدخول مجدداً.',
    ctaHref: '/?view=settings&section=account',
    bestEffort: true,
  });

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'owner_user_signout_all',
    request_id: requestId,
    entity_type: 'user',
    entity_id: targetUserId,
    summary: 'Owner forced sign-out on all devices for a user.',
    context: {
      target_user_id: targetUserId,
      new_session_version: nextVersion,
    },
  });

  return {
    ok: true,
    user_id: targetUserId,
    session_version: nextVersion,
  };
}

/**
 * Lists all announcements for the Owner Panel.
 */
export async function listOwnerAnnouncements(params: {
  supabase: SupabaseClient;
}): Promise<{ announcements: AnnouncementItem[] }> {
  const { supabase } = params;
  const queryBase = supabase
    .from('announcements')
    .select(
      'id, title, body, display_mode, cta_label, cta_href, is_active, expires_at, created_at, updated_at',
    )
    .order('created_at', { ascending: false });
  const { data, error } =
    typeof (queryBase as unknown as { limit?: unknown }).limit === 'function'
      ? await queryBase.limit(200)
      : await queryBase;

  if (error) {
    throw new Error(`Failed to list announcements: ${error.message}`);
  }

  return {
    announcements: (data ?? []).map((row) =>
      mapAnnouncementRow(row as Record<string, unknown>),
    ),
  };
}

/**
 * Creates a new owner announcement with strict `isSafeInternalHref` validation.
 */
export async function createOwnerAnnouncement(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  input: z.infer<typeof CreateAnnouncementSchema>;
  requestId: string;
}): Promise<{ announcement: AnnouncementItem }> {
  const { supabase, ownerUserId, input, requestId } = params;
  const cta = validateAndNormalizeAnnouncementCta({
    ctaHref: input.cta_href,
    ctaLabel: input.cta_label,
  });

  const { data, error } = await supabase
    .from('announcements')
    .insert({
      title: input.title,
      body: input.body,
      display_mode: input.display_mode,
      cta_label: cta.cta_label,
      cta_href: cta.cta_href,
      is_active: input.is_active,
      expires_at: input.expires_at ?? null,
      created_by: ownerUserId,
    })
    .select(
      'id, title, body, display_mode, cta_label, cta_href, is_active, expires_at, created_at, updated_at',
    )
    .single();

  if (error || !data) {
    throw new Error(
      `Failed to create announcement: ${error?.message ?? 'No row returned'}`,
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'owner_announcement_created',
    request_id: requestId,
    entity_type: 'announcement',
    entity_id: String(data.id),
    summary: 'Owner created an announcement.',
    context: {
      display_mode: data.display_mode,
      is_active: data.is_active,
    },
  });

  return {
    announcement: mapAnnouncementRow(data as Record<string, unknown>),
  };
}

/**
 * Updates an existing announcement with strict `isSafeInternalHref` validation.
 */
export async function updateOwnerAnnouncement(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  announcementId: string;
  patch: z.infer<typeof UpdateAnnouncementSchema>;
  requestId: string;
}): Promise<{ announcement: AnnouncementItem }> {
  const { supabase, ownerUserId, announcementId, patch, requestId } = params;
  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (patch.title !== undefined) updates.title = patch.title;
  if (patch.body !== undefined) updates.body = patch.body;
  if (patch.display_mode !== undefined) updates.display_mode = patch.display_mode;
  if (patch.is_active !== undefined) updates.is_active = patch.is_active;
  if (patch.expires_at !== undefined) updates.expires_at = patch.expires_at;

  if (patch.cta_href !== undefined) {
    const cta = validateAndNormalizeAnnouncementCta({
      ctaHref: patch.cta_href,
      ctaLabel: patch.cta_label,
    });
    updates.cta_href = cta.cta_href;
    if (cta.cta_href === null) {
      updates.cta_label = null;
    } else if (patch.cta_label !== undefined) {
      updates.cta_label = cta.cta_label;
    }
  } else if (patch.cta_label !== undefined) {
    updates.cta_label =
      patch.cta_label && patch.cta_label.length > 0 ? patch.cta_label : null;
  }

  const { data, error } = await supabase
    .from('announcements')
    .update(updates)
    .eq('id', announcementId)
    .select(
      'id, title, body, display_mode, cta_label, cta_href, is_active, expires_at, created_at, updated_at',
    )
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to update announcement: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(
      404,
      'ANNOUNCEMENT_NOT_FOUND',
      'Announcement not found.',
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'owner_announcement_updated',
    request_id: requestId,
    entity_type: 'announcement',
    entity_id: announcementId,
    summary: 'Owner updated an announcement.',
    context: {
      is_active: data.is_active,
      display_mode: data.display_mode,
    },
  });

  return {
    announcement: mapAnnouncementRow(data as Record<string, unknown>),
  };
}

/**
 * Deletes an announcement by ID.
 */
export async function deleteOwnerAnnouncement(params: {
  supabase: SupabaseClient;
  ownerUserId: string;
  announcementId: string;
  requestId: string;
}): Promise<{ ok: true; id: string }> {
  const { supabase, ownerUserId, announcementId, requestId } = params;

  const { data, error } = await supabase
    .from('announcements')
    .delete()
    .eq('id', announcementId)
    .select('id')
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to delete announcement: ${error.message}`);
  }
  if (!data) {
    throw new ServiceError(
      404,
      'ANNOUNCEMENT_NOT_FOUND',
      'Announcement not found.',
    );
  }

  await writeAuditLog(supabase, {
    user_id: ownerUserId,
    level: 'INFO',
    category: 'SYSTEM',
    event_name: 'owner_announcement_deleted',
    request_id: requestId,
    entity_type: 'announcement',
    entity_id: announcementId,
    summary: 'Owner deleted an announcement.',
  });

  return { ok: true, id: announcementId };
}
