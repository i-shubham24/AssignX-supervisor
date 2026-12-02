import { createClient } from "npm:@supabase/supabase-js@2";
import { requireAuthenticatedUser } from "../_shared/admin.ts";

/**
 * client-files: a short-lived download link for a file the client may have (build list step 8).
 *
 *   POST /functions/v1/client-files   { "file_id": "<uuid>" }
 *   200 { url, filename }
 *
 * The rule lives in client_file_download (migration 0180), called with the client's own
 * session: snapshots any time, delivered files once the client approves (PRD 9.4). The storage
 * bucket is private, so this function signs the link with the service role only after that
 * check passes. Links last 2 minutes and download rather than open in the browser.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function corsFor(req: Request): Record<string, string> {
  const allowed = (Deno.env.get("CLIENT_APP_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": !allowed.length ? "*" : allowed.includes(origin) ? origin : allowed[0]!,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

function reply(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsFor(req), "content-type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsFor(req) });
  if (req.method !== "POST") return reply(req, { message: "Method not allowed." }, 405);

  const auth = await requireAuthenticatedUser(req);
  if (auth instanceof Response) {
    return new Response(auth.body, { status: auth.status, headers: { ...corsFor(req), "content-type": "application/json" } });
  }
  if (auth.claims.assignx_role !== "user") return reply(req, { message: "File not found." }, 404);

  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !anonKey) return reply(req, { message: "Downloads are not set up yet." }, 503);

  const body = (await req.json().catch(() => ({}))) as { file_id?: unknown };
  const fileId = typeof body.file_id === "string" ? body.file_id : "";
  if (!UUID.test(fileId)) return reply(req, { message: "File not found." }, 404);

  // Run the rule as the client, so ownership, visibility and approval are checked in the database.
  const asClient = createClient(url, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${auth.jwt}` } },
  });
  const { data, error } = await asClient.rpc("client_file_download", { p_file: fileId });
  if (error || !data) return reply(req, { message: "File not found." }, 404);
  const file = data as { object_path: string; filename: string };

  const { data: signed, error: signErr } = await auth.admin.storage
    .from("portal-files")
    .createSignedUrl(file.object_path, 120, { download: file.filename });
  if (signErr || !signed?.signedUrl) return reply(req, { message: "Could not open the file. Try again." }, 500);
  return reply(req, { url: signed.signedUrl, filename: file.filename });
});
