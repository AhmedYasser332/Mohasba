'use client';

import React from 'react';

const CHUNK_RELOAD_KEY = 'mohasba.view-chunk-reloaded';

interface ViewErrorBoundaryProps {
  viewName: string;
  children: React.ReactNode;
}

interface ViewErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

function isChunkLoadError(err: Error | null): boolean {
  if (!err) return false;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(
    `${err.name} ${err.message}`,
  );
}

export class ViewErrorBoundary extends React.Component<
  ViewErrorBoundaryProps,
  ViewErrorBoundaryState
> {
  constructor(props: ViewErrorBoundaryProps) {
    super(props);
    this.state = { error: null, copied: false };
  }

  static getDerivedStateFromError(error: Error): Partial<ViewErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error): void {
    if (isChunkLoadError(error)) {
      try {
        if (sessionStorage.getItem(CHUNK_RELOAD_KEY) !== '1') {
          sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
          window.location.reload();
        }
      } catch {
        // ignore storage errors
      }
    }
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps): void {
    if (prevProps.viewName !== this.props.viewName && this.state.error) {
      this.setState({ error: null, copied: false });
    }
  }

  private handleCopyReport = async () => {
    const err = this.state.error;
    const report = JSON.stringify(
      {
        at: new Date().toISOString(),
        view: this.props.viewName,
        name: err?.name ?? 'Error',
        message: err?.message ?? 'Unknown error',
      },
      null,
      2,
    );
    try {
      await navigator.clipboard.writeText(report);
      this.setState({ copied: true });
      window.setTimeout(() => this.setState({ copied: false }), 3000);
    } catch {
      this.setState({ copied: false });
    }
  };

  render(): React.ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <section
        dir="rtl"
        className="mx-auto my-6 max-w-lg rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-sm space-y-3"
        role="alert"
      >
        <h2 className="m-0 text-base font-bold text-[var(--ink-primary)]">
          تعذر عرض هذا القسم مؤقتاً
        </h2>
        <p className="m-0 text-sm text-[var(--ink-secondary)] leading-relaxed">
          بياناتك وسجلاتك محفوظة بأمان. يمكنك إعادة تحميل القسم أو الانتقال لقسم
          آخر.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => this.setState({ error: null, copied: false })}
          >
            إعادة تحميل القسم
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => window.location.reload()}
          >
            تحديث التطبيق
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void this.handleCopyReport()}
          >
            {this.state.copied ? 'تم نسخ التقرير' : 'نسخ تقرير التشخيص'}
          </button>
        </div>
      </section>
    );
  }
}
