import { describe, expect, it } from 'vitest';
import {
  AI_IMPORT_SAMPLE_JSON,
  buildAiImportRepairPrompt,
  buildTwoStepAiImportPrompt,
  normalizeImportTitle,
  parseAiSmartImportJson,
} from '@/domain';

describe('v2.6.0 AI Smart Import pure domain', () => {
  it('parses fenced JSON surrounded by AI prose, trailing commas, and sample JSON cleanly', () => {
    const wrapped = `إليك الكود المطلوب:\n\`\`\`json\n${AI_IMPORT_SAMPLE_JSON.replace('"logs": []', '"logs": [],')}\n\`\`\`\nبالتوفيق!`;
    const res = parseAiSmartImportJson(wrapped, '2026-12-25');
    expect(res.ok).toBe(true);
    expect(res.errors).toHaveLength(0);
    expect(res.periods).toHaveLength(2);
    expect(res.actions).toHaveLength(3);
  });

  it('normalizes Arabic alef/taa/yaa/diacritics identically for matching', () => {
    expect(normalizeImportTitle('  صَلاةُ الفجر  ')).toBe(
      normalizeImportTitle('صلاه الفجر'),
    );
    expect(normalizeImportTitle('إستغفار')).toBe(
      normalizeImportTitle('استغفار'),
    );
  });

  it('rejects Excel 1900-01-01 dates, future dates, and ambiguous duplicate action titles without period', () => {
    const raw = JSON.stringify({
      format: 'mohasba-ai-import-v1',
      periods: [
        {
          title: 'الفجر',
          side: 'DAILY_GROUP',
          actions: [{ title: 'ورد القرآن', supports_percentage: true }],
        },
        {
          title: 'المغرب',
          side: 'DAILY_GROUP',
          actions: [{ title: 'ورد القرآن', supports_percentage: true }],
        },
      ],
      logs: [
        { date: '1900-01-01', period: 'الفجر', action: 'ورد القرآن', status: 'DONE' },
        { date: '2027-01-05', period: 'الفجر', action: 'ورد القرآن', status: 'DONE' },
        { date: '2026-12-20', action: 'ورد القرآن', status: 'DONE' },
      ],
    });
    const res = parseAiSmartImportJson(raw, '2026-12-25');
    expect(res.ok).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(3);
    const repair = buildAiImportRepairPrompt(res.errors, '2026-12-25');
    expect(repair).toContain('2020-01-01');
    expect(repair).toContain('period');
  });

  it('maps percent 100->DONE, 0->MISSED, deduplicates (action,date), and preserves Arabic digits in notes', () => {
    const raw = JSON.stringify({
      format: 'mohasba-ai-import-v1',
      periods: [
        {
          title: 'أوراد',
          side: 'DAILY_GROUP',
          actions: [{ title: 'قراءة', supports_percentage: true }],
        },
      ],
      logs: [
        { date: '٢٠٢٦-١٢-٢٠', action: 'قراءة', status: 'PERCENT', percent: '١٠٠', note: 'قرأت ١٠ صفحات' },
        { date: '2026-12-21', action: 'قراءة', status: 'PERCENT', percent: 0 },
        { date: '2026-12-22', action: 'قراءة', status: 'PERCENT', percent: 40 },
        { date: '2026-12-22', action: 'قراءة', status: 'PERCENT', percent: 75 },
      ],
    });
    const res = parseAiSmartImportJson(raw, '2026-12-25');
    expect(res.ok).toBe(true);
    expect(res.logs).toHaveLength(3);
    const d20 = res.logs.find((l) => l.log_date === '2026-12-20');
    const d21 = res.logs.find((l) => l.log_date === '2026-12-21');
    const d22 = res.logs.find((l) => l.log_date === '2026-12-22');
    expect(d20?.status).toBe('DONE');
    expect(d20?.percent_value).toBeNull();
    expect(d20?.note).toBe('قرأت ١٠ صفحات'); // Arabic digits inside notes preserved!
    expect(d21?.status).toBe('MISSED');
    expect(d22?.status).toBe('PERCENT');
    expect(d22?.percent_value).toBe(75); // Last duplicate kept
  });

  it('detects truncated JSON clearly and builds 2-step prompt with todayIso', () => {
    const res = parseAiSmartImportJson('{"format":"mohasba-ai-import-v1","periods":[{"title":"الفجر"', '2026-12-25');
    expect(res.ok).toBe(false);
    expect(res.errors[0]?.messageAr).toContain('مقطوع');
    expect(buildTwoStepAiImportPrompt('2026-12-25')).toContain('الخطوة 1');
    expect(buildTwoStepAiImportPrompt('2026-12-25')).toContain('الخطوة 2');
  });
});
