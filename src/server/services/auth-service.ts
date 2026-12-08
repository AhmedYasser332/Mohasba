import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuthUser } from '@/domain/auth-rules';
import { APP_VERSION } from '@/domain/changelog';
import {
  AllowedAuthMethodsSchema,
  RegistrationModeSchema,
  type AllowedAuthMethods,
  type RegistrationMode,
} from '@/domain/types';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  clearRateLimitBucket,
  constantTimeStringEqual,
  createSessionToken,
  hashRateLimitInput,
  recordRateLimitFailure,
  type AuthenticatedUser,
} from '../access/guard';
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from '../access/password';
import { isGoogleOAuthConfigured, type RuntimeConfig } from '../config';
import { writeAuditLog } from '../observability/logger';
import { toHex } from '../security/encoding';
import { writeUserNotification } from './notifications-service';
import {
  hashRecoveryCode,
  isValidRecoveryCodeFormat,
  replaceUserRecoveryCodes,
} from './recovery-codes';
import { buildPushEndpointCandidates } from './web-push-service';

export const GOOGLE_ONLY_HASH = '!GOOGLE_ONLY!';

function getPasswordCheckBucketKey(userId: string): string {
  return `pwchange:user:${userId}`;
}

export type AuthServiceResult =
  | {
      ok: true;
      user: AuthUser;
      token: string;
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
  support_url: string | null;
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

  return {
    id: String(row.id),
    username,
    display_name: displayName,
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
  const policy = await loadAuthSystemPolicy(params.supabase);
  return {
    google_enabled: isGoogleOAuthConfigured(params.config),
    registration_mode: policy.registration_mode,
    allowed_auth_methods: policy.allowed_auth_methods,
    app_version: APP_VERSION,
    support_url: params.config.supportUrl ?? null,
  };
}

type InviteResolution =
  | { ok: true; inviteCodeId: string | null; usedEnvInviteFallback?: boolean }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      recordRateLimit: boolean;
    };

async function resolveInviteCodeForRegistration(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  policy: AuthSystemPolicy;
  inviteCode: string;
}): Promise<InviteResolution> {
  const { supabase, config, policy, inviteCode } = params;

  if (policy.registration_mode === 'open') {
    return { ok: true, inviteCodeId: null };
  }

  const trimmed = inviteCode.trim();

  const { count, error: countErr } = await supabase
    .from('invite_codes')
    .select('id', { count: 'exact', head: true });

  if (countErr) {
    throw new Error(`Failed counting invite codes: ${countErr.message}`);
  }

  const dbInviteCount = count ?? 0;

  // .env INVITE_CODE fallback works STRICTLY when !env_invite_fallback_disabled AND invite_codes count === 0
  if (!policy.env_invite_fallback_disabled && dbInviteCount === 0) {
    if (!config.inviteCode) {
      return {
        ok: false,
        status: 403,
        code: 'REGISTRATION_DISABLED',
        message: 'Account registration is currently disabled.',
        recordRateLimit: false,
      };
    }

    if (!trimmed) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_INVITE_CODE',
        message: 'Invalid invite code.',
        recordRateLimit: true,
      };
    }

    const matches = await constantTimeStringEqual(trimmed, config.inviteCode);
    if (!matches) {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_INVITE_CODE',
        message: 'Invalid invite code.',
        recordRateLimit: true,
      };
    }

    return { ok: true, inviteCodeId: null, usedEnvInviteFallback: true };
  }

  if (!trimmed) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_INVITE_CODE',
      message: 'Invite code is required.',
      recordRateLimit: true,
    };
  }

  const normalizedCode = trimmed.toUpperCase();
  const { data: inviteRow, error: lookupErr } = await supabase
    .from('invite_codes')
    .select('id, is_active, expires_at, max_uses, uses_count')
    .eq('code', normalizedCode)
    .maybeSingle();

  if (lookupErr) {
    throw new Error(`Failed verifying invite code: ${lookupErr.message}`);
  }

  if (
    !inviteRow ||
    inviteRow.is_active !== true ||
    (inviteRow.expires_at &&
      Date.parse(String(inviteRow.expires_at)) <= Date.now())
  ) {
    return {
      ok: false,
      status: 403,
      code: 'INVALID_INVITE_CODE',
      message: 'Invalid or expired invite code.',
      recordRateLimit: true,
    };
  }

  if (
    inviteRow.max_uses !== null &&
    inviteRow.max_uses !== undefined &&
    Number(inviteRow.uses_count ?? 0) >= Number(inviteRow.max_uses)
  ) {
    return {
      ok: false,
      status: 403,
      code: 'INVITE_EXHAUSTED',
      message: 'This invite code has reached its usage limit.',
      recordRateLimit: true,
    };
  }

  return { ok: true, inviteCodeId: String(inviteRow.id) };
}

async function recordRegisterFailure(params: {
  supabase: SupabaseClient;
  ipBucket: string | null;
  ipHash: string | null;
  requestId: string;
}): Promise<AuthServiceResult | null> {
  const { supabase, ipBucket, ipHash, requestId } = params;
  const failure = await recordRateLimitFailure(
    supabase,
    ipBucket,
    RATE_LIMIT_POLICIES.registerIp,
  );
  if (failure.nowLocked) {
    await writeAuditLog(supabase, {
      level: 'WARN',
      category: 'AUTH',
      event_name: 'register_rate_limited',
      request_id: requestId,
      summary: 'Registration temporarily rate-limited after repeated failures.',
      context: {
        ip_hash_prefix: ipHash ? ipHash.slice(0, 12) : null,
        attempts: failure.attempts,
      },
    });
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many registration attempts. Try again shortly.',
      headers: { 'Retry-After': String(failure.retryAfterSec) },
    };
  }
  return null;
}

