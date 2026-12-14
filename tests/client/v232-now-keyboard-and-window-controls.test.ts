import { afterEach, describe, expect, it } from 'vitest';
import {
  clearPendingNowFocusRequest,
  hasPendingNowFocusRequest,
  requestNowFocusFirstUnlogged,
  resolveNowRowKeyIntent,
} from '@/client/components/views/now-view/use-now-keyboard';
import {
  countDesktopAdvancedModified,
} from '@/client/components/settings/desktop-advanced-card';
import { DEFAULT_DESKTOP_PREFS } from '@/client/runtime/tauri/tauri-desktop-prefs';

describe('v2.3.2 NowView Keyboard Outside-Row Rescue & Focus Request Token', () => {
  afterEach(() => {
    clearPendingNowFocusRequest();
  });

  it('resolves ArrowDown/ArrowUp outside action rows to move_entry while keeping mutation keys strictly row-scoped', () => {
    const baseEv = {
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      defaultPrevented: false,
      isComposing: false,
    };

    // Outside action row -> ArrowDown / ArrowUp enter roving focus cleanly
    expect(
      resolveNowRowKeyIntent(
        { ...baseEv, code: 'ArrowDown' },
        {
          hasFocusedRow: false,
          isTargetInsideActionRow: false,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'move_entry', delta: 1 });

    expect(
      resolveNowRowKeyIntent(
        { ...baseEv, code: 'ArrowUp' },
        {
          hasFocusedRow: false,
          isTargetInsideActionRow: false,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'move_entry', delta: -1 });

    // Inside menu/listbox/tablist widget -> ArrowDown MUST NOT steal focus
    expect(
      resolveNowRowKeyIntent(
        { ...baseEv, code: 'ArrowDown' },
        {
          hasFocusedRow: false,
          isTargetInsideActionRow: false,
          isTargetNestedInteractive: false,
          isTargetMenuOrListWidget: true,
        },
      ),
    ).toBeNull();

    // Outside action row -> Space / Enter / Digit1 / KeyX MUST NOT trigger row mutations
    for (const code of ['Space', 'Enter', 'Digit1', 'Digit2', 'KeyX']) {
      expect(
        resolveNowRowKeyIntent(
          { ...baseEv, code },
          {
            hasFocusedRow: true,
            isTargetInsideActionRow: false,
            isTargetNestedInteractive: false,
          },
        ),
      ).toBeNull();
    }

    // Inside action row -> ArrowDown uses sequential move, Digit1 toggles done
    expect(
      resolveNowRowKeyIntent(
        { ...baseEv, code: 'ArrowDown' },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'move', delta: 1 });

    expect(
      resolveNowRowKeyIntent(
        { ...baseEv, code: 'Digit1' },
        {
          hasFocusedRow: true,
          isTargetInsideActionRow: true,
          isTargetNestedInteractive: false,
        },
      ),
    ).toEqual({ kind: 'toggle_done' });
  });

  it('sets and clears module-level focus request token with TTL expiry', () => {
    expect(hasPendingNowFocusRequest()).toBe(false);
    requestNowFocusFirstUnlogged();
    expect(hasPendingNowFocusRequest()).toBe(true);
    expect(hasPendingNowFocusRequest(Date.now() + 2000)).toBe(false);
    clearPendingNowFocusRequest();
    expect(hasPendingNowFocusRequest()).toBe(false);
  });

  it('counts non-default desktop zoomPercent inside countDesktopAdvancedModified', () => {
    expect(countDesktopAdvancedModified(DEFAULT_DESKTOP_PREFS)).toBe(0);
    expect(
      countDesktopAdvancedModified({
        ...DEFAULT_DESKTOP_PREFS,
        zoomPercent: 120,
      }),
    ).toBe(1);
  });
});
