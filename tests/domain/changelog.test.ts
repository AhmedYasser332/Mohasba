import { describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  CHANGELOG_RELEASES,
  compareSemver,
  hasUnreadChangelog,
  isSafeInternalHref,
  shouldShowWhatsNewModal,
  type ChangelogRelease,
} from '@/domain';

describe('domain/changelog', () => {
  it('defines APP_VERSION 2.6.1 and structured 2.6.x..2.0.0 releases', () => {
    expect(APP_VERSION).toBe('2.6.1');
    expect(CHANGELOG_RELEASES.length).toBeGreaterThanOrEqual(24);

    const latest = CHANGELOG_RELEASES[0];
    expect(latest?.version).toBe('2.6.1');
    expect(latest?.kind).toBe('patch');
    expect(latest?.highlights.length).toBeGreaterThan(0);

    const v210 = CHANGELOG_RELEASES.find((r) => r.version === '2.1.0');
    expect(v210).toBeDefined();
    expect(v210?.kind).toBe('minor');
    expect(v210?.title).toBe(
      'الدخول بجوجل، إشعارات الجهاز المباشرة، وجرس التحديثات',
    );
    expect(v210?.summary.split('\n')).toHaveLength(3);
    expect(v210?.highlights).toHaveLength(4);
    expect(v210?.sections.new.length).toBeGreaterThan(0);
    expect(v210?.sections.improved.length).toBeGreaterThan(0);
    expect(v210?.sections.fixed.length).toBeGreaterThan(0);

    const baseline = CHANGELOG_RELEASES.find((r) => r.version === '2.0.0');
    expect(baseline).toBeDefined();
    expect(baseline?.kind).toBe('major');

    for (const release of CHANGELOG_RELEASES) {
      const allItems = [
        ...release.sections.new,
        ...release.sections.improved,
        ...release.sections.fixed,
      ];
      for (const item of allItems) {
        expect(item.area.trim().length).toBeGreaterThan(0);
        expect(item.text.trim().length).toBeGreaterThan(0);
        if (item.ctaHref !== undefined) {
          expect(isSafeInternalHref(item.ctaHref)).toBe(true);
        }
      }
    }
  });

  it('compares semantic versions numerically rather than lexicographically', () => {
    expect(compareSemver('2.1.0', '2.0.0')).toBe(1);
    expect(compareSemver('2.0.0', '2.1.0')).toBe(-1);
    expect(compareSemver('2.1.0', '2.1.0')).toBe(0);
    expect(compareSemver('2.10.0', '2.2.0')).toBe(1);
    expect(compareSemver('3.0.0', '2.99.99')).toBe(1);
    expect(compareSemver('v2.1', '2.1.0')).toBe(0);
    expect(compareSemver('2.1.1', '2.1.0')).toBe(1);
    expect(compareSemver('2.1.2', '2.1.1')).toBe(1);
    expect(compareSemver('2.1.3', '2.1.2')).toBe(1);
  });

  it('shows What’s New modal only after onboarding & tutorial and never for patch releases', () => {
    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: null,
        onboardingCompleted: false,
        tutorialCompletedAt: null,
      }),
    ).toBe(false);

    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: null,
        onboardingCompleted: true,
        tutorialCompletedAt: null,
      }),
    ).toBe(false);

    const minorRelease = CHANGELOG_RELEASES.find((r) => r.version === '2.1.0');
    const v250Minor = CHANGELOG_RELEASES.find((r) => r.version === '2.5.0');
    const v260Minor = CHANGELOG_RELEASES.find((r) => r.version === '2.6.0');

    // Current latest release (2.6.1) is a patch release -> never auto-pops What's New modal
    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.6.0',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
      }),
    ).toBe(false);

    // Minor release (2.6.0) auto-pops What's New modal once per user
    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.5.2',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: v260Minor,
      }),
    ).toBe(true);

    // Minor release (2.5.0) auto-pops What's New modal once per user
    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.4.2',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: v250Minor,
      }),
    ).toBe(true);

    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.5.0',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: v250Minor,
      }),
    ).toBe(false);

    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: null,
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: minorRelease,
      }),
    ).toBe(true);

    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.0.0',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: minorRelease,
      }),
    ).toBe(true);

    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.1.0',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: minorRelease,
      }),
    ).toBe(false);

    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.2.0',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: minorRelease,
      }),
    ).toBe(false);

    const patchRelease: ChangelogRelease = {
      version: '2.1.1',
      date: '2026-12-05',
      kind: 'patch',
      title: 'إصلاح سريع',
      summary: 'إصلاح بسيط',
      highlights: ['إصلاح'],
      sections: { new: [], improved: [], fixed: [] },
    };

    expect(
      shouldShowWhatsNewModal({
        lastSeenVersion: '2.1.0',
        onboardingCompleted: true,
        tutorialCompletedAt: '2026-11-20T10:00:00.000Z',
        latestRelease: patchRelease,
      }),
    ).toBe(false);
  });

  it('detects unread changelog accurately', () => {
    expect(hasUnreadChangelog(null)).toBe(true);
    expect(hasUnreadChangelog('')).toBe(true);
    expect(hasUnreadChangelog('2.0.0')).toBe(true);
    expect(hasUnreadChangelog('2.1.0')).toBe(true);
    expect(hasUnreadChangelog('2.1.1')).toBe(true);
    expect(hasUnreadChangelog('2.1.2')).toBe(true);
    expect(hasUnreadChangelog('2.1.3')).toBe(true);
    expect(hasUnreadChangelog('2.1.4')).toBe(true);
    expect(hasUnreadChangelog('2.1.5')).toBe(true);
    expect(hasUnreadChangelog('2.1.6')).toBe(true);
    expect(hasUnreadChangelog('2.1.7')).toBe(true);
    expect(hasUnreadChangelog('2.1.8')).toBe(true);
    expect(hasUnreadChangelog('2.1.9')).toBe(true);
    expect(hasUnreadChangelog('2.2.0')).toBe(true);
    expect(hasUnreadChangelog('2.3.0')).toBe(true);
    expect(hasUnreadChangelog('2.3.1')).toBe(true);
    expect(hasUnreadChangelog('2.3.2')).toBe(true);
    expect(hasUnreadChangelog('2.3.3')).toBe(true);
    expect(hasUnreadChangelog('2.4.0')).toBe(true);
    expect(hasUnreadChangelog('2.4.1')).toBe(true);
    expect(hasUnreadChangelog('2.4.2')).toBe(true);
    expect(hasUnreadChangelog('2.5.0')).toBe(true);
    expect(hasUnreadChangelog('2.5.1')).toBe(true);
    expect(hasUnreadChangelog('2.5.2')).toBe(true);
    expect(hasUnreadChangelog('2.6.0')).toBe(true);
    expect(hasUnreadChangelog('2.6.1')).toBe(false);
  });
});
