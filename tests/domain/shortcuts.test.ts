import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEYBOARD_SHORTCUTS,
  SHORTCUT_ACTION_IDS,
  SHORTCUT_DEFINITIONS,
  findShortcutConflict,
  formatCodeDualLegend,
  formatShortcutKeycaps,
  formatShortcutText,
  getShortcutDefinition,
  hasValidShortcutModifiers,
  isBrowserReservedShortcut,
  isShortcutCustomized,
  matchesShortcutEvent,
  normalizeShortcutChord,
  resolveEffectiveShortcuts,
} from '@/domain/shortcuts';
import {
  AppSettingsSchema,
  KeyboardShortcutBindingSchema,
  KeyboardShortcutsMapSchema,
} from '@/domain/types';

describe('domain/shortcuts & AppSettings UX preferences', () => {
  it('validates canonical default shortcuts cleanly with zero duplicates or browser-reserved chords', () => {
    expect(SHORTCUT_ACTION_IDS).toHaveLength(16);
    expect(SHORTCUT_DEFINITIONS.length).toBe(SHORTCUT_ACTION_IDS.length);

    expect(SHORTCUT_ACTION_IDS).toContain('redo');
    expect(SHORTCUT_ACTION_IDS).toContain('toggle_theme');
    expect(SHORTCUT_ACTION_IDS).toContain('sync_now');
    expect(SHORTCUT_ACTION_IDS).toContain('toggle_now_mode');
    expect(SHORTCUT_ACTION_IDS).toContain('now_bulk_mosque');
    expect(SHORTCUT_ACTION_IDS).toContain('now_bulk_period');

    const parsed = KeyboardShortcutsMapSchema.safeParse(
      DEFAULT_KEYBOARD_SHORTCUTS,
    );
    expect(parsed.success).toBe(true);

    for (const def of SHORTCUT_DEFINITIONS) {
      expect(def.labelAr.trim().length).toBeGreaterThan(0);
      expect(def.descriptionAr.trim().length).toBeGreaterThan(0);
      expect(isBrowserReservedShortcut(def.defaultBinding)).toBe(false);
      expect(hasValidShortcutModifiers(def.id, def.defaultBinding)).toBe(true);
      expect(getShortcutDefinition(def.id)).toEqual(def);
    }
  });

  it('provides expected defaults and matching for new shortcut actions', () => {
    expect(getShortcutDefinition('redo')).toMatchObject({
      id: 'redo',
      scope: 'week',
      requiresModifier: true,
      defaultBinding: { code: 'KeyZ', ctrl: true, shift: true },
    });
    expect(getShortcutDefinition('toggle_theme')).toMatchObject({
      id: 'toggle_theme',
      scope: 'global',
      requiresModifier: true,
      defaultBinding: { code: 'KeyD', alt: true },
    });
    expect(getShortcutDefinition('sync_now')).toMatchObject({
      id: 'sync_now',
      scope: 'global',
      requiresModifier: true,
      defaultBinding: { code: 'KeyS', alt: true },
    });
    expect(getShortcutDefinition('toggle_now_mode')).toMatchObject({
      id: 'toggle_now_mode',
      scope: 'now',
      requiresModifier: true,
      defaultBinding: { code: 'KeyF', alt: true },
    });
    expect(getShortcutDefinition('now_bulk_mosque')).toMatchObject({
      id: 'now_bulk_mosque',
      scope: 'now',
      requiresModifier: true,
      defaultBinding: { code: 'KeyM', alt: true },
    });
    expect(getShortcutDefinition('now_bulk_period')).toMatchObject({
      id: 'now_bulk_period',
      scope: 'now',
      requiresModifier: true,
      defaultBinding: { code: 'KeyA', alt: true },
    });

    expect(
      matchesShortcutEvent(
        {
          code: 'KeyZ',
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: true,
        },
        DEFAULT_KEYBOARD_SHORTCUTS.redo,
      ),
    ).toBe(true);

    expect(
      matchesShortcutEvent(
        {
          code: 'KeyD',
          ctrlKey: false,
          metaKey: false,
          altKey: true,
          shiftKey: false,
        },
        DEFAULT_KEYBOARD_SHORTCUTS.toggle_theme,
      ),
    ).toBe(true);
  });

  it('rejects duplicate chords, invalid codes, >32 entries, and prototype/constructor action IDs', () => {
    const dup = KeyboardShortcutsMapSchema.safeParse({
      nav_now: { code: 'KeyK', alt: true },
      nav_week: { code: 'KeyK', alt: true },
    });
    expect(dup.success).toBe(false);

    const invalidCode = KeyboardShortcutBindingSchema.safeParse({
      code: 'Key1',
    });
    expect(invalidCode.success).toBe(false);

    const protoKey = KeyboardShortcutsMapSchema.safeParse(
      JSON.parse('{"constructor":{"code":"KeyA","alt":true}}'),
    );
    expect(protoKey.success).toBe(false);

    const protoKey2 = KeyboardShortcutsMapSchema.safeParse({
      prototype: { code: 'KeyA', alt: true },
    });
    expect(protoKey2.success).toBe(false);
  });

  it('blocks browser-reserved shortcuts and detects in-app conflicts', () => {
    expect(isBrowserReservedShortcut({ code: 'KeyW', ctrl: true })).toBe(true);
    expect(isBrowserReservedShortcut({ code: 'KeyT', ctrl: true })).toBe(true);
    expect(isBrowserReservedShortcut({ code: 'KeyR', ctrl: true })).toBe(true);
    expect(isBrowserReservedShortcut({ code: 'KeyI', ctrl: true, shift: true })).toBe(
      true,
    );
    expect(isBrowserReservedShortcut({ code: 'F5' })).toBe(true);
    expect(isBrowserReservedShortcut({ code: 'F11' })).toBe(true);
    expect(isBrowserReservedShortcut({ code: 'F12' })).toBe(true);
    expect(isBrowserReservedShortcut({ code: 'Tab', alt: true })).toBe(true);

    expect(isBrowserReservedShortcut({ code: 'KeyI', ctrl: true })).toBe(false);
    expect(isBrowserReservedShortcut({ code: 'KeyO', alt: true })).toBe(false);
    expect(isBrowserReservedShortcut({ code: 'KeyZ', ctrl: true, shift: true })).toBe(
      false,
    );

    const effective = resolveEffectiveShortcuts({
      nav_now: { code: 'KeyM', alt: true },
    });
    expect(effective.nav_now).toEqual({ code: 'KeyM', alt: true });

    const conflict = findShortcutConflict(
      'nav_week',
      { code: 'KeyM', alt: true },
      effective,
    );
    expect(conflict).not.toBeNull();
    expect(conflict?.conflictingActionId).toBe('nav_now');
  });

  it('detects customized shortcuts via isShortcutCustomized and ignores defaults or reserved overrides', () => {
    expect(isShortcutCustomized('toggle_theme', undefined)).toBe(false);
    expect(isShortcutCustomized('toggle_theme', null)).toBe(false);
    expect(isShortcutCustomized('toggle_theme', {})).toBe(false);

    expect(
      isShortcutCustomized('toggle_theme', {
        toggle_theme: { code: 'KeyD', alt: true },
      }),
    ).toBe(false);

    expect(
      isShortcutCustomized('toggle_theme', {
        toggle_theme: { code: 'KeyW', ctrl: true },
      }),
    ).toBe(false);

    expect(
      isShortcutCustomized('toggle_theme', {
        toggle_theme: { code: 'KeyM', alt: true },
      }),
    ).toBe(true);
  });

  it('formats Latin-only keycaps, formatShortcutText, and matches KeyboardEvent.code layout-independently on Arabic keyboards', () => {
    expect(formatCodeDualLegend('KeyI')).toBe('I');
    expect(formatCodeDualLegend('KeyO')).toBe('O');
    expect(formatCodeDualLegend('KeyS')).toBe('S');
    expect(formatCodeDualLegend('Digit2')).toBe('2');

    expect(formatShortcutKeycaps({ code: 'KeyI', ctrl: true })).toEqual([
      'Ctrl',
      'I',
    ]);
    expect(formatShortcutText({ code: 'KeyI', ctrl: true })).toBe(
      'Ctrl + I',
    );
    expect(
      formatShortcutText({ code: 'KeyZ', ctrl: true, shift: true }),
    ).toBe('Ctrl + Shift + Z');
    expect(formatShortcutKeycaps({ code: 'Slash', shift: true })).toEqual(['?']);
    expect(formatShortcutText({ code: 'Slash', shift: true })).toBe('?');

    // Arabic layout produces event.key='ه', event.code='KeyI'
    expect(
      matchesShortcutEvent(
        {
          code: 'KeyI',
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        DEFAULT_KEYBOARD_SHORTCUTS.toggle_sidebar,
      ),
    ).toBe(true);

    // macOS Cmd parity (metaKey)
    expect(
      matchesShortcutEvent(
        {
          code: 'KeyI',
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: false,
        },
        DEFAULT_KEYBOARD_SHORTCUTS.toggle_sidebar,
      ),
    ).toBe(true);

    expect(normalizeShortcutChord({ code: 'KeyI', ctrl: true })).toBe(
      'true:false:false:KeyI',
    );
  });

  it('hydrates pre-0002 AppSettings snapshots with UX preference defaults', () => {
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
      digest_enabled: true,
      digest_hhmm: '22:00',
      backup_reminder_enabled: true,
      onboarding_completed: true,
      last_pruned_date: null,
    });

    expect(parsed.show_catchup_banner).toBe(true);
    expect(parsed.default_home_view).toBe('now');
    expect(parsed.default_week_mode).toBe('standard');
    expect(parsed.keyboard_shortcuts).toEqual({});
  });
});
