import { describe, expect, it } from 'vitest';
import { buildAutoGoogleUsernameCandidates } from '../../src/server/services/oauth/google-open-autosignup';

describe('v2.5 Open-Mode 1-Step Google Auto-Signup Username Candidates', () => {
  it('sanitizes email local part, avoids reserved ownerUsername & system names, and provides CSPRNG fallbacks', () => {
    const ownerCandidates = buildAutoGoogleUsernameCandidates(
      'ahmed@example.com',
      'ahmed',
    );
    expect(ownerCandidates.length).toBeGreaterThanOrEqual(4);
    expect(ownerCandidates).not.toContain('ahmed');
    for (const c of ownerCandidates) {
      expect(c).toMatch(/^[a-z0-9_]{3,32}$/);
    }

    const adminCandidates = buildAutoGoogleUsernameCandidates(
      'Admin+Test.User@gmail.com',
      'owneruser',
    );
    expect(adminCandidates[0]).toBe('admin_test_user');
    expect(adminCandidates).not.toContain('admin');

    const shortCandidates = buildAutoGoogleUsernameCandidates('a@b.co', null);
    expect(shortCandidates[0]).toMatch(/^user_[a-f0-9]{6}$/);
  });
});
