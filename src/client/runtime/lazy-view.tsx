'use client';

import React, {
  Suspense,
  lazy,
  type ComponentType,
  type ReactNode,
} from 'react';

/**
 * Framework-agnostic lazy component loader replacing `next/dynamic`
 * so both Next.js Web and Vite Native bundles share identical code-splitting.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyView<C extends ComponentType<any>>(
  loader: () => Promise<C | { default: C }>,
  fallback: () => ReactNode = () => null,
): ComponentType<React.ComponentProps<C>> {
  const LazyComponent = lazy(async () => {
    const loaded = await loader();
    if (typeof loaded === 'function') {
      return { default: loaded };
    }
    return loaded;
  });

  function LazyViewWrapper(props: React.ComponentProps<C>) {
    return (
      <Suspense fallback={fallback()}>
        <LazyComponent {...props} />
      </Suspense>
    );
  }

  return LazyViewWrapper;
}
