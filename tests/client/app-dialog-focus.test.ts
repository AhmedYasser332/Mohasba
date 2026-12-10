import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canRestoreDialogFocusTarget } from '@/client/components/app-dialog';

const ORIGINAL_DOCUMENT = globalThis.document;

describe('canRestoreDialogFocusTarget', () => {
  const mockBody = { tagName: 'BODY' } as unknown as HTMLElement;
  const mockHtml = { tagName: 'HTML' } as unknown as HTMLElement;

  beforeEach(() => {
    (globalThis as unknown as { document: unknown }).document = {
      body: mockBody,
      documentElement: mockHtml,
    };
  });

  afterEach(() => {
    (globalThis as unknown as { document: unknown }).document = ORIGINAL_DOCUMENT;
  });

  it('allows restoring focus to a connected enabled element when focus fell to body', () => {
    const cellBtn = { isConnected: true, disabled: false } as unknown as HTMLElement;
    expect(canRestoreDialogFocusTarget(cellBtn, mockBody, false)).toBe(true);
    expect(canRestoreDialogFocusTarget(cellBtn, mockHtml, false)).toBe(true);
    expect(canRestoreDialogFocusTarget(cellBtn, null, false)).toBe(true);
  });

  it('skips restoring focus when detached, disabled, or another dialog/control owns focus', () => {
    const cellBtn = { isConnected: true, disabled: false } as unknown as HTMLElement;
    const otherInput = { isConnected: true } as unknown as HTMLElement;
    const disabledBtn = { isConnected: true, disabled: true } as unknown as HTMLElement;
    const detachedBtn = { isConnected: false, disabled: false } as unknown as HTMLElement;

    expect(canRestoreDialogFocusTarget(null, mockBody, false)).toBe(false);
    expect(canRestoreDialogFocusTarget(detachedBtn, mockBody, false)).toBe(false);
    expect(canRestoreDialogFocusTarget(disabledBtn, mockBody, false)).toBe(false);
    expect(canRestoreDialogFocusTarget(cellBtn, mockBody, true)).toBe(false);
    expect(canRestoreDialogFocusTarget(cellBtn, otherInput, false)).toBe(false);
  });
});
