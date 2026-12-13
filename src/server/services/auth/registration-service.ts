import type { SupabaseClient } from '@supabase/supabase-js';
import { APP_VERSION } from '@/domain/changelog';
import {
  RATE_LIMIT_POLICIES,
  checkRateLimitBucket,
  clearRateLimitBucket,
  createSessionToken,
  recordRateLimitFailure,
} from '../../access/guard';
import { hashPassword } from '../../access/password';
import type { RuntimeConfig } from '../../config';
import { writeAuditLog } from '../../observability/logger';
import { replaceUserRecoveryCodes } from '../recovery-codes';
import {
  GOOGLE_ONLY_HASH,
  buildAuthUserFromRow,
  loadAuthSystemPolicy,
  type AuthServiceResult,
} from './auth-shared';
import {
  recordRegisterFailure,
  resolveInviteCodeForRegistration,
} from './invite-policy';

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
    throw new Error(
      `Failed checking username availability: ${usernameCheckErr.message}`,
    );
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
      throw new Error(
        `Failed checking Google account availability: ${googleSubCheckErr.message}`,
      );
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
    sessionVersion,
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
    console.warn(
      '[Mohasba] Failed generating initial recovery codes on signup:',
      {
        requestId: params.requestId,
        userId: res.user.id,
        error: err instanceof Error ? err.message : String(err),
      },
    );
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
