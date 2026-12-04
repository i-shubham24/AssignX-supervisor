import { Link, Navigate, Outlet, useRouteError } from "react-router-dom";
import { Compass, ShieldOff } from "lucide-react";
import { useSession } from "@/providers/session";
import type { Segment } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/portal/kit";

export function RequireSession() {
  const { operator, loading } = useSession();
  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-canvas p-8" aria-busy="true" aria-label="Checking session">
        <div className="skeleton h-40 w-full max-w-sm rounded-2xl" />
      </div>
    );
  }
  if (!operator) return <Navigate to="/sign-in" replace />;
  return <Outlet />;
}

/** UI guard only. The backend refuses the same calls for the wrong segment. */
export function RequireSegment({ allow }: { allow: Segment[] }) {
  const { segment } = useSession();
  if (!segment || !allow.includes(segment)) {
    return (
      <EmptyState
        icon={<ShieldOff />}
        title="Not available for your role"
        body="This area belongs to another segment of the portal."
        action={
          <Button asChild size="sm">
            <Link to="/">Back to overview</Link>
          </Button>
        }
      />
    );
  }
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
