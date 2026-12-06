import { describe, expect, it } from 'vitest';
import {
  RECOVERY_CODES_COUNT,
  generateRecoveryCodes,
  hashRecoveryCode,
  isValidRecoveryCodeFormat,
  normalizeRecoveryCode,
} from '@/server/services/recovery-codes';
import {
  GOOGLE_REAUTH_COOKIE_NAME,
  buildClearGoogleReauthCookieHeader,
  buildGoogleReauthSetCookieHeader,
  signGoogleReauthCookie,
  verifyGoogleReauthCookie,
} from '@/server/services/google-oauth';

describe('Batch F Server Security: Recovery Codes & Google Re-Auth Proof', () => {
  describe('Recovery codes helper (Q1)', () => {
    it('generates 8 unique unambiguous XXXX-XXXX codes without 0/O/1/I', () => {
      const codes = generateRecoveryCodes();
      expect(codes).toHaveLength(RECOVERY_CODES_COUNT);
      expect(new Set(codes).size).toBe(RECOVERY_CODES_COUNT);
      for (const code of codes) {
        expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/);
        expect(isValidRecoveryCodeFormat(code)).toBe(true);
      }
    });

    it('normalizes whitespace/case/hyphens and hashes deterministically with SHA-256', async () => {
      expect(normalizeRecoveryCode(' abcd-2345 ')).toBe('ABCD2345');
      expect(isValidRecoveryCodeFormat('abcd 2345')).toBe(true);
      expect(isValidRecoveryCodeFormat('short')).toBe(false);

      const h1 = await hashRecoveryCode('ABCD-2345');
      const h2 = await hashRecoveryCode('abcd2345');
      const h3 = await hashRecoveryCode('ABCD-2346');
      expect(h1).toBe(h2);
      expect(h1).not.toBe(h3);
      expect(h1).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('Google re-auth short-lived signed cookie (Q1)', () => {
    const config = {
      supabaseUrl: 'https://example.supabase.co',
      supabaseServiceRoleKey: 'service-role-key-placeholder',
      cronSecret: 'cron-secret-min-32-chars-0000000001',
      sessionSecret: 'test-session-secret-0123456789abcdef0123456789abcdef',
      inviteCode: null,
      appUrl: 'https://mohasba.example.com',
      ownerUsername: null,
      googleClientId: 'cid',
      googleClientSecret: 'csec',
      vapidPublicKey: null,
      vapidPrivateKey: null,
      vapidSubject: null,
      supportUrl: null,
      nodeEnv: 'test',
      isProduction: false,
    };

    it('signs and verifies a valid user+sessionVersion proof', async () => {
      const nowMs = 1_760_000_000_000;
      const expSec = Math.floor(nowMs / 1000) + 600;
      const token = await signGoogleReauthCookie(config, {
        userId: 'user-123',
        sessionVersion: 4,
        exp: expSec,
      });

      const verified = await verifyGoogleReauthCookie(
        token,
        config,
        nowMs + 10_000,
      );
      expect(verified).toEqual({
        userId: 'user-123',
        sessionVersion: 4,
        exp: expSec,
      });

      // Expired proof must fail
      expect(
        await verifyGoogleReauthCookie(token, config, nowMs + 700_000),
      ).toBeNull();

      // Tampered token must fail
      expect(
        await verifyGoogleReauthCookie(`${token}x`, config, nowMs + 10_000),
      ).toBeNull();
    });

    it('builds scoped HttpOnly SameSite=Lax cookie headers for /api/auth', () => {
      const httpsReq = new Request('https://mohasba.example.com/api/auth/google/callback', {
        headers: { 'x-forwarded-proto': 'https' },
      });
      const httpReq = new Request('http://localhost:3000/api/auth/logout');

      const setHdr = buildGoogleReauthSetCookieHeader(httpsReq, config, 'tok');
      expect(setHdr).toContain(`${GOOGLE_REAUTH_COOKIE_NAME}=tok`);
      expect(setHdr).toContain('HttpOnly');
      expect(setHdr).toContain('SameSite=Lax');
      expect(setHdr).toContain('Path=/api/auth');
      expect(setHdr).toContain('Secure');

      const clearHdr = buildClearGoogleReauthCookieHeader(httpReq, {
        ...config,
        appUrl: 'http://localhost:3000',
      });
      expect(clearHdr).toContain(`${GOOGLE_REAUTH_COOKIE_NAME}=;`);
      expect(clearHdr).toContain('Max-Age=0');
      expect(clearHdr).not.toContain('Secure');
    });
  });
});
