'use client';

export type NowRowKeyIntent =
  | { kind: 'move'; delta: -1 | 1 }
  | { kind: 'move_entry'; delta: -1 | 1 }
  | { kind: 'toggle_done' }
  | { kind: 'toggle_missed' }
  | { kind: 'toggle_qadaa' }
  | { kind: 'open_percent_editor' }
  | { kind: 'toggle_disabled' }
  | { kind: 'open_editor' };

export interface MinimalKeyEventLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented?: boolean;
  isComposing?: boolean;
}

/**
 * Pure physical-code keyboard intent resolver for `NowView` action rows.
 * Arabic-101 layout safe (matches `event.code`), ignores modifier combinations,
 * and respects nested interactive controls (`<button>`, `<a>`, `<input>`) for
 * `Space` / `Enter` so native button activation never double-triggers row logging.
 */
export function resolveNowRowKeyIntent(
  event: MinimalKeyEventLike,
  options: {
    hasFocusedRow: boolean;
    isTargetInsideActionRow: boolean;
    isTargetNestedInteractive: boolean;
    isTargetMenuOrListWidget?: boolean;
  },
): NowRowKeyIntent | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return null;
  }

  if (options.isTargetMenuOrListWidget) {
    return null;
  }

  if (event.code === 'ArrowDown') {
    return options.isTargetInsideActionRow
      ? { kind: 'move', delta: 1 }
      : { kind: 'move_entry', delta: 1 };
  }
  if (event.code === 'ArrowUp') {
    return options.isTargetInsideActionRow
      ? { kind: 'move', delta: -1 }
      : { kind: 'move_entry', delta: -1 };
  }

  if (!options.isTargetInsideActionRow || !options.hasFocusedRow) return null;

  if (event.code === 'Space') {
    if (options.isTargetNestedInteractive) return null;
    return { kind: 'toggle_done' };
  }
  if (event.code === 'Enter' || event.code === 'NumpadEnter') {
    if (options.isTargetNestedInteractive) return null;
    return { kind: 'open_editor' };
  }
  if (event.code === 'Digit1' || event.code === 'Numpad1') {
    return { kind: 'toggle_done' };
  }
  if (event.code === 'Digit2' || event.code === 'Numpad2') {
    return { kind: 'toggle_missed' };
  }
  if (event.code === 'Digit3' || event.code === 'Numpad3') {
    return { kind: 'toggle_qadaa' };
  }
  if (event.code === 'Digit4' || event.code === 'Numpad4') {
    return { kind: 'open_percent_editor' };
  }
  if (event.code === 'KeyX') {
    return { kind: 'toggle_disabled' };
  }
  return null;
}

export function computeNextRovingIndex(
  currentIndex: number,
  total: number,
  delta: -1 | 1,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return delta === 1 ? 0 : total - 1;
  }
  return Math.max(0, Math.min(total - 1, currentIndex + delta));
}

export function isEditableOrModalActive(target: EventTarget | null): boolean {
  if (
    typeof document !== 'undefined' &&
    document.querySelector(
      'dialog[open], [role="dialog"], [role="alertdialog"], #sync-popover-panel, .bell-popover, [data-popover-open="true"]',
    ) !== null
  ) {
    return true;
  }
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return (
    el.isContentEditable ||
    el.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""]',
    ) !== null
  );
}

export function isNestedInteractiveControl(
  target: EventTarget | null,
): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return el.closest('button, a, input, textarea, select') !== null;
}

export function isMenuOrListWidget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  return (
    el.closest(
      '[role="menu"], [role="listbox"], [role="tablist"], [role="radiogroup"]',
    ) !== null
  );
}
