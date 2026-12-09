import {
  getIsoDayOfWeek,
  resolveDisabledDaysForDate,
  type CatchUpItem,
  type QadaaQueueItem,
} from '@/domain';
import type { CellMutationInput } from '../../../sync/outbox-engine';
import type { CatchUpDateGroup, CatchUpPeriodGroup } from './qadaa-types';

export function groupCatchUpItemsByDate(
  items: readonly CatchUpItem[],
): CatchUpDateGroup[] {
  const byDate = new Map<string, CatchUpItem[]>();
  for (const item of items) {
    const list = byDate.get(item.logDate) ?? [];
    list.push(item);
    byDate.set(item.logDate, list);
  }

  const result: CatchUpDateGroup[] = [];
  for (const [logDate, dateItems] of byDate.entries()) {
    const byPeriod = new Map<string, CatchUpPeriodGroup>();
    for (const item of dateItems) {
      const p = item.governingPeriod ?? item.period;
      const pKey = p?.id ?? '__other__';
      let group = byPeriod.get(pKey);
      if (!group) {
        group = {
          key: `${logDate}::${pKey}`,
          periodTitle: p?.title ?? 'أعمال أخرى',
          items: [],
        };
        byPeriod.set(pKey, group);
      }
      group.items.push(item);
    }
    result.push({
      logDate,
      totalCount: dateItems.length,
      periodGroups: Array.from(byPeriod.values()),
    });
  }
  return result;
}

export function buildBulkPendingQadaaMutations(
  items: readonly QadaaQueueItem[],
  mode: 'resolve' | 'dismiss' | 'excuse',
  nowIso: string,
): CellMutationInput[] {
  return items.map((item) => {
    if (mode === 'resolve') {
      return {
        action: item.action,
        logDate: item.logDate,
        availability_override: item.log.availability_override,
        status: 'QADAA_DONE',
        percent_value: null,
        qadaa_resolved_at: nowIso,
        qadaa_dismissed_at: null,
        clientTargetVersionId:
          item.targetVersion?.id ?? item.log.target_version_id ?? null,
        note: item.log.note,
        note_updated_at: item.log.note_updated_at,
      };
    }
    if (mode === 'dismiss') {
      return {
        action: item.action,
        logDate: item.logDate,
        availability_override: item.log.availability_override,
        status: 'MISSED',
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: nowIso,
        clientTargetVersionId:
          item.targetVersion?.id ?? item.log.target_version_id ?? null,
        note: item.log.note,
        note_updated_at: item.log.note_updated_at,
      };
    }
    return {
      action: item.action,
      logDate: item.logDate,
      availability_override: 'DISABLED',
      status: null,
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
      clientTargetVersionId:
        item.targetVersion?.id ?? item.log.target_version_id ?? null,
      note: item.log.note,
      note_updated_at: item.log.note_updated_at,
    };
  });
}

export function buildCatchUpBulkMutations(
  items: readonly CatchUpItem[],
  status: 'DONE' | 'MISSED' | 'DISABLED',
): CellMutationInput[] {
  return items.map((item) => {
    if (status === 'DISABLED') {
      return {
        action: item.action,
        logDate: item.logDate,
        availability_override: 'DISABLED',
        status: null,
        percent_value: null,
        qadaa_resolved_at: null,
        qadaa_dismissed_at: null,
        clientTargetVersionId: item.targetVersion?.id ?? null,
        note: item.log?.note ?? null,
        note_updated_at: item.log?.note_updated_at ?? null,
      };
    }
    const isDefaultOff = resolveDisabledDaysForDate(
      item.action,
      item.logDate,
    ).includes(getIsoDayOfWeek(item.logDate));
    return {
      action: item.action,
      logDate: item.logDate,
      availability_override: isDefaultOff ? 'ENABLED' : null,
      status,
      percent_value: null,
      qadaa_resolved_at: null,
      qadaa_dismissed_at: null,
      clientTargetVersionId: item.targetVersion?.id ?? null,
      note: item.log?.note ?? null,
      note_updated_at: item.log?.note_updated_at ?? null,
    };
  });
}
