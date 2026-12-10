/**
 * Maps anything thrown into copy an operator can safely read. Ported from Dolancer.
 *
 * PostgREST messages can name tables, constraints or policies. Those never reach the
 * screen (NFR-022). The raw value is logged in dev builds only.
 */
export function toUserError(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : "";
  if (import.meta.env.DEV && raw) {
    console.warn("[portal] suppressed error detail:", raw);
  }

  const lowered = raw.toLowerCase();
  if (!lowered) return fallback;

  if (/failed to fetch|networkerror|network request failed|load failed/.test(lowered)) {
    return "Could not reach the server. Check your connection and try again.";
  }
  if (/too many|rate limit|rate-limit|\b429\b/.test(lowered)) {
    const retry = raw.match(/retry[- ]after[^\d]*(\d+)/i)?.[1];
    return retry ? `Too many requests. Try again in ${retry} seconds.` : "Too many requests. Wait a minute and try again.";
  }
  if (/otp|token has expired|invalid token/.test(lowered)) {
    return "That code did not work or has expired. Request a new one.";
  }
  if (/not signed in|jwt|not authenticated/.test(lowered)) {
    return "You are signed out. Sign in again to continue.";
  }
  if (/row-level security|permission denied|not permitted/.test(lowered)) {
    return "Your role cannot do that.";
  }
  if (raw.startsWith("PORTAL:")) {
    // Messages raised deliberately by the api layer are written for operators.
    return raw.slice("PORTAL:".length).trim();
  }

  return fallback;
}

export interface PortalError extends Error {
  status?: number;
}

export function getErrorStatus(cause: unknown): number | undefined {
  if (!cause || typeof cause !== "object") return undefined;
  const status = (cause as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : undefined;
}

/** Throw an operator-readable error from the api layer. */
export function portalError(message: string, status?: number): PortalError {
  const error = new Error(`PORTAL: ${message}`) as PortalError;
  error.name = "PortalError";
  if (typeof status === "number" && Number.isFinite(status)) {
    error.status = status;
  }
  return error;
}

/**
 * Status used when the backend has no route for a call yet (NestJS answers
 * `404 Cannot GET /api/v1/...`). Screens show a calm "not connected yet" state for it
 * instead of an error, and queries stop retrying and polling.
 */
export const NOT_CONNECTED_STATUS = 501;

export function notConnectedError(): PortalError {
  return portalError("This part is not connected to the server yet.", NOT_CONNECTED_STATUS);
}

export function isNotConnected(cause: unknown): boolean {
  return getErrorStatus(cause) === NOT_CONNECTED_STATUS;
}

/** NestJS's default body for a route that does not exist, as opposed to a missing record. */
export function isMissingRouteMessage(message: string | undefined): boolean {
  return typeof message === "string" && /^Cannot (GET|POST|PUT|PATCH|DELETE) \//.test(message);
}
