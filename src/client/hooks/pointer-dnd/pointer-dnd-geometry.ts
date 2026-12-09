import {
  GAP_SNAP_TOLERANCE_PX,
  type PointerDndDirection,
  type PointerDndDropPosition,
  type PointerDndReorderPayload,
  type PointerDndReorderUpdate,
} from './pointer-dnd-types';

export function buildGroupBuckets<TItem>(
  items: readonly TItem[],
  getId: (item: TItem) => string,
  getGroupId: (item: TItem) => string,
  groupOrder?: readonly string[],
): { buckets: Map<string, string[]>; orderedGroups: string[] } {
  const buckets = new Map<string, string[]>();
  const orderedGroups: string[] = [];

  if (groupOrder) {
    for (const gid of groupOrder) {
      if (!buckets.has(gid)) {
        buckets.set(gid, []);
        orderedGroups.push(gid);
      }
    }
  }

  for (const item of items) {
    const id = getId(item);
    const gid = getGroupId(item);
    let list = buckets.get(gid);
    if (!list) {
      list = [];
      buckets.set(gid, list);
      orderedGroups.push(gid);
    }
    list.push(id);
  }

  return { buckets, orderedGroups };
}

export function buildReorderPayload(params: {
  activeId: string;
  fromGroupId: string;
  toGroupId: string;
  buckets: Map<string, string[]>;
  insertIndex: number;
}): PointerDndReorderPayload | null {
  const { activeId, fromGroupId, toGroupId, buckets, insertIndex } = params;
  const originalFrom = buckets.get(fromGroupId) ?? [];
  const originalIdx = originalFrom.indexOf(activeId);
  if (originalIdx === -1) return null;

  if (fromGroupId === toGroupId) {
    const remaining = originalFrom.filter((id) => id !== activeId);
    const clampedIdx = Math.max(0, Math.min(insertIndex, remaining.length));
    const nextOrder = [
      ...remaining.slice(0, clampedIdx),
      activeId,
      ...remaining.slice(clampedIdx),
    ];

    const unchanged =
      nextOrder.length === originalFrom.length &&
      nextOrder.every((id, i) => id === originalFrom[i]);
    if (unchanged) return null;

    const updates: PointerDndReorderUpdate[] = nextOrder.map((id, i) => ({
      id,
      groupId: toGroupId,
      sortOrder: i + 1,
    }));

    return {
      activeId,
      fromGroupId,
      toGroupId,
      targetGroupItemIds: nextOrder,
      sourceGroupItemIds: nextOrder,
      toIndex: clampedIdx,
      updates,
    };
  }

  const nextSource = originalFrom.filter((id) => id !== activeId);
  const originalTarget = buckets.get(toGroupId) ?? [];
  const cleanTarget = originalTarget.filter((id) => id !== activeId);
  const clampedIdx = Math.max(0, Math.min(insertIndex, cleanTarget.length));
  const nextTarget = [
    ...cleanTarget.slice(0, clampedIdx),
    activeId,
    ...cleanTarget.slice(clampedIdx),
  ];

  const updates: PointerDndReorderUpdate[] = [
    ...nextTarget.map((id, i) => ({
      id,
      groupId: toGroupId,
      sortOrder: i + 1,
    })),
    ...nextSource.map((id, i) => ({
      id,
      groupId: fromGroupId,
      sortOrder: i + 1,
    })),
  ];

  return {
    activeId,
    fromGroupId,
    toGroupId,
    targetGroupItemIds: nextTarget,
    sourceGroupItemIds: nextSource,
    toIndex: clampedIdx,
    updates,
  };
}

