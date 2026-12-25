import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { IsoDateSchema, type WeeklyReflection } from '@/domain/types';
import { ServiceError } from '../errors';

export const UpsertWeeklyReflectionSchema = z
  .object({
    week_start_date: IsoDateSchema,
    expected_workspace_epoch: z.number().int().min(1).optional(),
    expected_version: z.number().int().min(0).optional(),
    reflection_text: z.string().max(2000).default(''),
    next_week_intention: z.string().max(500).default(''),
  })
  .strict();

export type UpsertWeeklyReflectionInput = z.infer<
  typeof UpsertWeeklyReflectionSchema
>;

function mapReflectionRow(row: Record<string, unknown>): WeeklyReflection {
  return {
    week_start_date: String(row.week_start_date),
    reflection_text: String(row.reflection_text ?? ''),
    next_week_intention: String(row.next_week_intention ?? ''),
    version: Math.max(1, Number(row.version ?? 1)),
    created_at: row.created_at ? String(row.created_at) : undefined,
    updated_at: String(row.updated_at ?? new Date().toISOString()),
  };
}

export async function listWeeklyReflections(params: {
  supabase: SupabaseClient;
  userId: string;
  fromIso?: string | null;
  toIso?: string | null;
}): Promise<WeeklyReflection[]> {
  const { supabase, userId, fromIso, toIso } = params;
  let query = supabase
    .from('weekly_reflections')
    .select(
      'week_start_date, reflection_text, next_week_intention, version, created_at, updated_at',
    )
    .eq('user_id', userId)
    .order('week_start_date', { ascending: false })
    .limit(120);

  if (fromIso) {
    query = query.gte('week_start_date', fromIso);
  }
  if (toIso) {
    query = query.lte('week_start_date', toIso);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Failed to load weekly reflections: ${error.message}`);
  }
  return ((data ?? []) as Array<Record<string, unknown>>).map(mapReflectionRow);
}

export async function upsertWeeklyReflection(params: {
  supabase: SupabaseClient;
  userId: string;
  input: UpsertWeeklyReflectionInput;
}): Promise<{ reflection: WeeklyReflection; workspace_epoch: number }> {
  const { supabase, userId, input } = params;
  const { data, error } = await supabase.rpc('upsert_weekly_reflection_atomic', {
    p_user_id: userId,
    p_expected_workspace_epoch: input.expected_workspace_epoch ?? null,
    p_week_start_date: input.week_start_date,
    p_expected_version: input.expected_version ?? null,
    p_reflection_text: input.reflection_text,
    p_next_week_intention: input.next_week_intention,
  });

  if (error) {
    const code = (error as { code?: string }).code;
    const msg = error.message ?? '';
    if (code === 'P0409' || msg.includes('WORKSPACE_EPOCH_MISMATCH')) {
      throw new ServiceError(
        409,
        msg.includes('REFLECTION_VERSION_CONFLICT')
          ? 'REFLECTION_VERSION_CONFLICT'
          : 'WORKSPACE_EPOCH_MISMATCH',
        msg.includes('REFLECTION_VERSION_CONFLICT')
          ? 'تم تعديل خلاصة هذا الأسبوع من جهاز آخر — حدّث الصفحة وأعد المحاولة.'
          : 'تغيّر جدولك من جهاز آخر — حدّث الصفحة أولاً قبل الحفظ.',
      );
    }
    throw new Error(`Failed saving weekly reflection: ${msg}`);
  }

  const row = (data ?? {}) as Record<string, unknown>;
  return {
    reflection: mapReflectionRow(row),
    workspace_epoch: Number(row.workspace_epoch ?? 1),
  };
}
