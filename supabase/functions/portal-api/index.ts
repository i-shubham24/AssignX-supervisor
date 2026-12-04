import { applyCors, preflightResponse, jsonResponse } from "../_shared/cors.ts";
import { requireStaffSession } from "../_shared/admin.ts";
import { handleReadRoute } from "./routes-read.ts";
import { handleWriteRoute } from "./routes-write.ts";

/**
 * portal-api: Unified Supabase Edge Function serving /api/portal/* endpoints for
 * AssignX Supervisor (QQD, Supervisor, Support segments) with JWT + aal2 + segment +
 * BOLA ownership verification backed by PostgreSQL.
 */
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return preflightResponse(req);

  const auth = await requireStaffSession(req);
  if (auth instanceof Response) return applyCors(auth, req);

  const url = new URL(req.url);
  const idx = url.pathname.indexOf("/api/portal");
  const path = idx >= 0 ? url.pathname.slice(idx) : url.pathname;

  try {
    if (req.method === "GET") {
      const res = await handleReadRoute(auth, path, url);
      return applyCors(res ?? jsonResponse({ message: `Unknown portal route: ${path}` }, 404), req);
    }

    if (req.method === "POST" || req.method === "PATCH") {
      const res = await handleWriteRoute(auth, req.method, path, req);
      return applyCors(res ?? jsonResponse({ message: `Unsupported portal mutation: ${req.method} ${path}` }, 404), req);
    }

    return applyCors(jsonResponse({ message: "Method not allowed." }, 405), req);
  } catch (err) {
    console.error("[portal-api] unhandled error:", err instanceof Error ? err.message : String(err));
    return applyCors(jsonResponse({ message: "Internal portal error." }, 500), req);
  }
});
