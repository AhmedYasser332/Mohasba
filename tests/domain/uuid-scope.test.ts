import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ActionSchema,
  AuthUserSchema,
  LoginPasswordSchema,
  NewPasswordSchema,
  PeriodSchema,
  RESERVED_USERNAMES,
  TargetVersionSchema,
  UsernameSchema,
  buildStarterPack,
  buildTemplateBundle,
  deriveUserScopedUuid,
  normalizeUsername,
  planTemplateMerge,
  scopeBundleForUser,
} from '@/domain';

const UuidValidator = z.string().uuid();
const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

describe('deriveUserScopedUuid & scopeBundleForUser', () => {
  it('derives deterministic RFC-4122 v5 UUIDs that are distinct across users and keys', () => {
    const a1 = deriveUserScopedUuid(USER_A, 'period-fajr');
    const a1Repeat = deriveUserScopedUuid(USER_A, 'period-fajr');
    const a2 = deriveUserScopedUuid(USER_A, 'period-dhuhr');
    const b1 = deriveUserScopedUuid(USER_B, 'period-fajr');

    expect(() => UuidValidator.parse(a1)).not.toThrow();
    expect(() => UuidValidator.parse(a2)).not.toThrow();
    expect(() => UuidValidator.parse(b1)).not.toThrow();

    // RFC-4122 version 5 and variant bits
    expect(a1[14]).toBe('5');
    expect(['8', '9', 'a', 'b']).toContain(a1[19]);

    expect(a1).toBe(a1Repeat);
    expect(a1).not.toBe(a2);
    expect(a1).not.toBe(b1);
    expect(a2).not.toBe(b1);
  });

  it('scopes template and starter-pack bundles cleanly with disjoint IDs per user and zero dangling FKs', () => {
    const rawTemplate = buildTemplateBundle('level_1', '2026-11-01');
    const scopedA = scopeBundleForUser(rawTemplate, USER_A);
    const scopedB = scopeBundleForUser(rawTemplate, USER_B);

    const idsA = new Set<string>();
    const idsB = new Set<string>();
    const rawIds = new Set<string>([
      ...rawTemplate.periods.map((p) => p.id),
      ...rawTemplate.actions.map((a) => a.id),
      ...rawTemplate.targetVersions.map((tv) => tv.id),
    ]);

    for (const [bundle, targetSet] of [
      [scopedA, idsA],
      [scopedB, idsB],
    ] as const) {
      const periodIds = new Set<string>();
      for (const p of bundle.periods) {
        expect(() => PeriodSchema.parse(p)).not.toThrow();
        expect(rawIds.has(p.id)).toBe(false);
        periodIds.add(p.id);
        targetSet.add(p.id);
      }

      const actionIds = new Set<string>();
      for (const a of bundle.actions) {
        expect(() => ActionSchema.parse(a)).not.toThrow();
        expect(periodIds.has(a.period_id)).toBe(true);
        if (a.bound_time_period_id) {
          expect(periodIds.has(a.bound_time_period_id)).toBe(true);
        }
        expect(rawIds.has(a.id)).toBe(false);
        actionIds.add(a.id);
        targetSet.add(a.id);
      }

      for (const tv of bundle.targetVersions) {
        expect(() => TargetVersionSchema.parse(tv)).not.toThrow();
        expect(actionIds.has(tv.action_id)).toBe(true);
        expect(rawIds.has(tv.id)).toBe(false);
        targetSet.add(tv.id);
      }
    }

    for (const id of idsA) {
      expect(idsB.has(id)).toBe(false);
    }

    // Starter pack also scopes cleanly
    const starterA = scopeBundleForUser(buildStarterPack('2026-11-01'), USER_A);
    const starterB = scopeBundleForUser(buildStarterPack('2026-11-01'), USER_B);
    expect(starterA.periods[0]!.id).not.toBe(starterB.periods[0]!.id);
  });

  it('planTemplateMerge with userId deduplicates legacy canonical IDs and user-scoped IDs even after title renames', () => {
    const rawL1 = buildTemplateBundle('level_1', '2026-11-01');
    const renamedLegacyActions = rawL1.actions.map((a, idx) =>
      idx === 0 ? { ...a, title: 'عنوان مخصص بعد التعديل' } : a,
    );

    // Legacy user (e.g. ahmed) holding canonical IDs merges Level 1 again
    const legacyPlan = planTemplateMerge({
      level: 'level_1',
      activeFromIso: '2026-11-30',
      existingPeriods: rawL1.periods,
      existingActions: renamedLegacyActions,
      existingTargetVersionIds: rawL1.targetVersions.map((tv) => tv.id),
      userId: USER_A,
    });
    expect(legacyPlan.newPeriods).toHaveLength(0);
    expect(legacyPlan.newActions).toHaveLength(0);

    // Scoped user holding user-scoped IDs merges Level 1 again after renaming an action
    const scopedL1 = scopeBundleForUser(rawL1, USER_B);
    const renamedScopedActions = scopedL1.actions.map((a, idx) =>
      idx === 0 ? { ...a, title: 'تعديل اسم العمل للمستخدم الجديد' } : a,
    );
    const scopedPlan = planTemplateMerge({
      level: 'level_1',
      activeFromIso: '2026-11-30',
      existingPeriods: scopedL1.periods,
      existingActions: renamedScopedActions,
      existingTargetVersionIds: scopedL1.targetVersions.map((tv) => tv.id),
      userId: USER_B,
    });
    expect(scopedPlan.newPeriods).toHaveLength(0);
    expect(scopedPlan.newActions).toHaveLength(0);

    // Scoped user upgrading Level 1 -> Level 2 gets user-scoped IDs for net-new entities and valid FKs
    const upgradePlan = planTemplateMerge({
      level: 'level_2',
      activeFromIso: '2026-11-30',
      existingPeriods: scopedL1.periods,
      existingActions: scopedL1.actions,
      existingTargetVersionIds: scopedL1.targetVersions.map((tv) => tv.id),
      userId: USER_B,
    });
    const rawL2Ids = new Set(
      buildTemplateBundle('level_2', '2026-11-30').actions.map((a) => a.id),
    );
    const validPeriodIds = new Set([
      ...scopedL1.periods.map((p) => p.id),
      ...upgradePlan.newPeriods.map((p) => p.id),
    ]);
    expect(upgradePlan.newActions.length).toBeGreaterThan(15);
    for (const a of upgradePlan.newActions) {
      expect(rawL2Ids.has(a.id)).toBe(false);
      expect(validPeriodIds.has(a.period_id)).toBe(true);
    }

    // Archived scoped entities re-added allocate fresh non-colliding UUIDs
    const archivedScopedPeriods = scopedL1.periods.map((p) => ({
      ...p,
      archived_at: '2026-11-20',
    }));
    const archivedScopedActions = scopedL1.actions.map((a) => ({
      ...a,
      archived_at: '2026-11-20',
    }));
    const readdPlan = planTemplateMerge({
      level: 'level_1',
      activeFromIso: '2026-11-30',
      existingPeriods: archivedScopedPeriods,
      existingActions: archivedScopedActions,
      existingTargetVersionIds: scopedL1.targetVersions.map((tv) => tv.id),
      userId: USER_B,
    });
    const archivedIds = new Set([
      ...archivedScopedPeriods.map((p) => p.id),
      ...archivedScopedActions.map((a) => a.id),
    ]);
    expect(readdPlan.newPeriods.length).toBe(scopedL1.periods.length);
    for (const p of readdPlan.newPeriods) {
      expect(archivedIds.has(p.id)).toBe(false);
    }
    for (const a of readdPlan.newActions) {
      expect(archivedIds.has(a.id)).toBe(false);
    }
  });
});

