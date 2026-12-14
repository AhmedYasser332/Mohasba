import { describe, expect, it } from 'vitest';
import {
  computeNextRovingIndex,
  resolveNowRowKeyIntent,
} from '@/client/components/views/now-view/use-now-keyboard';

const NO_MODS = {
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
};

describe('NowView Keyboard Ergonomics (Physical Code & Nested Control Guards)', () => {
  it('computes bounded roving index for ArrowUp / ArrowDown', () => {
    expect(computeNextRovingIndex(-1, 4, 1)).toBe(0);
    expect(computeNextRovingIndex(-1, 4, -1)).toBe(3);
    expect(computeNextRovingIndex(0, 4, -1)).toBe(0);
    expect(computeNextRovingIndex(3, 4, 1)).toBe(3);
    expect(computeNextRovingIndex(1, 4, 1)).toBe(2);
    expect(computeNextRovingIndex(2, 4, -1)).toBe(1);
    expect(computeNextRovingIndex(0, 0, 1)).toBe(-1);
  });

  it('resolves physical event.code keys (Arabic-101 safe) and ignores modifier combos', () => {
    expect(
      resolveNowRowKeyIntent(
        { code: 'ArrowDown', ...NO_MODS },
        {
          hasFocusedRow: false,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'move', delta: 1 });

    // Outside action rows -> ArrowDown enters roving focus cleanly (v2.3.2 focus rescue),
    // while menu/listbox/tablist widgets keep native arrow handling
    expect(
      resolveNowRowKeyIntent(
        { code: 'ArrowDown', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: false,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'move_entry', delta: 1 });
    expect(
      resolveNowRowKeyIntent(
        { code: 'ArrowDown', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
          isTargetMenuOrListWidget: true,
        },
      ),
    ).toBeNull();

    expect(
      resolveNowRowKeyIntent(
        { code: 'Digit1', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'toggle_done' });

    expect(
      resolveNowRowKeyIntent(
        { code: 'Digit2', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'toggle_missed' });

    expect(
      resolveNowRowKeyIntent(
        { code: 'Digit3', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'toggle_qadaa' });

    expect(
      resolveNowRowKeyIntent(
        { code: 'Digit4', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'open_percent_editor' });

    expect(
      resolveNowRowKeyIntent(
        { code: 'KeyX', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'toggle_disabled' });

    // Modifier combos (like Alt+M, Ctrl+1) must be ignored
    expect(
      resolveNowRowKeyIntent(
        { code: 'Digit1', ...NO_MODS, altKey: true },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toBeNull();
    expect(
      resolveNowRowKeyIntent(
        { code: 'KeyX', ...NO_MODS, ctrlKey: true },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toBeNull();
  });

  it('prevents Space, Enter, and row-mutating keys when target is outside an action row or on a nested control', () => {
    expect(
      resolveNowRowKeyIntent(
        { code: 'Space', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'toggle_done' });

    expect(
      resolveNowRowKeyIntent(
        { code: 'Space', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: true,
        },
      ),
    ).toBeNull();

    // Outside action row (e.g. panel bulk button or document.body) must NOT mutate stale row
    expect(
      resolveNowRowKeyIntent(
        { code: 'Space', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: false,
          isTargetNestedInteractive: false,
        },
      ),
    ).toBeNull();

    expect(
      resolveNowRowKeyIntent(
        { code: 'Digit1', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: false,
          isTargetNestedInteractive: false,
        },
      ),
    ).toBeNull();

    expect(
      resolveNowRowKeyIntent(
        { code: 'Enter', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'open_editor' });

    expect(
      resolveNowRowKeyIntent(
        { code: 'Enter', ...NO_MODS },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: true,
        },
      ),
    ).toBeNull();

    // No focused row -> direct row keys must be ignored
    expect(
      resolveNowRowKeyIntent(
        { code: 'Digit1', ...NO_MODS },
        {
          hasFocusedRow: false,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toBeNull();
  });
});
