import { describe, expect, it } from 'vitest';
import {
  AllowedAuthMethodsSchema,
  AnnouncementDisplayModeSchema,
  AppSettingsSchema,
  AuthUserSchema,
  DisplayNameSchema,
  RESERVED_USERNAMES,
  RegistrationModeSchema,
  USERNAME_REGEX,
  isSafeInternalHref,
  suggestUsernameFromEmail,
} from '@/domain';

describe('domain/auth-rules & types v2.1', () => {
  it('validates DisplayNameSchema with Arabic/English/spaces and rejects empty or control chars', () => {
    expect(DisplayNameSchema.parse('  أحمد ياسر  ')).toBe('أحمد ياسر');
    expect(DisplayNameSchema.parse('Ahmed Ali 2')).toBe('Ahmed Ali 2');
    expect(DisplayNameSchema.parse('A')).toBe('A');
    expect(DisplayNameSchema.parse(`  ${'م'.repeat(60)}  `)).toBe(
      'م'.repeat(60),
    );

    expect(DisplayNameSchema.safeParse('').success).toBe(false);
    expect(DisplayNameSchema.safeParse('    ').success).toBe(false);
    expect(DisplayNameSchema.safeParse('\t  \n').success).toBe(false);
    expect(DisplayNameSchema.safeParse('a'.repeat(61)).success).toBe(false);
    expect(DisplayNameSchema.safeParse('Ahmed\nAli').success).toBe(false);
    expect(DisplayNameSchema.safeParse('Ahmed\0Ali').success).toBe(false);
  });

  it('suggests valid non-reserved usernames from arbitrary emails', () => {
    const emails = [
      'Ahmed.Yasser+work@gmail.com',
      '___a--@example.com',
      'a@b.com',
      'admin@example.com',
      'root@example.com',
      'support@example.com',
      'أحمد@gmail.com',
      '___@gmail.com',
      'Very.Long.Email.Address.That.Exceeds.Limit@gmail.com',
      '12@test.org',
    ];

    for (const email of emails) {
      const suggested = suggestUsernameFromEmail(email);
      expect(USERNAME_REGEX.test(suggested)).toBe(true);
      expect(RESERVED_USERNAMES.has(suggested)).toBe(false);
      expect(suggested.length).toBeGreaterThanOrEqual(3);
      expect(suggested.length).toBeLessThanOrEqual(24);
    }

    expect(suggestUsernameFromEmail('Ahmed.Yasser+work@gmail.com')).toBe(
      'ahmedyasserwork',
    );
    expect(suggestUsernameFromEmail('admin@example.com')).toBe('admin_u1');
    expect(suggestUsernameFromEmail('أحمد@gmail.com')).toBe('user');
  });

  it('keeps AuthUserSchema backwards-compatible while supporting v2.1 identity fields', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(AuthUserSchema.parse({ id, username: 'ahmed' })).toEqual({
      id,
      username: 'ahmed',
    });

    const rich = AuthUserSchema.parse({
      id,
      username: 'ahmed',
      display_name: 'أحمد ياسر',
      is_owner: true,
      has_password: true,
      google_linked: true,
      google_email: 'ahmed@gmail.com',
    });
    expect(rich.is_owner).toBe(true);
    expect(rich.google_linked).toBe(true);
  });

  it('validates policy enums and strict internal CTA hrefs', () => {
    expect(RegistrationModeSchema.parse('invite_only')).toBe('invite_only');
    expect(RegistrationModeSchema.parse('closed')).toBe('closed');
    expect(RegistrationModeSchema.parse('open')).toBe('open');

    expect(AllowedAuthMethodsSchema.parse('both')).toBe('both');
    expect(AllowedAuthMethodsSchema.parse('google_only')).toBe('google_only');
    expect(AllowedAuthMethodsSchema.parse('password_only')).toBe(
      'password_only',
    );

    expect(AnnouncementDisplayModeSchema.parse('bell_only')).toBe('bell_only');
    expect(AnnouncementDisplayModeSchema.parse('banner')).toBe('banner');
    expect(AnnouncementDisplayModeSchema.parse('modal')).toBe('modal');

    expect(isSafeInternalHref('/')).toBe(true);
    expect(isSafeInternalHref('/?view=settings&section=ntfy')).toBe(true);
    expect(isSafeInternalHref('/?view=settings&section=account')).toBe(true);

    expect(isSafeInternalHref(null)).toBe(false);
    expect(isSafeInternalHref(undefined)).toBe(false);
    expect(isSafeInternalHref('')).toBe(false);
    expect(isSafeInternalHref('//evil.com')).toBe(false);
    expect(isSafeInternalHref('https://evil.com')).toBe(false);
    expect(isSafeInternalHref('javascript:alert(1)')).toBe(false);
    expect(isSafeInternalHref('/settings')).toBe(false);
    expect(isSafeInternalHref('/?a=1\nLocation: evil')).toBe(false);
  });

  it('hydrates AppSettingsSchema with v2.1 defaults when fields are omitted', () => {
    const parsed = AppSettingsSchema.parse({
      id: 1,
      rollover_mode: 'FAJR',
      iana_timezone: 'Africa/Cairo',
      city_name: 'Cairo',
      latitude: 30.0444,
      longitude: 31.2357,
      calc_method: 'Egyptian',
      asr_madhhab: 'Shafi',
      prayer_offsets: {
        fajr: 0,
        sunrise: 0,
        dhuhr: 0,
        asr: 0,
        maghrib: 0,
        isha: 0,
      },
      week_start_day: 6,
      ntfy_master_enabled: false,
      quiet_start_hhmm: null,
      quiet_end_hhmm: null,
      digest_enabled: false,
      digest_hhmm: '22:00',
      backup_reminder_enabled: true,
      onboarding_completed: true,
      last_pruned_date: null,
    });

    expect(parsed.workspace_epoch).toBe(1);
    expect(parsed.web_push_enabled).toBe(true);
    expect(parsed.app_badge_mode).toBe('current_period');
    expect(parsed.last_seen_changelog_version).toBeNull();
  });
});
