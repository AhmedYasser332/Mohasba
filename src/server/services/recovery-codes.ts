import type { SupabaseClient } from '@supabase/supabase-js';
import { RECOVERY_CODE_ALPHABET } from '@/domain/auth-rules';
import { toHex } from '../security/encoding';

// Shared SSOT alphabet from src/domain/auth-rules.ts (excludes 0, O, 1, I)
const RECOVERY_ALPHABET = RECOVERY_CODE_ALPHABET;
const RECOVERY_CODE_LENGTH = 8;
export const RECOVERY_CODES_COUNT = 8;

const encoder = new TextEncoder();

export function normalizeRecoveryCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function isValidRecoveryCodeFormat(raw: string): boolean {
  const normalized = normalizeRecoveryCode(raw);
  return normalized.length === RECOVERY_CODE_LENGTH;
}

export async function hashRecoveryCode(raw: string): Promise<string> {
  const normalized = normalizeRecoveryCode(raw);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`mohasba-recovery-v1:${normalized}`),
  );
  return toHex(new Uint8Array(digest));
}

function generateSingleRecoveryCode(): string {
  // Alphabet length = 32 (exact power of 2 -> zero modulo bias!)
  const bytes = crypto.getRandomValues(new Uint8Array(RECOVERY_CODE_LENGTH));
  let raw = '';
  for (let i = 0; i < RECOVERY_CODE_LENGTH; i += 1) {
    raw += RECOVERY_ALPHABET[(bytes[i] ?? 0) & 31]!;
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

export function generateRecoveryCodes(
  count: number = RECOVERY_CODES_COUNT,
): string[] {
  const unique = new Set<string>();
  while (unique.size < count) {
    unique.add(generateSingleRecoveryCode());
  }
  return Array.from(unique);
}

export async function replaceUserRecoveryCodes(
  supabase: SupabaseClient,
  userId: string,
  count: number = RECOVERY_CODES_COUNT,
): Promise<string[]> {
  const codes = generateRecoveryCodes(count);
  const hashes = await Promise.all(codes.map((code) => hashRecoveryCode(code)));

  const { error } = await supabase.rpc('replace_user_recovery_codes_atomic', {
    p_user_id: userId,
    p_code_hashes: hashes,
  });
  if (error) {
    throw new Error(`Failed replacing recovery codes: ${error.message}`);
  }

  return codes;
}

export async function countUnusedRecoveryCodes(
  supabase: SupabaseClient,
  userId: string,
): Promise<number> {
  const { count, error } = await supabase
    .from('user_recovery_codes')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .is('used_at', null);

  if (error) {
    throw new Error(`Failed counting recovery codes: ${error.message}`);
  }
  return count ?? 0;
}
