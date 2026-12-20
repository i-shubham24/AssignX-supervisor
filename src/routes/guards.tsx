import { Link, Navigate, Outlet, useLocation, useRouteError } from "react-router-dom";
import { Compass } from "lucide-react";
import { internalPath } from "@/lib/safe-url";
import { useSession } from "@/providers/session";
import type { Segment } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/portal/kit";

export function RequireSession() {
  const { operator, loading } = useSession();
  const location = useLocation();
  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-8" aria-busy="true" aria-label="Checking session">
        <div className="skeleton h-40 w-full max-w-sm rounded-2xl" />
      </div>
    );
  }
  if (!operator) {
    // Keep the requested page so sign-in can send the user back to it.
    const here = `${location.pathname}${location.search}${location.hash}`;
    const next = here !== "/" ? internalPath(here) : null;
    return <Navigate to={next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in"} replace />;
  }
  return <Outlet />;
}

/** UI guard only. The backend refuses the same calls for the wrong segment. */
export function RequireSegment({ allow }: { allow: Segment[] }) {
  const { segment } = useSession();
  // A page this role cannot see falls back to the role's home.
  if (!segment || !allow.includes(segment)) return <Navigate to="/" replace />;
  return <Outlet />;
}

export function RouteError() {
  const error = useRouteError();
  if (import.meta.env.DEV) console.error(error);
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas p-8">
      <EmptyState
        icon={<Compass />}
        title="Something broke on this page"
        body="Reload to try again. If it keeps happening, tell the platform team what you were doing."
        action={<Button onClick={() => window.location.reload()}>Reload</Button>}
      />
    </div>
  );
}

export function NotFound() {
  return (
    <EmptyState
      icon={<Compass />}
      title="Page not found"
      body="That address does not exist, or the item belongs to someone else."
      action={
        <Button asChild size="sm">
          <Link to="/">Back to overview</Link>
        </Button>
      }
    />
  );
}