async function createAccountWithPolicy(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  resolvePasswordHash: () => Promise<string>;
  displayName?: string | null;
  googleSub?: string | null;
  googleEmail?: string | null;
  inviteCode: string;
  authMethod: 'password' | 'google';
  requestId: string;
}): Promise<AuthServiceResult> {
  const {
    supabase,
    config,
    ipHash,
    username,
    resolvePasswordHash,
    displayName = null,
    googleSub = null,
    googleEmail = null,
    inviteCode,
    authMethod,
    requestId,
  } = params;

  const ipBucket = ipHash ? `register:ip:${ipHash}` : null;
  const signupVelocityIpBucket = ipHash ? `signup:ip:${ipHash}` : null;
  const signupGlobalOpenBucket = 'signup:global:open';

  const [rateState, velocityIpState] = await Promise.all([
    checkRateLimitBucket(supabase, ipBucket),
    checkRateLimitBucket(supabase, signupVelocityIpBucket),
  ]);
  if (rateState.locked || velocityIpState.locked) {
    const retryAfterSec = Math.max(
      rateState.retryAfterSec,
      velocityIpState.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many registration attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  // Reserve configured OWNER_USERNAME from public self-registration (SEC-P2-03)
  if (
    config.ownerUsername &&
    username.toLowerCase() === config.ownerUsername.toLowerCase()
  ) {
    return {
      ok: false,
      status: 403,
      code: 'USERNAME_RESERVED',
      message: 'This username is reserved by server configuration.',
    };
  }

  const policy = await loadAuthSystemPolicy(supabase);

  if (policy.registration_mode === 'open') {
    const globalOpenState = await checkRateLimitBucket(
      supabase,
      signupGlobalOpenBucket,
    );
    if (globalOpenState.locked) {
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Registration is temporarily busy. Please try again shortly.',
        headers: { 'Retry-After': String(globalOpenState.retryAfterSec) },
      };
    }
  }

  if (policy.registration_mode === 'closed') {
    return {
      ok: false,
      status: 403,
      code: 'REGISTRATION_DISABLED',
      message: 'Account registration is currently disabled.',
    };
  }

  if (
    authMethod === 'password' &&
    policy.allowed_auth_methods === 'google_only'
  ) {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_METHOD_NOT_ALLOWED',
      message:
        'Password registration is currently disabled. Please sign up with Google.',
    };
  }

  if (
    authMethod === 'google' &&
    policy.allowed_auth_methods === 'password_only'
  ) {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_METHOD_NOT_ALLOWED',
      message:
        'Google registration is currently disabled. Please sign up with username and password.',
    };
  }

  const inviteRes = await resolveInviteCodeForRegistration({
    supabase,
    config,
    policy,
    inviteCode,
  });

  if (!inviteRes.ok) {
    if (inviteRes.recordRateLimit) {
      const lockedRes = await recordRegisterFailure({
        supabase,
        ipBucket,
        ipHash,
        requestId,
      });
      if (lockedRes) {
        return lockedRes;
      }
    }
    return {
      ok: false,
      status: inviteRes.status,
      code: inviteRes.code,
      message: inviteRes.message,
    };
  }

  // Pre-check username & google_sub conflicts BEFORE consuming 1-hour signupVelocityIp slots
  // or running 600k PBKDF2 so picking an already-taken username never triggers a 1-hour IP lock.
  const { data: existingUsernameRow, error: usernameCheckErr } = await supabase
    .from('users')
    .select('id')
    .eq('username', username)
    .maybeSingle();

  if (usernameCheckErr) {
    throw new Error(`Failed checking username availability: ${usernameCheckErr.message}`);
  }
  if (existingUsernameRow) {
    const lockedRes = await recordRegisterFailure({
      supabase,
      ipBucket,
      ipHash,
      requestId,
    });
    if (lockedRes) return lockedRes;
    return {
      ok: false,
      status: 409,
      code: 'USERNAME_TAKEN',
      message: 'Username is already taken.',
    };
  }

  if (googleSub) {
    const { data: existingGoogleRow, error: googleSubCheckErr } = await supabase
      .from('users')
      .select('id')
      .eq('google_sub', googleSub)
      .maybeSingle();

    if (googleSubCheckErr) {
      throw new Error(`Failed checking Google account availability: ${googleSubCheckErr.message}`);
    }
    if (existingGoogleRow) {
      return {
        ok: false,
        status: 409,
        code: 'GOOGLE_ACCOUNT_ALREADY_LINKED',
        message: 'This Google account is already linked to another user.',
      };
    }
  }

  // Atomically reserve signup velocity slots BEFORE 600k PBKDF2 so parallel signup
  // bursts cannot bypass velocity caps during the hashing window.
  const [velIpRes, velGlobalRes] = await Promise.all([
    recordRateLimitFailure(
      supabase,
      signupVelocityIpBucket,
      RATE_LIMIT_POLICIES.signupVelocityIp,
    ),
    policy.registration_mode === 'open'
      ? recordRateLimitFailure(
          supabase,
          signupGlobalOpenBucket,
          RATE_LIMIT_POLICIES.signupVelocityGlobalOpen,
        )
      : Promise.resolve({ nowLocked: false, attempts: 0, retryAfterSec: 0 }),
  ]);

  const ipVelocityExceeded =
    velIpRes.attempts > RATE_LIMIT_POLICIES.signupVelocityIp.maxAttempts;
  const globalVelocityExceeded =
    policy.registration_mode === 'open' &&
    velGlobalRes.attempts >
      RATE_LIMIT_POLICIES.signupVelocityGlobalOpen.maxAttempts;

  if (ipVelocityExceeded || globalVelocityExceeded) {
    const retryAfterSec = Math.max(
      velIpRes.retryAfterSec,
      velGlobalRes.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many registration attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  // Hash password ONLY after rate-limit, policy, velocity, and invite checks pass to prevent PBKDF2 CPU DoS
  const passwordHash = await resolvePasswordHash();

  const { data, error } = await supabase.rpc(
    'create_user_with_settings_atomic_v2',
    {
      p_username: username,
      p_password_hash: passwordHash,
      p_display_name: displayName ?? null,
      p_google_sub: googleSub ?? null,
      p_google_email: googleEmail ?? null,
      p_invite_code_id: inviteRes.inviteCodeId,
      p_enforce_max_users: true,
      p_initial_changelog_version: APP_VERSION,
      p_auth_method: authMethod,
      p_enforce_registration_policy: true,
      p_used_env_invite_fallback: Boolean(inviteRes.usedEnvInviteFallback),
    },
  );

  if (error) {
    throw new Error(`Failed to register user: ${error.message}`);
  }

  const result = data as
    | {
        outcome?: string;
        user?: {
          id?: string;
          username?: string;
          display_name?: string | null;
          session_version?: number;
        };
      }
    | null
    | undefined;

  if (result?.outcome === 'registration_closed') {
    return {
      ok: false,
      status: 403,
      code: 'REGISTRATION_DISABLED',
      message: 'Account registration is currently disabled.',
    };
  }

  if (result?.outcome === 'auth_method_not_allowed') {
    return {
      ok: false,
      status: 403,
      code: 'AUTH_METHOD_NOT_ALLOWED',
      message: 'This registration method is not allowed by server policy.',
    };
  }

  if (result?.outcome === 'user_limit_reached') {
    return {
      ok: false,
      status: 403,
      code: 'USER_LIMIT_REACHED',
      message: 'Maximum number of accounts on this server has been reached.',
    };
  }

  if (result?.outcome === 'invite_invalid') {
    const lockedRes = await recordRegisterFailure({
      supabase,
      ipBucket,
      ipHash,
      requestId,
    });
    if (lockedRes) return lockedRes;
    return {
      ok: false,
      status: 403,
      code: 'INVALID_INVITE_CODE',
      message: 'Invalid or expired invite code.',
    };
  }

  if (result?.outcome === 'invite_exhausted') {
    const lockedRes = await recordRegisterFailure({
      supabase,
      ipBucket,
      ipHash,
      requestId,
    });
    if (lockedRes) return lockedRes;
    return {
      ok: false,
      status: 403,
      code: 'INVITE_EXHAUSTED',
      message: 'This invite code has reached its usage limit.',
    };
  }

  if (result?.outcome === 'username_taken') {
    const lockedRes = await recordRegisterFailure({
      supabase,
      ipBucket,
      ipHash,
      requestId,
    });
    if (lockedRes) return lockedRes;
    return {
      ok: false,
      status: 409,
      code: 'USERNAME_TAKEN',
      message: 'Username is already taken.',
    };
  }

  if (result?.outcome === 'google_sub_taken') {
    return {
      ok: false,
      status: 409,
      code: 'GOOGLE_ACCOUNT_ALREADY_LINKED',
      message: 'This Google account is already linked to another user.',
    };
  }

  if (
    result?.outcome !== 'created' ||
    !result.user?.id ||
    !result.user?.username
  ) {
    throw new Error(
      'Unexpected response from create_user_with_settings_atomic_v2.',
    );
  }

  await clearRateLimitBucket(supabase, ipBucket);

  const createdUser = buildAuthUserFromRow(
    {
      id: result.user.id,
      username: result.user.username,
      display_name: result.user.display_name ?? displayName ?? null,
      password_hash: passwordHash,
      google_sub: googleSub,
      google_email: googleEmail,
    },
    config,
  );
  const sessionVersion = Number(result.user.session_version ?? 1);
  const token = await createSessionToken(config, {
    id: createdUser.id,
    sessionVersion,
  });

  await writeAuditLog(supabase, {
    user_id: createdUser.id,
    level: 'INFO',
    category: 'AUTH',
    event_name:
      authMethod === 'google'
        ? 'google_register_succeeded'
        : 'register_succeeded',
    request_id: requestId,
    summary: `Account @${createdUser.username} registered (${authMethod}).`,
    context: {
      auth_method: authMethod,
      has_ip: Boolean(ipHash),
      used_db_invite: Boolean(inviteRes.inviteCodeId),
    },
  });

  return {
    ok: true,
    user: createdUser,
    token,
  };
}

export async function registerUser(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  password: string;
  displayName?: string | null;
  inviteCode?: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const res = await createAccountWithPolicy({
    supabase: params.supabase,
    config: params.config,
    ipHash: params.ipHash,
    username: params.username,
    resolvePasswordHash: () => hashPassword(params.password),
    displayName: params.displayName ?? null,
    googleSub: null,
    googleEmail: null,
    inviteCode: params.inviteCode ?? '',
    authMethod: 'password',
    requestId: params.requestId,
  });
  if (!res.ok) return res;

  // Generate 8 one-time recovery codes for password signups (best-effort if RPC absent in old mock DBs)
  let recoveryCodes: string[] = [];
  try {
    recoveryCodes = await replaceUserRecoveryCodes(params.supabase, res.user.id);
  } catch (err) {
    recoveryCodes = [];
    console.warn('[Mohasba] Failed generating initial recovery codes on signup:', {
      requestId: params.requestId,
      userId: res.user.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    ...res,
    recoveryCodes,
  };
}

export async function completeGoogleSignup(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  displayName?: string | null;
  inviteCode?: string;
  googleSub: string;
  googleEmail: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  return createAccountWithPolicy({
    supabase: params.supabase,
    config: params.config,
    ipHash: params.ipHash,
    username: params.username,
    resolvePasswordHash: async () => GOOGLE_ONLY_HASH,
    displayName: params.displayName ?? null,
    googleSub: params.googleSub,
    googleEmail: params.googleEmail,
    inviteCode: params.inviteCode ?? '',
    authMethod: 'google',
    requestId: params.requestId,
  });
}

export async function loginUser(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  password: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const { supabase, config, ipHash, username, password, requestId } = params;

  const rateSalt = config.sessionSecret ?? config.cronSecret;
  const userHash = await hashRateLimitInput(username, rateSalt);
  const ipBucket = ipHash ? `login:ip:${ipHash}` : null;
  const userBucket = `login:user:${userHash}`;
  const ipUserBucket = ipHash ? `login:ip_user:${ipHash}:${userHash}` : null;

  const [ipUserRate, userRate, ipRate] = await Promise.all([
    checkRateLimitBucket(supabase, ipUserBucket),
    checkRateLimitBucket(supabase, userBucket),
    checkRateLimitBucket(supabase, ipBucket),
  ]);

  if (ipUserRate.locked || userRate.locked || ipRate.locked) {
    const retryAfterSec = Math.max(
      ipUserRate.retryAfterSec,
      userRate.retryAfterSec,
      ipRate.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many failed login attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const { data: userRow, error } = await supabase
    .from('users')
    .select(
      'id, username, display_name, google_sub, google_email, password_hash, session_version, is_active',
    )
    .eq('username', username)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed querying user account: ${error.message}`);
  }

  const storedHash =
    userRow && userRow.is_active === true ? String(userRow.password_hash) : null;
  const passwordValid = await verifyPassword(password, storedHash);

  if (!userRow || userRow.is_active !== true || !passwordValid) {
    const [ipUserFail, userFail, ipFail] = await Promise.all([
      recordRateLimitFailure(
        supabase,
        ipUserBucket,
        RATE_LIMIT_POLICIES.loginIpUser,
      ),
      recordRateLimitFailure(
        supabase,
        userBucket,
        RATE_LIMIT_POLICIES.loginUser,
      ),
      recordRateLimitFailure(supabase, ipBucket, RATE_LIMIT_POLICIES.loginIp),
    ]);

    if (ipUserFail.nowLocked || userFail.nowLocked || ipFail.nowLocked) {
      const retryAfterSec = Math.max(
        ipUserFail.retryAfterSec,
        userFail.retryAfterSec,
        ipFail.retryAfterSec,
        1,
      );
      await writeAuditLog(supabase, {
        user_id: userRow?.id ? String(userRow.id) : null,
        level: 'WARN',
        category: 'AUTH',
        event_name: 'login_rate_limited',
        request_id: requestId,
        summary: 'Login temporarily rate-limited after consecutive failures.',
        context: {
          ip_hash_prefix: ipHash ? ipHash.slice(0, 12) : null,
          attempts: Math.max(
            ipUserFail.attempts,
            userFail.attempts,
            ipFail.attempts,
          ),
        },
      });
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many failed login attempts. Try again shortly.',
        headers: { 'Retry-After': String(retryAfterSec) },
      };
    }

    return {
      ok: false,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid username or password.',
    };
  }

  await Promise.all([
    clearRateLimitBucket(supabase, ipUserBucket),
    clearRateLimitBucket(supabase, userBucket),
  ]);

  const nowIso = new Date().toISOString();
  const loginUpdates: Record<string, unknown> = { last_seen_at: nowIso };
  if (needsPasswordRehash(storedHash)) {
    try {
      loginUpdates.password_hash = await hashPassword(password);
    } catch {
      // non-fatal
    }
  }

  const authedUser = buildAuthUserFromRow(userRow, config);
  const sessionVersion = Number(userRow.session_version ?? 1);
  const token = await createSessionToken(config, {
    id: authedUser.id,
    sessionVersion,
  });

  try {
    await supabase
      .from('users')
      .update(loginUpdates)
      .eq('id', authedUser.id);
  } catch {
    // ignore best-effort activity update errors
  }

  await writeAuditLog(supabase, {
    user_id: authedUser.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'login_succeeded',
    request_id: requestId,
    summary: `Account @${authedUser.username} signed in.`,
    context: { has_ip: Boolean(ipHash) },
  });

  return {
    ok: true,
    user: authedUser,
    token,
  };
}

async function advanceAndPrunePushSubscriptions(params: {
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

export async function changeUserPassword(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  currentPassword?: string;
  newPassword: string;
  currentPushEndpoint?: string | null;
  allowGoogleReauthBypass?: boolean;
  requestId: string;
}): Promise<AuthServiceResult> {
  const {
    supabase,
    config,
    user,
    currentPassword,
    newPassword,
    currentPushEndpoint,
    allowGoogleReauthBypass = false,
    requestId,
  } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many password change attempts. Try again shortly.',
      headers: { 'Retry-After': String(rateState.retryAfterSec) },
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select('password_hash, session_version, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(
      `Failed loading account for password change: ${fetchErr.message}`,
    );
  }

  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
    };
  }

  // Require fresh Google re-auth proof strictly for Google-only accounts (`!hasPassword`).
  // Accounts that have a password MUST always prove `current_password`, preventing stolen
  // 180-day session cookies from bypassing password verification via Google re-auth.
  const isGoogleOnly = String(userRow.password_hash) === GOOGLE_ONLY_HASH;
  const hasFreshGoogleReauth =
    isGoogleOnly && allowGoogleReauthBypass && user.googleLinked;

  if (isGoogleOnly) {
    if (!hasFreshGoogleReauth) {
      return {
        ok: false,
        status: 403,
        code: 'GOOGLE_REAUTH_REQUIRED',
        message:
          'Please confirm your identity with Google before setting a password.',
      };
    }
  } else if (!hasFreshGoogleReauth) {
    if (!currentPassword) {
      return {
        ok: false,
        status: 400,
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Current password is required.',
      };
    }

    const currentValid = await verifyPassword(
      currentPassword,
      String(userRow.password_hash),
    );
    if (!currentValid) {
      const failure = await recordRateLimitFailure(
        supabase,
        pwBucket,
        RATE_LIMIT_POLICIES.pwChangeUser,
      );
      if (failure.nowLocked) {
        await writeAuditLog(supabase, {
          user_id: user.id,
          level: 'WARN',
          category: 'AUTH',
          event_name: 'password_change_rate_limited',
          request_id: requestId,
          summary: 'Password change temporarily rate-limited.',
          context: { attempts: failure.attempts },
        });
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many password change attempts. Try again shortly.',
          headers: { 'Retry-After': String(failure.retryAfterSec) },
        };
      }
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      };
    }
  }

  const newHash = await hashPassword(newPassword);
  const nextSessionVersion = user.sessionVersion + 1;

  // PostgREST-valid Compare-And-Swap on session_version prevents lost updates
  const { data: updated, error: updateErr } = await supabase
    .from('users')
    .update({
      password_hash: newHash,
      session_version: nextSessionVersion,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .eq('session_version', user.sessionVersion)
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, session_version',
    )
    .maybeSingle();

  if (updateErr) {
    throw new Error(`Failed updating password: ${updateErr.message}`);
  }

  if (!updated) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session version changed concurrently. Please sign in again.',
    };
  }

  const rotatedVersion = Number(updated.session_version);

  await advanceAndPrunePushSubscriptions({
    supabase,
    userId: user.id,
    newSessionVersion: rotatedVersion,
    currentPushEndpoint,
  });

  await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', user.id)
    .is('used_at', null);

  await clearRateLimitBucket(supabase, pwBucket);

  const token = await createSessionToken(config, {
    id: user.id,
    sessionVersion: rotatedVersion,
  });

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: isGoogleOnly ? 'تم إنشاء كلمة مرور لحسابك' : 'تم تغيير كلمة المرور',
    body: isGoogleOnly
      ? 'تم إعداد كلمة مرور لحسابك وإنهاء جميع الجلسات الأخرى.'
      : 'تم تحديث كلمة مرور حسابك وإنهاء جميع الجلسات الأخرى بنجاح.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: isGoogleOnly ? 'password_set_for_google_account' : 'password_changed',
    request_id: requestId,
    summary: `Password updated and other sessions revoked for @${user.username}.`,
    context: {
      session_version: rotatedVersion,
      was_google_only: isGoogleOnly,
      preserved_current_push: Boolean(currentPushEndpoint?.trim()),
    },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
    token,
  };
}

export async function signOutAllOtherSessions(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  currentPushEndpoint?: string | null;
  requestId: string;
}): Promise<AuthServiceResult> {
  const { supabase, config, user, currentPushEndpoint, requestId } = params;

  const nextSessionVersion = user.sessionVersion + 1;
  const { data: updated, error: updateErr } = await supabase
    .from('users')
    .update({
      session_version: nextSessionVersion,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .eq('session_version', user.sessionVersion)
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, session_version',
    )
    .maybeSingle();

  if (updateErr) {
    throw new Error(`Failed revoking other sessions: ${updateErr.message}`);
  }

  if (!updated) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session version changed concurrently. Please sign in again.',
    };
  }

  const rotatedVersion = Number(updated.session_version);

  await advanceAndPrunePushSubscriptions({
    supabase,
    userId: user.id,
    newSessionVersion: rotatedVersion,
    currentPushEndpoint,
  });

  await supabase
    .from('password_reset_tokens')
    .delete()
    .eq('user_id', user.id)
    .is('used_at', null);

  const token = await createSessionToken(config, {
    id: user.id,
    sessionVersion: rotatedVersion,
  });

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: 'تسجيل الخروج من جميع الأجهزة الأخرى',
    body: 'تم إنهاء جميع الجلسات الأخرى بنجاح وإبقاء جهازك الحالي متصلاً.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'signout_all_succeeded',
    request_id: requestId,
    summary: `Revoked all other sessions for @${user.username}.`,
    context: {
      session_version: rotatedVersion,
      preserved_current_push: Boolean(currentPushEndpoint?.trim()),
    },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
    token,
  };
}

export async function updateUserProfile(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  displayName: string | null;
  requestId: string;
}): Promise<AuthProfileResult> {
  const { supabase, config, user, displayName, requestId } = params;

  const { data: updated, error } = await supabase
    .from('users')
    .update({
      display_name: displayName,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .select(
      'id, username, display_name, password_hash, google_sub, google_email',
    )
    .maybeSingle();

  if (error) {
    throw new Error(`Failed updating profile: ${error.message}`);
  }

  if (!updated) {
    return {
      ok: false,
      status: 404,
      code: 'NOT_FOUND',
      message: 'User account not found.',
    };
  }

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'profile_updated',
    request_id: requestId,
    summary: `Updated display name for @${user.username}.`,
    context: { has_display_name: Boolean(displayName) },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
  };
}

export async function resetPasswordWithToken(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  token: string;
  newPassword: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const {
    supabase,
    config,
    ipHash,
    username,
    token,
    newPassword,
    requestId,
  } = params;

  const rateSalt = config.sessionSecret ?? config.cronSecret;
  const userHash = await hashRateLimitInput(username, rateSalt);
  const ipBucket = ipHash ? `reset:ip:${ipHash}` : null;
  const ipUserBucket = ipHash
    ? `reset:ip_user:${ipHash}:${userHash}`
    : `reset:user:${userHash}`;

  const [ipRate, ipUserRate] = await Promise.all([
    checkRateLimitBucket(supabase, ipBucket),
    checkRateLimitBucket(supabase, ipUserBucket),
  ]);

  if (ipRate.locked || ipUserRate.locked) {
    const retryAfterSec = Math.max(
      ipRate.retryAfterSec,
      ipUserRate.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many password reset attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const recordResetFailures = async (): Promise<AuthServiceResult> => {
    const [ipFail, ipUserFail] = await Promise.all([
      recordRateLimitFailure(supabase, ipBucket, RATE_LIMIT_POLICIES.resetIp),
      recordRateLimitFailure(
        supabase,
        ipUserBucket,
        RATE_LIMIT_POLICIES.resetIpUser,
      ),
    ]);
    if (ipFail.nowLocked || ipUserFail.nowLocked) {
      const retryAfterSec = Math.max(
        ipFail.retryAfterSec,
        ipUserFail.retryAfterSec,
        1,
      );
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many password reset attempts. Try again shortly.',
        headers: { 'Retry-After': String(retryAfterSec) },
      };
    }
    return {
      ok: false,
      status: 400,
      code: 'INVALID_OR_EXPIRED_RESET_TOKEN',
      message: 'Reset link is invalid, expired, or has already been used.',
    };
  };

  const { data: userRow, error: userErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, session_version, is_active',
    )
    .eq('username', username)
    .maybeSingle();

  if (userErr) {
    throw new Error(`Failed loading user for password reset: ${userErr.message}`);
  }

  if (!userRow || userRow.is_active !== true) {
    return recordResetFailures();
  }

  const tokenHash = await sha256Hex(token.trim());
  const nowIso = new Date().toISOString();

  // Verify token exists & is unused/unexpired BEFORE running 600k PBKDF2 so bogus
  // tokens cannot cause CPU amplification or username-enumeration timing oracles.
  const { data: candidateToken, error: precheckErr } = await supabase
    .from('password_reset_tokens')
    .select('id')
    .eq('token_hash', tokenHash)
    .eq('user_id', userRow.id)
    .is('used_at', null)
    .gt('expires_at', nowIso)
    .maybeSingle();

  if (precheckErr) {
    throw new Error(`Failed checking reset token: ${precheckErr.message}`);
  }

  if (!candidateToken) {
    return recordResetFailures();
  }

  // Pre-hash password BEFORE claiming the single-use token so hashing errors
  // cannot burn the user's reset link prematurely (DB-12).
  const newHash = await hashPassword(newPassword);

  // Atomically claim unused, unexpired reset token bound to this exact user
  const { data: claimedToken, error: claimErr } = await supabase
    .from('password_reset_tokens')
    .update({ used_at: nowIso })
    .eq('token_hash', tokenHash)
    .eq('user_id', userRow.id)
    .is('used_at', null)
    .gt('expires_at', nowIso)
    .select('id')
    .maybeSingle();

  if (claimErr) {
    throw new Error(`Failed verifying reset token: ${claimErr.message}`);
  }

  if (!claimedToken) {
    return recordResetFailures();
  }

  let currentVersion = Number(userRow.session_version ?? 1);
  let updatedRow: {
    id: unknown;
    username: unknown;
    display_name?: unknown;
    password_hash?: unknown;
    google_sub?: unknown;
    google_email?: unknown;
    session_version?: unknown;
  } | null = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const nextVersion = currentVersion + 1;
    const { data: updated, error: updateErr } = await supabase
      .from('users')
      .update({
        password_hash: newHash,
        session_version: nextVersion,
        last_seen_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', userRow.id)
      .eq('session_version', currentVersion)
      .select(
        'id, username, display_name, password_hash, google_sub, google_email, session_version',
      )
      .maybeSingle();

    if (updateErr) {
      throw new Error(`Failed resetting password: ${updateErr.message}`);
    }

    if (updated) {
      updatedRow = updated;
      break;
    }

    const { data: refreshed } = await supabase
      .from('users')
      .select('session_version, is_active')
      .eq('id', userRow.id)
      .maybeSingle();
    if (!refreshed || refreshed.is_active !== true) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_OR_EXPIRED_RESET_TOKEN',
        message: 'Account is inactive.',
      };
    }
    currentVersion = Number(refreshed.session_version ?? currentVersion + 1);
  }

  if (!updatedRow) {
    throw new Error('Failed updating password after claiming reset token.');
  }

  const rotatedVersion = Number(updatedRow.session_version);

  await supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', userRow.id)
    .lt('session_version', rotatedVersion);

  await clearRateLimitBucket(supabase, ipUserBucket);

  const sessionToken = await createSessionToken(config, {
    id: String(userRow.id),
    sessionVersion: rotatedVersion,
  });

  await writeSecurityNotification(supabase, {
    userId: String(userRow.id),
    title: 'تم إعادة تعيين كلمة المرور',
    body: 'تم تحديث كلمة المرور باستخدام رابط إعادة التعيين وإنهاء جميع الجلسات السابقة.',
  });

  await writeAuditLog(supabase, {
    user_id: String(userRow.id),
    level: 'INFO',
    category: 'AUTH',
    event_name: 'password_reset_completed',
    request_id: requestId,
    summary: `Password reset completed for @${String(userRow.username)}.`,
    context: { session_version: rotatedVersion },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updatedRow, config),
    token: sessionToken,
  };
}

export async function unlinkGoogleAccount(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  user: AuthenticatedUser;
  currentPassword?: string;
  requestId: string;
}): Promise<AuthProfileResult> {
  const { supabase, config, user, currentPassword, requestId } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Try again shortly.',
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select(
      'id, username, display_name, password_hash, google_sub, google_email, is_active',
    )
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed loading account for Google unlink: ${fetchErr.message}`);
  }

  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
    };
  }

  const storedHash = String(userRow.password_hash ?? '');
  const hasPassword =
    storedHash.startsWith('pbkdf2_sha256$') || storedHash.startsWith('scrypt$');
  if (!hasPassword) {
    return {
      ok: false,
      status: 400,
      code: 'PASSWORD_REQUIRED_BEFORE_UNLINK',
      message:
        'You must set a password before unlinking your Google account.',
    };
  }

  if (!currentPassword) {
    return {
      ok: false,
      status: 400,
      code: 'CURRENT_PASSWORD_REQUIRED',
      message: 'Current password is required to unlink Google.',
    };
  }

  const valid = await verifyPassword(currentPassword, storedHash);
  if (!valid) {
    await recordRateLimitFailure(
      supabase,
      pwBucket,
      RATE_LIMIT_POLICIES.pwChangeUser,
    );
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CURRENT_PASSWORD',
      message: 'Current password is incorrect.',
    };
  }

  await clearRateLimitBucket(supabase, pwBucket);

  const { data: updated, error: updateErr } = await supabase
    .from('users')
    .update({
      google_sub: null,
      google_email: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .select(
      'id, username, display_name, password_hash, google_sub, google_email',
    )
    .maybeSingle();

  if (updateErr || !updated) {
    throw new Error(
      `Failed unlinking Google account: ${updateErr?.message ?? 'missing user'}`,
    );
  }

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: 'تم فك ربط حساب جوجل',
    body: 'تم إزالة ربط حساب جوجل من حسابك بنجاح.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'google_account_unlinked',
    request_id: requestId,
    summary: `Unlinked Google account for @${user.username}.`,
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(updated, config),
  };
}

export async function verifyCurrentPasswordForGoogleLink(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  currentPassword: string | null | undefined;
  requestId: string;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      retryAfterSec?: number;
    }
> {
  const { supabase, user, currentPassword, requestId } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many failed password attempts. Please wait before retrying.',
      retryAfterSec: rateState.retryAfterSec,
    };
  }

  const { data: userRow, error: userErr } = await supabase
    .from('users')
    .select('id, password_hash, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (userErr) {
    throw new Error(`Failed loading user for Google link: ${userErr.message}`);
  }
  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
    };
  }

  const storedHash = String(userRow.password_hash ?? '');
  if (storedHash === GOOGLE_ONLY_HASH) {
    return { ok: true };
  }

  if (!currentPassword) {
    return {
      ok: false,
      status: 400,
      code: 'CURRENT_PASSWORD_REQUIRED',
      message: 'Current password is required to link a Google account.',
    };
  }

  const valid = await verifyPassword(currentPassword, storedHash);
  if (!valid) {
    const failure = await recordRateLimitFailure(
      supabase,
      pwBucket,
      RATE_LIMIT_POLICIES.pwChangeUser,
    );
    if (failure.nowLocked) {
      await writeAuditLog(supabase, {
        user_id: user.id,
        level: 'WARN',
        category: 'AUTH',
        event_name: 'google_link_rate_limited',
        request_id: requestId,
        summary: `Rate-limited Google link password checks for @${user.username}.`,
      });
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many failed password attempts. Please wait before retrying.',
        retryAfterSec: failure.retryAfterSec,
      };
    }
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CURRENT_PASSWORD',
      message: 'Current password is incorrect.',
    };
  }

  await clearRateLimitBucket(supabase, pwBucket);
  return { ok: true };
}

