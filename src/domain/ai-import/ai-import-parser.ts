import { parseIsoDateParts } from '../prayer-engine';
import {
  AI_IMPORT_FORMAT_VERSION,
  AI_IMPORT_MAX_ACTIONS,
  AI_IMPORT_MAX_LOGS,
  AI_IMPORT_MAX_PERIODS,
  AI_IMPORT_MIN_LOG_DATE,
  normalizeImportTitle,
  type AiImportAction,
  type AiImportLog,
  type AiImportPeriod,
} from './ai-import-schema';

export interface AiImportDiagnostic {
  severity: 'error' | 'warning';
  path: string;
  messageAr: string;
  aiHintEn: string;
}

export interface AiImportParseResult {
  ok: boolean;
  periods: AiImportPeriod[];
  actions: AiImportAction[];
  logs: AiImportLog[];
  errors: AiImportDiagnostic[];
  warnings: AiImportDiagnostic[];
}

const VALID_ANCHORS = new Set([
  'FAJR',
  'SUNRISE',
  'DHUHR',
  'ASR',
  'MAGHRIB',
  'ISHA',
  'FIXED_TIME',
]);

const HHMM_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Converts Arabic-Indic / Persian digits strictly on numeric/date fields (never titles/notes). */
function toAsciiDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

function isRealCalendarDate(iso: string): boolean {
  if (!ISO_DATE_RE.test(iso)) return false;
  try {
    const { year, month, day } = parseIsoDateParts(iso);
    const dt = new Date(Date.UTC(year, month - 1, day));
    return (
      dt.getUTCFullYear() === year &&
      dt.getUTCMonth() === month - 1 &&
      dt.getUTCDate() === day
    );
  } catch {
    return false;
  }
}

function stripTrailingCommas(jsonText: string): string {
  return jsonText.replace(/,\s*([}\]])/g, '$1');
}

function extractBalancedJsonCandidate(raw: string): {
  candidate: string | null;
  looksTruncated: boolean;
} {
  let text = raw.replace(/^\uFEFF/, '').trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenceMatch && fenceMatch[1]) {
    text = fenceMatch[1].trim();
  }
  const firstBrace = text.indexOf('{');
  if (firstBrace === -1) {
    return { candidate: null, looksTruncated: false };
  }
  const lastBrace = text.lastIndexOf('}');
  if (lastBrace < firstBrace) {
    return { candidate: null, looksTruncated: true };
  }
  const slice = text.slice(firstBrace, lastBrace + 1);
  // Check bracket balance outside strings to catch truncated JSON
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < slice.length; i += 1) {
    const ch = slice[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth -= 1;
  }
  return {
    candidate: slice,
    looksTruncated: depth !== 0 || inStr,
  };
}

function safeParseJsonDefensive(raw: string): {
  value: unknown;
  error: AiImportDiagnostic | null;
} {
  const { candidate, looksTruncated } = extractBalancedJsonCandidate(raw);
  if (!candidate) {
    return {
      value: null,
      error: {
        severity: 'error',
        path: '$',
        messageAr: looksTruncated
          ? 'يبدو أن كود JSON مقطوع ولم يكتمل — اطلب من الذكاء الاصطناعي إكمال الكود بالكامل.'
          : 'لم يتم العثور على كود JSON صالح في النص المُلصق.',
        aiHintEn:
          'Return one complete, untruncated JSON object starting with { and ending with }.',
      },
    };
  }

  const attempts = [
    () => JSON.parse(candidate),
    () => JSON.parse(stripTrailingCommas(candidate)),
    // Normalize smart curly quotes ONLY as last-resort fallback so Arabic notes with quotes stay intact
    () =>
      JSON.parse(
        stripTrailingCommas(
          candidate.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"),
        ),
      ),
  ];

  let lastErr = '';
  for (const attempt of attempts) {
    try {
      return { value: attempt(), error: null };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
    }
  }

  return {
    value: null,
    error: {
      severity: 'error',
      path: '$',
      messageAr: looksTruncated
        ? 'كود JSON مقطوع في المنتصف أو ينقصه أقواس إغلاق — اطلب من الـ AI إعادة توليده كاملاً.'
        : `تنسيق JSON غير صالح (${lastErr}). استخدم زر «نسخ رسالة التصحيح للـ AI».`,
      aiHintEn: `JSON syntax error (${lastErr}). Output valid strict JSON with no comments or trailing commas.`,
    },
  };
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readCleanString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function readNumField(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Number(toAsciiDigits(val.trim()));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function readBoolField(val: unknown, fallback = false): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === 'true' || low === 'yes' || low === '1' || low === 'نعم') {
      return true;
    }
    if (low === 'false' || low === 'no' || low === '0' || low === 'لا') {
      return false;
    }
  }
  return fallback;
}

