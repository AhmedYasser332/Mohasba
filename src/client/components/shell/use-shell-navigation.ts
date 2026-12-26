'use client';

import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AR_STRINGS,
  isSafeInternalHref,
  type ExportSnapshot,
} from '@/domain';
import type { InitOnboardingPayload } from '../../store/mohasba-provider';
import { runChunkedBackupImport } from '../../sync/import-runner';
import {
  NOW_IDLE_SNAP_MS,
  VALID_VIEWS,
  buildSearchString,
  parseUrlParams,
  type AppView,
  type UrlParamsState,
} from './shell-nav-config';

interface UseShellNavigationParams {
  showWorkspaceViews: boolean;
  defaultHomeView: AppView | null | undefined;
  onClearShellNotices: () => void;
  onClosePopovers: () => void;
  initOnboarding: (
    payload: InitOnboardingPayload,
  ) => Promise<{ ok: boolean; errorMessage?: string }>;
  importBackupChunk: Parameters<
    typeof runChunkedBackupImport
  >[0]['importBackupChunk'];
  refreshBootstrap: (options?: { full?: boolean }) => Promise<unknown>;
}

export function useShellNavigation({
  showWorkspaceViews,
  defaultHomeView,
  onClearShellNotices,
  onClosePopovers,
  initOnboarding,
  importBackupChunk,
  refreshBootstrap,
}: UseShellNavigationParams) {
  const [urlState, setUrlState] = useState<UrlParamsState>({
    view: 'now',
    period: null,
    date: null,
    tab: null,
    section: null,
  });
  const [userNavigated, setUserNavigated] = useState(false);
  const [hasExplicitInitialUrl, setHasExplicitInitialUrl] = useState(false);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);
  const hiddenAtRef = useRef<number | null>(null);

  const configuredDefaultHomeView =
    showWorkspaceViews && defaultHomeView ? defaultHomeView : null;

  const effectiveUrlState = useMemo<UrlParamsState>(() => {
    if (
      !userNavigated &&
      !hasExplicitInitialUrl &&
      configuredDefaultHomeView &&
      VALID_VIEWS.has(configuredDefaultHomeView)
    ) {
      return {
        ...urlState,
        view: configuredDefaultHomeView,
      };
    }
    return urlState;
  }, [
    configuredDefaultHomeView,
    hasExplicitInitialUrl,
    urlState,
    userNavigated,
  ]);

  useEffect(() => {
    const syncFromLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const hasParams =
        params.has('view') ||
        params.has('period') ||
        params.has('date') ||
        params.has('tab') ||
        params.has('section');
      setHasExplicitInitialUrl(hasParams);
      setUrlState(parseUrlParams(window.location.search));
    };
    const onPopState = () => {
      setUserNavigated(true);
      onClearShellNotices();
      syncFromLocation();
    };
    const onNotificationNavigate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ url?: string }>).detail;
      if (!detail?.url) return;
      try {
        const parsed = new URL(detail.url, window.location.origin);
        if (parsed.origin !== window.location.origin) return;
        const nextState = parseUrlParams(parsed.search);
        setUserNavigated(true);
        setUrlState(nextState);
        window.history.pushState(null, '', buildSearchString(nextState));
      } catch {
        // ignore invalid notification URL
      }
    };
    syncFromLocation();
    window.addEventListener('popstate', onPopState);
    window.addEventListener(
      'mohasba:notification-navigate',
      onNotificationNavigate,
    );
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener(
        'mohasba:notification-navigate',
        onNotificationNavigate,
      );
    };
  }, [onClearShellNotices]);

  const updateUrlState = useCallback(
    (next: UrlParamsState, mode: 'push' | 'replace' = 'push') => {
      setUserNavigated(true);
      setUrlState(next);
      const target = buildSearchString(next);
      if (mode === 'push') {
        window.history.pushState(null, '', target);
      } else {
        window.history.replaceState(null, '', target);
      }
    },
    [],
  );

  useEffect(() => {
    if (
      !userNavigated &&
      !hasExplicitInitialUrl &&
      showWorkspaceViews &&
      defaultHomeView &&
      defaultHomeView !== 'now' &&
      VALID_VIEWS.has(defaultHomeView)
    ) {
      const target = buildSearchString({
        view: defaultHomeView,
        period: null,
        date: null,
        tab: null,
        section: null,
      });
      window.history.replaceState(null, '', target);
    }
  }, [
    defaultHomeView,
    hasExplicitInitialUrl,
    showWorkspaceViews,
    userNavigated,
  ]);

  const handleNavigate = useCallback(
    (
      view: AppView,
      tab: string | null = null,
      section: string | null = null,
    ) => {
      onClearShellNotices();
      updateUrlState(
        {
          view,
          period: null,
          date: null,
          tab: view === 'qadaa' ? tab : null,
          section: view === 'settings' ? section : null,
        },
        'push',
      );
    },
    [onClearShellNotices, updateUrlState],
  );

  const handleTourNavigate = useCallback(
    (view: AppView) => {
      onClearShellNotices();
      updateUrlState(
        {
          view,
          period: null,
          date: null,
          tab: null,
          section: null,
        },
        'replace',
      );
    },
    [onClearShellNotices, updateUrlState],
  );

  const handleConsumeInitialSection = useCallback(() => {
    setUrlState((prev) =>
      prev.section === null ? prev : { ...prev, section: null },
    );
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.has('section')) {
        params.delete('section');
        const qs = params.toString();
        window.history.replaceState(null, '', qs ? `?${qs}` : '/');
      }
    }
  }, []);

  const navigateInternalHref = useCallback(
    (href: string) => {
      if (!isSafeInternalHref(href) || typeof window === 'undefined') return;
      const url = new URL(href, window.location.origin);
      const nextState = parseUrlParams(url.search);
      onClearShellNotices();
      onClosePopovers();
      updateUrlState(nextState, 'push');
    },
    [onClearShellNotices, onClosePopovers, updateUrlState],
  );

  useEffect(() => {
    if (!showWorkspaceViews) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const hiddenAt = hiddenAtRef.current;
        hiddenAtRef.current = null;
        if (
          hiddenAt !== null &&
          Date.now() - hiddenAt >= NOW_IDLE_SNAP_MS &&
          effectiveUrlState.view === 'now' &&
          (effectiveUrlState.date !== null ||
            effectiveUrlState.period !== null) &&
          document.querySelector('dialog[open]') === null
        ) {
          updateUrlState(
            {
              ...effectiveUrlState,
              view: 'now',
              date: null,
              period: null,
              section: null,
            },
            'replace',
          );
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [effectiveUrlState, showWorkspaceViews, updateUrlState]);

  const handleOnboardingInit = useCallback(
    async (payload: InitOnboardingPayload): Promise<boolean> => {
      if (onboardingBusy) return false;
      setOnboardingBusy(true);
      setOnboardingError(null);
      try {
        const res = await initOnboarding(payload);
        if (!res.ok) {
          setOnboardingError(res.errorMessage ?? AR_STRINGS.errors.genericError);
          return false;
        } else {
          setUserNavigated(false);
          updateUrlState(
            {
              ...effectiveUrlState,
              view: defaultHomeView ?? 'now',
              date: null,
              period: null,
              section: null,
            },
            'replace',
          );
          return true;
        }
      } finally {
        setOnboardingBusy(false);
      }
    },
    [
      defaultHomeView,
      effectiveUrlState,
      initOnboarding,
      onboardingBusy,
      updateUrlState,
    ],
  );

  const handleOnboardingImportFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setOnboardingBusy(true);
      setOnboardingError(null);
      try {
        const rawText = await file.text();
        const parsed = JSON.parse(rawText) as Partial<ExportSnapshot>;
        if (parsed.schema_version !== 1 || !parsed.settings) {
          setOnboardingError('ملف النسخة الاحتياطية غير صالح.');
          return;
        }

        let anyChunkCommitted = false;
        try {
          const importOutcome = await runChunkedBackupImport({
            snapshot: parsed,
            importBackupChunk,
          });
          anyChunkCommitted = importOutcome.anyChunkCommitted;
          if (!importOutcome.ok) {
            setOnboardingError(
              importOutcome.errorMessage || AR_STRINGS.errors.genericError,
            );
            return;
          }
        } finally {
          if (anyChunkCommitted) {
            await refreshBootstrap({ full: true });
          }
        }
      } catch {
        setOnboardingError('تعذر قراءة ملف JSON.');
      } finally {
        setOnboardingBusy(false);
        e.target.value = '';
      }
    },
    [importBackupChunk, refreshBootstrap],
  );

  return {
    effectiveUrlState,
    updateUrlState,
    handleNavigate,
    handleTourNavigate,
    handleConsumeInitialSection,
    navigateInternalHref,
    onboardingBusy,
    onboardingError,
    handleOnboardingInit,
    handleOnboardingImportFile,
  };
}