export async function resetPasswordWithRecoveryCode(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  username: string;
  recoveryCode: string;
  newPassword: string;
  requestId: string;
}): Promise<AuthServiceResult> {
  const {
    supabase,
    config,
    ipHash,
    username,
    recoveryCode,
    newPassword,
    requestId,
  } = params;

  const rateSalt = config.sessionSecret ?? config.cronSecret;
  const userHash = await hashRateLimitInput(username, rateSalt);
  const ipBucket = ipHash ? `reset:ip:${ipHash}` : null;
  const userBucket = `reset:user:${userHash}`;
  const ipUserBucket = ipHash ? `reset:ip_user:${ipHash}:${userHash}` : null;

  const [ipRate, userRate, ipUserRate] = await Promise.all([
    checkRateLimitBucket(supabase, ipBucket),
    checkRateLimitBucket(supabase, userBucket),
    checkRateLimitBucket(supabase, ipUserBucket),
  ]);

  if (ipRate.locked || userRate.locked || ipUserRate.locked) {
    const retryAfterSec = Math.max(
      ipRate.retryAfterSec,
      userRate.retryAfterSec,
      ipUserRate.retryAfterSec,
      1,
    );
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many password reset attempts. Try again shortly.',
      headers: { 'Retry-After': String(retryAfterSec) },
    };
  }

  const recordResetFailure = async (): Promise<AuthServiceResult> => {
    const [ipFail, userFail, ipUserFail] = await Promise.all([
      recordRateLimitFailure(supabase, ipBucket, RATE_LIMIT_POLICIES.resetIp),
      recordRateLimitFailure(
        supabase,
        userBucket,
        RATE_LIMIT_POLICIES.resetUser,
      ),
      recordRateLimitFailure(
        supabase,
        ipUserBucket,
        RATE_LIMIT_POLICIES.resetIpUser,
      ),
    ]);
    if (ipFail.nowLocked || userFail.nowLocked || ipUserFail.nowLocked) {
      const retryAfterSec = Math.max(
        ipFail.retryAfterSec,
        userFail.retryAfterSec,
        ipUserFail.retryAfterSec,
        1,
      );
      return {
        ok: false,
        status: 429,
        code: 'RATE_LIMITED',
        message: 'Too many password reset attempts. Try again shortly.',
        headers: { 'Retry-After': String(retryAfterSec) },
      };
    }
    return {
      ok: false,
      status: 400,
      code: 'INVALID_RECOVERY_CODE',
      message: 'Invalid username or recovery code.',
    };
  };

  if (!isValidRecoveryCodeFormat(recoveryCode)) {
    return recordResetFailure();
  }

  const { data: userRow, error: userErr } = await supabase
    .from('users')
    .select('id, username, is_active')
    .eq('username', username)
    .maybeSingle();

  if (userErr) {
    throw new Error(`Failed loading user for recovery reset: ${userErr.message}`);
  }
  if (!userRow || userRow.is_active !== true) {
    return recordResetFailure();
  }

  const codeHash = await hashRecoveryCode(recoveryCode);

  // Pre-check unused code existence BEFORE running 600k PBKDF2 to prevent CPU DoS
  const { data: precheck, error: preErr } = await supabase
    .from('user_recovery_codes')
    .select('id')
    .eq('user_id', userRow.id)
    .eq('code_hash', codeHash)
    .is('used_at', null)
    .maybeSingle();

  if (preErr) {
    throw new Error(`Failed verifying recovery code: ${preErr.message}`);
  }
  if (!precheck) {
    return recordResetFailure();
  }

  const newHash = await hashPassword(newPassword);
  const { data: rpcData, error: rpcErr } = await supabase.rpc(
    'consume_recovery_code_and_reset_password_atomic',
    {
      p_user_id: userRow.id,
      p_code_hash: codeHash,
      p_new_password_hash: newHash,
    },
  );

  if (rpcErr) {
    throw new Error(`Failed consuming recovery code: ${rpcErr.message}`);
  }

  const outcome = (rpcData as { outcome?: string } | null)?.outcome;
  if (outcome !== 'ok') {
    return recordResetFailure();
  }

  const rpcResult = rpcData as {
    outcome: 'ok';
    remaining_codes: number;
    user: {
      id: string;
      username: string;
      display_name?: string | null;
      password_hash: string;
      google_sub?: string | null;
      google_email?: string | null;
      session_version: number;
    };
  };

  await Promise.all([
    clearRateLimitBucket(supabase, userBucket),
    clearRateLimitBucket(supabase, ipUserBucket),
  ]);

  const sessionToken = await createSessionToken(config, {
    id: rpcResult.user.id,
    sessionVersion: Number(rpcResult.user.session_version ?? 1),
  });

  await writeSecurityNotification(supabase, {
    userId: rpcResult.user.id,
    title: 'تم استرداد الحساب بكود استرداد',
    body: `تم تعيين كلمة مرور جديدة باستخدام كود استرداد لمرة واحدة (المتبقي: ${rpcResult.remaining_codes} أكواد) وإنهاء جميع الجلسات السابقة.`,
  });

  await writeAuditLog(supabase, {
    user_id: rpcResult.user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'password_reset_via_recovery_code',
    request_id: requestId,
    summary: `Password reset via recovery code for @${rpcResult.user.username}.`,
    context: {
      session_version: rpcResult.user.session_version,
      remaining_codes: rpcResult.remaining_codes,
    },
  });

  return {
    ok: true,
    user: buildAuthUserFromRow(rpcResult.user, config),
    token: sessionToken,
    remainingCodes: rpcResult.remaining_codes,
  };
}