function normalizeAnchor(raw: unknown): AiImportPeriod['start_anchor'] {
  const s = readCleanString(raw).toUpperCase();
  if (!s) return null;
  if (VALID_ANCHORS.has(s)) return s as AiImportPeriod['start_anchor'];
  return null;
}

function normalizeHhmm(raw: unknown): string | null {
  const s = toAsciiDigits(readCleanString(raw));
  if (!s) return null;
  const padded = /^\d:\d\d$/.test(s) ? `0${s}` : s;
  return HHMM_RE.test(padded) ? padded : null;
}

function normalizeDisabledDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<number>();
  for (const item of raw) {
    const n = readNumField(item);
    if (n !== null && Number.isInteger(n) && n >= 0 && n <= 6) {
      out.add(n);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

/**
 * Defensive pre-parser & validator for `mohasba-ai-import-v1` payloads produced by
 * external LLMs (ChatGPT / Gemini / Claude). Never throws.
 */
export function parseAiSmartImportJson(
  rawText: string,
  todayIso: string,
): AiImportParseResult {
  const errors: AiImportDiagnostic[] = [];
  const warnings: AiImportDiagnostic[] = [];

  const parsedJson = safeParseJsonDefensive(rawText);
  if (parsedJson.error) {
    return {
      ok: false,
      periods: [],
      actions: [],
      logs: [],
      errors: [parsedJson.error],
      warnings,
    };
  }

  const root = asRecord(parsedJson.value);
  if (!root) {
    errors.push({
      severity: 'error',
      path: '$',
      messageAr: 'الجذر يجب أن يكون كائن JSON (Object) يحتوي على periods و actions.',
      aiHintEn: 'Root JSON value must be an object containing format, periods, and optional logs.',
    });
    return { ok: false, periods: [], actions: [], logs: [], errors, warnings };
  }

  const format = readCleanString(root.format);
  if (format && format !== AI_IMPORT_FORMAT_VERSION) {
    warnings.push({
      severity: 'warning',
      path: '$.format',
      messageAr: `قيمة format غير قياسية ("${format}") — يُفضّل استخدام "${AI_IMPORT_FORMAT_VERSION}".`,
      aiHintEn: `Set "format": "${AI_IMPORT_FORMAT_VERSION}".`,
    });
  }

  const rawPeriods = Array.isArray(root.periods) ? root.periods : null;
  if (!rawPeriods || rawPeriods.length === 0) {
    errors.push({
      severity: 'error',
      path: '$.periods',
      messageAr: 'مصفوفة الفترات (periods) مفقودة أو فارغة — يجب وجود فترة واحدة على الأقل.',
      aiHintEn: 'Provide a non-empty "periods" array with at least one period.',
    });
    return { ok: false, periods: [], actions: [], logs: [], errors, warnings };
  }

  if (rawPeriods.length > AI_IMPORT_MAX_PERIODS) {
    errors.push({
      severity: 'error',
      path: '$.periods',
      messageAr: `عدد الفترات (${rawPeriods.length}) يتجاوز الحد الأقصى المسموح (${AI_IMPORT_MAX_PERIODS}).`,
      aiHintEn: `Reduce periods to at most ${AI_IMPORT_MAX_PERIODS}.`,
    });
  }

  const periods: AiImportPeriod[] = [];
  const actions: AiImportAction[] = [];
  const periodKeyByNormTitle = new Map<string, string>();
  const actionKeyByPeriodAndNorm = new Map<string, string>();
  const actionKeysByNormTitle = new Map<string, string[]>();
  const actionByKey = new Map<string, AiImportAction>();

  for (let pIdx = 0; pIdx < Math.min(rawPeriods.length, AI_IMPORT_MAX_PERIODS); pIdx += 1) {
    const pObj = asRecord(rawPeriods[pIdx]);
    if (!pObj) {
      errors.push({
        severity: 'error',
        path: `$.periods[${pIdx}]`,
        messageAr: `الفترة رقم ${pIdx + 1} ليست كائناً صالحاً.`,
        aiHintEn: `periods[${pIdx}] must be an object.`,
      });
      continue;
    }

    const title = readCleanString(pObj.title || pObj.name).slice(0, 80);
    if (!title) {
      errors.push({
        severity: 'error',
        path: `$.periods[${pIdx}].title`,
        messageAr: `الفترة رقم ${pIdx + 1} بدون اسم (title).`,
        aiHintEn: `periods[${pIdx}].title must be a non-empty string.`,
      });
      continue;
    }

    const normP = normalizeImportTitle(title);
    let periodKey = periodKeyByNormTitle.get(normP);
    if (periodKey) {
      warnings.push({
        severity: 'warning',
        path: `$.periods[${pIdx}].title`,
        messageAr: `تم دمج فترة مكررة الاسم «${title}» تلقائياً.`,
        aiHintEn: `Avoid duplicate period title "${title}".`,
      });
    } else {
      periodKey = `p_${periods.length + 1}`;
      const rawSide = readCleanString(pObj.side).toUpperCase();
      const startAnchor = normalizeAnchor(pObj.start_anchor);
      const endAnchor = normalizeAnchor(pObj.end_anchor);
      let side: 'TIME_BOUND' | 'DAILY_GROUP' =
        rawSide === 'TIME_BOUND' || (rawSide === '' && startAnchor && endAnchor)
          ? 'TIME_BOUND'
          : 'DAILY_GROUP';

      let startFixed = normalizeHhmm(pObj.start_fixed_hhmm);
      let endFixed = normalizeHhmm(pObj.end_fixed_hhmm);
      let finalStartAnchor = startAnchor;
      let finalEndAnchor = endAnchor;

      if (side === 'TIME_BOUND') {
        if (!finalStartAnchor || !finalEndAnchor) {
          warnings.push({
            severity: 'warning',
            path: `$.periods[${pIdx}]`,
            messageAr: `الفترة «${title}» محددة كـ TIME_BOUND بدون أوقات صالحة — تم تحويلها تلقائياً إلى DAILY_GROUP.`,
            aiHintEn: `Provide valid start_anchor and end_anchor for TIME_BOUND period "${title}".`,
          });
          side = 'DAILY_GROUP';
          finalStartAnchor = null;
          finalEndAnchor = null;
          startFixed = null;
          endFixed = null;
        } else {
          if (finalStartAnchor === 'FIXED_TIME' && !startFixed) {
            startFixed = '06:00';
            warnings.push({
              severity: 'warning',
              path: `$.periods[${pIdx}].start_fixed_hhmm`,
              messageAr: `الفترة «${title}» تستخدم FIXED_TIME بدون ساعة بداية — تم ضبطها مؤقتاً إلى 06:00.`,
              aiHintEn: `Provide HH:MM start_fixed_hhmm for period "${title}".`,
            });
          }
          if (finalEndAnchor === 'FIXED_TIME' && !endFixed) {
            endFixed = '23:00';
            warnings.push({
              severity: 'warning',
              path: `$.periods[${pIdx}].end_fixed_hhmm`,
              messageAr: `الفترة «${title}» تستخدم FIXED_TIME بدون ساعة نهاية — تم ضبطها مؤقتاً إلى 23:00.`,
              aiHintEn: `Provide HH:MM end_fixed_hhmm for period "${title}".`,
            });
          }
        }
      } else {
        finalStartAnchor = null;
        finalEndAnchor = null;
        startFixed = null;
        endFixed = null;
      }

      const startOffsetRaw = readNumField(pObj.start_offset_min) ?? 0;
      const endOffsetRaw = readNumField(pObj.end_offset_min) ?? 0;

      periods.push({
        client_key: periodKey,
        title,
        side,
        start_anchor: finalStartAnchor,
        start_offset_min: Math.max(-360, Math.min(360, Math.trunc(startOffsetRaw))),
        start_fixed_hhmm: finalStartAnchor === 'FIXED_TIME' ? startFixed : null,
        end_anchor: finalEndAnchor,
        end_offset_min: Math.max(-360, Math.min(360, Math.trunc(endOffsetRaw))),
        end_fixed_hhmm: finalEndAnchor === 'FIXED_TIME' ? endFixed : null,
      });
      periodKeyByNormTitle.set(normP, periodKey);
    }

    // Parse nested actions inside this period
    const nestedActions = Array.isArray(pObj.actions) ? pObj.actions : [];
    for (let aIdx = 0; aIdx < nestedActions.length; aIdx += 1) {
      const aObj = asRecord(nestedActions[aIdx]);
      if (!aObj) continue;
      const aTitle = readCleanString(aObj.title || aObj.name).slice(0, 120);
      if (!aTitle) {
        errors.push({
          severity: 'error',
          path: `$.periods[${pIdx}].actions[${aIdx}].title`,
          messageAr: `يوجد عمل بدون اسم داخل فترة «${title}».`,
          aiHintEn: `Every action inside period "${title}" must have a non-empty title.`,
        });
        continue;
      }

      const normA = normalizeImportTitle(aTitle);
      const pairKey = `${periodKey}::${normA}`;
      if (actionKeyByPeriodAndNorm.has(pairKey)) {
        warnings.push({
          severity: 'warning',
          path: `$.periods[${pIdx}].actions[${aIdx}]`,
          messageAr: `تم تخطي عمل مكرر «${aTitle}» داخل فترة «${title}».`,
          aiHintEn: `Remove duplicate action "${aTitle}" within period "${title}".`,
        });
        continue;
      }

      if (actions.length >= AI_IMPORT_MAX_ACTIONS) {
        errors.push({
          severity: 'error',
          path: '$.actions',
          messageAr: `إجمالي الأعمال تجاوز الحد الأقصى (${AI_IMPORT_MAX_ACTIONS}).`,
          aiHintEn: `Keep total actions <= ${AI_IMPORT_MAX_ACTIONS}.`,
        });
        break;
      }

      const actionKey = `a_${actions.length + 1}`;
      const rawRole = readCleanString(aObj.analytics_role);
      const analyticsRole =
        rawRole === 'core_jamaah' || rawRole === 'core_habit'
          ? rawRole
          : 'standard';

      const targetLabel = readCleanString(aObj.target_label).slice(0, 80) || null;
      const targetValRaw = readNumField(aObj.target_value);
      const targetValue =
        targetValRaw !== null && targetValRaw > 0 && targetValRaw <= 1_000_000
          ? targetValRaw
          : null;
      const targetUnit = readCleanString(aObj.target_unit).slice(0, 32) || null;

      const parsedAction: AiImportAction = {
        client_key: actionKey,
        period_key: periodKey,
        title: aTitle,
        supports_percentage: readBoolField(aObj.supports_percentage, false),
        is_qadaa_eligible: readBoolField(aObj.is_qadaa_eligible, false),
        is_mosque_action: readBoolField(aObj.is_mosque_action, false),
        analytics_role: analyticsRole,
        default_disabled_days: normalizeDisabledDays(aObj.default_disabled_days),
        target_label: targetLabel,
        target_value: targetLabel ? targetValue : null,
        target_unit: targetLabel ? targetUnit : null,
      };

      actions.push(parsedAction);
      actionKeyByPeriodAndNorm.set(pairKey, actionKey);
      actionByKey.set(actionKey, parsedAction);
      const list = actionKeysByNormTitle.get(normA) ?? [];
      list.push(actionKey);
      actionKeysByNormTitle.set(normA, list);
    }
  }

  if (actions.length === 0) {
    errors.push({
      severity: 'error',
      path: '$.periods[*].actions',
      messageAr: 'لم يتم العثور على أي أعمال داخل الفترات — يجب وجود عمل واحد على الأقل.',
      aiHintEn: 'Each period should contain an "actions" array; at least 1 action total is required.',
    });
  }

  // Parse optional historical logs with strict deduplication & normalization
  const rawLogs = Array.isArray(root.logs) ? root.logs : [];
  if (rawLogs.length > AI_IMPORT_MAX_LOGS) {
    errors.push({
      severity: 'error',
      path: '$.logs',
      messageAr: `عدد السجلات التاريخية (${rawLogs.length}) يتجاوز الحد الأقصى المسموح (${AI_IMPORT_MAX_LOGS}).`,
      aiHintEn: `Limit historical logs to at most ${AI_IMPORT_MAX_LOGS} entries.`,
    });
  }

  const dedupedLogs = new Map<string, AiImportLog>();
  for (let lIdx = 0; lIdx < Math.min(rawLogs.length, AI_IMPORT_MAX_LOGS); lIdx += 1) {
    const lObj = asRecord(rawLogs[lIdx]);
    if (!lObj) continue;

    const rawDate = toAsciiDigits(readCleanString(lObj.date || lObj.log_date));
    if (!isRealCalendarDate(rawDate)) {
      errors.push({
        severity: 'error',
        path: `$.logs[${lIdx}].date`,
        messageAr: `تاريخ غير صالح في السجل رقم ${lIdx + 1}: "${rawDate}". يجب أن يكون بصيغة YYYY-MM-DD.`,
        aiHintEn: `logs[${lIdx}].date must be a valid YYYY-MM-DD calendar date.`,
      });
      continue;
    }

    if (rawDate < AI_IMPORT_MIN_LOG_DATE || rawDate > todayIso) {
      errors.push({
        severity: 'error',
        path: `$.logs[${lIdx}].date`,
        messageAr: `تاريخ السجل (${rawDate}) خارج النطاق المسموح (${AI_IMPORT_MIN_LOG_DATE} حتى ${todayIso}).`,
        aiHintEn: `logs[${lIdx}].date "${rawDate}" must be between ${AI_IMPORT_MIN_LOG_DATE} and ${todayIso}.`,
      });
      continue;
    }

    const rawActionRef = readCleanString(lObj.action || lObj.action_title);
    const rawPeriodRef = readCleanString(lObj.period || lObj.period_title);
    if (!rawActionRef) {
      warnings.push({
        severity: 'warning',
        path: `$.logs[${lIdx}].action`,
        messageAr: `تم تخطي سجل بتاريخ ${rawDate} لعدم وجود اسم العمل.`,
        aiHintEn: `logs[${lIdx}] is missing "action" title.`,
      });
      continue;
    }

    const normA = normalizeImportTitle(rawActionRef);
    let resolvedActionKey: string | undefined;

    if (rawPeriodRef) {
      const pKey = periodKeyByNormTitle.get(normalizeImportTitle(rawPeriodRef));
      if (pKey) {
        resolvedActionKey = actionKeyByPeriodAndNorm.get(`${pKey}::${normA}`);
      }
    } else {
      const candidates = actionKeysByNormTitle.get(normA) ?? [];
      if (candidates.length === 1) {
        resolvedActionKey = candidates[0];
      } else if (candidates.length > 1) {
        errors.push({
          severity: 'error',
          path: `$.logs[${lIdx}]`,
          messageAr: `العمل «${rawActionRef}» مكرر في أكثر من فترة — يجب تحديد حقل "period" في السجل بتاريخ ${rawDate}.`,
          aiHintEn: `Action "${rawActionRef}" exists in multiple periods; add "period": "<period title>" to logs[${lIdx}].`,
        });
        continue;
      }
    }

    if (!resolvedActionKey) {
      warnings.push({
        severity: 'warning',
        path: `$.logs[${lIdx}].action`,
        messageAr: `تم تخطي سجل للعمل غير المعروف «${rawActionRef}» بتاريخ ${rawDate}.`,
        aiHintEn: `logs[${lIdx}].action "${rawActionRef}" does not match any action in periods.`,
      });
      continue;
    }

    const actionDef = actionByKey.get(resolvedActionKey)!;
    const rawStatus = readCleanString(lObj.status).toUpperCase();
    const rawPct = readNumField(lObj.percent ?? lObj.percent_value);

    let status: AiImportLog['status'] | null = null;
    let percentValue: number | null = null;

    if (rawStatus === 'DONE' || rawStatus === 'تم' || rawStatus === '1' || rawStatus === 'TRUE') {
      status = 'DONE';
    } else if (rawStatus === 'MISSED' || rawStatus === 'فات' || rawStatus === '0' || rawStatus === 'FALSE') {
      status = 'MISSED';
    } else if (rawStatus === 'QADAA_DONE' || rawStatus === 'QADAA' || rawStatus === 'قضاء') {
      status = 'QADAA_DONE';
    } else if (rawStatus === 'PERCENT' || (rawStatus === '' && rawPct !== null)) {
      if (rawPct === null) {
        warnings.push({
          severity: 'warning',
          path: `$.logs[${lIdx}].percent`,
          messageAr: `سجل بنسبة مئوية بدون رقم للعمل «${actionDef.title}» بتاريخ ${rawDate} — تم تخطيه.`,
          aiHintEn: `Provide numeric percent (1..99) when status is PERCENT.`,
        });
        continue;
      }
      const rounded = Math.round(rawPct);
      if (rounded >= 100) {
        status = 'DONE';
        warnings.push({
          severity: 'warning',
          path: `$.logs[${lIdx}].percent`,
          messageAr: `تم تحويل نسبة ${rounded}% للعمل «${actionDef.title}» (${rawDate}) إلى حالة «تم».`,
          aiHintEn: `Use status "DONE" instead of percent 100.`,
        });
      } else if (rounded <= 0) {
        status = 'MISSED';
        warnings.push({
          severity: 'warning',
          path: `$.logs[${lIdx}].percent`,
          messageAr: `تم تحويل نسبة ${rounded}% للعمل «${actionDef.title}» (${rawDate}) إلى حالة «فات».`,
          aiHintEn: `Use status "MISSED" instead of percent 0.`,
        });
      } else if (!actionDef.supports_percentage) {
        status = rounded >= 50 ? 'DONE' : 'MISSED';
        warnings.push({
          severity: 'warning',
          path: `$.logs[${lIdx}]`,
          messageAr: `العمل «${actionDef.title}» لا يدعم النسبة المئوية — تم تقريب ${rounded}% إلى ${status === 'DONE' ? '«تم»' : '«فات»'}.`,
          aiHintEn: `Set "supports_percentage": true on action "${actionDef.title}" or use DONE/MISSED.`,
        });
      } else {
        status = 'PERCENT';
        percentValue = rounded;
      }
    } else {
      warnings.push({
        severity: 'warning',
        path: `$.logs[${lIdx}].status`,
        messageAr: `حالة غير معروفة ("${rawStatus}") في سجل ${rawDate} — تم تخطيه.`,
        aiHintEn: `Use status DONE, MISSED, QADAA_DONE, or PERCENT.`,
      });
      continue;
    }

    const note = readCleanString(lObj.note).slice(0, 2000) || null;
    const cellKey = `${resolvedActionKey}::${rawDate}`;
    if (dedupedLogs.has(cellKey)) {
      warnings.push({
        severity: 'warning',
        path: `$.logs[${lIdx}]`,
        messageAr: `سجل مكرر للعمل «${actionDef.title}» بتاريخ ${rawDate} — تم اعتماد آخر قيمة فقط.`,
        aiHintEn: `Avoid duplicate log entries for the same (action, date).`,
      });
    }

    dedupedLogs.set(cellKey, {
      action_key: resolvedActionKey,
      log_date: rawDate,
      status,
      percent_value: status === 'PERCENT' ? percentValue : null,
      note,
    });
  }

  return {
    ok: errors.length === 0 && periods.length > 0 && actions.length > 0,
    periods,
    actions,
    logs: Array.from(dedupedLogs.values()),
    errors,
    warnings,
  };
}

/**
 * Generates a copy-pasteable Arabic + technical repair prompt so the user can send
 * exact validation errors back to ChatGPT/Gemini/Claude for an instant JSON fix.
 */
export function buildAiImportRepairPrompt(
  errors: readonly AiImportDiagnostic[],
  todayIso: string,
): string {
  const lines = errors.slice(0, 15).map(
    (err, idx) => `${idx + 1}. [${err.path}] ${err.aiHintEn}`,
  );
  return [
    'الـ JSON الذي أرسلته يحتوي على الأخطاء التالية عند فحصه في تطبيق «جدول المحاسبة»:',
    '',
    ...lines,
    '',
    'الرجاء تصحيح هذه الأخطاء وإعادة إرسال بلوك JSON واحد كامل وصالح 100% بصيغة "mohasba-ai-import-v1" بدون أي نص قبله أو بعده، مع الالتزام بـ:',
    `- تواريخ السجلات بصيغة YYYY-MM-DD بين ${AI_IMPORT_MIN_LOG_DATE} و ${todayIso}.`,
    '- حالة السجل تكون فقط: "DONE" أو "MISSED" أو "QADAA_DONE" أو "PERCENT" (مع percent بين 1 و 99 فقط، و 100 تُكتب DONE و 0 تُكتب MISSED).',
    '- إذا تكرر اسم عمل في أكثر من فترة، أضف حقل "period" داخل كل سجل.',
  ].join('\n');
}
