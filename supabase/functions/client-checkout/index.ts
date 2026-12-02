import { createClient } from "npm:@supabase/supabase-js@2";
import { requireAuthenticatedUser } from "../_shared/admin.ts";

/**
 * client-checkout: creates the Razorpay order for a client's current quote (build list step 3).
 *
 *   POST /functions/v1/client-checkout   { "project_id": "<uuid>" }
 *   200 { order_id, amount_minor, currency, key_id }
 *
 * The amount and currency come from client_checkout_quote (migration 0174), called with the
 * client's own session, so ownership, status and quote expiry are checked in the database and
 * nothing in the request can change the price. The order carries the same notes as the
 * assign-x checkout ({ project_id, charge_minor }), so the existing signature-verified
 * payment.captured webhook marks the project paid. This function never marks anything paid.
 *
 * Secrets stay server side: RAZORPAY_KEY_SECRET is only used in the Authorization header to
 * Razorpay. Only the public key id is returned for the checkout widget.
 */

const RAZORPAY_ORDERS_URL = "https://api.razorpay.com/v1/orders";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** CLIENT_APP_ORIGINS is a comma list of allowed browser origins. Unset means any (dev only). */
function corsFor(req: Request): Record<string, string> {
  const allowed = (Deno.env.get("CLIENT_APP_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get("origin") ?? "";
  const allow = !allowed.length ? "*" : allowed.includes(origin) ? origin : allowed[0]!;
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

function reply(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsFor(req), "content-type": "application/json" } });
}

/** Deterministic Razorpay receipt (max 40 chars) for one quote. */
async function receiptFor(quoteId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`checkout\x00${quoteId}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 36);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsFor(req) });
  if (req.method !== "POST") return reply(req, { message: "Method not allowed." }, 405);

  const auth = await requireAuthenticatedUser(req);
  if (auth instanceof Response) {
    return new Response(auth.body, { status: auth.status, headers: { ...corsFor(req), "content-type": "application/json" } });
  }
  if (auth.claims.assignx_role !== "user") return reply(req, { message: "Only clients can pay for a quote." }, 403);

  const keyId = Deno.env.get("RAZORPAY_KEY_ID");
  const keySecret = Deno.env.get("RAZORPAY_KEY_SECRET");
  const url = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!keyId || !keySecret || !url || !anonKey) return reply(req, { message: "Payments are not set up yet." }, 503);

  const body = (await req.json().catch(() => ({}))) as { project_id?: unknown };
  const projectId = typeof body.project_id === "string" ? body.project_id : "";
  if (!UUID.test(projectId)) return reply(req, { message: "Project not found." }, 404);

  // Run as the client, so the database's own ownership and expiry checks apply.
  const asClient = createClient(url, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: `Bearer ${auth.jwt}` } },
  });
  const { data, error } = await asClient.rpc("client_checkout_quote", { p_project: projectId });
  if (error) {
    if (error.code === "P0002") return reply(req, { message: "Project not found." }, 404);
    if (error.code === "55000" || error.code === "42501") return reply(req, { message: error.message }, 409);
    console.error("[client-checkout] quote lookup failed:", error.code ?? "unknown");
    return reply(req, { message: "We couldn't load your quote. Try again." }, 500);
  }
  const quote = data as { quote_id: string; currency: string; amount_minor: number };
  if (!Number.isSafeInteger(quote.amount_minor) || quote.amount_minor <= 0) {
    return reply(req, { message: "There is no quote to pay on this project." }, 409);
  }

  let response: Response;
  try {
    response = await fetch(RAZORPAY_ORDERS_URL, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: quote.amount_minor,
        currency: quote.currency,
        receipt: await receiptFor(quote.quote_id),
        notes: { project_id: projectId, charge_minor: String(quote.amount_minor) },
      }),
    });
  } catch {
    return reply(req, { message: "The payment service didn't respond. Try again." }, 502);
  }
  const order = (await response.json().catch(() => null)) as { id?: unknown } | null;
  if (!response.ok || typeof order?.id !== "string" || !order.id) {
    console.error("[client-checkout] order create failed with status", response.status);
    return reply(req, { message: "The payment service had a problem. Try again." }, 502);
  }

  return reply(req, { order_id: order.id, amount_minor: quote.amount_minor, currency: quote.currency, key_id: keyId });
});