describe('Auth domain rules', () => {
  it('normalizes valid usernames and rejects invalid or reserved usernames', () => {
    expect(normalizeUsername('  Ahmed_01  ')).toBe('ahmed_01');
    expect(UsernameSchema.parse('  Ahmed-123  ')).toBe('ahmed-123');
    expect(UsernameSchema.parse('abc')).toBe('abc');

    // Too short / too long / bad leading char / invalid chars
    expect(UsernameSchema.safeParse('ab').success).toBe(false);
    expect(UsernameSchema.safeParse('a'.repeat(25)).success).toBe(false);
    expect(UsernameSchema.safeParse('_ahmed').success).toBe(false);
    expect(UsernameSchema.safeParse('-ahmed').success).toBe(false);
    expect(UsernameSchema.safeParse('ahmed yasser').success).toBe(false);
    expect(UsernameSchema.safeParse('أحمد').success).toBe(false);

    // Reserved names
    for (const reserved of ['admin', 'ROOT', 'auth', 'system', 'null', 'api']) {
      expect(RESERVED_USERNAMES.has(reserved.toLowerCase())).toBe(true);
      expect(UsernameSchema.safeParse(reserved).success).toBe(false);
    }
  });

  it('validates login and new passwords without trimming whitespace', () => {
    expect(LoginPasswordSchema.parse(' a ')).toBe(' a ');
    expect(LoginPasswordSchema.safeParse('').success).toBe(false);

    expect(NewPasswordSchema.parse('  123456  ')).toBe('  123456  ');
    expect(NewPasswordSchema.parse('abcdefgh9')).toBe('abcdefgh9');
    expect(NewPasswordSchema.safeParse('1234567').success).toBe(false);
    expect(NewPasswordSchema.safeParse('12345678').success).toBe(false);
    expect(NewPasswordSchema.safeParse('password123').success).toBe(false);
    expect(NewPasswordSchema.safeParse('a'.repeat(129)).success).toBe(false);

    expect(
      AuthUserSchema.parse({ id: USER_A, username: 'ahmed' }),
    ).toEqual({ id: USER_A, username: 'ahmed' });
  });
});
