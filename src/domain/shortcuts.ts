import type {
  KeyboardShortcutBinding,
  KeyboardShortcutsMap,
} from './types';

export const SHORTCUT_ACTION_IDS = [
  'toggle_sidebar',
  'toggle_one_glance',
  'nav_now',
  'nav_week',
  'nav_qadaa',
  'nav_analytics',
  'nav_settings',
  'jump_today',
  'undo',
  'redo',
  'toggle_theme',
  'sync_now',
  'toggle_now_mode',
  'now_bulk_mosque',
  'now_bulk_period',
  'open_shortcuts_help',
] as const;

export type KnownShortcutActionId = (typeof SHORTCUT_ACTION_IDS)[number];

export type ShortcutScope = 'global' | 'week' | 'now' | 'now_or_week';

export interface ShortcutDefinition {
  id: KnownShortcutActionId;
  labelAr: string;
  descriptionAr: string;
  scope: ShortcutScope;
  requiresModifier: boolean;
  defaultBinding: KeyboardShortcutBinding;
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    id: 'toggle_sidebar',
    labelAr: 'إظهار / إخفاء الشريط الجانبي',
    descriptionAr: 'يُظهر القائمة الجانبية أو يطويها لتوسيع مساحة العرض',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'KeyI', ctrl: true },
  },
  {
    id: 'toggle_one_glance',
    labelAr: 'تبديل وضع «نظرة واحدة»',
    descriptionAr: 'يعرض الأسبوع كاملاً في شبكة مضغوطة لنظرة شاملة سريعة',
    scope: 'week',
    requiresModifier: true,
    defaultBinding: { code: 'KeyO', alt: true },
  },
  {
    id: 'nav_now',
    labelAr: 'الانتقال إلى «الآن»',
    descriptionAr: 'يفتح شاشة «الآن» لمتابعة الفترة الحالية وأعمال اليوم',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'Digit1', alt: true },
  },
  {
    id: 'nav_week',
    labelAr: 'الانتقال إلى «الجدول الأسبوعي»',
    descriptionAr: 'يفتح جدول المحاسبة الأسبوعي لتسجيل ومتابعة الأيام',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'Digit2', alt: true },
  },
  {
    id: 'nav_qadaa',
    labelAr: 'الانتقال إلى «القضاء»',
    descriptionAr: 'يفتح سجل القضاء والاستدراك للأعمال الفائتة',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'Digit3', alt: true },
  },
  {
    id: 'nav_analytics',
    labelAr: 'الانتقال إلى «التحليلات»',
    descriptionAr: 'يفتح لوحة التحليلات والإحصائيات الأسبوعية والالتزام',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'Digit4', alt: true },
  },
  {
    id: 'nav_settings',
    labelAr: 'الانتقال إلى «الإعدادات»',
    descriptionAr: 'يفتح صفحة الإعدادات وإدارة الفترات والأعمال والاختصارات',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'Digit5', alt: true },
  },
  {
    id: 'jump_today',
    labelAr: 'القفز إلى اليوم الحالي',
    descriptionAr: 'ينقل العرض مباشرة إلى تاريخ اليوم الإسلامي الحالي',
    scope: 'now_or_week',
    requiresModifier: true,
    defaultBinding: { code: 'KeyT', alt: true },
  },
  {
    id: 'undo',
    labelAr: 'التراجع عن آخر تعديل',
    descriptionAr: 'يتراجع عن آخر تعديل سُجّل في الخلايا',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'KeyZ', ctrl: true },
  },
  {
    id: 'redo',
    labelAr: 'إعادة آخر تعديل',
    descriptionAr: 'يعيد تنفيذ آخر تعديل تم التراجع عنه في الجدول',
    scope: 'week',
    requiresModifier: true,
    defaultBinding: { code: 'KeyZ', ctrl: true, shift: true },
  },
  {
    id: 'toggle_theme',
    labelAr: 'تبديل المظهر الفاتح / الداكن',
    descriptionAr: 'يبدّل بين الوضع النهاري الفاتح والوضع الليلي الداكن',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'KeyD', alt: true },
  },
  {
    id: 'sync_now',
    labelAr: 'مزامنة البيانات الآن',
    descriptionAr: 'يُرسل التعديلات المعلّقة ويجلب أحدث البيانات من الخادم فوراً',
    scope: 'global',
    requiresModifier: true,
    defaultBinding: { code: 'KeyS', alt: true },
  },
  {
    id: 'toggle_now_mode',
    labelAr: 'تبديل عرض شاشة «الآن»',
    descriptionAr: 'يبدّل بين عرض الفترة المحددة وعرض اليوم الكامل في شاشة الآن',
    scope: 'now',
    requiresModifier: true,
    defaultBinding: { code: 'KeyF', alt: true },
  },
  {
    id: 'now_bulk_mosque',
    labelAr: 'تم في المسجد (الفترة الحالية)',
    descriptionAr: 'يسجّل أعمال المسجد المتبقية في الفترة المفتوحة داخل شاشة «الآن»',
    scope: 'now',
    requiresModifier: true,
    defaultBinding: { code: 'KeyM', alt: true },
  },
  {
    id: 'now_bulk_period',
    labelAr: 'تم الفترة كلها (الفترة الحالية)',
    descriptionAr: 'يسجّل جميع الأعمال المتبقية في الفترة المفتوحة داخل شاشة «الآن»',
    scope: 'now',
    requiresModifier: true,
    defaultBinding: { code: 'KeyA', alt: true },
  },
  {
    id: 'open_shortcuts_help',
    labelAr: 'عرض خريطة الاختصارات',
    descriptionAr: 'يعرض نافذة مرجع اختصارات لوحة المفاتيح المتاحة',
    scope: 'global',
    requiresModifier: false,
    defaultBinding: { code: 'Slash', shift: true },
  },
] as const;

