import type React from 'react';

export type PointerDndDropPosition = 'before' | 'after' | 'into';
export type PointerDndDirection = 'up' | 'down';

export interface PointerDndReorderUpdate {
  id: string;
  groupId: string;
  sortOrder: number;
}

export interface PointerDndReorderPayload {
  activeId: string;
  fromGroupId: string;
  toGroupId: string;
  /** Final ordered item IDs in the destination group. */
  targetGroupItemIds: string[];
  /** Final ordered item IDs in the source group (equals targetGroupItemIds when intra-group). */
  sourceGroupItemIds: string[];
  /** 0-based index of activeId inside targetGroupItemIds. */
  toIndex: number;
  /** Affected items with updated groupId and 1-based sortOrder ready for `reorderSchema`. */
  updates: PointerDndReorderUpdate[];
}

export interface PointerDragState {
  isDragging: boolean;
  activeId: string | null;
  activeLabel: string;
  fromGroupId: string | null;
  overItemId: string | null;
  overGroupId: string | null;
  dropPosition: PointerDndDropPosition | null;
  pointerX: number;
  pointerY: number;
}

export interface UsePointerDndOptions<TItem> {
  items: readonly TItem[];
  getId: (item: TItem) => string;
  getGroupId: (item: TItem) => string;
  /** Optional item title used for the floating ghost and Arabic aria-live announcements. */
  getLabel?: (item: TItem) => string;
  /** Ordered list of all group IDs (enables keyboard/pointer moves into empty or collapsed groups). */
  groupOrder?: readonly string[];
  /** Optional group title getter for Arabic aria-live announcements. */
  getGroupLabel?: (groupId: string) => string;
  /** Optional predicate identifying collapsed groups (triggers 400ms auto-expand on hover). */
  isGroupCollapsed?: (groupId: string) => boolean;
  /** Allow dragging/moving items across different groupIds. Default: true. */
  allowCrossGroup?: boolean;
  /** Disable pointer drag & keyboard reorder (e.g., offline or dense mode). Default: false. */
  disabled?: boolean;
  /** Pointer movement threshold in px before drag activates. Default: 6 (>5px). */
  activationDistancePx?: number;
  /** Hover delay in ms before auto-expanding a collapsed target group. Default: 400ms. */
  autoExpandDelayMs?: number;
  /** Invoked when a drag or Alt+Arrow keyboard move produces a real order/group change. */
  onReorder: (payload: PointerDndReorderPayload) => void | Promise<void>;
  /** Invoked after hovering over a collapsed group for `autoExpandDelayMs` during drag. */
  onHoverCollapsedGroup?: (groupId: string) => void;
}

export interface PointerDndHandleProps {
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  disabled: boolean;
  'aria-roledescription': string;
  'aria-disabled': boolean;
  'data-dnd-handle': 'true';
  style: React.CSSProperties;
}

export interface PointerDndItemProps {
  ref: (element: HTMLElement | null) => void;
  'data-dnd-item-id': string;
  'data-dnd-group-id': string;
  'data-dnd-dragging'?: 'true';
  'data-dnd-drop-position'?: 'before' | 'after';
}

export interface PointerDndGroupDropProps {
  ref: (element: HTMLElement | null) => void;
  'data-dnd-group-drop': string;
  'data-dnd-group-over'?: 'true';
}

export const INITIAL_DRAG_STATE: PointerDragState = {
  isDragging: false,
  activeId: null,
  activeLabel: '',
  fromGroupId: null,
  overItemId: null,
  overGroupId: null,
  dropPosition: null,
  pointerX: 0,
  pointerY: 0,
};

export const EDGE_SCROLL_ZONE_PX = 48;
export const EDGE_SCROLL_MAX_STEP_PX = 14;
export const GAP_SNAP_TOLERANCE_PX = 36;
export const TOUCH_HOLD_DELAY_MS = 180;
export const TOUCH_SCROLL_SLOP_PX = 10;

export interface PendingSession {
  activeId: string;
  activeLabel: string;
  fromGroupId: string;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  isDragging: boolean;
  touchReady: boolean;
  touchHoldTimer: ReturnType<typeof setTimeout> | null;
  captureEl: HTMLElement | null;
}
