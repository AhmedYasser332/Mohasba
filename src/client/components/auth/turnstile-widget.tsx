'use client';

import React, { useEffect, useRef, useState } from 'react';
import { isNativeRuntime } from '../../runtime/platform';

const TURNSTILE_SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      language?: string;
      theme?: 'light' | 'dark' | 'auto';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
      'timeout-callback'?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScriptPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('No window'));
  }
  if (window.turnstile) {
    return Promise.resolve();
  }
  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`,
    );
    if (existing) {
      if (window.turnstile) {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          existing.remove();
          turnstileScriptPromise = null;
          reject(new Error('Turnstile script failed to load'));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      turnstileScriptPromise = null;
      reject(new Error('Turnstile script failed to load'));
    };
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

function detectDocumentTheme(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

export interface TurnstileWidgetProps {
  siteKey: string;
  action?: string;
  resetNonce: number;
  onTokenChange: (token: string | null) => void;
}

export function TurnstileWidget({
  siteKey,
  action = 'register',
  resetNonce,
  onTokenChange,
}: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    onTokenChangeRef.current = onTokenChange;
  }, [onTokenChange]);

  useEffect(() => {
    if (isNativeRuntime() || !siteKey) {
      return;
    }

    let cancelled = false;
    onTokenChangeRef.current(null);

    loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        setLoadFailed(false);
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          action,
          language: 'ar',
          theme: detectDocumentTheme(),
          callback: (token: string) => {
            if (!cancelled) onTokenChangeRef.current(token);
          },
          'expired-callback': () => {
            if (!cancelled) onTokenChangeRef.current(null);
          },
          'error-callback': () => {
            if (!cancelled) onTokenChangeRef.current(null);
          },
          'timeout-callback': () => {
            if (!cancelled) onTokenChangeRef.current(null);
          },
        });
      })
      .catch(() => {
        if (!cancelled) {
          setLoadFailed(true);
          onTokenChangeRef.current(null);
        }
      });

    return () => {
      cancelled = true;
      const widgetId = widgetIdRef.current;
      widgetIdRef.current = null;
      if (widgetId && window.turnstile) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // ignore already removed widget
        }
      }
    };
  }, [siteKey, action]);

  useEffect(() => {
    if (resetNonce <= 0) return;
    onTokenChangeRef.current(null);
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore reset error
      }
    }
  }, [resetNonce]);

  if (isNativeRuntime() || !siteKey) {
    return null;
  }

  return (
    <div
      className="flex flex-col items-center gap-1.5 py-1"
      data-testid="turnstile-widget-wrap"
    >
      <div ref={containerRef} className="max-w-full overflow-hidden" />
      {loadFailed && (
        <span className="text-xs text-[var(--status-missed)] text-center">
          تعذر تحميل أداة التحقق الأمني — تأكد من اتصالك بالإنترنت وأعد تحميل الصفحة.
        </span>
      )}
    </div>
  );
}