export async function regenerateUserRecoveryCodes(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  currentPassword?: string;
  allowGoogleReauthBypass?: boolean;
  requestId: string;
}): Promise<
  | { ok: true; recoveryCodes: string[]; remainingCount: number }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      headers?: Record<string, string>;
    }
> {
  const {
    supabase,
    user,
    currentPassword,
    allowGoogleReauthBypass = false,
    requestId,
  } = params;

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Try again shortly.',
      headers: { 'Retry-After': String(rateState.retryAfterSec) },
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select('password_hash, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed loading account for recovery codes: ${fetchErr.message}`);
  }
  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
    };
  }

  const storedHash = String(userRow.password_hash ?? '');
  const isGoogleOnly = storedHash === GOOGLE_ONLY_HASH;
  const hasFreshGoogleReauth =
    isGoogleOnly && allowGoogleReauthBypass && user.googleLinked;

  if (isGoogleOnly) {
    if (!hasFreshGoogleReauth) {
      return {
        ok: false,
        status: 403,
        code: 'GOOGLE_REAUTH_REQUIRED',
        message:
          'Please confirm your identity with Google before regenerating recovery codes.',
      };
    }
  } else {
    if (!currentPassword) {
      return {
        ok: false,
        status: 400,
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Current password is required to regenerate recovery codes.',
      };
    }
    const valid = await verifyPassword(currentPassword, storedHash);
    if (!valid) {
      const fail = await recordRateLimitFailure(
        supabase,
        pwBucket,
        RATE_LIMIT_POLICIES.pwChangeUser,
      );
      if (fail.nowLocked) {
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many authentication attempts. Try again shortly.',
          headers: { 'Retry-After': String(fail.retryAfterSec) },
        };
      }
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      };
    }
    await clearRateLimitBucket(supabase, pwBucket);
  }

  const recoveryCodes = await replaceUserRecoveryCodes(supabase, user.id);

  await writeSecurityNotification(supabase, {
    userId: user.id,
    title: 'تم تجديد أكواد استرداد الحساب',
    body: 'تم إصدار 8 أكواد استرداد جديدة وإلغاء جميع الأكواد السابقة. احتفظ بها في مكان آمن.',
  });

  await writeAuditLog(supabase, {
    user_id: user.id,
    level: 'INFO',
    category: 'AUTH',
    event_name: 'recovery_codes_regenerated',
    request_id: requestId,
    summary: `Regenerated recovery codes for @${user.username}.`,
  });

  return {
    ok: true,
    recoveryCodes,
    remainingCount: recoveryCodes.length,
  };
}

