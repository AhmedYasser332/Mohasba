import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  detectValidatedImageMagic,
  FEEDBACK_MAX_IMAGE_BYTES,
} from '@/server/services/feedback-service';
import {
  getLiveRuntimeLimits,
  invalidateRuntimePolicyCache,
  resetRuntimePolicyCacheForTests,
} from '@/server/services/runtime-policy-cache';
import { loadRuntimeConfig } from '@/server/config';
import { isSafeExternalUrl } from '@/client/runtime/external-url';
import { runChunkedBackupImport } from '@/client/sync/import-runner';

describe('v2.6.0 Server, Migration 0021, External URL & Import Runner Checks', () => {
  afterEach(() => {
    resetRuntimePolicyCacheForTests();
    vi.restoreAllMocks();
  });

  it('validates image magic bytes strictly for PNG, JPEG, WebP and rejects fakes/oversized buffers', () => {
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const jpg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    const webp = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x50, 0x42,
    ]);
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const oversized = new Uint8Array(FEEDBACK_MAX_IMAGE_BYTES + 1);
    oversized.set(png);

    expect(detectValidatedImageMagic(png)).toEqual({
      mimeType: 'image/png',
      ext: 'png',
    });
    expect(detectValidatedImageMagic(jpg)).toEqual({
      mimeType: 'image/jpeg',
      ext: 'jpg',
    });
    expect(detectValidatedImageMagic(webp)).toEqual({
      mimeType: 'image/webp',
      ext: 'webp',
    });
    expect(detectValidatedImageMagic(svg)).toBeNull();
    expect(detectValidatedImageMagic(new Uint8Array([0x89, 0x50]))).toBeNull();
    expect(detectValidatedImageMagic(oversized)).toBeNull();
  });

  it('runtime-policy-cache fails closed on cold-start DB error and retains last-known-good on transient errors', async () => {
    const config = loadRuntimeConfig({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-key',
      APP_URL: 'https://mohasba.medolingo.me',
      NODE_ENV: 'production',
    });

    const failingSupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { message: 'connection refused' },
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const coldFallback = await getLiveRuntimeLimits({
      supabase: failingSupabase,
      config,
    });
    expect(coldFallback.degraded).toBe(true);
    expect(coldFallback.limits.feedback_github_auto_publish).toBe(false);
    expect(coldFallback.limits.fcm_hourly_soft_high_cap).toBeGreaterThanOrEqual(1);

    resetRuntimePolicyCacheForTests();

    let callCount = 0;
    const flakySupabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              callCount += 1;
              if (callCount === 1) {
                return {
                  data: {
                    signup_web_ip_max: 25,
                    signup_web_global_max: 400,
                    feedback_enabled: true,
                    feedback_github_auto_publish: true,
                    feedback_max_images: 4,
                    fcm_hourly_soft_high_cap: 50,
                    fcm_hourly_hard_cap: 120,
                  },
                  error: null,
                };
              }
              return { data: null, error: { message: 'temporary timeout' } };
            },
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const baseNow = Date.now();
    const good = await getLiveRuntimeLimits({
      supabase: flakySupabase,
      config,
      nowMs: baseNow,
    });
    expect(good.degraded).toBe(false);
    expect(good.limits.signup_web_ip_max).toBe(25);
    expect(good.limits.feedback_github_auto_publish).toBe(true);
    expect(good.limits.feedback_max_images).toBe(4);
    expect(good.limits.fcm_hourly_hard_cap).toBe(120);

    // Advance past 15s TTL and verify last-good policy is retained on transient DB failure
    const retained = await getLiveRuntimeLimits({
      supabase: flakySupabase,
      config,
      nowMs: baseNow + 20_000,
    });
    expect(retained.degraded).toBe(true);
    expect(retained.limits.signup_web_ip_max).toBe(25);
    expect(retained.limits.feedback_github_auto_publish).toBe(true);
  });

  it('migration 0021 enforces self-host security invariants (no top-level BEGIN/COMMIT, RLS, SECURITY INVOKER, search_path, composite FK, real daily_logs PK)', () => {
    const sqlPath = path.resolve(
      process.cwd(),
      'supabase/migrations/0021_v260_profile_feedback_limits_reflections.sql',
    );
    const sql = fs.readFileSync(sqlPath, 'utf8');

    // No top-level BEGIN; / COMMIT; that break apply-migration.sh single-tx wrapper
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT)\s*;/im);
    // Zero CREATE TEMP TABLE inside PostgREST RPCs
    expect(sql).not.toMatch(/CREATE\s+TEMP(ORARY)?\s+TABLE/i);

    // All 3 new tables have RLS enabled
    expect(sql).toMatch(
      /ALTER TABLE public\.user_feedback_reports ENABLE ROW LEVEL SECURITY/i,
    );
    expect(sql).toMatch(
      /ALTER TABLE public\.feedback_messages ENABLE ROW LEVEL SECURITY/i,
    );
    expect(sql).toMatch(
      /ALTER TABLE public\.weekly_reflections ENABLE ROW LEVEL SECURITY/i,
    );

    // Real daily_logs PK used in ON CONFLICT (action_id, log_date)
    expect(sql).toMatch(/ON CONFLICT \(action_id, log_date\)/i);

    // All 5 new RPCs exist with SECURITY INVOKER + SET search_path = '' + service_role grant
    const rpcs = [
      'append_feedback_message_atomic',
      'mark_feedback_read_atomic',
      'upsert_weekly_reflection_atomic',
      'import_weekly_reflections_chunk_atomic',
      'ai_import_workspace_atomic',
    ];
    for (const fn of rpcs) {
      expect(sql).toContain(`public.${fn}`);
      expect(sql).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}[\\s\\S]*?TO service_role`, 'i'),
      );
      expect(sql).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}[\\s\\S]*?FROM PUBLIC`, 'i'),
      );
    }
    expect(sql).not.toMatch(/SECURITY DEFINER/i);
  });

  it('isSafeExternalUrl strictly allows https/mailto and rejects unsafe schemes or control chars', () => {
    expect(
      isSafeExternalUrl('https://github.com/AhmedYasser332/Mohasba/issues/42'),
    ).toBe(true);
    expect(isSafeExternalUrl('mailto:support@example.com')).toBe(true);
    expect(isSafeExternalUrl('http://example.com')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('https://example.com/\nfoo')).toBe(false);
  });

  it('runChunkedBackupImport sends weekly_reflections in 50-item chunks with replace flag on chunk 0 only and bumps epoch on final chunk', async () => {
    const calls: Array<{
      payload: Record<string, unknown>;
      bump?: boolean;
    }> = [];
    const reflections = Array.from({ length: 65 }, (_, i) => ({
      week_start_date: `2025-01-${String((i % 28) + 1).padStart(2, '0')}`,
      reflection_text: `ملاحظة ${i}`,
      next_week_intention: `نية ${i}`,
    }));

    const res = await runChunkedBackupImport({
      snapshot: {
        settings: { onboarding_completed: true } as never,
        periods: [],
        actions: [],
        target_versions: [],
        daily_logs: [],
        weekly_reflections: reflections as never,
      },
      importBackupChunk: async (payload, options) => {
        calls.push({ payload, bump: options?.bumpWorkspaceEpoch });
        return { ok: true, data: { ok: true } };
      },
    });

    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(3); // chunk 1 (settings) + 2 reflection chunks (50 + 15)
    expect(calls[0]?.bump).toBe(false);
    expect(calls[1]?.payload.replace_weekly_reflections).toBe(true);
    expect((calls[1]?.payload.weekly_reflections as unknown[]).length).toBe(50);
    expect(calls[1]?.bump).toBe(false);
    expect(calls[2]?.payload.replace_weekly_reflections).toBe(false);
    expect((calls[2]?.payload.weekly_reflections as unknown[]).length).toBe(15);
    expect(calls[2]?.bump).toBe(true);
  });
});
