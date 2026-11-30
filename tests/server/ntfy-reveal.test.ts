import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ServiceError } from '@/server/errors';
import { revealNtfyTopicUrl } from '@/server/services/ntfy-dispatcher';

const USER_ID = '11111111-1111-4111-8111-111111111111';

function makeMockSupabase(row: Record<string, unknown>): SupabaseClient {
  const query = {
    select: () => query,
    eq: () => query,
    single: async () => ({ data: row, error: null }),
  };
  return {
    from: () => query,
  } as unknown as SupabaseClient;
}

const BASE_SETTINGS_ROW: Record<string, unknown> = {
  user_id: USER_ID,
  rollover_mode: 'FAJR',
  iana_timezone: 'Africa/Cairo',
  city_name: 'Cairo',
  latitude: 30.0444,
  longitude: 31.2357,
  calc_method: 'Egyptian',
  asr_madhhab: 'Shafi',
  prayer_offsets: {
    fajr: 0,
    sunrise: 0,
    dhuhr: 0,
    asr: 0,
    maghrib: 0,
    isha: 0,
  },
  week_start_day: 6,
  ntfy_master_enabled: true,
  quiet_start_hhmm: null,
  quiet_end_hhmm: null,
  digest_enabled: true,
  digest_hhmm: '22:30',
  backup_reminder_enabled: true,
  onboarding_completed: true,
  last_pruned_date: null,
};

describe('server/services/ntfy-dispatcher revealNtfyTopicUrl', () => {
  it('returns the user DB ntfy_topic_url and never returns ntfy_access_token', async () => {
    const supabase = makeMockSupabase({
      ...BASE_SETTINGS_ROW,
      ntfy_topic_url: 'https://ntfy.sh/mohasba-db-topic-1234',
      ntfy_access_token: 'tk_super_secret_token_should_never_leak',
    });

    const result = await revealNtfyTopicUrl(supabase, USER_ID);
    expect(result).toEqual({
      url: 'https://ntfy.sh/mohasba-db-topic-1234',
      source: 'db',
    });
    expect(Object.keys(result).sort()).toEqual(['source', 'url']);
    expect(JSON.stringify(result)).not.toContain('tk_super_secret_token');
  });

  it('throws ServiceError 400 NTFY_NOT_CONFIGURED when user DB URL is null or blank (zero env fallback)', async () => {
    for (const rawUrl of [null, '   ']) {
      const supabase = makeMockSupabase({
        ...BASE_SETTINGS_ROW,
        ntfy_topic_url: rawUrl,
        ntfy_access_token: null,
      });

      await expect(revealNtfyTopicUrl(supabase, USER_ID)).rejects.toMatchObject({
        status: 400,
        code: 'NTFY_NOT_CONFIGURED',
      });

      try {
        await revealNtfyTopicUrl(supabase, USER_ID);
      } catch (err) {
        expect(err).toBeInstanceOf(ServiceError);
      }
    }
  });
});
