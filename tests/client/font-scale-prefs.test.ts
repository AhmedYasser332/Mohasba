import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_FONT_SCALE_PREFS,
  FONT_SCALE_STORAGE_KEY,
  applyFontScaleToDocument,
  clampAppFontScale,
  clampWeekFontScale,
  computeWeekFontRatio,
  getFontScalePrefsSnapshot,
  resetFontScalePrefs,
  updateFontScalePrefs,
  useFontScalePrefs,
} from '@/client/utils/font-scale-prefs';

function createMockWindow() {
  const storageMap = new Map<string, string>();
  const target = new EventTarget();
  const styles = new Map<string, string>();

  const mockDocumentElement = {
    style: {
      setProperty: (name: string, val: string) => {
        styles.set(name, val);
      },
      getPropertyValue: (name: string) => styles.get(name) ?? '',
    },
  } as unknown as HTMLElement;

  const mockWindow = {
    localStorage: {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, String(value));
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
      clear: () => {
        storageMap.clear();
      },
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: (evt: Event) => target.dispatchEvent(evt),
  };

  return { mockWindow, mockDocumentElement, storageMap, styles };
}

describe('font-scale-prefs', () => {
  const origWindow = globalThis.window;

  beforeEach(() => {
    resetFontScalePrefs();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      vi.stubGlobal('window', origWindow);
    }
    vi.resetModules();
  });

  it('returns stable DEFAULT_FONT_SCALE_PREFS on SSR without window', () => {
    delete (globalThis as { window?: unknown }).window;

    const first = getFontScalePrefsSnapshot();
    const second = getFontScalePrefsSnapshot();
    expect(Object.is(first, second)).toBe(true);
    expect(first).toEqual(DEFAULT_FONT_SCALE_PREFS);
    expect(computeWeekFontRatio(first)).toBe(1);

    function SsrProbe() {
      const prefs = useFontScalePrefs();
      return React.createElement(
        'span',
        null,
        `${prefs.appScale}:${String(prefs.weekScale)}`,
      );
    }

    const html1 = renderToStaticMarkup(React.createElement(SsrProbe));
    const html2 = renderToStaticMarkup(React.createElement(SsrProbe));
    expect(html1).toBe('<span>100:null</span>');
    expect(html2).toBe(html1);
  });

  it('clamps appScale (90..130 step 5) and weekScale (null or 90..160 step 5) safely', () => {
    expect(clampAppFontScale(null)).toBe(100);
    expect(clampAppFontScale(undefined)).toBe(100);
    expect(clampAppFontScale('')).toBe(100);
    expect(clampAppFontScale(Number.NaN)).toBe(100);
    expect(clampAppFontScale(70)).toBe(90);
    expect(clampAppFontScale(113)).toBe(115);
    expect(clampAppFontScale(200)).toBe(130);

    // Crucial: null/undefined/empty must stay null, never Number(null) -> 0 -> 90
    expect(clampWeekFontScale(null)).toBeNull();
    expect(clampWeekFontScale(undefined)).toBeNull();
    expect(clampWeekFontScale('')).toBeNull();
    expect(clampWeekFontScale(Number.NaN)).toBeNull();
    expect(clampWeekFontScale(75)).toBe(90);
    expect(clampWeekFontScale(143)).toBe(145);
    expect(clampWeekFontScale(220)).toBe(160);
  });

  it('computes week font ratio cleanly and falls back on malformed JSON', () => {
    const { mockWindow, storageMap } = createMockWindow();
    vi.stubGlobal('window', mockWindow);

    expect(computeWeekFontRatio({ appScale: 100, weekScale: null })).toBe(1);
    expect(computeWeekFontRatio({ appScale: 100, weekScale: 140 })).toBe(1.4);
    expect(computeWeekFontRatio({ appScale: 120, weekScale: 120 })).toBe(1);
    expect(computeWeekFontRatio({ appScale: 120, weekScale: 150 })).toBeCloseTo(
      1.25,
      6,
    );

    const updated = updateFontScalePrefs({ appScale: 110, weekScale: 155 });
    expect(updated).toEqual({ appScale: 110, weekScale: 155 });
    expect(getFontScalePrefsSnapshot()).toEqual({
      appScale: 110,
      weekScale: 155,
    });

    // Clear weekScale back to null (inherit appScale)
    const inherited = updateFontScalePrefs({ weekScale: null });
    expect(inherited).toEqual({ appScale: 110, weekScale: null });

    storageMap.set(FONT_SCALE_STORAGE_KEY, '{corrupt');
    expect(getFontScalePrefsSnapshot()).toEqual(DEFAULT_FONT_SCALE_PREFS);
  });

  it('writes unitless decimal CSS custom properties via applyFontScaleToDocument', () => {
    const { mockDocumentElement, styles } = createMockWindow();

    applyFontScaleToDocument(
      { appScale: 120, weekScale: 150 },
      mockDocumentElement,
    );
    expect(styles.get('--app-font-scale')).toBe('1.2');
    expect(styles.get('--week-font-ratio')).toBe('1.25');

    applyFontScaleToDocument(
      { appScale: 100, weekScale: null },
      mockDocumentElement,
    );
    expect(styles.get('--app-font-scale')).toBe('1');
    expect(styles.get('--week-font-ratio')).toBe('1');
  });
});
