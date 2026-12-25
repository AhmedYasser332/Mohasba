import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OWNER_RUNTIME_LIMITS,
  FeedbackSubmissionSchema,
  OWNER_SETTING_HINTS_AR,
  UserProfilePatchSchema,
  computeAgeFromBirthYear,
  redactCredentialsOnly,
  resolveEffectiveRuntimeLimits,
  synthesizeFeedbackTitle,
  validateCrossFieldRuntimeLimits,
} from '@/domain';

describe('v2.6.0 Profile, Feedback & Live Owner Policy domain', () => {
  it('normalizes empty/@ profile fields to null so clearing never triggers DB CHECK errors', () => {
    const parsed = UserProfilePatchSchema.parse({
      display_name: '   ',
      birth_year: 2001,
      gender: 'male',
      telegram_handle: '  @  ',
      whatsapp_phone: '   ',
      mark_onboarding_completed: true,
    });
    expect(parsed.display_name).toBeNull();
    expect(parsed.telegram_handle).toBeNull();
    expect(parsed.whatsapp_phone).toBeNull();
    expect(parsed.birth_year).toBe(2001);
    expect(computeAgeFromBirthYear(2001, 2026)).toBe(25);
  });

  it('accepts valid telegram handle and E.164 whatsapp phone', () => {
    const parsed = UserProfilePatchSchema.parse({
      telegram_handle: '@ahmed_yasser',
      whatsapp_phone: '+20 100 123 4567',
    });
    expect(parsed.telegram_handle).toBe('ahmed_yasser');
    expect(parsed.whatsapp_phone).toBe('+201001234567');
  });

  it('allows zero-min-length feedback titles/messages and redacts Mohasba credentials before DB/Telegram', () => {
    const parsed = FeedbackSubmissionSchema.parse({
      category: 'bug',
      title: 'خ',
      message: '',
    });
    expect(parsed.title).toBe('خ');
    expect(synthesizeFeedbackTitle('bug', '', '', 2)).toContain('مرفق صورة');

    const raw = 'Token mhs_dt_abcdefghijklmnopqrstuvwxyz123456 and code ABCD-EFGH leaked';
    const scrubbed = redactCredentialsOnly(raw);
    expect(scrubbed).not.toContain('mhs_dt_');
    expect(scrubbed).not.toContain('ABCD-EFGH');
    expect(scrubbed).toContain('[redacted-token]');
    expect(scrubbed).toContain('[redacted-code]');
  });

  it('clamps and validates cross-field owner runtime limits cleanly', () => {
    const effective = resolveEffectiveRuntimeLimits({
      overrides: {
        fcm_hourly_soft_high_cap: 150,
        fcm_hourly_hard_cap: null, // default 100
      },
    });
    expect(effective.fcm_hourly_soft_high_cap).toBe(100);
    expect(effective.fcm_hourly_hard_cap).toBe(100);

    const invalidErr = validateCrossFieldRuntimeLimits({
      ...DEFAULT_OWNER_RUNTIME_LIMITS,
      fcm_hourly_soft_high_cap: 150,
      fcm_hourly_hard_cap: 100,
    });
    expect(invalidErr).not.toBeNull();
    expect((OWNER_SETTING_HINTS_AR.signup_web_ip_max?.description ?? '').length).toBeGreaterThan(20);
  });
});
