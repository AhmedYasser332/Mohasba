import type { SupabaseClient } from '@supabase/supabase-js';
import {
  normalizeImportTitle,
  type AiImportServerRequest,
} from '@/domain/ai-import';
import { reserveRateLimitQuotas } from '../access/guard';
import { ServiceError } from '../errors';
import { writeAuditLog } from '../observability/logger';

export interface AiImportExecutionResult {
  already_applied: boolean;
  workspace_epoch: number;
  created_periods: number;
  matched_periods: number;
  created_actions: number;
  matched_actions: number;
  inserted_logs: number;
  updated_logs: number;
  skipped_logs: number;
}

/**
 * Executes a validated `mohasba-ai-import-v1` import using the single TypeScript
 * Arabic title normalizer to resolve candidate active period/action matches, then
 * delegates all mutations, lock checks, and epoch bumps to `ai_import_workspace_atomic`.
 */
export async function executeAiSmartImport(params: {
  supabase: SupabaseClient;
  userId: string;
  input: AiImportServerRequest;
  requestId: string;
  nowMs?: number;
}): Promise<AiImportExecutionResult> {
  const { supabase, userId, input, requestId, nowMs = Date.now() } = params;

  const quota = await reserveRateLimitQuotas(
    supabase,
    [{ key: `ai_import:user:h:${userId}`, limit: 5, windowMs: 60 * 60_000 }],
    nowMs,
  );
  if (!quota.allowed) {
    throw new ServiceError(
      429,
      'RATE_LIMITED',
      'وصلت للحد المسموح من عمليات الاستيراد في الساعة — حاول لاحقاً.',
    );
  }

  // Load current active periods & actions for candidate title matching in merge mode
  const matchedPeriodByClientKey = new Map<
    string,
    { id: string; title: string }
  >();
  const matchedActionByClientKey = new Map<
    string,
    { id: string; title: string; periodId: string }
  >();

  // Reject duplicate normalized period/action titles within the same payload
  const seenPeriodNorms = new Set<string>();
  for (const p of input.periods) {
    const norm = normalizeImportTitle(p.title);
    if (seenPeriodNorms.has(norm)) {
      throw new ServiceError(
        400,
        'DUPLICATE_PERIOD_TITLE',
        `توجد فترتان متطابقتان في الملف المستورد («${p.title}»). ادمجهما أو غيّر اسم إحداهما.`,
      );
    }
    seenPeriodNorms.add(norm);
  }
  const seenActionNorms = new Set<string>();
  for (const a of input.actions) {
    const key = `${a.period_key}::${normalizeImportTitle(a.title)}`;
    if (seenActionNorms.has(key)) {
      throw new ServiceError(
        400,
        'DUPLICATE_ACTION_TITLE',
        `يتكرر العمل «${a.title}» داخل نفس الفترة في الملف المستورد.`,
      );
    }
    seenActionNorms.add(key);
  }

  if (input.mode === 'merge') {
    const [periodsRes, actionsRes] = await Promise.all([
      supabase
        .from('periods')
        .select('id, title, side')
        .eq('user_id', userId)
        .is('archived_at', null),
      supabase
        .from('actions')
        .select('id, period_id, title, supports_percentage')
        .eq('user_id', userId)
        .is('archived_at', null),
    ]);

    if (periodsRes.error) {
      throw new Error(`Failed loading active periods: ${periodsRes.error.message}`);
    }
    if (actionsRes.error) {
      throw new Error(`Failed loading active actions: ${actionsRes.error.message}`);
    }

    const activePeriodByNorm = new Map<
      string,
      { id: string; title: string; side: string }
    >();
    for (const p of (periodsRes.data ?? []) as Array<Record<string, unknown>>) {
      const title = String(p.title ?? '');
      const side = String(p.side ?? '');
      const norm = normalizeImportTitle(title);
      if (!activePeriodByNorm.has(norm)) {
        activePeriodByNorm.set(norm, { id: String(p.id), title, side });
      }
    }

    for (const p of input.periods) {
      const match = activePeriodByNorm.get(normalizeImportTitle(p.title));
      if (match) {
        if (match.side && match.side !== p.side) {
          throw new ServiceError(
            409,
            'PERIOD_SIDE_CONFLICT',
            `الفترة «${match.title}» موجودة بالفعل في جدولك بنوع مختلف (فترة موقوتة مقابل مجموعة يومية). غيّر اسمها قبل الدمج.`,
          );
        }
        matchedPeriodByClientKey.set(p.client_key, {
          id: match.id,
          title: match.title,
        });
      }
    }

    const activeActionByPeriodAndNorm = new Map<
      string,
      { id: string; periodId: string; title: string; supportsPercentage: boolean }
    >();
    for (const a of (actionsRes.data ?? []) as Array<Record<string, unknown>>) {
      const periodId = String(a.period_id ?? '');
      const title = String(a.title ?? '');
      const key = `${periodId}::${normalizeImportTitle(title)}`;
      if (!activeActionByPeriodAndNorm.has(key)) {
        activeActionByPeriodAndNorm.set(key, {
          id: String(a.id),
          periodId,
          title,
          supportsPercentage: Boolean(a.supports_percentage),
        });
      }
    }

    for (const a of input.actions) {
      const matchedPeriod = matchedPeriodByClientKey.get(a.period_key);
      if (!matchedPeriod) continue;
      const key = `${matchedPeriod.id}::${normalizeImportTitle(a.title)}`;
      const existing = activeActionByPeriodAndNorm.get(key);
      if (!existing) continue;
      if (existing.supportsPercentage !== a.supports_percentage) {
        throw new ServiceError(
          409,
          'MEASUREMENT_TYPE_CONFLICT',
          `العمل «${existing.title}» موجود بالفعل في جدولك بنوع قياس مختلف (نسبة مئوية مقابل ثنائي). غيّر اسمه أو نوع قياسه قبل الدمج.`,
        );
      }
      matchedActionByClientKey.set(a.client_key, {
        id: existing.id,
        title: existing.title,
        periodId: existing.periodId,
      });
    }
  }

  const rpcPeriods = input.periods.map((p) => {
    const match = matchedPeriodByClientKey.get(p.client_key);
    return {
      ...p,
      ...(match ? { matched_id: match.id, expected_title: match.title } : {}),
    };
  });

  const rpcActions = input.actions.map((a) => {
    const match = matchedActionByClientKey.get(a.client_key);
    return {
      ...a,
      ...(match ? { matched_id: match.id, expected_title: match.title } : {}),
    };
  });

  const { data, error } = await supabase.rpc('ai_import_workspace_atomic', {
    p_user_id: userId,
    p_expected_workspace_epoch: input.expected_workspace_epoch,
    p_client_request_id: input.client_request_id,
    p_mode: input.mode,
    p_overwrite_conflicts: input.overwrite_conflicts,
    p_today_iso: input.today_iso,
    p_periods: rpcPeriods,
    p_actions: rpcActions,
    p_logs: input.logs,
  });

  if (error) {
    const code = (error as { code?: string }).code;
    const msg = error.message ?? '';
    if (code === 'P0409') {
      if (msg.includes('WORKSPACE_EPOCH_MISMATCH')) {
        throw new ServiceError(
          409,
          'WORKSPACE_EPOCH_MISMATCH',
          'تغيّر جدولك من جهاز آخر أثناء المعاينة — حدّث التطبيق وأعد المعاينة.',
        );
      }
      if (msg.includes('REPLACE_ARCHIVE_WITH_LOGS_CONFLICT')) {
        throw new ServiceError(
          409,
          'REPLACE_ARCHIVE_WITH_LOGS_CONFLICT',
          'استيراد السجلات التاريخية يعمل مع وضع «الدمج الآمن» فقط منعاً لتداخل التواريخ مع جدولك السابق.',
        );
      }
      if (msg.includes('ARCHIVED_HISTORY_OVERLAP')) {
        throw new ServiceError(
          409,
          'ARCHIVED_HISTORY_OVERLAP',
          'تواريخ السجلات تتداخل مع أعمال مؤرشفة بنفس الاسم — أزل السجلات المتداخلة أو غيّر اسم العمل.',
        );
      }
      if (msg.includes('MEASUREMENT_TYPE_CONFLICT')) {
        throw new ServiceError(
          409,
          'MEASUREMENT_TYPE_CONFLICT',
          'يوجد تعارض في نوع القياس (نسبة مئوية مقابل ثنائي) مع عمل موجود حالياً.',
        );
      }
      throw new ServiceError(
        409,
        'IMPORT_CONFLICT',
        'تغيّر هيكل جدولك أثناء المعاينة — أعد المعاينة ثم حاول مجدداً.',
      );
    }
    if (code === 'P0422') {
      throw new ServiceError(
        422,
        'IMPORT_VALIDATION_ERROR',
        msg.includes('ACTIVE_WORKSPACE_CAP_EXCEEDED')
          ? 'تجاوز إجمالي الفترات (40) أو الأعمال النشطة (250) الحد الأقصى المسموح.'
          : 'تحتوي البيانات على قيم أو تواريخ خارج النطاق المسموح.',
      );
    }
    throw new Error(`AI smart import RPC failed: ${msg}`);
  }

  const row = (data ?? {}) as Record<string, unknown>;
  const result: AiImportExecutionResult = {
    already_applied: Boolean(row.already_applied),
    workspace_epoch: Number(row.workspace_epoch ?? input.expected_workspace_epoch + 1),
    created_periods: Number(row.created_periods ?? 0),
    matched_periods: Number(row.matched_periods ?? 0),
    created_actions: Number(row.created_actions ?? 0),
    matched_actions: Number(row.matched_actions ?? 0),
    inserted_logs: Number(row.inserted_logs ?? 0),
    updated_logs: Number(row.updated_logs ?? 0),
    skipped_logs: Number(row.skipped_logs ?? 0),
  };

  await writeAuditLog(supabase, {
    user_id: userId,
    level: 'INFO',
    category: 'EXPORT_IMPORT',
    event_name: 'ai_sheet_import_completed',
    request_id: requestId,
    summary: `AI sheet import (${input.mode}): +${result.created_periods}p, +${result.created_actions}a, +${result.inserted_logs} logs.`,
    context: result as unknown as Record<string, unknown>,
  });

  return result;
}
