import { describe, expect, it } from 'vitest';
import {
  normalizeArabicSearch,
  searchSettingsIndex,
  SETTINGS_SEARCH_INDEX,
} from '@/client/components/settings/settings-search-index';
import { resolveAccessibleSection } from '@/client/components/settings/settings-nav-config';

describe('settings-search-index (v2.3.1)', () => {
  const defaultDesktopCaps = {
    isOwner: false,
    isDesktopSurface: true,
    isNative: true,
    hideDesktopOnlyControls: false,
  };

  const defaultMobileWebCaps = {
    isOwner: false,
    isDesktopSurface: false,
    isNative: false,
    hideDesktopOnlyControls: true,
  };

  it('normalizes Arabic orthographic variants (alef, ta-marbuta, alif-maqsura, diacritics)', () => {
    expect(normalizeArabicSearch('أَذَان')).toBe('اذان');
    expect(normalizeArabicSearch('إزاحة')).toBe('ازاحه');
    expect(normalizeArabicSearch('نِسْبَة مئوية')).toBe('نسبه ميويه');
    expect(normalizeArabicSearch('عَلى')).toBe('علي');
  });

  it('matches Arabic queries across normalized variants and returns drawer metadata', () => {
    const pctResults = searchSettingsIndex('نسبه', defaultMobileWebCaps);
    expect(pctResults.some((r) => r.id === 'pref-exclude-percentage-from-bulk-done')).toBe(true);
    const pctEntry = pctResults.find(
      (r) => r.id === 'pref-exclude-percentage-from-bulk-done',
    );
    expect(pctEntry?.drawerId).toBe('general-advanced');

    const offsetResults = searchSettingsIndex('ازاحه', defaultMobileWebCaps);
    expect(offsetResults.some((r) => r.id === 'rollover-prayer-offsets')).toBe(true);
    expect(
      offsetResults.find((r) => r.id === 'rollover-prayer-offsets')?.drawerId,
    ).toBe('rollover-advanced');

    const deleteResults = searchSettingsIndex('حذف الحساب', defaultMobileWebCaps);
    expect(deleteResults[0]?.id).toBe('account-delete');
    expect(deleteResults[0]?.drawerId).toBe('account-danger');
  });

  it('respects capability flags (desktopOnly, desktopRuntimeOnly, webOnly, ownerOnly)', () => {
    // Mobile web hides desktopOnly & desktopRuntimeOnly, keeps webOnly (notifications)
    const mobileCrosshair = searchSettingsIndex('تظليل', defaultMobileWebCaps);
    expect(mobileCrosshair.some((r) => r.id === 'pref-crosshair')).toBe(false);

    const mobileNotifications = searchSettingsIndex('متعددة الفترات', defaultMobileWebCaps);
    const lastOnly = mobileNotifications.find(
      (r) => r.id === 'notifications-multi-bound-last-only',
    );
    expect(lastOnly).toBeDefined();
    expect(lastOnly?.targetSelector).toBe(
      '[data-testid="pref-ntfy-multi-bound-last-only"]',
    );

    // Desktop native shows desktopOnly + desktopRuntimeOnly, hides webOnly
    const desktopCrosshair = searchSettingsIndex('تظليل', defaultDesktopCaps);
    expect(desktopCrosshair.some((r) => r.id === 'pref-crosshair')).toBe(true);

    const desktopWebPush = searchSettingsIndex('web push', defaultDesktopCaps);
    expect(desktopWebPush.some((r) => r.sectionKey === 'notifications')).toBe(false);

    // Owner-only filtered cleanly
    expect(
      searchSettingsIndex('ادارة السيرفر', defaultMobileWebCaps).some(
        (r) => r.sectionKey === 'owner',
      ),
    ).toBe(false);
    expect(
      searchSettingsIndex('ادارة السيرفر', {
        ...defaultMobileWebCaps,
        isOwner: true,
      }).some((r) => r.sectionKey === 'owner'),
    ).toBe(true);
  });

  it('has unique entry IDs across the entire declarative registry', () => {
    const ids = SETTINGS_SEARCH_INDEX.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('resolveAccessibleSection', () => {
  it('guards owner, desktop, notifications (and legacy ntfy alias), and shortcuts consistently', () => {
    const mobileWeb = {
      isOwner: false,
      isDesktopSurface: false,
      isNative: false,
      hideDesktopOnlyControls: true,
    };
    expect(resolveAccessibleSection('owner', mobileWeb)).toBe('general');
    expect(resolveAccessibleSection('desktop', mobileWeb)).toBe('general');
    expect(resolveAccessibleSection('shortcuts', mobileWeb)).toBe('general');
    expect(resolveAccessibleSection('notifications', mobileWeb)).toBe('notifications');
    expect(resolveAccessibleSection('ntfy', mobileWeb)).toBe('notifications');

    // Half-screen Tauri desktop retains shortcuts & desktop!
    const halfScreenDesktop = {
      isOwner: false,
      isDesktopSurface: true,
      isNative: true,
      hideDesktopOnlyControls: false,
    };
    expect(resolveAccessibleSection('desktop', halfScreenDesktop)).toBe('desktop');
    expect(resolveAccessibleSection('shortcuts', halfScreenDesktop)).toBe(
      'shortcuts',
    );
    expect(resolveAccessibleSection('notifications', halfScreenDesktop)).toBe('alarms');
    expect(resolveAccessibleSection('ntfy', halfScreenDesktop)).toBe('alarms');
  });
});
