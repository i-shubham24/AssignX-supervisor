import { env } from "@/lib/env";
import { clearRestTokens, getRestAccessToken, getRestRefreshToken, setRestTokens } from "@/lib/rest-auth";
import { isMissingRouteMessage, notConnectedError, portalError } from "@/lib/user-error";

/**
 * The seam between screens and the NestJS backend (`assignX-backend`).
 *
 * In demo mode the in-memory store answers after a short jittered delay. With
 * `VITE_DEMO_MODE=false`, requests route to `VITE_API_BASE_URL` (e.g.
 * `https://api.assignx.in/api/v1`) with Bearer auth, credentials, and a single-flight
 * `/auth/refresh` mutex on 401.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface Endpoint {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
}

export interface CallOptions {
  latency?: number;
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
}

export function resolvePortalUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (!env.apiBaseUrl) return path;
  const base = env.apiBaseUrl;
  // Strip duplicate `/api` or `/api/vN` prefix when VITE_API_BASE_URL already includes it (e.g. NestJS `downloadPath`).
  if (/\/api\/v\d+$/i.test(base)) {
    return `${base}${path.replace(/^\/api(\/v\d+)?(?=\/)/i, "")}`;
  }
  if (/\/api$/i.test(base)) {
    return `${base}${path.replace(/^\/api(?=\/)/i, "")}`;
  }
  return `${base}${path}`;
}

export const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
export const UPLOAD_REQUEST_TIMEOUT_MS = 45_000;

export function requestTimeoutSignal(timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

export function readCsrfToken(): string | null {
  if (typeof document === "undefined" || !document.cookie) return null;
  for (const pair of document.cookie.split(";")) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    if (name === "XSRF-TOKEN" || name === "csrf_token" || name === "_csrf") {
      const value = pair.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return null;
}

export function buildPortalHeaders(
  extra?: Record<string, string>,
  skipContentType = false,
  method: string = "GET",
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...extra,
  };
  if (!skipContentType) {
    headers["Content-Type"] = "application/json";
  }

  const upperMethod = method.toUpperCase();
  if (upperMethod !== "GET" && upperMethod !== "HEAD") {
    headers["X-Requested-With"] = "XMLHttpRequest";
    const csrf = readCsrfToken();
    if (csrf) {
      headers["X-CSRF-Token"] = csrf;
    }
  }

  if (env.backendMode === "rest") {
    const token = getRestAccessToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }
  return headers;
}

let inflightRefresh: Promise<boolean> | null = null;

/**
 * Deduplicates concurrent 401 refreshes so parallel queries do not race token rotation.
 */
export async function refreshRestSession(): Promise<boolean> {
  if (inflightRefresh) return inflightRefresh;
  const refreshToken = getRestRefreshToken();
  // assignX-backend `POST /auth/refresh` takes the token in the body only (RefreshTokenDto, no
  // cookie), so without a stored refresh token there is nothing to send: an empty body is a 400.
  if (!refreshToken) {
    clearRestTokens();
    return false;
  }

  inflightRefresh = (async () => {
    try {
      const res = await fetch(resolvePortalUrl("/api/auth/refresh"), {
        method: "POST",
        headers: buildPortalHeaders(undefined, false, "POST"),
        credentials: "include",
        signal: requestTimeoutSignal(12_000),
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) {
        clearRestTokens();
        return false;
      }
      const data = (await res.json().catch(() => ({}))) as { accessToken?: string; refreshToken?: string };
      // When the backend migrates to httpOnly session cookies (NFR-011), refresh succeeds without JS-readable tokens.
      if (data.accessToken) {
        setRestTokens(data.accessToken, data.refreshToken);
      }
      return true;
    } catch {
      return false;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

export function newIdempotencyKey(prefix = "idem"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, 15_000);
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) return Math.min(diff, 15_000);
  }
  return null;
}

function redirectToSignIn(): void {
  if (typeof window === "undefined") return;
  const { pathname, search } = window.location;
  if (pathname.startsWith("/sign-in")) return;
  const next = encodeURIComponent(`${pathname}${search}`);
  window.location.assign(`/sign-in?next=${next}`);
}

export async function call<T>(
  endpoint: Endpoint,
  demo: () => T | Promise<T>,
  optionsOrLatency: number | CallOptions = 180,
): Promise<T> {
  const opts: CallOptions =
    typeof optionsOrLatency === "number" ? { latency: optionsOrLatency } : optionsOrLatency;
  const latency = opts.latency ?? 180;

  if (env.demoMode) {
    await sleep(latency + Math.round(Math.random() * 140));
    return await demo();
  }

  const performFetch = () => {
    const isForm = typeof FormData !== "undefined" && opts.body instanceof FormData;
    const headers = buildPortalHeaders(opts.headers, isForm, endpoint.method);
    if (opts.idempotencyKey) {
      headers["Idempotency-Key"] = opts.idempotencyKey;
    }
    return fetch(resolvePortalUrl(endpoint.path), {
      method: endpoint.method,
      headers,
      credentials: "include",
      signal: requestTimeoutSignal(isForm ? UPLOAD_REQUEST_TIMEOUT_MS : DEFAULT_REQUEST_TIMEOUT_MS),
      body: isForm ? (opts.body as FormData) : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  };

  try {
    let res = await performFetch();
    if (res.status === 401 && (await refreshRestSession())) {
      res = await performFetch();
    }

    if (res.status === 429) {
      const waitMs = parseRetryAfterMs(res.headers.get("Retry-After")) ?? 2000;
      await sleep(waitMs);
      res = await performFetch();
      if (res.status === 429) {
        const againMs = parseRetryAfterMs(res.headers.get("Retry-After")) ?? 5000;
        throw portalError(`Too many requests. Please wait ${Math.ceil(againMs / 1000)} seconds and try again.`, 429);
      }
    }

    if (!res.ok) {
      const errJson = (await res.json().catch(() => null)) as { message?: string | string[] } | null;
      const msg = Array.isArray(errJson?.message) ? errJson.message.join(". ") : errJson?.message;
      if (res.status === 401) {
        clearRestTokens();
        redirectToSignIn();
        throw portalError("Your session has expired. Please sign in again.", 401);
      }
      if (res.status === 404 && isMissingRouteMessage(msg)) throw notConnectedError();
      // PRD 18.7: 403 and 404 present the same indistinguishable message without leaking IDs or paths.
      if (res.status === 403 || res.status === 404) {
        throw portalError("That item was not found.", res.status);
      }
      throw portalError(msg || "Something went wrong. Please try again.", res.status);
    }

    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof Error && err.name === "PortalError") throw err;
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw portalError("The request timed out. Please try again.", 408);
    }
    throw portalError("Unable to reach the server. Check your connection and try again.");
  }
}

export const GET = (path: string): Endpoint => ({ method: "GET", path });
export const POST = (path: string): Endpoint => ({ method: "POST", path });
export const PATCH = (path: string): Endpoint => ({ method: "PATCH", path });
export const DELETE = (path: string): Endpoint => ({ method: "DELETE", path });