const SHORTCUT_DEFINITION_MAP = new Map<
  KnownShortcutActionId,
  ShortcutDefinition
>(SHORTCUT_DEFINITIONS.map((def) => [def.id, def]));

export const DEFAULT_KEYBOARD_SHORTCUTS: Record<
  KnownShortcutActionId,
  KeyboardShortcutBinding
> = SHORTCUT_DEFINITIONS.reduce(
  (acc, def) => {
    acc[def.id] = def.defaultBinding;
    return acc;
  },
  {} as Record<KnownShortcutActionId, KeyboardShortcutBinding>,
);

const ARABIC_101_LETTER_LABELS: Record<string, string> = {
  KeyQ: 'Q / ض',
  KeyW: 'W / ص',
  KeyE: 'E / ث',
  KeyR: 'R / ق',
  KeyT: 'T / ف',
  KeyY: 'Y / غ',
  KeyU: 'U / ع',
  KeyI: 'I / ه',
  KeyO: 'O / خ',
  KeyP: 'P / ح',
  KeyA: 'A / ش',
  KeyS: 'S / س',
  KeyD: 'D / ي',
  KeyF: 'F / ب',
  KeyG: 'G / ل',
  KeyH: 'H / ا',
  KeyJ: 'J / ت',
  KeyK: 'K / ن',
  KeyL: 'L / م',
  KeyZ: 'Z / ئ',
  KeyX: 'X / ء',
  KeyC: 'C / ؤ',
  KeyV: 'V / ر',
  KeyB: 'B / لا',
  KeyN: 'N / ى',
  KeyM: 'M / ة',
  BracketLeft: '[ / ج',
  BracketRight: '] / د',
  Semicolon: '; / ك',
  Quote: "' / ط",
  Comma: ', / و',
  Period: '. / ز',
  Slash: '/ / ظ',
  Backquote: '` / ذ',
  Minus: '-',
  Equal: '=',
  Backslash: '\\',
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  Escape: 'Esc',
  Backspace: 'Backspace',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};

/**
 * Returns the canonical shortcut definition for a known shortcut action ID.
 */
export function getShortcutDefinition(
  id: KnownShortcutActionId,
): ShortcutDefinition {
  const def = SHORTCUT_DEFINITION_MAP.get(id);
  if (!def) {
    throw new Error(`Unknown shortcut action ID: ${String(id)}`);
  }
  return def;
}

/**
 * Normalizes a shortcut binding into a canonical chord key (`ctrl:alt:shift:code`).
 */
export function normalizeShortcutChord(
  binding: KeyboardShortcutBinding,
): string {
  return `${Boolean(binding.ctrl)}:${Boolean(binding.alt)}:${Boolean(binding.shift)}:${binding.code}`;
}

