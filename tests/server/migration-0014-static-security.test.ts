import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALARM_SOUND_IDS } from '@/domain/scheduler';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/0014_v22_shared_native_foundation.sql',
);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('Migration 0014 Static Security & Schema Invariants', () => {
  it('enables default-deny RLS on all three new tables without permissive policies', () => {
    for (const table of ['device_tokens', 'oauth_native_flows', 'alarm_rules']) {
      expect(sql).toMatch(
        new RegExp(`ALTER TABLE public\\.${table}\\s+ENABLE ROW LEVEL SECURITY;`, 'i'),
      );
      expect(sql).not.toMatch(
        new RegExp(`CREATE POLICY\\s+[^;]+\\s+ON\\s+public\\.${table}`, 'i'),
      );
    }
  });

  it('uses SECURITY INVOKER and SET search_path = \'\' on every function and zero SECURITY DEFINER', () => {
    expect(sql).not.toMatch(/SECURITY\s+DEFINER/i);

    const fnHeaders = Array.from(
      sql.matchAll(/CREATE(?:\s+OR\s+REPLACE)?\s+FUNCTION\s+public\.([a-z0-9_]+)\s*\(([\s\S]*?)\)\s*RETURNS/gi),
    );
    expect(fnHeaders.length).toBeGreaterThanOrEqual(8);

    for (const match of fnHeaders) {
      const fnName = match[1]!;
      const startIdx = match.index ?? 0;
      const bodyWindow = sql.slice(startIdx, startIdx + 1200);
      expect(bodyWindow, `Function ${fnName} must be SECURITY INVOKER`).toMatch(
        /SECURITY\s+INVOKER/i,
      );
      expect(bodyWindow, `Function ${fnName} must pin SET search_path = ''`).toMatch(
        /SET\s+search_path\s*=\s*''/i,
      );
      expect(
        sql,
        `Function ${fnName} must explicitly REVOKE from PUBLIC, anon, authenticated`,
      ).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${fnName}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`,
          'i',
        ),
      );
      expect(
        sql,
        `Function ${fnName} must explicitly GRANT EXECUTE TO service_role`,
      ).toMatch(
        new RegExp(
          `GRANT EXECUTE ON FUNCTION public\\.${fnName}\\([^)]*\\) TO service_role;`,
          'i',
        ),
      );
    }
  });

  it('drops old 4-arg upsert_import_entities_atomic BEFORE creating 5-arg single overload', () => {
    const dropIdx = sql.indexOf(
      'DROP FUNCTION IF EXISTS public.upsert_import_entities_atomic(UUID, JSONB, JSONB, JSONB);',
    );
    const createIdx = sql.indexOf(
      'CREATE FUNCTION public.upsert_import_entities_atomic(',
    );
    expect(dropIdx).toBeGreaterThan(-1);
    expect(createIdx).toBeGreaterThan(dropIdx);
  });

  it('keeps alarm_rules.sound_id CHECK 100% synced with ALARM_SOUND_IDS and forbids DB default on respect_prayer_quiet', () => {
    const soundCheckMatch = sql.match(
      /sound_id\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'water_drop'\s+CHECK\s*\(\s*sound_id\s+IN\s*\(([\s\S]*?)\)\s*\)/i,
    );
    expect(soundCheckMatch).not.toBeNull();
    const sqlSoundIds = Array.from(
      soundCheckMatch![1]!.matchAll(/'([a-z0-9_]+)'/g),
    ).map((m) => m[1]!);

    expect(sqlSoundIds.sort()).toEqual([...ALARM_SOUND_IDS].sort());

    const respectLine = sql
      .split(/\r?\n/)
      .find((line) => line.includes('respect_prayer_quiet') && line.includes('BOOLEAN'));
    expect(respectLine).toBeDefined();
    expect(respectLine).toMatch(/respect_prayer_quiet\s+BOOLEAN\s+NOT\s+NULL\s*,/i);
    expect(respectLine).not.toMatch(/DEFAULT/i);
  });

  it('uses !GOOGLE_ONLY! sentinel in complete_oauth_native_register_atomic and reloads PostgREST schema cache', () => {
    expect(sql).toContain("'!GOOGLE_ONLY!'");
    expect(sql).not.toContain("'google_oauth_only'");
    expect(sql).toMatch(/NOTIFY pgrst,\s*'reload schema';\s*COMMIT;\s*$/i);
  });
});
