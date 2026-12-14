import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/0015_v23_alarm_controls.sql',
);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

describe('Migration 0015 Static Security & Backward-Compatibility Invariants', () => {
  it('adds target_devices, max_snoozes, and follow_up_check_min with rollback-safe independent CHECKs', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS target_devices TEXT NOT NULL DEFAULT 'all'/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS max_snoozes SMALLINT NULL DEFAULT 3/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS follow_up_check_min SMALLINT NULL DEFAULT NULL/i);

    const constraintBlocks = Array.from(
      sql.matchAll(/ADD CONSTRAINT\s+([a-z0-9_]+)\s+CHECK\s*\(([\s\S]*?)\);/gi),
    );
    expect(constraintBlocks).toHaveLength(3);
    for (const [, name, expr] of constraintBlocks) {
      expect(expr, `Constraint ${name} must stay independent of alert_style for safe v2.2 rollback`).not.toMatch(
        /alert_style/i,
      );
    }
  });

  it('uses SECURITY INVOKER, SET search_path = \'\', zero SECURITY DEFINER, and service_role-only EXECUTE', () => {
    expect(sql).not.toMatch(/SECURITY\s+DEFINER/i);

    const fnHeaders = Array.from(
      sql.matchAll(
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.([a-z0-9_]+)\s*\(([\s\S]*?)\)\s*RETURNS/gi,
      ),
    );
    expect(fnHeaders.map((m) => m[1])).toEqual([
      'create_alarm_rule_atomic',
      'upsert_import_entities_atomic',
    ]);

    for (const match of fnHeaders) {
      const fnName = match[1]!;
      const startIdx = match.index ?? 0;
      const bodyWindow = sql.slice(startIdx, startIdx + 1200);
      expect(bodyWindow).toMatch(/SECURITY\s+INVOKER/i);
      expect(bodyWindow).toMatch(/SET\s+search_path\s*=\s*''/i);
      expect(sql).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${fnName}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`,
          'i',
        ),
      );
      expect(sql).toMatch(
        new RegExp(
          `GRANT EXECUTE ON FUNCTION public\\.${fnName}\\([^)]*\\) TO service_role;`,
          'i',
        ),
      );
    }
  });

  it('returns all 3 new columns in create_alarm_rule_atomic and coerces follow_up_check_min for gentle rules', () => {
    const createFnIdx = sql.indexOf('CREATE OR REPLACE FUNCTION public.create_alarm_rule_atomic(');
    const importFnIdx = sql.indexOf('CREATE OR REPLACE FUNCTION public.upsert_import_entities_atomic(');
    const createFn = sql.slice(createFnIdx, importFnIdx);
    const importFn = sql.slice(importFnIdx);

    expect(createFn).toContain("p_rule ? 'max_snoozes'");
    expect(createFn).toContain("WHEN v_alert_style = 'alarm'");
    expect(createFn).toContain("'target_devices', v_row.target_devices");
    expect(createFn).toContain("'max_snoozes', v_row.max_snoozes");
    expect(createFn).toContain("'follow_up_check_min', v_row.follow_up_check_min");

    expect(importFn).toContain("v_item ? 'max_snoozes'");
    expect(importFn).toContain("WHEN v_alert_style = 'alarm'");
    expect(importFn).toContain('target_devices       = EXCLUDED.target_devices');
    expect(importFn).toContain('max_snoozes          = EXCLUDED.max_snoozes');
    expect(importFn).toContain('follow_up_check_min  = EXCLUDED.follow_up_check_min');
  });

  it('reloads PostgREST schema cache before COMMIT', () => {
    expect(sql).toMatch(/NOTIFY pgrst,\s*'reload schema';\s*COMMIT;\s*$/i);
  });
});