/**
 * Formats a physical KeyboardEvent.code into an Arabic-101 / Latin dual legend label.
 */
export function formatCodeDualLegend(code: string): string {
  if (ARABIC_101_LETTER_LABELS[code]) {
    return ARABIC_101_LETTER_LABELS[code];
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  return code;
}

/**
 * Formats a shortcut binding into ordered LTR keycap strings for `<kbd>` rendering.
 */
export function formatShortcutKeycaps(
  binding: KeyboardShortcutBinding,
): string[] {
  if (
    binding.code === 'Slash' &&
    Boolean(binding.shift) &&
    !binding.ctrl &&
    !binding.alt
  ) {
    return ['?'];
  }

  const caps: string[] = [];
  if (binding.ctrl) caps.push('Ctrl');
  if (binding.alt) caps.push('Alt');
  if (binding.shift) caps.push('Shift');
  caps.push(formatCodeDualLegend(binding.code));
  return caps;
}

/**
 * Formats a shortcut binding into a single human-readable keycap chord string (`' + '`).
 */
export function formatShortcutText(
  binding: KeyboardShortcutBinding,
): string {
  return formatShortcutKeycaps(binding).join(' + ');
}

/**
 * Returns true when a chord is reserved by browsers/OS and must not be bound in-app.
 */
export function isBrowserReservedShortcut(
  binding: KeyboardShortcutBinding,
): boolean {
  const ctrl = Boolean(binding.ctrl);
  const alt = Boolean(binding.alt);
  const shift = Boolean(binding.shift);
  const code = binding.code;

  if (code === 'F5' || code === 'F11' || code === 'F12') {
    return true;
  }

  if ((ctrl || alt) && code === 'Tab') {
    return true;
  }

  if (ctrl && !alt && !shift) {
    if (
      code === 'KeyW' ||
      code === 'KeyT' ||
      code === 'KeyN' ||
      code === 'KeyR' ||
      code === 'KeyL' ||
      code === 'KeyQ'
    ) {
      return true;
    }
  }

  if (ctrl && !alt && shift) {
    if (
      code === 'KeyT' ||
      code === 'KeyN' ||
      code === 'KeyR' ||
      code === 'KeyI' ||
      code === 'KeyJ' ||
      code === 'KeyC'
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Validates whether a binding has a modifier when the action requires one.
 */
export function hasValidShortcutModifiers(
  actionId: KnownShortcutActionId,
  binding: KeyboardShortcutBinding,
): boolean {
  const def = SHORTCUT_DEFINITION_MAP.get(actionId);
  if (!def || !def.requiresModifier) {
    return true;
  }
  return Boolean(binding.ctrl) || Boolean(binding.alt);
}

/**
 * Resolves the effective shortcut map by merging saved user overrides onto canonical defaults.
 */
export function resolveEffectiveShortcuts(
  overrides?: KeyboardShortcutsMap | null,
): Record<KnownShortcutActionId, KeyboardShortcutBinding> {
  const resolved: Record<KnownShortcutActionId, KeyboardShortcutBinding> = {
    ...DEFAULT_KEYBOARD_SHORTCUTS,
  };
  if (!overrides) {
    return resolved;
  }

  for (const id of SHORTCUT_ACTION_IDS) {
    const custom = overrides[id];
    if (custom && !isBrowserReservedShortcut(custom)) {
      resolved[id] = custom;
    }
  }

  return resolved;
}

/**
 * Returns true when the effective shortcut for `id` differs from its canonical default.
 */
export function isShortcutCustomized(
  id: KnownShortcutActionId,
  overrides?: KeyboardShortcutsMap | null,
): boolean {
  if (!overrides) {
    return false;
  }
  const custom = overrides[id];
  if (!custom || isBrowserReservedShortcut(custom)) {
    return false;
  }
  return (
    normalizeShortcutChord(custom) !==
    normalizeShortcutChord(DEFAULT_KEYBOARD_SHORTCUTS[id])
  );
}

/**
 * Matches a keyboard event against a physical shortcut binding (treating Meta as Ctrl for macOS parity).
 */
export function matchesShortcutEvent(
  event: {
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
  },
  binding: KeyboardShortcutBinding,
): boolean {
  const modPressed = Boolean(event.ctrlKey || event.metaKey);
  return (
    event.code === binding.code &&
    modPressed === Boolean(binding.ctrl) &&
    Boolean(event.altKey) === Boolean(binding.alt) &&
    Boolean(event.shiftKey) === Boolean(binding.shift)
  );
}

export interface MatrixGridShortcutItem {
  id: string;
  labelAr: string;
  descriptionAr: string;
  keycaps: readonly string[];
}

export const MATRIX_GRID_SHORTCUTS: readonly MatrixGridShortcutItem[] = [
  {
    id: 'grid_arrows',
    labelAr: 'التنقل بين خلايا الجدول',
    descriptionAr: 'التحرك خلية بخلية داخل الجدول الأسبوعي',
    keycaps: ['↑', '↓', '←', '→'],
  },
  {
    id: 'grid_shift_select',
    labelAr: 'تحديد نطاق خلايا متعدد',
    descriptionAr: 'توسيع التحديد لأكثر من يوم أو عمل للتعديل الجماعي',
    keycaps: ['Shift', '↑ / ↓ / ← / →'],
  },
  {
    id: 'grid_states',
    labelAr: 'تسجيل الحالة مباشرة',
    descriptionAr: '1: تم — 2: فات — 3: قضاء — 4: 50% — X: معذور — 0 / Delete: مسح',
    keycaps: ['1', '2', '3', '4', 'X', '0'],
  },
  {
    id: 'grid_quick_toggle',
    labelAr: 'تبديل سريع وفتح المحرر',
    descriptionAr: 'Space للتبديل السريع بين الحالات، وEnter أو F2 لفتح محرر الخانة',
    keycaps: ['Space', 'Enter'],
  },
  {
    id: 'grid_copy_paste',
    labelAr: 'نسخ ولصق الخلايا',
    descriptionAr: 'نسخ حالة خلية أو نطاق ولصقها في أيام أخرى',
    keycaps: ['Ctrl', 'C / V'],
  },
  {
    id: 'grid_reorder_row',
    labelAr: 'تحريك صف للأعلى / الأسفل',
    descriptionAr: 'تغيير ترتيب العمل داخل فترته في الجدول',
    keycaps: ['Alt', '↑ / ↓'],
  },
  {
    id: 'grid_escape',
    labelAr: 'إلغاء التحديد وإغلاق القوائم',
    descriptionAr: 'إلغاء التحديد أو النسخ دون مسح أي خلية مسجّلة',
    keycaps: ['Esc'],
  },
] as const;

export function isReservedGridShortcut(
  binding: KeyboardShortcutBinding,
): boolean {
  const ctrl = Boolean(binding.ctrl);
  const alt = Boolean(binding.alt);
  const shift = Boolean(binding.shift);
  const code = binding.code;

  if (ctrl && !alt && !shift) {
    if (
      code === 'KeyC' ||
      code === 'KeyV' ||
      code === 'KeyX' ||
      code === 'KeyA'
    ) {
      return true;
    }
  }
  if (alt && !ctrl && !shift) {
    if (code === 'ArrowUp' || code === 'ArrowDown') {
      return true;
    }
  }
  return false;
}

/**
 * Finds another action that already uses the same physical chord, if any.
 */
export function findShortcutConflict(
  targetActionId: KnownShortcutActionId,
  candidateBinding: KeyboardShortcutBinding,
  effectiveMap: Record<KnownShortcutActionId, KeyboardShortcutBinding>,
): { conflictingActionId: KnownShortcutActionId | 'matrix_grid'; conflictingLabelAr: string } | null {
  if (isReservedGridShortcut(candidateBinding)) {
    return {
      conflictingActionId: 'matrix_grid',
      conflictingLabelAr: 'اختصارات الجدول الثابتة (النسخ/اللصق/الترتيب)',
    };
  }
  const candidateChord = normalizeShortcutChord(candidateBinding);
  for (const def of SHORTCUT_DEFINITIONS) {
    if (def.id === targetActionId) continue;
    const existing = effectiveMap[def.id];
    if (normalizeShortcutChord(existing) === candidateChord) {
      return {
        conflictingActionId: def.id,
        conflictingLabelAr: def.labelAr,
      };
    }
  }
  return null;
}
