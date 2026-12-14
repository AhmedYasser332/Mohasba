import { detectClientRuntime } from '../platform';

/**
 * Lazy dynamic wrapper around `@tauri-apps/api` so Next.js Web bundles never evaluate
 * Tauri internals and tests can mock or run cleanly in Node/Vitest.
 */
export function isTauriDesktopRuntime(): boolean {
  return detectClientRuntime() === 'tauri';
}

export async function tauriInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!isTauriDesktopRuntime()) {
    throw new Error(`Tauri command "${cmd}" invoked outside Tauri desktop runtime.`);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export async function tauriListen<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (!isTauriDesktopRuntime()) {
    return () => {};
  }
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<T>(event, (ev) => {
    handler(ev.payload);
  });
  return unlisten;
}