export async function deleteOwnUserAccount(params: {
  supabase: SupabaseClient;
  user: AuthenticatedUser;
  currentPassword?: string;
  confirmUsername?: string;
  allowGoogleReauthBypass?: boolean;
}): Promise<
  | { ok: true }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      headers?: Record<string, string>;
    }
> {
  const {
    supabase,
    user,
    currentPassword,
    confirmUsername,
    allowGoogleReauthBypass = false,
  } = params;

  if (user.isOwner) {
    return {
      ok: false,
      status: 403,
      code: 'OWNER_CANNOT_SELF_DELETE',
      message: 'The server owner account cannot be self-deleted.',
    };
  }

  const pwBucket = getPasswordCheckBucketKey(user.id);
  const rateState = await checkRateLimitBucket(supabase, pwBucket);
  if (rateState.locked) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Try again shortly.',
      headers: { 'Retry-After': String(rateState.retryAfterSec) },
    };
  }

  const { data: userRow, error: fetchErr } = await supabase
    .from('users')
    .select('id, username, password_hash, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed loading account for self-delete: ${fetchErr.message}`);
  }
  if (!userRow || userRow.is_active !== true) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_REQUIRED',
      message: 'Session is invalid or account is inactive.',
    };
  }

  const storedHash = String(userRow.password_hash ?? '');
  const isGoogleOnly = storedHash === GOOGLE_ONLY_HASH;
  const hasFreshGoogleReauth =
    isGoogleOnly && allowGoogleReauthBypass && user.googleLinked;

  if (isGoogleOnly && !hasFreshGoogleReauth) {
    return {
      ok: false,
      status: 403,
      code: 'GOOGLE_REAUTH_REQUIRED',
      message:
        'Please confirm your identity with Google before deleting your account.',
    };
  }

  if (!isGoogleOnly) {
    if (!currentPassword) {
      return {
        ok: false,
        status: 400,
        code: 'CURRENT_PASSWORD_REQUIRED',
        message: 'Current password is required to delete your account.',
      };
    }
    const valid = await verifyPassword(currentPassword, storedHash);
    if (!valid) {
      const fail = await recordRateLimitFailure(
        supabase,
        pwBucket,
        RATE_LIMIT_POLICIES.pwChangeUser,
      );
      if (fail.nowLocked) {
        return {
          ok: false,
          status: 429,
          code: 'RATE_LIMITED',
          message: 'Too many authentication attempts. Try again shortly.',
          headers: { 'Retry-After': String(fail.retryAfterSec) },
        };
      }
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      };
    }
  } else {
    const expected = String(userRow.username).trim().toLowerCase();
    const provided = (confirmUsername ?? '').trim().toLowerCase();
    if (!provided || provided !== expected) {
      return {
        ok: false,
        status: 400,
        code: 'CONFIRM_USERNAME_MISMATCH',
        message: 'Please type your exact username to confirm account deletion.',
      };
    }
  }

  await clearRateLimitBucket(supabase, pwBucket);

  const { error: delErr } = await supabase.rpc('delete_user_account_atomic', {
    p_user_id: user.id,
  });

  if (delErr) {
    throw new Error(`Failed deleting account: ${delErr.message}`);
  }

  return { ok: true };
}
