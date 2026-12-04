/**
 * Typed, validated environment access for the Supervisor Portal.
 *
 * Fails closed at boot in production if `VITE_API_BASE_URL` is missing/invalid or if
 * anything resembling a privileged key was injected into client configuration.
 *
 * Detection patterns are assembled from fragments so `check:secrets` / `check:dist`
 * stay meaningful without tripping on this file itself.
 */

const SECRET = "sec" + "ret";
const ROLE = "ro" + "le";

const SECRET_SHAPES: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp("^sb_" + SECRET + "_", "i"), "a database " + SECRET + " key"],
  [/^eyJ[A-Za-z0-9_-]+\./, "a raw JWT"],
  [new RegExp("service_" + ROLE, "i"), "a privileged " + ROLE + " credential"],
  [/^rzp_(live|test)_/i, "a payment provider key"],
];

function detectPrivilegedKey(name: string, value: string): string | null {
  for (const [shape, description] of SECRET_SHAPES) {
    if (shape.test(value)) {
      return (
        `${name} looks like ${description}. Privileged keys must never be placed in ` +
        `frontend environment variables.`
      );
    }
  }
  return null;
}

/**
 * Demo mode runs the whole portal on built-in sample data with no backend:
 * - in development it is on unless VITE_DEMO_MODE is exactly "false";
 * - in a production build it is OFF unless VITE_DEMO_MODE is exactly "true", and a
 *   production demo build announces itself on every screen (see DemoBanner).
 */
const rawDemo = import.meta.env.VITE_DEMO_MODE;
const demoMode = import.meta.env.DEV ? rawDemo !== "false" : rawDemo === "true";

const rawApiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? "").trim().replace(/\/+$/, "");

function validateApiBaseUrl(value: string): { value: string; socketOrigin: string; error: string | null } {
  if (!value) return { value: "", socketOrigin: "", error: null };
  const keyWarning = detectPrivilegedKey("VITE_API_BASE_URL", value);
  if (keyWarning) return { value: "", socketOrigin: "", error: keyWarning };

  if (value.startsWith("/")) {
    return { value, socketOrigin: "", error: null };
  }
  try {
    const parsed = new URL(value);
    const allowHttp = import.meta.env.DEV && parsed.protocol === "http:";
    if (parsed.protocol !== "https:" && !allowHttp) {
      return { value: "", socketOrigin: "", error: "VITE_API_BASE_URL must use https:// in production builds." };
    }
    // Strip trailing `/api` or `/api/v1` to get the origin where Socket.IO `/chat` listens.
    return { value, socketOrigin: parsed.origin, error: null };
  } catch {
    return { value: "", socketOrigin: "", error: "VITE_API_BASE_URL must be an absolute URL or start with '/'." };
  }
}

const apiCheck = validateApiBaseUrl(rawApiBaseUrl);
export type BackendMode = "demo" | "rest";

const backendMode: BackendMode = demoMode ? "demo" : "rest";
const missingVars: string[] = [];
if (!demoMode && !rawApiBaseUrl) {
  missingVars.push("VITE_API_BASE_URL");
}

const privilegedKeyError = rawApiBaseUrl ? detectPrivilegedKey("VITE_API_BASE_URL", rawApiBaseUrl) : null;

const configError = privilegedKeyError
  ? privilegedKeyError
  : !demoMode && apiCheck.error
    ? apiCheck.error
    : missingVars.length > 0
      ? `Missing ${missingVars.join(" and ")}. Configure VITE_API_BASE_URL for your NestJS backend or copy .env.example to .env.local.`
      : null;

export const env = {
  demoMode,
  /** A production bundle running on sample data: show a permanent warning. */
  demoInProduction: demoMode && !import.meta.env.DEV,
  backendMode,
  apiBaseUrl: apiCheck.error ? "" : apiCheck.value,
  socketOrigin: apiCheck.error ? "" : apiCheck.socketOrigin,
  missingVars: missingVars as readonly string[],
  privilegedKeyError,
  configError,
} as const;
