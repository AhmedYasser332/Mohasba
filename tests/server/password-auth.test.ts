import { describe, expect, it } from 'vitest';
import {
  BOOTSTRAP_LOCKED_HASH,
  PBKDF2_ITERATIONS,
  hashPassword,
  verifyPassword,
} from '@/server/access/password';
import {
  createSessionToken,
  isSetupIncomplete,
  verifySessionToken,
} from '@/server/access/guard';
import type { RuntimeConfig } from '@/server/config';

const USER_ID = '11111111-1111-4111-8111-111111111111';

function makeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    supabaseUrl: 'https://example.supabase.co',
    supabaseServiceRoleKey: 'service-role-key-placeholder',
    cronSecret: 'cron-secret-min-32-chars-0000000001',
    sessionSecret: 'session-secret-min-32-chars-00000001',
    inviteCode: 'invite-test-code',
    appUrl: 'http://127.0.0.1:3000',
    nodeEnv: 'test',
    isProduction: false,
    ...overrides,
  };
}

describe('PBKDF2-SHA256 Web Crypto password hashing', () => {
  it('hashes and verifies passwords including 6-char, UTF-8, and untrimmed whitespace', async () => {
    const hash6 = await hashPassword('abc123');
    expect(hash6.startsWith(`pbkdf2_sha256$${PBKDF2_ITERATIONS}$`)).toBe(true);
    expect(await verifyPassword('abc123', hash6)).toBe(true);
    expect(await verifyPassword('abc124', hash6)).toBe(false);
    expect(await verifyPassword(' abc123', hash6)).toBe(false);

    const utf8WithSpaces = '  سِرّي 123!  ';
    const hashUtf8 = await hashPassword(utf8WithSpaces);
    expect(await verifyPassword(utf8WithSpaces, hashUtf8)).toBe(true);
    expect(await verifyPassword(utf8WithSpaces.trim(), hashUtf8)).toBe(false);
  });

  it('rejects BOOTSTRAP_LOCKED_HASH, null, and malformed hashes cleanly', async () => {
    expect(await verifyPassword('anything', BOOTSTRAP_LOCKED_HASH)).toBe(false);
    expect(await verifyPassword('anything', null)).toBe(false);
    expect(await verifyPassword('anything', undefined)).toBe(false);
    expect(await verifyPassword('anything', 'invalid$hash')).toBe(false);
    expect(await verifyPassword('anything', 'pbkdf2_sha256$0$abc$def')).toBe(false);
  });
});

describe('v2 HMAC session tokens & setup readiness', () => {
  it('round-trips v2 session tokens and rejects expired, tampered, v1, and cross-secret tokens', async () => {
    const config = makeConfig();
    const now = 1_800_000_000_000;
    const token = await createSessionToken(
      config,
      { id: USER_ID, sessionVersion: 3 },
      now,
    );

    expect(token.startsWith(`v2.${USER_ID}.3.`)).toBe(true);

    const parsed = await verifySessionToken(token, config, now + 60_000);
    expect(parsed).toEqual({ userId: USER_ID, sessionVersion: 3 });

    // Expired token rejected
    const expired = await verifySessionToken(
      token,
      config,
      now + 200 * 24 * 60 * 60 * 1000,
    );
    expect(expired).toBeNull();

    // Tampered sessionVersion rejected
    const parts = token.split('.');
    const tamperedVer = [parts[0], parts[1], '4', parts[3], parts[4], parts[5]].join('.');
    expect(await verifySessionToken(tamperedVer, config, now + 1000)).toBeNull();

    // Tampered userId rejected
    const tamperedUid = [
      parts[0],
      '22222222-2222-4222-8222-222222222222',
      parts[2],
      parts[3],
      parts[4],
      parts[5],
    ].join('.');
    expect(await verifySessionToken(tamperedUid, config, now + 1000)).toBeNull();

    // Legacy v1 token rejected
    expect(
      await verifySessionToken('v1.9999999999.abcdef123456.sig', config, now),
    ).toBeNull();

    // Different SESSION_SECRET rejected
    const otherConfig = makeConfig({
      sessionSecret: 'another-session-secret-min-32-chars-99',
    });
    expect(await verifySessionToken(token, otherConfig, now + 1000)).toBeNull();
  });

  it('enforces fail-closed SESSION_SECRET >= 32 chars in production', () => {
    expect(
      isSetupIncomplete(makeConfig({ isProduction: true, sessionSecret: null })),
    ).toBe(true);
    expect(
      isSetupIncomplete(
        makeConfig({ isProduction: true, sessionSecret: 'too-short-secret' }),
      ),
    ).toBe(true);
    expect(
      isSetupIncomplete(
        makeConfig({
          isProduction: true,
          sessionSecret: 'a'.repeat(32),
        }),
      ),
    ).toBe(false);
    expect(
      isSetupIncomplete(makeConfig({ isProduction: false, sessionSecret: null })),
    ).toBe(false);
  });
});
