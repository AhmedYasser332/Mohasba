import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { UsernameSchema } from '@/domain/auth-rules';
import type { RuntimeConfig } from '../../config';
import { buildAuthUserFromRow, completeGoogleSignup } from '../auth-service';

const RESERVED_AUTO_USERNAMES = new Set([
  'admin',
  'administrator',
  'owner',
  'root',
  'system',
  'support',
  'mohasba',
]);

/**
 * Generates deterministic + CSPRNG-suffixed ASCII username candidates from a Google email,
 * strictly honoring `UsernameSchema` and avoiding `ownerUsername` / reserved system handles.
 */
export function buildAutoGoogleUsernameCandidates(
  email: string,
  ownerUsername?: string | null,
): string[] {
  const reservedOwner = ownerUsername?.trim().toLowerCase() ?? '';
  const localPart = email.split('@')[0]?.trim().toLowerCase() ?? '';
  const cleaned = localPart
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 18);

  const isUsable = (candidate: string): boolean => {
    if (!UsernameSchema.safeParse(candidate).success) return false;
    if (reservedOwner && candidate === reservedOwner) return false;
    if (RESERVED_AUTO_USERNAMES.has(candidate)) return false;
    return true;
  };

  const candidates: string[] = [];
  if (isUsable(cleaned)) {
    candidates.push(cleaned);
  }

  const prefix = cleaned.length >= 3 ? cleaned.slice(0, 14) : 'user';
  for (let i = 0; i < 4; i += 1) {
    const suffix = randomBytes(3).toString('hex');
    const cand = `${prefix}_${suffix}`;
    if (isUsable(cand) && !candidates.includes(cand)) {
      candidates.push(cand);
    }
  }

  // Final guaranteed fallback
  candidates.push(`user_${randomBytes(5).toString('hex')}`);
  return candidates;
}

export type OpenGoogleAutoSignupResult =
  | {
      ok: true;
      user: ReturnType<typeof buildAuthUserFromRow>;
      sessionVersion: number;
      token: string;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      headers?: Record<string, string>;
    };

/**
 * Performs 1-step atomic Google account provisioning when `registration_mode = 'open'`.
 * Reuses `completeGoogleSignup` (`create_user_with_settings_atomic_v2`) so rate limits,
 * `max_users`, default workspace seeding, and policy checks stay 100% single-source-of-truth.
 * NEVER auto-links existing password accounts by email — idempotency is strictly `google_sub`-first.
 */
export async function autoSignupGoogleInOpenMode(params: {
  supabase: SupabaseClient;
  config: RuntimeConfig;
  ipHash: string | null;
  googleSub: string;
  googleEmail: string;
  googleName: string | null;
  requestId: string;
}): Promise<OpenGoogleAutoSignupResult> {
  const {
    supabase,
    config,
    ipHash,
    googleSub,
    googleEmail,
    googleName,
    requestId,
  } = params;

  const candidates = buildAutoGoogleUsernameCandidates(
    googleEmail,
    config.ownerUsername,
  );

  // Pre-filter taken usernames in a single query so common email prefixes never
  // burn multiple signup velocity or IP rate-limit slots inside completeGoogleSignup.
  let filteredCandidates = candidates;
  try {
    const { data: takenRows } = await supabase
      .from('users')
      .select('username')
      .in('username', candidates);
    if (Array.isArray(takenRows) && takenRows.length > 0) {
      const takenSet = new Set(
        takenRows.map((r) => String((r as { username?: unknown }).username ?? '').toLowerCase()),
      );
      const available = candidates.filter((c) => !takenSet.has(c.toLowerCase()));
      filteredCandidates =
        available.length > 0
          ? available
          : [`user_${randomBytes(5).toString('hex')}`];
    }
  } catch {
    // Fall back to direct candidate loop if lookup is unsupported in a minimal mock DB
  }

  for (const username of filteredCandidates) {
    const res = await completeGoogleSignup({
      supabase,
      config,
      ipHash,
      username,
      displayName: googleName,
      inviteCode: '',
      googleSub,
      googleEmail,
      requestId,
    });

    if (res.ok) {
      return {
        ok: true,
        user: res.user,
        sessionVersion: res.sessionVersion ?? 1,
        token: res.token,
      };
    }

    if (res.code === 'USERNAME_TAKEN' || res.code === 'USERNAME_RESERVED') {
      continue;
    }

    // Concurrent double-submit idempotency: look up strictly by `google_sub` (NEVER by email!)
    if (res.code === 'GOOGLE_ACCOUNT_ALREADY_LINKED') {
      const { data: existingRow } = await supabase
        .from('users')
        .select(
          'id, username, display_name, password_hash, google_sub, google_email, session_version, is_active',
        )
        .eq('google_sub', googleSub)
        .maybeSingle();

      if (existingRow) {
        if (existingRow.is_active !== true) {
          return {
            ok: false,
            status: 403,
            code: 'ACCOUNT_SUSPENDED',
            message: 'Account has been suspended.',
          };
        }
        const { createSessionToken } = await import('../../access/guard');
        const sessionVersion = Number(existingRow.session_version ?? 1);
        const token = await createSessionToken(config, {
          id: String(existingRow.id),
          sessionVersion,
        });
        return {
          ok: true,
          user: buildAuthUserFromRow(existingRow, config),
          sessionVersion,
          token,
        };
      }
    }

    return {
      ok: false,
      status: res.status,
      code: res.code,
      message: res.message,
      headers: res.headers,
    };
  }

  return {
    ok: false,
    status: 409,
    code: 'USERNAME_ALLOCATION_FAILED',
    message: 'Unable to allocate an available username automatically.',
  };
}
