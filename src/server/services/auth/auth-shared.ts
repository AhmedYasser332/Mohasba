import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/domain/auth-rules';
import { APP_VERSION, MIN_CLIENT_VERSION } from '@/domain/changelog';
import { getLiveRuntimeLimits } from '../runtime-policy-cache';
import {
  AllowedAuthMethodsSchema,
  RegistrationModeSchema,
  type AllowedAuthMethods,
  type RegistrationMode,
} from '@/domain/types';
import type { AuthenticatedUser } from '../../access/guard';
import {
  isFeedbackConfigured,
  isFeedbackGitHubConfigured,
  isFeedbackTelegramConfigured,
  isGoogleOAuthConfigured,
  isTurnstileConfigured,
  type RuntimeConfig,
} from '../../config';
import { toHex } from '../../security/encoding';
import { writeUserNotification } from '../notifications-service';
import { buildPushEndpointCandidates } from '../web-push-service';

export const GOOGLE_ONLY_HASH = '!GOOGLE_ONLY!';

export function getPasswordCheckBucketKey(userId: string): string {
  return `pwchange:user:${userId}`;
}

export type AuthServiceResult =
  | {
      ok: true;
      user: AuthUser;
      token: string;
      sessionVersion?: number;
      recoveryCodes?: string[];
      remainingCodes?: number;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      headers?: Record<string, string>;
    };

export type AuthProfileResult =
  | {
      ok: true;
      user: AuthUser;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      headers?: Record<string, string>;
    };

export interface AuthSystemPolicy {
  registration_mode: RegistrationMode;
  allowed_auth_methods: AllowedAuthMethods;
  max_users: number | null;
  env_invite_fallback_disabled: boolean;
}

export interface PublicAuthConfig {
  google_enabled: boolean;
  registration_mode: RegistrationMode;
  allowed_auth_methods: AllowedAuthMethods;
  app_version: string;
  min_client_version: string;
  support_url: string | null;
  turnstile_site_key: string | null;
  feedback_enabled: boolean;
  feedback_channels?: { telegram: boolean; github: boolean; max_images?: number };
}

const encoder = new TextEncoder();

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return toHex(new Uint8Array(digest));
}

export function buildAuthUserFromRow(
  row: {
    id: unknown;
    username: unknown;
    display_name?: unknown;
    birth_year?: unknown;
    gender?: unknown;
    telegram_handle?: unknown;
    whatsapp_phone?: unknown;
    profile_onboarding_completed?: unknown;
    password_hash?: unknown;
    google_sub?: unknown;
    google_email?: unknown;
  },
  config: RuntimeConfig,
): AuthUser {
  const username = String(row.username);
  const displayName =
    typeof row.display_name === 'string' && row.display_name.trim().length > 0
      ? row.display_name.trim()
      : null;
  const googleSub =
    typeof row.google_sub === 'string' && row.google_sub.trim().length > 0
      ? row.google_sub.trim()
      : null;
  const googleEmail =
    typeof row.google_email === 'string' && row.google_email.trim().length > 0
      ? row.google_email.trim()
      : null;
  const passwordHash = String(row.password_hash ?? '');
  const birthYear =
    typeof row.birth_year === 'number' && Number.isInteger(row.birth_year)
      ? row.birth_year
      : null;
  const gender =
    row.gender === 'male' || row.gender === 'female' ? row.gender : null;
  const telegramHandle =
    typeof row.telegram_handle === 'string' && row.telegram_handle.trim().length > 0
      ? row.telegram_handle.trim()
      : null;
  const whatsappPhone =
    typeof row.whatsapp_phone === 'string' && row.whatsapp_phone.trim().length > 0
      ? row.whatsapp_phone.trim()
      : null;

  return {
    id: String(row.id),
    username,
    display_name: displayName,
    birth_year: birthYear,
    gender,
    telegram_handle: telegramHandle,
    whatsapp_phone: whatsappPhone,
    profile_onboarding_completed:
      typeof row.profile_onboarding_completed === 'boolean'
        ? row.profile_onboarding_completed
        : true,
    is_owner: Boolean(
      config.ownerUsername && username.toLowerCase() === config.ownerUsername,
    ),
    has_password:
      passwordHash.startsWith('pbkdf2_sha256$') ||
      passwordHash.startsWith('scrypt$'),
    google_linked: Boolean(googleSub),
    google_email: googleEmail,
  };
}

