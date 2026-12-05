import { Component, type ErrorInfo, type ReactNode } from "react";

interface RootErrorBoundaryProps {
  children: ReactNode;
}

interface RootErrorBoundaryState {
  hasError: boolean;
}

/**
 * Top-level error boundary outside the router so provider or shell crashes
 * render a safe recovery screen without exposing stack traces.
 */
export class RootErrorBoundary extends Component<
  RootErrorBoundaryProps,
  RootErrorBoundaryState
> {
  state: RootErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): RootErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    if (import.meta.env.DEV) {
      console.error("[RootErrorBoundary]", error.message, info.componentStack);
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <main
        role="alert"
        className="min-h-screen flex items-center justify-center bg-[var(--bg,#f8fafc)] px-4 text-[var(--fg,#0f172a)]"
      >
        <div className="w-full max-w-md rounded-2xl border border-[var(--border,#e2e8f0)] bg-[var(--surface,#ffffff)] p-6 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wider text-rose-600">
            Session interrupted
          </p>
          <h1 className="mt-2 text-xl font-semibold tracking-tight">
            Something went wrong
          </h1>
          <p className="mt-2 text-sm text-[var(--fg-muted,#475569)]">
            The supervisor workspace hit an unexpected error. Reload the page to
            restore your session safely.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
            >
              Reload page
            </button>
            <button
              type="button"
              onClick={() => window.location.assign("/")}
              className="rounded-lg border border-[var(--border,#e2e8f0)] px-4 py-2 text-sm font-medium hover:bg-slate-50"
            >
              Return home
            </button>
          </div>
        </div>
      </main>
    );
  }
}
