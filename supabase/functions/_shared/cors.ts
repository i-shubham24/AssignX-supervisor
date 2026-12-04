const ALLOW_HEADERS = "authorization, x-client-info, apikey, content-type, idempotency-key";
const ALLOW_METHODS = "GET, POST, PATCH, OPTIONS";

/**
 * Comma-separated browser origins permitted to call portal/doer Edge Functions
 * (e.g. PORTAL_APP_ORIGINS, DOLANCER_APP_ORIGINS, ALLOWED_ORIGINS).
 * If none are configured, falls back to "*" for local dev convenience.
 */
function allowedOrigins(): string[] {
  const combined = [
    Deno.env.get("PORTAL_APP_ORIGINS") ?? "",
    Deno.env.get("DOLANCER_APP_ORIGINS") ?? "",
    Deno.env.get("ALLOWED_ORIGINS") ?? "",
  ]
    .join(",")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return Array.from(new Set(combined));
}

export function resolveAllowOrigin(req?: Request): string {
  const allowed = allowedOrigins();
  if (!allowed.length) return "*";
  const origin = (req?.headers.get("origin") ?? "").replace(/\/+$/, "");
  return origin && allowed.includes(origin) ? origin : allowed[0]!;
}

export function corsHeadersFor(req?: Request): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": resolveAllowOrigin(req),
    "Access-Control-Allow-Headers": ALLOW_HEADERS,
    "Access-Control-Allow-Methods": ALLOW_METHODS,
    Vary: "Origin",
  };
}

export const corsHeaders: Record<string, string> = corsHeadersFor();

export function preflightResponse(req?: Request): Response {
  const allowed = allowedOrigins();
  if (allowed.length && req) {
    const origin = (req.headers.get("origin") ?? "").replace(/\/+$/, "");
    if (origin && !allowed.includes(origin)) {
      return new Response(null, { status: 403, headers: { Vary: "Origin" } });
    }
  }
  return new Response(null, { status: 204, headers: corsHeadersFor(req) });
}

export function withCors(headers: Record<string, string> = {}, req?: Request): Record<string, string> {
  return { ...corsHeadersFor(req), ...headers };
}

export function applyCors(res: Response, req: Request): Response {
  const headers = new Headers(res.headers);
  const cors = corsHeadersFor(req);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export function jsonResponse(body: unknown, status = 200, req?: Request): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: withCors({ "content-type": "application/json" }, req),
  });
}
