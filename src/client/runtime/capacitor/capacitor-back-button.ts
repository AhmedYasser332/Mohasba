import { App } from '@capacitor/app';
import type { PluginListenerHandle } from '@capacitor/core';
import { isCapacitorNativeRuntime } from './capacitor-plugins';

/**
 * Returns `true` when the handler consumed the Android hardware back press
 * (e.g., closed an open dialog/bottom-sheet/drawer), stopping further propagation.
 */
export type BackButtonHandler = () => boolean;

interface StackEntry {
  id: number;
  handler: BackButtonHandler;
}

let nextId = 1;
const handlerStack: StackEntry[] = [];
let defaultNavigateBackHandler: BackButtonHandler | null = null;
let listenerHandle: PluginListenerHandle | null = null;
let minimizeFn: () => Promise<void> = async () => {
  await App.minimizeApp().catch(() => {});
};

export function pushBackButtonHandler(handler: BackButtonHandler): () => void {
  const entry: StackEntry = { id: nextId++, handler };
  handlerStack.push(entry);
  return () => {
    const idx = handlerStack.findIndex((e) => e.id === entry.id);
    if (idx !== -1) {
      handlerStack.splice(idx, 1);
    }
  };
}

export function setDefaultBackNavigationHandler(
  handler: BackButtonHandler | null,
): void {
  defaultNavigateBackHandler = handler;
}

export async function dispatchAndroidBackButton(): Promise<'consumed' | 'minimized'> {
  // Walk LIFO from top of modal/sheet stack downward
  for (let i = handlerStack.length - 1; i >= 0; i -= 1) {
    const entry = handlerStack[i];
    if (!entry) continue;
    try {
      if (entry.handler()) {
        return 'consumed';
      }
    } catch {
      // keep unwinding stack safely
    }
  }

  if (defaultNavigateBackHandler) {
    try {
      if (defaultNavigateBackHandler()) {
        return 'consumed';
      }
    } catch {
      // fall through to minimize
    }
  }

  await minimizeFn();
  return 'minimized';
}

export function registerCapacitorBackButtonListener(): void {
  if (!isCapacitorNativeRuntime() || listenerHandle) return;
  void App.addListener('backButton', () => {
    void dispatchAndroidBackButton();
  })
    .then((handle) => {
      listenerHandle = handle;
    })
    .catch(() => {
      // ignore on platforms without App backButton support
    });
}

export function resetCapacitorBackButtonForTests(
  customMinimize?: () => Promise<void>,
): void {
  handlerStack.length = 0;
  defaultNavigateBackHandler = null;
  if (listenerHandle) {
    void listenerHandle.remove().catch(() => {});
    listenerHandle = null;
  }
  minimizeFn =
    customMinimize ??
    (async () => {
      await App.minimizeApp().catch(() => {});
    });
}
