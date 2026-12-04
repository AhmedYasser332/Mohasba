'use client';

import { useSyncExternalStore } from 'react';

export interface FontScalePreferences {
  /** Global app font scale percentage (90..130, step 5, default 100). */
  appScale: number;
  /** Optional weekly table override percentage (90..160, step 5), or null to inherit appScale. */
  weekScale: number | null;
}

export const FONT_SCALE_STORAGE_KEY = 'mohasba.font-scale.prefs';
const FONT_SCALE_EVENT = 'mohasba:font-scale-prefs-change';

export const APP_FONT_SCALE_MIN = 90;
export const APP_FONT_SCALE_MAX = 130;
export const WEEK_FONT_SCALE_MIN = 90;
export const WEEK_FONT_SCALE_MAX = 160;
export const FONT_SCALE_STEP = 5;

export const DEFAULT_FONT_SCALE_PREFS: Readonly<FontScalePreferences> =
  Object.freeze({
    appScale: 100,
    weekScale: null,
  });

/**
 * Clamps global app font scale percentage to [90, 130] snapped to steps of 5.
 * Guards null/undefined/empty before Number() so null never becomes 0 -> 90.
 */
export function clampAppFontScale(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') {
    return DEFAULT_FONT_SCALE_PREFS.appScale;
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) {
    return DEFAULT_FONT_SCALE_PREFS.appScale;
  }
  const snapped = Math.round(num / FONT_SCALE_STEP) * FONT_SCALE_STEP;
  return Math.min(APP_FONT_SCALE_MAX, Math.max(APP_FONT_SCALE_MIN, snapped));
}

/**
 * Clamps optional weekly table font scale percentage to [90, 160] snapped to steps of 5.
 * Returns null when unset/invalid so the weekly table inherits the global app font scale.
 */
export function clampWeekFontScale(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) {
    return null;
  }
  const snapped = Math.round(num / FONT_SCALE_STEP) * FONT_SCALE_STEP;
  return Math.min(WEEK_FONT_SCALE_MAX, Math.max(WEEK_FONT_SCALE_MIN, snapped));
}

/**
 * Computes the unitless multiplier for weekly table typography relative to html root font size.
 */
export function computeWeekFontRatio(prefs: FontScalePreferences): number {
  if (prefs.weekScale === null) {
    return 1;
  }
  const safeApp = clampAppFontScale(prefs.appScale);
  const safeWeek = clampWeekFontScale(prefs.weekScale);
  if (safeWeek === null) {
    return 1;
  }
  return Number((safeWeek / safeApp).toFixed(4));
}

/**
 * Applies unitless --app-font-scale and --week-font-ratio custom properties to document root.
 */
export function applyFontScaleToDocument(
  prefs: FontScalePreferences,
  root?: HTMLElement,
): void {
  const target =
    root ??
    (typeof document !== 'undefined' ? document.documentElement : undefined);
  if (!target) return;
  const safeApp = clampAppFontScale(prefs.appScale);
  const ratio = computeWeekFontRatio({
    appScale: safeApp,
    weekScale: clampWeekFontScale(prefs.weekScale),
  });
  target.style.setProperty('--app-font-scale', String(safeApp / 100));
  target.style.setProperty('--week-font-ratio', String(ratio));
}

function parseFontScalePrefs(raw: string | null): FontScalePreferences {
  if (!raw) return DEFAULT_FONT_SCALE_PREFS;
  try {
    const parsed = JSON.parse(raw) as Partial<
      Record<keyof FontScalePreferences, unknown>
    >;
    if (!parsed || typeof parsed !== 'object') {
      return DEFAULT_FONT_SCALE_PREFS;
    }
    return {
      appScale: clampAppFontScale(parsed.appScale),
      weekScale: clampWeekFontScale(parsed.weekScale),
    };
  } catch {
    return DEFAULT_FONT_SCALE_PREFS;
  }
}

let cachedRaw: string | null | undefined;
let cachedSnapshot: FontScalePreferences = DEFAULT_FONT_SCALE_PREFS;

export function getFontScalePrefsSnapshot(): FontScalePreferences {
  if (typeof window === 'undefined') return DEFAULT_FONT_SCALE_PREFS;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(FONT_SCALE_STORAGE_KEY);
  } catch {
    return DEFAULT_FONT_SCALE_PREFS;
  }
  if (raw === cachedRaw) {
    return cachedSnapshot;
  }
  cachedRaw = raw;
  cachedSnapshot = parseFontScalePrefs(raw);
  return cachedSnapshot;
}

function getServerSnapshot(): FontScalePreferences {
  return DEFAULT_FONT_SCALE_PREFS;
}

function subscribeFontScalePrefs(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === FONT_SCALE_STORAGE_KEY) {
      applyFontScaleToDocument(getFontScalePrefsSnapshot());
      listener();
    }
  };
  const onCustom = () => listener();
  window.addEventListener('storage', onStorage);
  window.addEventListener(FONT_SCALE_EVENT, onCustom);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(FONT_SCALE_EVENT, onCustom);
  };
}

export function updateFontScalePrefs(
  patch: Partial<FontScalePreferences>,
): FontScalePreferences {
  const current = getFontScalePrefsSnapshot();
  const next: FontScalePreferences = {
    appScale:
      patch.appScale !== undefined
        ? clampAppFontScale(patch.appScale)
        : current.appScale,
    weekScale:
      patch.weekScale !== undefined
        ? clampWeekFontScale(patch.weekScale)
        : current.weekScale,
  };
  if (typeof window !== 'undefined') {
    const serialized = JSON.stringify(next);
    cachedRaw = serialized;
    cachedSnapshot = next;
    try {
      window.localStorage.setItem(FONT_SCALE_STORAGE_KEY, serialized);
    } catch {
      // Ignore storage quota errors in restricted browsing modes
    }
    applyFontScaleToDocument(next);
    window.dispatchEvent(new Event(FONT_SCALE_EVENT));
  }
  return next;
}

export function resetFontScalePrefs(): FontScalePreferences {
  if (typeof window !== 'undefined') {
    cachedRaw = null;
    cachedSnapshot = DEFAULT_FONT_SCALE_PREFS;
    try {
      window.localStorage.removeItem(FONT_SCALE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    applyFontScaleToDocument(DEFAULT_FONT_SCALE_PREFS);
    window.dispatchEvent(new Event(FONT_SCALE_EVENT));
  }
  return DEFAULT_FONT_SCALE_PREFS;
}

export function useFontScalePrefs(): FontScalePreferences {
  return useSyncExternalStore(
    subscribeFontScalePrefs,
    getFontScalePrefsSnapshot,
    getServerSnapshot,
  );
}