export function computePointerHitTarget<TItem>(params: {
  clientX: number;
  clientY: number;
  activeId: string;
  fromGroupId: string;
  items: readonly TItem[];
  getId: (item: TItem) => string;
  getGroupId: (item: TItem) => string;
  allowCrossGroup: boolean;
  itemElements: ReadonlyMap<string, HTMLElement>;
  groupElements: ReadonlyMap<string, HTMLElement>;
}): {
  overItemId: string | null;
  overGroupId: string | null;
  dropPosition: PointerDndDropPosition | null;
} {
  const {
    clientX,
    clientY,
    activeId,
    fromGroupId,
    items,
    getId,
    getGroupId,
    allowCrossGroup,
    itemElements,
    groupElements,
  } = params;

  const groupByItemId = new Map<string, string>();
  for (const item of items) {
    groupByItemId.set(getId(item), getGroupId(item));
  }

  // 1. Direct hit or nearest visible item row
  let bestItem: {
    id: string;
    groupId: string;
    pos: 'before' | 'after';
    dist: number;
  } | null = null;

  for (const [id, el] of itemElements.entries()) {
    const gid = groupByItemId.get(id);
    if (!gid) continue;
    if (!allowCrossGroup && gid !== fromGroupId) continue;

    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || rect.width === 0) continue;

    // Ignore items horizontally far away (e.g. separate side columns)
    const horizPad = 64;
    if (clientX < rect.left - horizPad || clientX > rect.right + horizPad) {
      continue;
    }

    const midY = rect.top + rect.height / 2;
    const insideY = clientY >= rect.top && clientY <= rect.bottom;
    const dist = insideY
      ? 0
      : Math.min(Math.abs(clientY - rect.top), Math.abs(clientY - rect.bottom));

    if (dist <= GAP_SNAP_TOLERANCE_PX) {
      if (
        !bestItem ||
        dist < bestItem.dist ||
        (dist === bestItem.dist &&
          Math.abs(clientY - midY) <
            Math.abs(
              clientY -
                (itemElements.get(bestItem.id)!.getBoundingClientRect().top +
                  itemElements.get(bestItem.id)!.getBoundingClientRect()
                    .height /
                    2),
            ))
      ) {
        bestItem = {
          id,
          groupId: gid,
          pos: clientY < midY ? 'before' : 'after',
          dist,
        };
      }
    }
  }

  if (bestItem && bestItem.dist === 0) {
    return {
      overItemId: bestItem.id,
      overGroupId: bestItem.groupId,
      dropPosition: bestItem.id === activeId ? null : bestItem.pos,
    };
  }

  // 2. Direct hit on a group drop header/container (handles collapsed or empty groups)
  let bestGroup: { gid: string; dist: number } | null = null;
  for (const [gid, el] of groupElements.entries()) {
    if (!allowCrossGroup && gid !== fromGroupId) continue;
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 || rect.width === 0) continue;

    const horizPad = 64;
    if (clientX < rect.left - horizPad || clientX > rect.right + horizPad) {
      continue;
    }

    const insideY = clientY >= rect.top && clientY <= rect.bottom;
    const dist = insideY
      ? 0
      : Math.min(Math.abs(clientY - rect.top), Math.abs(clientY - rect.bottom));

    if (dist <= GAP_SNAP_TOLERANCE_PX) {
      if (!bestGroup || dist < bestGroup.dist) {
        bestGroup = { gid, dist };
      }
    }
  }

  if (bestGroup && bestGroup.dist === 0) {
    return {
      overItemId: null,
      overGroupId: bestGroup.gid,
      dropPosition: 'into',
    };
  }

  // 3. Snap to closest item or group within gap tolerance
  if (bestItem && (!bestGroup || bestItem.dist <= bestGroup.dist)) {
    return {
      overItemId: bestItem.id,
      overGroupId: bestItem.groupId,
      dropPosition: bestItem.id === activeId ? null : bestItem.pos,
    };
  }

  if (bestGroup) {
    return {
      overItemId: null,
      overGroupId: bestGroup.gid,
      dropPosition: 'into',
    };
  }

  return {
    overItemId: null,
    overGroupId: null,
    dropPosition: null,
  };
}

export function computeKeyboardReorder<TItem>(params: {
  id: string;
  direction: PointerDndDirection;
  items: readonly TItem[];
  getId: (item: TItem) => string;
  getGroupId: (item: TItem) => string;
  groupOrder?: readonly string[];
  allowCrossGroup: boolean;
  isGroupCollapsed?: (groupId: string) => boolean;
  onHoverCollapsedGroup?: (groupId: string) => void;
}): PointerDndReorderPayload | null {
  const {
    id,
    direction,
    items,
    getId,
    getGroupId,
    groupOrder,
    allowCrossGroup,
    isGroupCollapsed,
    onHoverCollapsedGroup,
  } = params;

  const item = items.find((x) => getId(x) === id);
  if (!item) return null;

  const fromGroupId = getGroupId(item);
  const { buckets, orderedGroups } = buildGroupBuckets(
    items,
    getId,
    getGroupId,
    groupOrder,
  );

  const currentList = buckets.get(fromGroupId) ?? [];
  const currentIdx = currentList.indexOf(id);
  if (currentIdx === -1) return null;

  let toGroupId = fromGroupId;
  let insertIndex = currentIdx;

  if (direction === 'up') {
    if (currentIdx > 0) {
      insertIndex = currentIdx - 1;
    } else if (allowCrossGroup) {
      const groupIdx = orderedGroups.indexOf(fromGroupId);
      if (groupIdx <= 0) return null;
      toGroupId = orderedGroups[groupIdx - 1]!;
      insertIndex = (buckets.get(toGroupId) ?? []).length;
      if (isGroupCollapsed?.(toGroupId)) {
        onHoverCollapsedGroup?.(toGroupId);
      }
    } else {
      return null;
    }
  } else {
    if (currentIdx < currentList.length - 1) {
      insertIndex = currentIdx + 1;
    } else if (allowCrossGroup) {
      const groupIdx = orderedGroups.indexOf(fromGroupId);
      if (groupIdx === -1 || groupIdx >= orderedGroups.length - 1) {
        return null;
      }
      toGroupId = orderedGroups[groupIdx + 1]!;
      insertIndex = 0;
      if (isGroupCollapsed?.(toGroupId)) {
        onHoverCollapsedGroup?.(toGroupId);
      }
    } else {
      return null;
    }
  }

  return buildReorderPayload({
    activeId: id,
    fromGroupId,
    toGroupId,
    buckets,
    insertIndex,
  });
}