export function toAuthUser(user: AuthenticatedUser): AuthUser {
  return {
    id: user.id,
    username: user.username,
    display_name: user.displayName,
    is_owner: user.isOwner,
    has_password: user.hasPassword,
    google_linked: user.googleLinked,
    google_email: user.googleEmail,
  };
}

export async function writeSecurityNotification(
  supabase: SupabaseClient,
  params: {
    userId: string;
    title: string;
    body: string;
    ctaHref?: string | null;
  },
): Promise<void> {
  await writeUserNotification({
    supabase,
    userId: params.userId,
    kind: 'security',
    title: params.title,
    body: params.body,
    ctaHref: params.ctaHref ?? '/?view=settings&section=account',
    bestEffort: true,
  });
}

export async function loadAuthSystemPolicy(
  supabase: SupabaseClient,
): Promise<AuthSystemPolicy> {
  const { data, error } = await supabase
    .from('system_state')
    .select(
      'registration_mode, allowed_auth_methods, max_users, env_invite_fallback_disabled',
    )
    .eq('id', 1)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed loading system policy: ${error.message}`);
  }

  const parsedReg = RegistrationModeSchema.safeParse(data?.registration_mode);
  const parsedAuth = AllowedAuthMethodsSchema.safeParse(
    data?.allowed_auth_methods,
  );
  const rawMax = data?.max_users;
  const maxUsers =
    rawMax === null || rawMax === undefined
      ? null
      : Number.isInteger(Number(rawMax)) && Number(rawMax) >= 1
        ? Number(rawMax)
        : null;

  return {
    registration_mode: parsedReg.success ? parsedReg.data : 'invite_only',
    allowed_auth_methods: parsedAuth.success ? parsedAuth.data : 'both',
    max_users: maxUsers,
    env_invite_fallback_disabled: Boolean(data?.env_invite_fallback_disabled),
  };
}

export async function getAuthConfig(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
}): Promise<PublicAuthConfig> {
  const [policy, { limits }] = await Promise.all([
    loadAuthSystemPolicy(params.supabase),
    getLiveRuntimeLimits({ supabase: params.supabase, config: params.config }),
  ]);
  return {
    google_enabled: isGoogleOAuthConfigured(params.config),
    registration_mode: policy.registration_mode,
    allowed_auth_methods: policy.allowed_auth_methods,
    app_version: APP_VERSION,
    min_client_version: params.config.minClientVersion ?? MIN_CLIENT_VERSION,
    support_url: params.config.supportUrl ?? null,
    turnstile_site_key: isTurnstileConfigured(params.config)
      ? (params.config.turnstileSiteKey ?? null)
      : null,
    feedback_enabled:
      limits.feedback_enabled && isFeedbackConfigured(params.config),
    feedback_channels: {
      telegram: isFeedbackTelegramConfigured(params.config),
      github: isFeedbackGitHubConfigured(params.config),
      max_images: limits.feedback_max_images,
    },
  };
}

export async function advanceAndPrunePushSubscriptions(params: {
  supabase: SupabaseClient;
  userId: string;
  newSessionVersion: number;
  currentPushEndpoint?: string | null;
}): Promise<void> {
  const { supabase, userId, newSessionVersion, currentPushEndpoint } = params;
  const candidates = currentPushEndpoint
    ? buildPushEndpointCandidates(currentPushEndpoint)
    : [];

  // Advance caller's current device subscription FIRST so it is preserved
  if (candidates.length > 0) {
    await supabase
      .from('push_subscriptions')
      .update({ session_version: newSessionVersion })
      .eq('user_id', userId)
      .in('endpoint', candidates);
  }

  // Delete all other subscriptions belonging to older sessions
  await supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', userId)
    .lt('session_version', newSessionVersion);
}
