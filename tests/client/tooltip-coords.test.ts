import { describe, expect, it } from 'vitest';
import {
  computeTooltipCoords,
  isKeyboardFocusModalityActive,
} from '@/client/components/tooltip';

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {
      return this;
    },
  };
}

describe('computeTooltipCoords', () => {
  it('opens inline-end to the LEFT of a right-hand RTL sidebar without covering vertical siblings', () => {
    const triggerRect = makeRect(1210, 200, 210, 40);
    const tipRect = makeRect(0, 0, 260, 56);

    const coords = computeTooltipCoords(
      triggerRect,
      tipRect,
      1440,
      900,
      'inline-end',
      true,
    );

    expect(coords.ready).toBe(true);
    // Placed strictly to the left of the trigger (gap = 8px)
    expect(coords.left).toBe(1210 - 260 - 8);
    expect(coords.left + tipRect.width).toBeLessThanOrEqual(triggerRect.left);
    // Vertically centered with trigger
    expect(coords.top).toBe(Math.round(200 + 20 - 28));
  });

  it('opens inline-end to the RIGHT of a left-hand LTR sidebar', () => {
    const triggerRect = makeRect(16, 180, 200, 40);
    const tipRect = makeRect(0, 0, 240, 48);

    const coords = computeTooltipCoords(
      triggerRect,
      tipRect,
      1440,
      900,
      'inline-end',
      false,
    );

    expect(coords.left).toBe(16 + 200 + 8);
  });

  it('falls back to vertical placement when neither horizontal side fits on narrow viewports', () => {
    const triggerRect = makeRect(60, 120, 240, 40);
    const tipRect = makeRect(0, 0, 260, 48);

    const coords = computeTooltipCoords(
      triggerRect,
      tipRect,
      360,
      780,
      'inline-end',
      true,
    );

    expect(coords.top).toBe(120 + 40 + 8);
    expect(coords.left).toBeGreaterThanOrEqual(8);
    expect(coords.left + tipRect.width).toBeLessThanOrEqual(360 - 8);
  });

  it('flips from bottom to top when trigger is near the bottom edge', () => {
    const triggerRect = makeRect(600, 845, 120, 40);
    const tipRect = makeRect(0, 0, 200, 50);

    const coords = computeTooltipCoords(
      triggerRect,
      tipRect,
      1440,
      900,
      'bottom',
      true,
    );

    expect(coords.top).toBe(845 - 50 - 8);
  });
});

describe('isKeyboardFocusModalityActive', () => {
  it('allows focus-triggered tooltip only right after keyboard focus navigation', () => {
    expect(isKeyboardFocusModalityActive(1000, 920, false)).toBe(true);
    expect(isKeyboardFocusModalityActive(1000, 700, false)).toBe(false);
    expect(isKeyboardFocusModalityActive(1000, 0, false)).toBe(false);
    expect(isKeyboardFocusModalityActive(1000, 990, true)).toBe(false);
  });
});
